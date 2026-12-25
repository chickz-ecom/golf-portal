import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { join, extname } from 'node:path';
import { all, get, run, tx, ctx, cfg, init, mapA, eachA, filterA, now, today, addDays, diffDays, hashPw, checkPw } from './db.js';
import { CATALOG, PERMS } from './permissions.js';
import { xlsx } from './xlsx.js';
import golfModule from './golf.js';
import invoiceModule, { TAX } from './invoice.js';
import accModule, { accSet } from './acc.js';
import kitchenModule, { STATIONS } from './kitchen.js';

const PORT = +(process.env.PORT || 4620), HOST = process.env.HOST || '127.0.0.1', PROD = process.env.NODE_ENV === 'production';
const METHODS = ['cash', 'bank', 'card'];
const METHOD_NAME = { cash: 'Tiền mặt', bank: 'Chuyển khoản', card: 'Thẻ' };
class Err extends Error { constructor(msg, code = 400) { super(msg); this.code = code; } }
const need = (c, msg, code) => { if (!c) throw new Err(msg, code); };
const str = (v, label, max = 200, req = true) => { const s = String(v ?? '').trim(); need(!req || s, `Thiếu ${label}`); need(s.length <= max, `${label} quá dài`); return s; };
const money = (v, label, min = 0) => { need(Number.isSafeInteger(v) && v >= min && v <= 1e11, `${label} không hợp lệ`); return v; };
const date = (v, label) => { need(/^\d{4}-\d\d-\d\d$/.test(v) && !isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v), `${label} không hợp lệ`); return v; };
const method = v => { need(METHODS.includes(v), 'Chọn hình thức thanh toán'); return v; };
const log = async (u, a, d) => (await run('INSERT INTO audit(at,user_id,action,detail) VALUES(?,?,?,?)', now(), u.id, a, JSON.stringify(d)));
const code = (p, id) => p + String(id).padStart(6, '0');

// Trả về một trang kết quả kèm tổng số dòng.
async function paged(q, size, sql, ...p) { const total = (await get(`SELECT COUNT(*) n FROM (${sql}) x`, ...p)).n, pages = Math.max(1, Math.ceil(total / size)), page = Math.min(pages, Math.max(1, Math.floor(+q.get('page')) || 1)); return { rows: await all(`${sql} LIMIT ${size} OFFSET ${(page - 1) * size}`, ...p), total, page, pages, size }; }
const booking = async id => { const b = (await get('SELECT b.*, r.number room, r.hk, t.name type FROM bookings b JOIN rooms r ON r.id=b.room_id JOIN room_types t ON t.id=r.type_id WHERE b.id=?', id)); need(b, 'Không tìm thấy đặt phòng', 404); return b; };
const orderTotal = async id => (await get('SELECT COALESCE(SUM(price*qty),0) t FROM order_items WHERE order_id=?', id)).t;
async function folio(id) {
  const b = (await booking(id)), t = today(), end = b.status === 'in' && t > b.checkout ? t : b.checkout;
  const nights = b.status === 'cancelled' ? 0 : Math.max(1, diffDays(b.checkin, end)), charges = (await all('SELECT * FROM charges WHERE booking_id=?', id));
  const orders = (await mapA((await all("SELECT o.id,o.closed_at,t.name table_name FROM orders o JOIN tables t ON t.id=o.table_id WHERE o.booking_id=? AND o.status='room'", id)), async o => ({ ...o, total: (await orderTotal(o.id)) })));
  // Cọc đặt bàn đi theo hóa đơn ăn uống khi hóa đơn được ghi về phòng.
  const payments = (await all("SELECT id,method,amount,created_at,reservation_id FROM payments WHERE booking_id=? OR reservation_id IN (SELECT r.id FROM reservations r JOIN orders o ON o.id=r.order_id WHERE o.booking_id=? AND o.status='room') ORDER BY id", id, id)), sum = (a, k) => a.reduce((s, r) => s + r[k], 0);
  const total = nights * b.rate + sum(charges, 'amount') + sum(orders, 'total'), paid = sum(payments, 'amount');
  return { ...b, code: code('DP', id), nights, end, charges, orders, payments, roomTotal: nights * b.rate, total, paid, balance: total - paid };
}
async function free(room, from, to, except = 0) {
  const c = (await get("SELECT guest,checkin,checkout FROM bookings WHERE room_id=? AND id<>? AND status IN('booked','in') AND checkin<? AND checkout>?", room, except, to, from));
  need(!c, c && `Phòng đã có khách từ ${c.checkin} đến ${c.checkout}`, 409);
  const l = (await get('SELECT * FROM locks WHERE room_id=? AND from_date<? AND to_date>?', room, to, from)); need(!l, l && `Phòng bị khóa từ ${l.from_date} đến ${l.to_date}: ${l.reason}`, 409);
}
async function checkin(u, id) {
  const b = (await booking(id)); need(b.status === 'booked', 'Đặt phòng này không ở trạng thái chờ nhận', 409);
  need(b.checkin <= today(), 'Chưa đến ngày nhận phòng'); need(b.checkout > today(), 'Đặt phòng đã quá ngày trả');
  need(b.hk === 'clean', 'Phòng chưa dọn xong', 409);
  need(!(await get("SELECT 1 FROM bookings WHERE room_id=? AND status='in'", b.room_id)), 'Phòng vẫn còn khách ở', 409);
  await run("UPDATE bookings SET status='in', actual_in=? WHERE id=?", now(), id); await log(u, 'checkin', { id });
}
const pay = async (u, f) => (await run('INSERT INTO payments(booking_id,order_id,reservation_id,golf_id,golf_player_id,card_fee_id,pos_order_id,deposit,method,amount,created_at,user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)', f.booking ?? null, f.order ?? null, f.res ?? null, f.golf ?? null, f.player ?? null, f.cardFee ?? null, f.posOrder ?? null, f.deposit ? 1 : 0, method(f.method), f.amount, now(), u.id));
const tablesOf = async id => (await all('SELECT t.* FROM tables t WHERE t.id=(SELECT table_id FROM orders WHERE id=?) UNION SELECT t.* FROM order_tables x JOIN tables t ON t.id=x.table_id WHERE x.order_id=? ORDER BY 1', id, id));
const names = a => a.map(t => t.name).join(' + ');
const order = async id => {
  const o = (await get('SELECT * FROM orders WHERE id=?', id)); need(o, 'Không tìm thấy hóa đơn', 404);
  const tables = (await tablesOf(id)), total = (await orderTotal(id)), reservations = (await mapA((await all('SELECT id,guest,guests,booking_id,note FROM reservations WHERE order_id=?', id)), async r => ({ ...r, code: code('DB', r.id), deposit: (await resPaid(r.id)) }))), deposit = reservations.reduce((n, r) => n + r.deposit, 0);
  return { ...o, tables, table_name: names(tables), items: (await all('SELECT * FROM order_items WHERE order_id=? ORDER BY seq', id)), reservations, total, deposit, due: total - deposit };
};
const resPaid = async id => (await get('SELECT COALESCE(SUM(amount),0) n FROM payments WHERE reservation_id=?', id)).n;
const nowMin = () => { const t = now(); return +t.slice(11, 13) * 60 + +t.slice(14, 16); }, hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const openAt = async t => (await get("SELECT o.id FROM orders o WHERE o.status='open' AND (o.table_id=? OR EXISTS(SELECT 1 FROM order_tables x WHERE x.order_id=o.id AND x.table_id=?))", t, t));
const reservation = async id => { const r = (await get('SELECT * FROM reservations WHERE id=?', id)); need(r, 'Không tìm thấy đặt bàn', 404); const tables = r.status === 'seated' && r.order_id ? (await tablesOf(r.order_id)) : (await all('SELECT t.* FROM reservation_tables x JOIN tables t ON t.id=x.table_id WHERE x.reservation_id=? ORDER BY t.id', id)); return { ...r, code: code('DB', id), tables, table_name: names(tables), deposit: (await resPaid(id)), room: r.booking_id ? (await get('SELECT r.number FROM bookings b JOIN rooms r ON r.id=b.room_id WHERE b.id=?', r.booking_id)).number : null }; };
// Các khoảng giờ đang giữ bàn trong ngày: đặt trước chưa đến + bàn đang có khách.
async function occupancy(day, except = 0) {
  const { hold } = cfg(), t = nowMin(), out = [];
  for (const { id } of (await all("SELECT id FROM reservations WHERE day=? AND status='booked' AND id<>?", day, except))) { const r = (await reservation(id)); for (const x of r.tables) out.push({ table: x.id, start: r.start, end: r.start + r.minutes, kind: 'booked', id, guest: r.guest, guests: r.guests, late: day === today() && r.start < t }); }
  if (day === today()) for (const o of (await all("SELECT * FROM orders WHERE status='open'"))) {
    const rs = (await all('SELECT * FROM reservations WHERE order_id=?', o.id)), start = o.created_at.slice(0, 10) === day ? +o.created_at.slice(11, 13) * 60 + +o.created_at.slice(14, 16) : 0;
    const end = Math.max(t + 1, rs.length ? Math.max(...rs.map(r => r.start + r.minutes)) : start + hold);
    for (const x of (await tablesOf(o.id))) out.push({ table: x.id, start, end, kind: 'open', order_id: o.id, id: rs[0]?.id, guest: rs.map(r => r.guest).join(', ') || 'Khách tại bàn', guests: rs.reduce((n, r) => n + r.guests, 0) });
  }
  return out;
}
async function resInput(b, except = 0) {
  const c = cfg(), day = date(b.day, 'Ngày'), start = +b.start, minutes = +b.minutes, guests = +b.guests, ids = [...new Set((Array.isArray(b.table_ids) ? b.table_ids : []).map(Number))];
  need(Number.isInteger(guests) && guests > 0 && guests <= 500, 'Số khách không hợp lệ'); need(Number.isInteger(start) && start % 15 === 0 && Number.isInteger(minutes) && minutes >= 30 && minutes <= 720 && minutes % 15 === 0, 'Giờ đặt không hợp lệ');
  need(start >= c.open && start + minutes <= c.close, `Nhà hàng phục vụ từ ${hm(c.open)} đến ${hm(c.close)}`); need(day > today() || day === today() && start + 15 > nowMin(), 'Giờ đến đã qua'); need(ids.length, 'Chọn ít nhất một bàn');
  const tables = (await mapA(ids, async i => { const t = (await get('SELECT * FROM tables WHERE id=?', i || 0)); need(t, 'Không tìm thấy bàn', 404); return t; })), seats = tables.reduce((n, t) => n + t.seats, 0); need(seats >= guests, `Bàn đã chọn chỉ có ${seats} chỗ cho ${guests} khách. Chọn thêm bàn để ghép.`);
  const hit = (await occupancy(day, except)).find(o => ids.includes(o.table) && o.start < start + minutes && o.end > start); need(!hit, hit && `${tables.find(t => t.id === hit.table).name} đã có ${hit.guest} từ ${hm(hit.start)} đến ${hm(hit.end)}`, 409);
  const bk = b.booking_id ? +b.booking_id : null; if (bk) need(['booked', 'in'].includes((await booking(bk)).status), 'Khách phòng này đã trả phòng', 409);
  return { ids, v: [str(b.guest, 'tên khách'), str(b.phone, 'số điện thoại', 30, false), guests, day, start, minutes, str(b.note, 'ghi chú', 500, false), bk] };
}
const setResTables = async (id, ids) => { await run('DELETE FROM reservation_tables WHERE reservation_id=?', id); (await eachA(ids, async t => (await run('INSERT INTO reservation_tables VALUES(?,?)', id, t)))); };
// Chặn dùng bàn sắp có người đặt trước, trừ khi nhân viên xác nhận.
async function soon(ids, force, own = []) { if (force) return; const { hold } = cfg(), t = nowMin(), h = (await occupancy(today())).find(o => o.kind === 'booked' && ids.includes(o.table) && !own.includes(o.id) && o.start < t + hold && o.end > t); need(!h, h && `Bàn này đã được ${h.guest} đặt lúc ${hm(h.start)}. Xác nhận nếu vẫn muốn dùng.`, 409); }
const openOrder = async id => { const o = (await order(id)); need(o.status === 'open', 'Hóa đơn đã đóng', 409); return o; };

const kitchen = kitchenModule({ need, str, log, code, paged, openOrder });
const invoices = invoiceModule({ need, str, date, log, code, paged });
const golf = golfModule({ need, str, money, date, log, pay, code, nowMin, hm, orderTotal, paged });
// Doanh thu golf ghi nhận khi thanh toán xong đoàn. Doanh thu phòng ghi nhận ngày trả phòng; ăn uống ghi nhận khi đóng hóa đơn. Tiền thu là dòng tiền thực, gồm cả cọc.
const TABLES = "(SELECT string_agg(t.name,' + ' ORDER BY t.id) FROM tables t WHERE t.id=o.table_id OR t.id IN (SELECT table_id FROM order_tables x WHERE x.order_id=o.id))";
const accounts = accModule({ need, str, date, log, code, report, invoices });
async function report(from, to) {
  date(from, 'Từ ngày'); date(to, 'Đến ngày'); need(from <= to, 'Khoảng ngày không hợp lệ'); need(diffDays(from, to) <= 366, 'Tối đa 1 năm mỗi lần');
  const rev = await golf.revenue(from, to), offsets = [], resParty = (id, party) => ({ party, partyCode: code('KB', id) }), FIRST = 'LEFT JOIN LATERAL (SELECT id,guest FROM reservations WHERE order_id=o.id ORDER BY id LIMIT 1) rv ON true';
  const base = b => ({ seg: 'hotel', day: b.day, party: b.guest, partyCode: code('KH', b.id) });
  for (const b of await all("SELECT b.id,b.guest,b.actual_out::date AS day,r.number room,GREATEST(1,b.checkout-b.checkin) nights,b.rate FROM bookings b JOIN rooms r ON r.id=b.room_id WHERE b.status='out' AND b.actual_out::date BETWEEN ? AND ? ORDER BY b.actual_out,b.id", from, to)) if (b.rate) rev.push({ ...base(b), doc: code('TP', b.id), kind: 'room', amount: b.nights * b.rate, text: `Tiền phòng ${b.room}, ${b.nights} đêm` });
  for (const c of await all("SELECT b.id,b.guest,b.actual_out::date AS day,c.id cid,c.amount,c.description FROM charges c JOIN bookings b ON b.id=c.booking_id WHERE b.status IN('out','cancelled') AND b.actual_out::date BETWEEN ? AND ? ORDER BY c.id", from, to)) rev.push({ ...base(c), doc: code('DV', c.cid), kind: 'service', amount: c.amount, text: c.description });
  const party = o => o.card_fee_id ? { party: o.member, partyCode: code('HV', o.member_card) } : o.agency_pay && o.amount !== undefined && !o.golf_player_id ? { party: o.agency, partyCode: code('DL', o.agency_id) } : o.booking_id ? { party: o.guest, partyCode: code('KH', o.booking_id) } : o.golf_id ? { party: o.golfer, partyCode: code('KG', o.golf_id) } : o.rid ? resParty(o.rid, o.rguest) : { party: 'Khách lẻ', partyCode: 'KHACHLE' }, orders = new Map();
  for (const o of await all(`SELECT o.id,o.closed_at::date AS day,o.booking_id,o.golf_id,b.guest,g.name golfer,rv.id rid,rv.guest rguest,COALESCE((SELECT SUM(price*qty) FROM order_items i WHERE i.order_id=o.id),0) total,${TABLES} place FROM orders o LEFT JOIN bookings b ON b.id=o.booking_id LEFT JOIN golf_bookings g ON g.id=o.golf_id ${FIRST} WHERE o.status IN('paid','room') AND o.closed_at::date BETWEEN ? AND ? ORDER BY o.closed_at,o.id`, from, to)) { orders.set(o.id, o); rev.push({ seg: 'food', day: o.day, ...party(o), doc: code('NH', o.id), kind: 'fnb', amount: o.total, text: `Ăn uống ${o.place}` }); }
  // Cọc nằm ở mã khách đặt bàn; khi doanh thu ghi cho mã khác thì cần bút toán cấn trừ công nợ.
  for (const x of await all("SELECT r.id,r.guest,r.order_id,SUM(p.amount) amount FROM payments p JOIN reservations r ON r.id=p.reservation_id JOIN orders o ON o.id=r.order_id WHERE o.status IN('paid','room') AND o.closed_at::date BETWEEN ? AND ? GROUP BY r.id ORDER BY r.id", from, to)) { const o = orders.get(x.order_id), p = party(o), f = resParty(x.id, x.guest); if (x.amount && f.partyCode !== p.partyCode) offsets.push({ day: o.day, doc: code('CT', x.id), from: f, to: p, amount: x.amount, text: `Cấn trừ cọc ${code('DB', x.id)} vào ${code('NH', o.id)}` }); }
  for (const r of await all("SELECT id,guest,fee,noshow,closed_at::date AS day FROM reservations WHERE status='cancelled' AND fee>0 AND closed_at::date BETWEEN ? AND ?", from, to)) rev.push({ seg: 'food', day: r.day, ...resParty(r.id, r.guest), doc: code('HB', r.id), kind: 'fnbfee', amount: r.fee, text: r.noshow ? 'Phí không đến đặt bàn (giữ cọc)' : 'Phí hủy đặt bàn (giữ cọc)' });
  const receipts = (await all(`SELECT p.*,b.guest,g.name golfer,g.agency_pay,g.agency_id,ga.name agency,mc.id member_card,mc.code card_code,cu.name member,gp.name bag_name,u.name user_name,COALESCE(r.id,rv.id) rid,COALESCE(r.guest,rv.guest) rguest FROM payments p LEFT JOIN bookings b ON b.id=p.booking_id LEFT JOIN golf_bookings g ON g.id=p.golf_id LEFT JOIN agencies ga ON ga.id=g.agency_id LEFT JOIN golf_players gp ON gp.id=p.golf_player_id LEFT JOIN card_fees cf ON cf.id=p.card_fee_id LEFT JOIN member_cards mc ON mc.id=cf.card_id LEFT JOIN customers cu ON cu.id=mc.customer_id LEFT JOIN reservations r ON r.id=p.reservation_id LEFT JOIN orders o ON o.id=p.order_id ${FIRST} JOIN users u ON u.id=p.user_id WHERE p.created_at::date BETWEEN ? AND ? ORDER BY p.created_at,p.id`, from, to)).map(p => {
    const act = p.amount < 0 ? 'Hoàn tiền' : p.reservation_id || p.golf_id && p.deposit ? 'Thu cọc' : 'Thu tiền', ref = p.pos_order_id ? code('BH', p.pos_order_id) : p.card_fee_id ? `phí thẻ ${p.card_code}` : p.golf_player_id ? `${code('GB', p.golf_id)}, ${p.bag_name}` : p.booking_id ? code('DP', p.booking_id) : p.golf_id ? code('GB', p.golf_id) : p.reservation_id ? code('DB', p.reservation_id) : code('NH', p.order_id);
    return { day: p.created_at.slice(0, 10), at: p.created_at, doc: code(p.amount < 0 ? 'PC' : 'PT', p.id), ...party(p), method: p.method, amount: p.amount, user: p.user_name, text: `${act} ${ref}` };
  });
  const by = (a, k) => a.reduce((s, r) => (s[r[k]] = (s[r[k]] || 0) + r.amount, s), {}), days = {};
  const day = d => days[d] ??= { day: d, room: 0, service: 0, fnb: 0, fnbfee: 0, green: 0, golfsvc: 0, goods: 0, golf: 0, hotel: 0, food: 0, received: 0 };
  rev.forEach(r => { const d = day(r.day); d[r.kind === 'discount' ? r.net : r.kind] += r.amount; d[r.seg] += r.amount; }); receipts.forEach(r => day(r.day).received += r.amount);
  return { from, to, rev, receipts, offsets, byKind: by(rev, 'kind'), bySeg: by(rev, 'seg'), byMethod: by(receipts, 'method'), revenue: rev.reduce((s, r) => s + r.amount, 0), received: receipts.reduce((s, r) => s + r.amount, 0), days: Object.values(days).sort((a, b) => a.day < b.day ? 1 : -1) };
}

const span = q => { const n = [7, 30, 90].includes(+q.get('days')) ? +q.get('days') : 30, t = today(); return { n, t, from: addDays(t, 1 - n) }; };
const fill = (from, n, by) => Array.from({ length: n }, (_, i) => { const d = addDays(from, i); return { golf: 0, hotel: 0, food: 0, green: 0, golfsvc: 0, goods: 0, fnb: 0, fnbfee: 0, ...by[d], day: d }; });
const segMoney = async (seg, from, n, t) => { const r = (await report(from, t)), p = (await report(addDays(from, -n), addDays(from, -1))); return { revenue: r.bySeg[seg] || 0, previous: p.bySeg[seg] || 0, days: fill(from, n, Object.fromEntries(r.days.map(d => [d.day, d]))) }; };
// Quyền thao tác luôn kèm quyền xem của bộ phận đó.
const DEP = p => /^(golf|crm|tour|maint|invoice)\.|^food\.(?!kitchen|bar)|^hotel\.(book|checkin|pay)/.test(p) ? p.split('.')[0] + '.view' : p === 'finance.export' ? 'finance.view' : '';
const cleanPerms = a => { need(Array.isArray(a), 'Danh sách quyền không hợp lệ'); const s = new Set(a.filter(p => PERMS.includes(p))); for (const p of [...s]) { const n = DEP(p); if (n) s.add(n); } return [...s]; };
// Quyền thực tế = quyền của vai trò, cộng hoặc trừ phần riêng của tài khoản. Vai trò Quản trị luôn đủ quyền.
async function permsOf(id) { const r = await get('SELECT r.id,r.system FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?', id); if (r.system) return new Set(PERMS); const s = new Set((await all('SELECT perm FROM role_permissions WHERE role_id=?', r.id)).map(p => p.perm)); for (const o of await all('SELECT perm,allow FROM user_permissions WHERE user_id=?', id)) if (o.allow) s.add(o.perm); else s.delete(o.perm); return s; }
const within = (u, set) => need([...set].every(p => u.can(p)), 'Bạn không thể cấp hoặc sửa quyền cao hơn quyền của mình', 403);
async function setAvatar(u, id, image) {
  if (!image) await run('DELETE FROM user_avatars WHERE user_id=?', id);
  else { need(typeof image === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(image), 'Ảnh không hợp lệ'); const d = Buffer.from(image, 'base64'); need(d.length <= 70000, 'Ảnh quá lớn', 413); need(d.length > 100 && d[0] === 0xff && d[1] === 0xd8 && d[2] === 0xff && d.at(-2) === 0xff && d.at(-1) === 0xd9, 'Ảnh phải là JPEG'); await run('INSERT INTO user_avatars(user_id,data,v) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET data=excluded.data,v=excluded.v', id, d, Math.floor(Date.now() / 1000)); }
  await log(u, 'user-avatar', { id });
}
async function setPerms(id, role, list) { await run('DELETE FROM user_permissions WHERE user_id=?', id); if ((await get('SELECT system FROM roles WHERE id=?', role)).system) return; const want = cleanPerms(list), base = (await all('SELECT perm FROM role_permissions WHERE role_id=?', role)).map(p => p.perm); for (const p of PERMS) if (want.includes(p) !== base.includes(p)) await run('INSERT INTO user_permissions VALUES(?,?,?)', id, p, want.includes(p) ? 1 : 0); }
const routes = [
  ['GET', '/api/me', 'auth', async ({ u }) => ({ id: u.id, avatar: (await get('SELECT v FROM user_avatars WHERE user_id=?', u.id))?.v || 0, name: u.name, role: u.role_name, perms: [...u.perms], today: today(), demo: !!cfg().demo })],
  // Ảnh do trình duyệt thu nhỏ về JPEG trước khi gửi; máy chủ kiểm tra lại định dạng và dung lượng.
  ['POST', '/api/avatar', 'auth', ({ u, b }) => setAvatar(u, u.id, b.image)],
  ['POST', '/api/users/:id/avatar', 'users.manage', async ({ u, id, b }) => { need(await get('SELECT 1 FROM users WHERE id=?', id), 'Không tìm thấy người dùng', 404); within(u, await permsOf(id)); await setAvatar(u, id, b.image); }],
  ['GET', '/api/users/:id/avatar', 'auth', async ({ u, id }) => { need(id === u.id || u.can('users.manage'), 'Bạn không có quyền xem ảnh này', 403); const a = await get('SELECT data FROM user_avatars WHERE user_id=?', id); need(a, 'Chưa có ảnh', 404); return { data: a.data, type: 'image/jpeg' }; }],
  ['POST', '/api/password', 'auth', async ({ u, b }) => {
    need(checkPw(String(b.old ?? ''), (await get('SELECT * FROM users WHERE id=?', u.id))), 'Mật khẩu hiện tại không đúng'); need(String(b.new ?? '').length >= 10, 'Mật khẩu mới cần từ 10 ký tự');
    const h = hashPw(String(b.new)); await run('UPDATE users SET salt=?,hash=? WHERE id=?', h.salt, h.hash, u.id); await run('DELETE FROM sessions WHERE user_id=? AND token<>?', u.id, u.token); await log(u, 'password', {});
  }],
  ['GET', '/api/rooms', ['hotel.view', 'hotel.hk'], async ({ u }) => {
    const t = today(), pii = u.can('hotel.view');
    return (await mapA((await all('SELECT r.*, t.name type, t.price, t.capacity FROM rooms r JOIN room_types t ON t.id=r.type_id ORDER BY r.number')), async r => {
      const cur = (await get("SELECT id,guest,checkin,checkout FROM bookings WHERE room_id=? AND status='in'", r.id)), next = (await get("SELECT id,guest,checkin,checkout FROM bookings WHERE room_id=? AND status='booked' AND checkin<=? AND checkout>? ORDER BY checkin", r.id, t, t));
      const lock = (await get('SELECT * FROM locks WHERE room_id=? AND from_date<=? AND to_date>?', r.id, t, t));
      const state = cur ? (cur.checkout <= t ? 'dueout' : 'occupied') : lock ? 'locked' : r.hk !== 'clean' ? r.hk : next ? 'reserved' : 'vacant', b = cur || next;
      return { ...r, state, lock, booking: b && (pii ? b : { checkin: b.checkin, checkout: b.checkout }), arrival: !!(cur && next) };
    }));
  }],
  ['POST', '/api/rooms/:id/hk', ['hotel.hk', 'hotel.checkin'], async ({ u, id, b }) => {
    need(['clean', 'dirty'].includes(b.hk), 'Trạng thái không hợp lệ');
    need((await run('UPDATE rooms SET hk=? WHERE id=?', b.hk, id)).changes, 'Không tìm thấy phòng', 404); await log(u, 'hk', { id, hk: b.hk });
  }],
  ['GET', '/api/bookings', 'hotel.view', async ({ q }) => {
    const s = `%${(q.get('q') || '').slice(0, 100)}%`, st = q.get('status') || '';
    const r = await paged(q, 20, "SELECT b.*, r.number room FROM bookings b JOIN rooms r ON r.id=b.room_id WHERE (?::text='' OR b.status=?) AND (b.guest ILIKE ? OR b.phone ILIKE ? OR r.number ILIKE ?) ORDER BY b.checkin DESC, b.id DESC", st, st, s, s, s); return { ...r, rows: r.rows.map(b => ({ ...b, code: code('DP', b.id) })) };
  }],
  ['GET', '/api/inhouse', ['food.pay', 'food.reserve'], async () => (await all("SELECT b.id,b.guest,r.number room FROM bookings b JOIN rooms r ON r.id=b.room_id WHERE b.status='in' ORDER BY r.number"))],
  ['POST', '/api/bookings', 'hotel.book', async ({ u, b }) => {
    const guest = str(b.guest, 'tên khách'), phone = str(b.phone, 'số điện thoại', 30, false), idNo = str(b.id_no, 'số giấy tờ', 30, false), ci = date(b.checkin, 'Ngày nhận'), co = date(b.checkout, 'Ngày trả'), deposit = money(b.deposit ?? 0, 'Tiền cọc');
    const ids = [...new Set((Array.isArray(b.room_ids) ? b.room_ids : []).map(Number))]; need(ids.length && ids.length <= 50, 'Chọn ít nhất một phòng');
    need(ci >= today(), 'Ngày nhận không được ở quá khứ'); need(co > ci, 'Ngày trả phải sau ngày nhận');
    need(!deposit || u.can('hotel.pay'), 'Bạn không có quyền thu tiền phòng', 403); need(!b.checkin_now || u.can('hotel.checkin'), 'Bạn không có quyền nhận phòng', 403);
    let first; for (const rid of ids) {
      const r = (await get('SELECT t.price FROM rooms r JOIN room_types t ON t.id=r.type_id WHERE r.id=?', rid || 0)); need(r, 'Không tìm thấy phòng', 404); await free(rid, ci, co);
      const id = Number((await run('INSERT INTO bookings(guest,phone,id_no,room_id,checkin,checkout,rate,source,note,group_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)', guest, phone, idNo, rid, ci, co, b.rate == null ? r.price : money(b.rate, 'Giá phòng'), str(b.source, 'nguồn', 50), str(b.note, 'ghi chú', 500, false), first ?? null, now())).lastInsertRowid);
      if (first == null) { first = id; if (ids.length > 1) await run('UPDATE bookings SET group_id=? WHERE id=?', id, id); if (deposit) await pay(u, { deposit: true, booking: id, method: b.method, amount: deposit }); }
      await log(u, 'booking', { id }); if (b.checkin_now) await checkin(u, id);
    }
    if (b.wait_id) await run('UPDATE waitlist SET done=1 WHERE id=?', +b.wait_id);
    return { id: first };
  }],
  ['GET', '/api/calendar', 'hotel.view', async ({ q }) => {
    const from = date(q.get('from'), 'Ngày'), to = addDays(from, 14), t = today(), c = async (w, ...p) => (await get('SELECT COUNT(*) n FROM bookings WHERE ' + w, ...p)).n;
    return { from, days: Array.from({ length: 14 }, (_, i) => addDays(from, i)), note: (await get('SELECT text FROM daynotes WHERE day=?', from))?.text || '',
      rooms: (await all('SELECT r.id,r.number,r.hk,t.name type FROM rooms r JOIN room_types t ON t.id=r.type_id ORDER BY r.number')),
      bookings: (await all("SELECT id,guest,room_id,checkin,CASE WHEN status='in' AND checkout<=? THEN ? ELSE checkout END checkout,checkout planned,status,source,group_id FROM bookings WHERE status IN('booked','in','out') AND checkin<? AND (checkout>? OR (status='in' AND ?<=?))", t, addDays(t, 1), to, from, from, t)).map(b => ({ ...b, code: code('DP', b.id) })),
      locks: (await all('SELECT * FROM locks WHERE from_date<? AND to_date>?', to, from)), waiting: (await get('SELECT COUNT(*) n FROM waitlist WHERE done=0')).n,
      stats: { arriving: (await c("status='booked' AND checkin=?", from)), staying: (await c("status='in' AND checkin<=? AND (checkout>? OR ?=?)", from, from, from, t)), leaving: (await c("status='in' AND checkout=?", from)), out: (await c("status='out' AND actual_out::date=?", from)) } };
  }],
  ['GET', '/api/busy', 'hotel.view', async ({ q }) => { const f = date(q.get('from'), 'Ngày nhận'), t = date(q.get('to'), 'Ngày trả'); return (await filterA((await all('SELECT id FROM rooms')), async r => { try { await free(r.id, f, t); return false; } catch (e) { if (e instanceof Err) return true; throw e; } })).map(r => r.id); }],
  ['GET', '/api/frontdesk', 'hotel.view', async () => { const t = today(), sel = "SELECT b.*, r.number room, r.hk FROM bookings b JOIN rooms r ON r.id=b.room_id WHERE ", f = a => a.map(b => ({ ...b, code: code('DP', b.id), late: b.status === 'booked' ? b.checkin < t : b.checkout < t })); return { arrivals: f((await all(sel + "status='booked' AND checkin<=? ORDER BY r.number", t))), departures: f((await all(sel + "status='in' AND checkout<=? ORDER BY r.number", t))), inhouse: f((await all(sel + "status='in' AND checkout>? ORDER BY r.number", t))) }; }],
  ['POST', '/api/notes', 'hotel.book', async ({ b }) => { await run('INSERT INTO daynotes VALUES(?,?) ON CONFLICT(day) DO UPDATE SET text=excluded.text', date(b.day, 'Ngày'), str(b.text, 'ghi chú', 500, false)); }],
  ['POST', '/api/locks', 'hotel.book', async ({ u, b }) => {
    const f = date(b.from_date, 'Từ ngày'), t = date(b.to_date, 'Đến ngày'), rid = +b.room_id || 0; need(t > f, 'Ngày mở lại phải sau ngày khóa'); need(f >= today(), 'Không khóa ngày đã qua'); need((await get('SELECT 1 FROM rooms WHERE id=?', rid)), 'Chọn phòng');
    await free(rid, f, t); need(f > today() || !(await get("SELECT 1 FROM bookings WHERE room_id=? AND status='in'", rid)), 'Phòng còn khách ở', 409); await run('INSERT INTO locks(room_id,from_date,to_date,reason,by_name,created_at) VALUES(?,?,?,?,?,?)', rid, f, t, str(b.reason, 'lý do khóa'), u.name, now()); await log(u, 'lock', { rid, f, t });
  }],
  ['POST', '/api/locks/:id/remove', 'hotel.book', async ({ u, id }) => { const l = (await get('SELECT * FROM locks WHERE id=?', id)); need(l, 'Không tìm thấy khóa', 404); await run('DELETE FROM locks WHERE id=?', id); await log(u, 'unlock', l); }],
  ['GET', '/api/waitlist', 'hotel.view', async () => (await all('SELECT w.*, t.name type FROM waitlist w JOIN room_types t ON t.id=w.type_id WHERE done=0 ORDER BY checkin,w.id'))],
  ['POST', '/api/waitlist', 'hotel.book', async ({ b }) => { const ci = date(b.checkin, 'Ngày nhận'), co = date(b.checkout, 'Ngày trả'); need(co > ci, 'Ngày trả phải sau ngày nhận'); need((await get('SELECT 1 FROM room_types WHERE id=?', +b.type_id || 0)), 'Chọn loại phòng'); await run('INSERT INTO waitlist(guest,phone,type_id,checkin,checkout,note,created_at) VALUES(?,?,?,?,?,?,?)', str(b.guest, 'tên khách'), str(b.phone, 'số điện thoại', 30, false), +b.type_id, ci, co, str(b.note, 'ghi chú', 500, false), now()); }],
  ['POST', '/api/waitlist/:id/remove', 'hotel.book', async ({ id }) => { await run('UPDATE waitlist SET done=1 WHERE id=?', id); }],
  ['GET', '/api/cancelled', 'hotel.view', async ({ q }) => (await all("SELECT b.*, r.number room, COALESCE((SELECT SUM(amount) FROM charges WHERE booking_id=b.id),0) fee FROM bookings b JOIN rooms r ON r.id=b.room_id WHERE b.status='cancelled' AND actual_out::date BETWEEN ? AND ? ORDER BY actual_out DESC", date(q.get('from'), 'Từ ngày'), date(q.get('to'), 'Đến ngày'))).map(b => ({ ...b, code: code('DP', b.id) }))],
  // Cọc = tiền thu trước khi khách nhận phòng. Đã dùng khi khách trả phòng hoặc đặt phòng bị hủy.
  ['GET', '/api/deposits', 'deposits.view', async ({ q }) => {
    const k = q.get('kind') || '', sql = `SELECT * FROM (
      SELECT 'room' kind,b.id,b.guest,b.phone,b.status,'Phòng '||r.number place,SUM(p.amount) deposit,MIN(p.created_at) AS at,b.status IN('out','cancelled') gone FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN rooms r ON r.id=b.room_id WHERE p.amount>0 AND p.deposit=1 GROUP BY b.id,r.number
      UNION ALL SELECT 'golf',b.id,b.name,b.phone,b.status,'Golf '||to_char(b.day,'DD/MM'),SUM(p.amount),MIN(p.created_at),b.status<>'open' FROM payments p JOIN golf_bookings b ON b.id=p.golf_id WHERE p.amount>0 AND p.deposit=1 GROUP BY b.id
      UNION ALL SELECT 'table',r.id,r.guest,r.phone,r.status,(SELECT string_agg(t.name,' + ' ORDER BY t.id) FROM reservation_tables x JOIN tables t ON t.id=x.table_id WHERE x.reservation_id=r.id),SUM(p.amount),MIN(p.created_at),r.status IN('done','cancelled') FROM payments p JOIN reservations r ON r.id=p.reservation_id WHERE p.amount>0 GROUP BY r.id) d WHERE (?::text='' OR kind=?)`;
    const sum = await get(`SELECT COALESCE(SUM(deposit),0) deposit,COALESCE(SUM(deposit) FILTER (WHERE gone),0) used FROM (${sql}) z`, k, k), r = await paged(q, 20, sql + ' ORDER BY at DESC,kind,id DESC', k, k);
    return { ...r, sum: { ...sum, remain: sum.deposit - sum.used }, rows: r.rows.map(d => ({ ...d, code: code({ room: 'DP', golf: 'GB', table: 'DB' }[d.kind], d.id), used: d.gone ? d.deposit : 0, remain: d.gone ? 0 : d.deposit })) };
  }],
  ['GET', '/api/bookings/:id', 'hotel.view', async ({ id }) => (await folio(id))],
  ['POST', '/api/bookings/:id/checkin', 'hotel.checkin', async ({ u, id }) => (await checkin(u, id))],
  ['POST', '/api/bookings/:id/dates', 'hotel.book', async ({ u, id, b }) => {
    const k = (await booking(id)), co = date(b.checkout, 'Ngày trả'); need(['booked', 'in'].includes(k.status), 'Đặt phòng đã đóng', 409); need(co > k.checkin, 'Ngày trả phải sau ngày nhận'); need(co >= today(), 'Ngày trả không được ở quá khứ');
    await free(k.room_id, k.checkin, co, id); await run('UPDATE bookings SET checkout=? WHERE id=?', co, id); await log(u, 'dates', { id, from: k.checkout, to: co });
  }],
  ['POST', '/api/bookings/:id/move', ['hotel.book', 'hotel.checkin'], async ({ u, id, b }) => {
    const k = (await booking(id)), r = (await get('SELECT * FROM rooms WHERE id=?', +b.room_id || 0)); need(['booked', 'in'].includes(k.status), 'Đặt phòng đã đóng', 409); need(r && r.id !== k.room_id, 'Chọn phòng khác');
    const from = k.status === 'in' ? today() : k.checkin; await free(r.id, from, k.checkout > from ? k.checkout : addDays(from, 1), id);
    if (k.status === 'in') { need(r.hk === 'clean', 'Phòng mới chưa sạch', 409); need(!(await get("SELECT 1 FROM bookings WHERE room_id=? AND status='in'", r.id)), 'Phòng mới còn khách', 409); await run("UPDATE rooms SET hk='dirty' WHERE id=?", k.room_id); }
    await run('UPDATE bookings SET room_id=? WHERE id=?', r.id, id); await log(u, 'move', { id, from: k.room_id, to: r.id });
  }],
  ['POST', '/api/bookings/:id/charge', 'hotel.checkin', async ({ u, id, b }) => { need((await booking(id)).status === 'in', 'Chỉ thêm dịch vụ khi khách đang ở', 409); await run('INSERT INTO charges(booking_id,description,amount,created_at) VALUES(?,?,?,?)', id, str(b.description, 'tên dịch vụ'), money(b.amount, 'Số tiền', 1), now()); await log(u, 'charge', { id, amount: b.amount }); }],
  ['POST', '/api/bookings/:id/pay', 'hotel.pay', async ({ u, id, b }) => { const k = (await booking(id)); need(['booked', 'in'].includes(k.status), 'Đặt phòng đã đóng', 409); await pay(u, { deposit: k.status === 'booked', booking: id, method: b.method, amount: money(b.amount, 'Số tiền', 1) }); await log(u, 'pay', { id, amount: b.amount }); }],
  ['POST', '/api/bookings/:id/checkout', 'hotel.checkin', async ({ u, id, b }) => {
    const f = (await folio(id)); need(f.status === 'in', 'Khách không ở trạng thái đang ở', 409); need(b.expected === f.balance, 'Số tiền vừa thay đổi, hãy mở lại phiếu để kiểm tra', 409);
    need(!f.balance || u.can(f.balance > 0 ? 'hotel.pay' : 'finance.refund'), 'Bạn không có quyền thu hoặc hoàn tiền phòng', 403);
    if (f.balance) await pay(u, { booking: id, method: b.method, amount: f.balance });
    await run("UPDATE bookings SET status='out', checkout=?, actual_out=? WHERE id=?", f.end, now(), id); await run("UPDATE rooms SET hk='dirty' WHERE id=?", f.room_id); await log(u, 'checkout', { id, amount: f.balance });
  }],
  ['POST', '/api/bookings/:id/cancel', 'hotel.book', async ({ u, id, b }) => {
    const f = (await folio(id)); need(f.status === 'booked', 'Chỉ hủy được đặt phòng chưa nhận', 409); need(b.expected === f.paid, 'Tiền cọc vừa thay đổi, hãy mở lại phiếu', 409);
    const reason = str(b.reason, 'lý do hủy'); need(!b.noshow || f.checkin <= today(), 'Chưa đến ngày nhận phòng, không thể báo No-show');
    if (f.paid) { need(u.can('finance.refund'), 'Đặt phòng có cọc: bạn cần quyền hoàn tiền', 403); need(['refund', 'keep'].includes(b.deposit), 'Chọn hoàn hay giữ cọc'); if (b.deposit === 'refund') await pay(u, { booking: id, method: b.method, amount: -f.paid }); else await run('INSERT INTO charges(booking_id,description,amount,created_at) VALUES(?,?,?,?)', id, b.noshow ? 'Phí không đến (giữ cọc)' : 'Phí hủy phòng (giữ cọc)', f.paid, now()); }
    await run("UPDATE bookings SET status='cancelled', actual_out=?, cancel_reason=?, noshow=?, closed_by=? WHERE id=?", now(), reason, b.noshow ? 1 : 0, u.name, id); await log(u, 'cancel', { id, deposit: b.deposit });
  }],
  ['GET', '/api/restaurant', 'food.view', async () => ({ ready: await all("SELECT t.order_id,SUM(l.qty) n FROM kitchen_lines l JOIN kitchen_tickets t ON t.id=l.ticket_id WHERE l.status='ready' GROUP BY 1"), menu: (await all('SELECT * FROM menu WHERE active=1 ORDER BY category,name')), tables: (await (async () => { const occ = (await occupancy(today())), t = nowMin(); return (await mapA((await all('SELECT * FROM tables ORDER BY id')), async x => { const o = (await openAt(x.id)), f = o && (await order(o.id)), n = occ.filter(k => k.table === x.id && k.kind === 'booked' && k.end > t).sort((a, b) => a.start - b.start)[0]; return { ...x, order_id: o?.id, created_at: f?.created_at, total: f?.total || 0, joined: f && f.tables.length > 1 ? f.table_name : '', next: n && { id: n.id, guest: n.guest, guests: n.guests, start: n.start } }; })); })()) })],
  ['GET', '/api/orders/:id', 'food.view', async ({ id }) => kitchen.attach(await order(id))],
  ['POST', '/api/orders', 'food.order', async ({ u, b }) => { const t = +b.table_id || 0; need((await get('SELECT 1 FROM tables WHERE id=?', t)), 'Không tìm thấy bàn', 404); const o = (await openAt(t)); if (o) return o; await soon([t], b.force); const id = Number((await run('INSERT INTO orders(table_id,created_at) VALUES(?,?)', t, now())).lastInsertRowid); await log(u, 'order', { id }); return { id }; }],
  ['POST', '/api/orders/:id/items', 'food.order', async ({ u, id, b }) => {
    await openOrder(id); need(b.delta === 1 || b.delta === -1, 'Số lượng không hợp lệ'); const m = (await get('SELECT * FROM menu WHERE id=?', +b.menu_id || 0)); need(m && (m.active || b.delta < 0), 'Món không còn bán');
    if (b.delta > 0) await run('INSERT INTO order_items VALUES(?,?,?,?,1) ON CONFLICT(order_id,menu_id) DO UPDATE SET qty=order_items.qty+1', id, m.id, m.name, m.price);
    else { await kitchen.canRemove(id, m.id); await run('UPDATE order_items SET qty=qty-1 WHERE order_id=? AND menu_id=?', id, m.id); await run('DELETE FROM order_items WHERE order_id=? AND qty<=0', id); await log(u, 'order-remove', { id, item: m.name }); }
    return (await order(id));
  }],
  ['POST', '/api/orders/:id/close', 'food.pay', async ({ u, id, b }) => {
    const o = (await openOrder(id)); need(o.total > 0, 'Hóa đơn chưa có món'); need(b.expected === o.due, 'Hóa đơn vừa thay đổi, hãy kiểm tra lại', 409);
    if (b.mode === 'golf') { const p = await get("SELECT p.id,p.gbooking_id FROM golf_players p JOIN golf_bookings b ON b.id=p.gbooking_id WHERE p.id=? AND b.status='open' AND p.paid_at IS NULL AND p.status IN('in','course','done')", +b.golf_player_id || 0); need(p, 'Khách golf chưa check-in hoặc đã thanh toán', 409); await run("UPDATE orders SET status='room',golf_id=?,golf_player_id=?,closed_at=? WHERE id=?", p.gbooking_id, p.id, now(), id); }
    else if (b.mode === 'room') { const k = (await booking(+b.booking_id || 0)); need(k.status === 'in', 'Khách đã trả phòng', 409); await run("UPDATE orders SET status='room',booking_id=?,closed_at=? WHERE id=?", k.id, now(), id); }
    else { need(o.due >= 0 || u.can('finance.refund'), 'Cọc lớn hơn hóa đơn: bạn cần quyền hoàn tiền', 403); if (o.due) await pay(u, { order: id, method: b.method, amount: o.due }); await run("UPDATE orders SET status='paid',closed_at=? WHERE id=?", now(), id); }
    await kitchen.onClose(id); await run("UPDATE reservations SET status='done',closed_at=?,closed_by=? WHERE order_id=?", now(), u.name, id);
    await log(u, 'order-close', { id, mode: b.mode, total: o.total });
  }],
  ['POST', '/api/orders/:id/void', 'food.order', async ({ u, id }) => { const o = (await openOrder(id)); need(!o.total || u.can('food.void'), 'Bạn không có quyền hủy hóa đơn đã có món', 403); await kitchen.onVoid(u, id); await run("UPDATE orders SET status='void',closed_at=? WHERE id=?", now(), id); await run("UPDATE reservations SET status='booked',order_id=NULL WHERE order_id=?", id); await log(u, 'order-void', { id, total: o.total }); }],
  // Đặt lại danh sách bàn của hóa đơn: chuyển bàn, ghép thêm bàn, tách bàn. Bàn đang có hóa đơn khác thì nhập chung hóa đơn.
  ['POST', '/api/orders/:id/tables', 'food.order', async ({ u, id, b }) => {
    const o = (await openOrder(id)), ids = [...new Set((Array.isArray(b.table_ids) ? b.table_ids : []).map(Number))]; need(ids.length, 'Chọn ít nhất một bàn');
    (await eachA(ids, async t => need((await get('SELECT 1 FROM tables WHERE id=?', t || 0)), 'Không tìm thấy bàn', 404))); const fresh = ids.filter(t => !o.tables.some(x => x.id === t)), others = [...new Set((await mapA(fresh, async t => (await openAt(t))?.id)).filter(Boolean))];
    need(!others.length || b.merge, 'Bàn này đang có khách. Dùng Gộp bàn nếu muốn nhập chung hóa đơn.', 409); await soon(fresh, b.force, o.reservations.map(r => r.id)); const set = new Set(ids);
    for (const x of others) {
      for (const i of (await order(x)).items) { const m = (await get('SELECT price FROM order_items WHERE order_id=? AND menu_id=?', id, i.menu_id)); need(!m || m.price === i.price, `Món ${i.name} có hai giá khác nhau, không thể gộp hóa đơn`, 409); await run('INSERT INTO order_items VALUES(?,?,?,?,?) ON CONFLICT(order_id,menu_id) DO UPDATE SET qty=order_items.qty+excluded.qty', id, i.menu_id, i.name, i.price, i.qty); }
      (await tablesOf(x)).forEach(t => set.add(t.id)); await run('UPDATE reservations SET order_id=? WHERE order_id=?', id, x); await kitchen.onMerge(x, id); await run("UPDATE orders SET status='merged',closed_at=? WHERE id=?", now(), x);
    }
    const [first, ...rest] = set; await run('DELETE FROM order_tables WHERE order_id=?', id); await run('UPDATE orders SET table_id=? WHERE id=?', first, id); (await eachA(rest, async t => (await run('INSERT INTO order_tables VALUES(?,?)', id, t))));
    await log(u, 'order-tables', { id, from: o.tables.map(t => t.id), to: [...set], merged: others }); return (await order(id));
  }],
  ['GET', '/api/reservations', 'food.view', async ({ q }) => {
    const day = date(q.get('day'), 'Ngày'), t = today(), s = (q.get('q') || '').slice(0, 100).trim(), c = cfg(), full = async a => (await mapA(a, async r => (await reservation(r.id))));
    return { day, config: c, now: day === t ? nowMin() : null, tables: (await all('SELECT * FROM tables ORDER BY id')), occupancy: (await occupancy(day)), stale: (await full((await all("SELECT id FROM reservations WHERE status='booked' AND day<? ORDER BY day", t)))),
      list: (await full(s ? (await all('SELECT id FROM reservations WHERE guest ILIKE ? OR phone ILIKE ? ORDER BY day DESC,start LIMIT 100', `%${s}%`, `%${s}%`)) : (await all('SELECT id FROM reservations WHERE day=? ORDER BY start,id', day)))) };
  }],
  ['GET', '/api/tablebusy', 'food.view', async ({ q }) => { const day = date(q.get('day'), 'Ngày'), s = +q.get('start'), e = s + +q.get('minutes'); return [...new Set((await occupancy(day, +q.get('except') || 0)).filter(o => o.start < e && o.end > s).map(o => o.table))]; }],
  ['POST', '/api/reservations', 'food.reserve', async ({ u, b }) => {
    const { ids, v } = (await resInput(b)), dep = money(b.deposit ?? 0, 'Tiền cọc'), id = Number((await run('INSERT INTO reservations(guest,phone,guests,day,start,minutes,note,booking_id,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)', ...v, u.name, now())).lastInsertRowid);
    await setResTables(id, ids); need(!dep || u.can('food.pay'), 'Bạn không có quyền thu tiền', 403); if (dep) await pay(u, { deposit: true, res: id, method: b.method, amount: dep }); await log(u, 'reserve', { id, deposit: dep }); return { id };
  }],
  ['GET', '/api/reservations/:id', 'food.view', async ({ id }) => (await reservation(id))],
  ['POST', '/api/reservations/:id', 'food.reserve', async ({ u, id, b }) => { need((await reservation(id)).status === 'booked', 'Chỉ sửa được đặt bàn chưa nhận', 409); const { ids, v } = (await resInput(b, id)); await run('UPDATE reservations SET guest=?,phone=?,guests=?,day=?,start=?,minutes=?,note=?,booking_id=? WHERE id=?', ...v, id); await setResTables(id, ids); await log(u, 'reserve-edit', { id }); }],
  ['POST', '/api/reservations/:id/deposit', 'food.pay', async ({ u, id, b }) => { need(['booked', 'seated'].includes((await reservation(id)).status), 'Đặt bàn đã đóng', 409); await pay(u, { deposit: true, res: id, method: b.method, amount: money(b.amount, 'Số tiền', 1) }); await log(u, 'reserve-deposit', { id, amount: b.amount }); }],
  ['POST', '/api/reservations/:id/seat', 'food.order', async ({ u, id }) => {
    const r = (await reservation(id)); need(r.status === 'booked', 'Đặt bàn này không ở trạng thái chờ khách', 409); need(r.day === today(), 'Chỉ nhận bàn trong ngày đã đặt');
    for (const t of r.tables) need(!(await openAt(t.id)), `${t.name} còn khách. Đổi bàn cho đặt chỗ này hoặc thanh toán bàn cũ trước.`, 409);
    const oid = Number((await run('INSERT INTO orders(table_id,created_at) VALUES(?,?)', r.tables[0].id, now())).lastInsertRowid); (await eachA(r.tables.slice(1), async t => (await run('INSERT INTO order_tables VALUES(?,?)', oid, t.id))));
    await run("UPDATE reservations SET status='seated',order_id=? WHERE id=?", oid, id); await log(u, 'reserve-seat', { id, order: oid }); return { order_id: oid };
  }],
  ['POST', '/api/reservations/:id/cancel', 'food.reserve', async ({ u, id, b }) => {
    const r = (await reservation(id)), reason = str(b.reason, 'lý do hủy'); need(r.status === 'booked', 'Chỉ hủy được đặt bàn chưa nhận', 409); need(b.expected === r.deposit, 'Tiền cọc vừa thay đổi, hãy mở lại phiếu', 409);
    need(!b.noshow || r.day < today() || r.day === today() && r.start <= nowMin(), 'Chưa đến giờ đặt, không thể báo No-show'); let fee = 0;
    if (r.deposit) { need(u.can('finance.refund'), 'Đặt bàn có cọc: bạn cần quyền hoàn tiền', 403); need(['refund', 'keep'].includes(b.deposit), 'Chọn hoàn hay giữ cọc'); if (b.deposit === 'refund') await pay(u, { deposit: true, res: id, method: b.method, amount: -r.deposit }); else fee = r.deposit; }
    await run("UPDATE reservations SET status='cancelled',cancel_reason=?,noshow=?,fee=?,closed_by=?,closed_at=? WHERE id=?", reason, b.noshow ? 1 : 0, fee, u.name, now(), id); await log(u, 'reserve-cancel', { id, fee });
  }],
  ['GET', '/api/dashboard', 'analytics.hotel', async ({ u, q }) => {
    const n = [7, 30, 90].includes(+q.get('days')) ? +q.get('days') : 30, t = today(), from = addDays(t, 1 - n), count = async (sql, ...p) => (await get(sql, ...p)).n, total = (await count('SELECT COUNT(*) n FROM rooms'));
    const stays = (await all("SELECT checkin,CASE WHEN status='in' AND checkout<=? THEN ? ELSE checkout END checkout,rate,source,status FROM bookings WHERE status IN('in','out') AND checkin<=? AND (checkout>? OR status='in')", t, addDays(t, 1), t, from));
    let nights = 0, value = 0; const src = {};
    const occ = Array.from({ length: n }, (_, i) => { const d = addDays(from, i), a = stays.filter(b => b.checkin <= d && b.checkout > d); a.forEach(b => { nights++; value += b.rate; src[b.source] = (src[b.source] || 0) + 1; }); return { day: d, rooms: a.length, pct: total ? Math.round(a.length / total * 100) : 0 }; });
    const out = { from, to: t, total, occ, nights, avgPct: total ? Math.round(nights / (total * n) * 100) : 0, sources: Object.entries(src).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value),
      today: { occupied: occ.at(-1).rooms, arrivals: (await count("SELECT COUNT(*) n FROM bookings WHERE status='booked' AND checkin<=?", t)), late: (await count("SELECT COUNT(*) n FROM bookings WHERE status='booked' AND checkin<?", t)), departures: (await count("SELECT COUNT(*) n FROM bookings WHERE status='in' AND checkout<=?", t)), dirty: (await count("SELECT COUNT(*) n FROM rooms WHERE hk='dirty'")), waiting: (await count('SELECT COUNT(*) n FROM waitlist WHERE done=0')), tableBookings: (await count("SELECT COUNT(*) n FROM reservations WHERE status='booked' AND day=?", t)), openTables: (await count("SELECT COUNT(*) n FROM orders WHERE status='open'")) } };
    if (!u.can('finance.view')) return out;
    const r = (await report(from, t)), p = (await report(addDays(from, -n), addDays(from, -1))), hotel = x => x.bySeg.hotel || 0, by = Object.fromEntries(r.days.map(d => [d.day, d]));
    return { ...out, money: { revenue: hotel(r), previous: hotel(p), adr: nights ? Math.round(value / nights) : 0, revpar: total ? Math.round(value / (total * n)) : 0, days: occ.map(o => ({ room: 0, service: 0, ...by[o.day], day: o.day })) } };
  }],
  ['GET', '/api/analytics/golf', 'analytics.golf', async ({ u, q }) => {
    const { n, from, t } = span(q), out = { from, to: t, ...(await golf.analytics(from, n, t)), today: (await golf.todayStats()) }; if (!u.can('finance.view')) return out; const m = (await segMoney('golf', from, n, t)); return { ...out, money: { ...m, perRound: out.rounds ? Math.round(m.revenue / out.rounds) : 0 } };
  }],
  ['GET', '/api/analytics/restaurant', 'analytics.food', async ({ u, q }) => {
    const { n, from, t } = span(q), os = (await all("SELECT o.id,o.booking_id,o.golf_id,o.closed_at,t.area,COALESCE((SELECT SUM(price*qty) FROM order_items i WHERE i.order_id=o.id),0) total FROM orders o JOIN tables t ON t.id=o.table_id WHERE o.status IN('paid','room') AND o.closed_at::date BETWEEN ? AND ?", from, t)), rs = (await all('SELECT * FROM reservations WHERE day BETWEEN ? AND ?', from, t)), ended = rs.filter(r => r.status !== 'booked');
    const acc = u.can('finance.view'), group = (a, k, v = () => 1) => Object.entries(a.reduce((s, x) => { const y = k(x); s[y] = (s[y] || 0) + v(x); return s; }, {})).map(([name, value]) => ({ name, value })), desc = (a, b) => b.value - a.value;
    const out = { from, to: t, bills: os.length, reservations: rs.length, guests: rs.filter(r => r.status !== 'cancelled').reduce((s, r) => s + r.guests, 0), noshow: ended.length ? Math.round(ended.filter(r => r.noshow).length / ended.length * 1000) / 10 : 0, billDays: Array.from({ length: n }, (_, i) => { const d = addDays(from, i), a = os.filter(o => o.closed_at.startsWith(d)); return { day: d, walk: a.filter(o => !o.booking_id && !o.golf_id).length, room: a.filter(o => o.booking_id).length, golf: a.filter(o => o.golf_id).length }; }),
      hours: group(os, o => o.closed_at.slice(11, 13) + ':00').sort((a, b) => a.name < b.name ? -1 : 1), items: (await all("SELECT i.name,SUM(i.qty) value FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.status IN('paid','room') AND o.closed_at::date BETWEEN ? AND ? GROUP BY i.name ORDER BY value DESC LIMIT 6", from, t)) };
    if (!acc) return out; const m = (await segMoney('food', from, n, t)); return { ...out, money: { ...m, avg: os.length ? Math.round(os.reduce((s, o) => s + o.total, 0) / os.length) : 0, areas: group(os, o => o.area, o => o.total).sort(desc), menu: (await all("SELECT i.name,SUM(i.qty*i.price) value FROM order_items i JOIN orders o ON o.id=i.order_id WHERE o.status IN('paid','room') AND o.closed_at::date BETWEEN ? AND ? GROUP BY i.name ORDER BY value DESC LIMIT 6", from, t)) } };
  }],
  ['GET', '/api/analytics/golf/detail', 'analytics.golf', async ({ u, q }) => { const { from, t } = span(q); return (await golf.detail(q, from, t, u.can('finance.view'))); }],
  ['GET', '/api/analytics/hotel/detail', 'analytics.hotel', async ({ u, q }) => { const { from, t } = span(q), r = await paged(q, 10, "SELECT b.id,b.guest,r.number room,b.checkin,b.checkout,b.source,b.status,GREATEST(1,b.checkout-b.checkin) nights,b.rate,COALESCE((SELECT SUM(amount) FROM charges c WHERE c.booking_id=b.id),0) extra FROM bookings b JOIN rooms r ON r.id=b.room_id WHERE b.status IN('in','out') AND b.checkin BETWEEN ? AND ? ORDER BY b.checkin DESC,b.id DESC", from, t); return { ...r, rows: r.rows.map(({ rate, extra, ...b }) => ({ ...b, code: code('DP', b.id), total: u.can('finance.view') ? b.nights * rate + extra : undefined })) }; }],
  ['GET', '/api/analytics/food/detail', 'analytics.food', async ({ u, q }) => { const { from, t } = span(q), r = await paged(q, 10, `SELECT o.id,o.closed_at,o.booking_id,o.golf_id,${TABLES} place,COALESCE((SELECT SUM(qty) FROM order_items i WHERE i.order_id=o.id),0) items,COALESCE((SELECT SUM(price*qty) FROM order_items i WHERE i.order_id=o.id),0) total FROM orders o WHERE o.status IN('paid','room') AND o.closed_at::date BETWEEN ? AND ? ORDER BY o.closed_at DESC,o.id DESC`, from, t); return { ...r, rows: r.rows.map(o => ({ ...o, code: code('NH', o.id), total: u.can('finance.view') ? o.total : undefined })) }; }],
  ['GET', '/api/overview', ['analytics.golf', 'analytics.hotel', 'analytics.food'], async ({ u, q }) => {
    const { n, from, t } = span(q), c = async (sql, ...p) => (await get(sql, ...p)).n, out = { from, to: t, golf: u.can('analytics.golf') ? await golf.todayStats() : undefined, hotel: !u.can('analytics.hotel') ? undefined : { total: (await c('SELECT COUNT(*) n FROM rooms')), occupied: (await c("SELECT COUNT(*) n FROM bookings WHERE status='in'")), arrivals: (await c("SELECT COUNT(*) n FROM bookings WHERE status='booked' AND checkin<=?", t)), departures: (await c("SELECT COUNT(*) n FROM bookings WHERE status='in' AND checkout<=?", t)), dirty: (await c("SELECT COUNT(*) n FROM rooms WHERE hk='dirty'")) }, food: !u.can('analytics.food') ? undefined : { booked: (await c("SELECT COUNT(*) n FROM reservations WHERE status='booked' AND day=?", t)), open: (await c("SELECT COUNT(*) n FROM orders WHERE status='open'")) } };
    if (!u.can('finance.view')) return out; const r = (await report(from, t)), p = (await report(addDays(from, -n), addDays(from, -1))), by = Object.fromEntries(r.days.map(d => [d.day, d])); return { ...out, money: { revenue: r.revenue, previous: p.revenue, todayReceived: by[t]?.received || 0, seg: { golf: 0, hotel: 0, food: 0, ...r.bySeg }, prevSeg: { golf: 0, hotel: 0, food: 0, ...p.bySeg }, days: fill(from, n, by) } };
  }],
  ...golf.routes, ...kitchen.routes, ...invoices.routes, ...accounts.routes,
  ['GET', '/api/report', 'finance.view', async ({ q }) => { const r = await report(q.get('from'), q.get('to')); if (!q.get('page')) return r; const size = 20, total = r.receipts.length, pages = Math.max(1, Math.ceil(total / size)), page = Math.min(pages, Math.max(1, +q.get('page') || 1)), { rev, offsets, ...x } = r; return { ...x, receipts: { rows: r.receipts.reverse().slice((page - 1) * size, page * size), total, page, pages } }; }],
  ['GET', '/api/export', 'finance.export', async ({ q, u }) => {
    const r = (await report(q.get('from'), q.get('to'))), head = ['Ngày chứng từ', 'Số chứng từ', 'Mã đối tượng', 'Tên đối tượng', 'Diễn giải', 'TK Nợ', 'TK Có', 'Số tiền'], vn = d => d.split('-').reverse().join('/'), A = await accSet(), ACC = { cash: A.a_cash, bank: A.a_bank, card: A.a_card, receivable: A.a_receivable, room: A.a_room, fnb: A.a_fnb, service: A.a_service, green: A.a_golf, golfsvc: A.a_golfsvc, goods: A.a_goods, discount: A.a_discount, fnbfee: A.a_fee };
    await log(u, 'export', { from: r.from, to: r.to });
    return { file: `doi-chieu-${r.from}-${r.to}.xlsx`, data: xlsx([
      { name: 'Doanh thu', rows: [[...head, 'Bộ phận'], ...r.rev.map(x => [vn(x.day), x.doc, x.partyCode, x.party, x.text, ...(x.amount < 0 ? [ACC[x.kind], ACC.receivable, -x.amount] : [ACC.receivable, ACC[x.kind], x.amount]), { golf: 'Golf', hotel: 'Khách sạn', food: 'Nhà hàng' }[x.seg]])] },
      { name: 'Thu chi tiền', rows: [[...head, 'Hình thức'], ...r.receipts.map(x => [vn(x.day), x.doc, x.partyCode, x.party, x.text, x.amount < 0 ? ACC.receivable : ACC[x.method], x.amount < 0 ? ACC[x.method] : ACC.receivable, Math.abs(x.amount), METHOD_NAME[x.method]])] },
      { name: 'Cấn trừ cọc', rows: [['Ngày chứng từ', 'Số chứng từ', 'Mã đối tượng Nợ', 'Tên đối tượng Nợ', 'Mã đối tượng Có', 'Tên đối tượng Có', 'Diễn giải', 'TK Nợ', 'TK Có', 'Số tiền'], ...r.offsets.map(x => [vn(x.day), x.doc, x.from.partyCode, x.from.party, x.to.partyCode, x.to.party, x.text, ACC.receivable, ACC.receivable, x.amount])] }]) };
  }],
  ['GET', '/api/settings', ['settings.hotel', 'settings.food'], async () => ({ menu: (await all('SELECT * FROM menu ORDER BY category,name')), types: (await all('SELECT t.*,(SELECT COUNT(*) FROM rooms r WHERE r.type_id=t.id) rooms FROM room_types t ORDER BY t.id')), rooms: await all('SELECT id,number,type_id FROM rooms ORDER BY number'), tables: (await all('SELECT * FROM tables ORDER BY id')), config: cfg() })],
  ['POST', '/api/menu', 'settings.food', async ({ u, b }) => { const v = [str(b.name, 'tên món'), str(b.category, 'nhóm món', 50), money(b.price, 'Giá', 1), b.station ?? 'kitchen']; v.push(b.tax_group ?? 'fnb'); need(Object.hasOwn(STATIONS, String(v[3])), 'Chọn nơi làm món'); need(Object.hasOwn(TAX, String(v[4])), 'Chọn nhóm thuế'); if (b.id) await run('UPDATE menu SET name=?,category=?,price=?,station=?,tax_group=?,active=? WHERE id=?', ...v, b.active ? 1 : 0, +b.id); else await run('INSERT INTO menu(name,category,price,station,tax_group) VALUES(?,?,?,?,?)', ...v); await log(u, 'menu', b); }],
  ['POST', '/api/tables', 'settings.food', async ({ u, b }) => { const v = [str(b.name, 'tên bàn', 50), str(b.area, 'khu vực', 50), +b.seats]; need(Number.isInteger(v[2]) && v[2] > 0 && v[2] <= 200, 'Số chỗ không hợp lệ'); if (b.id) await run('UPDATE tables SET name=?,area=?,seats=? WHERE id=?', ...v, +b.id); else await run('INSERT INTO tables(name,area,seats) VALUES(?,?,?)', ...v); await log(u, 'table', b); }],
  ['POST', '/api/config', 'settings.food', async ({ u, b }) => { const o = +b.open, c = +b.close, h = +b.hold; need([o, c, h].every(n => Number.isInteger(n) && n % 15 === 0) && o >= 0 && c <= 1440 && c - o >= 60, 'Giờ phục vụ không hợp lệ'); need(h >= 30 && h <= 480 && h <= c - o, 'Thời gian giữ bàn không hợp lệ'); for (const [k, v] of [['open', o], ['close', c], ['hold', h]]) await run('UPDATE config SET value=? WHERE key=?', v, k); await log(u, 'config', { o, c, h }); }],
  ['POST', '/api/types', 'settings.hotel', async ({ u, b }) => { const id = +b.id || 0, v = [str(b.name, 'tên loại phòng', 100), money(b.price, 'Giá mỗi đêm', 1), +b.capacity]; need(Number.isInteger(v[2]) && v[2] > 0 && v[2] <= 50, 'Số khách không hợp lệ'); need(!await get('SELECT 1 FROM room_types WHERE lower(name)=lower(?) AND id<>?', v[0], id), 'Loại phòng này đã có', 409); if (id) need((await run('UPDATE room_types SET name=?,price=?,capacity=? WHERE id=?', ...v, id)).changes, 'Không tìm thấy loại phòng', 404); else await run('INSERT INTO room_types(name,price,capacity) VALUES(?,?,?)', ...v); await log(u, 'type-price', { id, name: v[0], price: v[1] }); }],
  ['POST', '/api/rooms', 'settings.hotel', async ({ u, b }) => { const id = +b.id || 0, n = str(b.number, 'số phòng', 10), t = +b.type_id || 0; need(!await get('SELECT 1 FROM rooms WHERE lower(number)=lower(?) AND id<>?', n, id), 'Số phòng đã có', 409); need(await get('SELECT 1 FROM room_types WHERE id=?', t), 'Chọn loại phòng'); if (id) need((await run('UPDATE rooms SET number=?,type_id=? WHERE id=?', n, t, id)).changes, 'Không tìm thấy phòng', 404); else await run('INSERT INTO rooms(number,type_id) VALUES(?,?)', n, t); await log(u, 'room-add', { name: n }); }],
  // Xóa mục khai nhầm hoặc mục mẫu; mục đã phát sinh dữ liệu thì cơ sở dữ liệu không cho xóa
  ['POST', '/api/settings/remove', ['settings.golf', 'settings.hotel', 'settings.food'], async ({ u, b }) => { const K = { rooms: ['settings.hotel', 'number'], room_types: ['settings.hotel', 'name'], tables: ['settings.food', 'name'], golf_types: ['settings.golf', 'name'] }; need(Object.hasOwn(K, String(b.kind)), 'Danh mục không hợp lệ'); const [p, f] = K[b.kind]; need(u.can(p), 'Bạn không có quyền xóa mục này', 403); const x = await get(`SELECT ${f} AS name FROM ${b.kind} WHERE id=?`, +b.id || 0); need(x, 'Không tìm thấy', 404); try { await run(`DELETE FROM ${b.kind} WHERE id=?`, +b.id); } catch (e) { need(e.code !== '23503', `${x.name} đã có dữ liệu liên quan nên không xóa được`, 409); throw e; } await log(u, 'setting-remove', { name: x.name }); }],
  ['GET', '/api/users', 'users.manage', async () => ({ catalog: CATALOG, roles: await all("SELECT r.*,(SELECT COUNT(*) FROM users u WHERE u.role_id=r.id) users,COALESCE((SELECT json_agg(perm) FROM role_permissions p WHERE p.role_id=r.id),'[]') perms FROM roles r ORDER BY r.id"), users: await all("SELECT u.id,COALESCE((SELECT v FROM user_avatars a WHERE a.user_id=u.id),0) avatar,u.username,u.name,u.role_id,u.active,u.last_login,r.name role,COALESCE((SELECT json_object_agg(perm,allow) FROM user_permissions p WHERE p.user_id=u.id),'{}') overrides FROM users u JOIN roles r ON r.id=u.role_id ORDER BY u.active DESC,u.id") })],
  ['POST', '/api/users', 'users.manage', async ({ u, b }) => {
    const n = str(b.username, 'tên đăng nhập', 50).toLowerCase(); need(/^[a-z0-9._-]+$/.test(n), 'Tên đăng nhập chỉ gồm chữ không dấu, số và . _ -'); need(!await get('SELECT 1 FROM users WHERE username=?', n), 'Tên đăng nhập đã có', 409); need(await get('SELECT 1 FROM roles WHERE id=?', +b.role_id || 0), 'Chọn vai trò'); need(String(b.password ?? '').length >= 10, 'Mật khẩu cần từ 10 ký tự');
    const h = hashPw(String(b.password)), id = (await run('INSERT INTO users(username,name,role_id,salt,hash) VALUES(?,?,?,?,?)', n, str(b.name, 'họ tên'), +b.role_id, h.salt, h.hash)).lastInsertRowid; await setPerms(id, +b.role_id, b.perms); within(u, await permsOf(id)); await log(u, 'user-add', { id, username: n, role: +b.role_id }); return { id };
  }],
  ['POST', '/api/users/:id', 'users.manage', async ({ u, id, b }) => {
    const x = await get('SELECT * FROM users WHERE id=?', id); need(x, 'Không tìm thấy người dùng', 404); need(await get('SELECT 1 FROM roles WHERE id=?', +b.role_id || 0), 'Chọn vai trò'); need(id !== u.id || b.active, 'Không thể khóa chính mình'); within(u, await permsOf(id));
    await run('UPDATE users SET name=?,role_id=?,active=? WHERE id=?', str(b.name, 'họ tên'), +b.role_id, b.active ? 1 : 0, id); await setPerms(id, +b.role_id, b.perms); within(u, await permsOf(id));
    if (b.password) { need(String(b.password).length >= 10, 'Mật khẩu cần từ 10 ký tự'); const h = hashPw(String(b.password)); await run('UPDATE users SET salt=?,hash=? WHERE id=?', h.salt, h.hash, id); } if (b.password || !b.active) await run('DELETE FROM sessions WHERE user_id=? AND token<>?', id, u.token);
    need((await permsOf(u.id)).has('users.manage'), 'Bạn không thể tự bỏ quyền quản lý người dùng của mình', 409); await log(u, 'user-edit', { id, role: +b.role_id, active: !!b.active, password: !!b.password });
  }],
  ['POST', '/api/roles', 'users.manage', async ({ u, b }) => {
    const name = str(b.name, 'tên vai trò', 50), list = cleanPerms(b.perms); let id = +b.id || 0; need(!await get('SELECT 1 FROM roles WHERE name=? AND id<>?', name, id), 'Tên vai trò đã có', 409);
    if (id) { const r = await get('SELECT * FROM roles WHERE id=?', id); need(r, 'Không tìm thấy vai trò', 404); need(!r.system, 'Vai trò Quản trị luôn có đủ quyền, không sửa được', 409); within(u, (await all('SELECT perm FROM role_permissions WHERE role_id=?', id)).map(p => p.perm)); await run('UPDATE roles SET name=? WHERE id=?', name, id); await run('DELETE FROM role_permissions WHERE role_id=?', id); } else id = (await run('INSERT INTO roles(name) VALUES(?)', name)).lastInsertRowid;
    within(u, list); for (const p of list) await run('INSERT INTO role_permissions VALUES(?,?)', id, p); need((await permsOf(u.id)).has('users.manage'), 'Bạn không thể tự bỏ quyền quản lý người dùng của mình', 409); await log(u, 'role-edit', { id, name, perms: list }); return { id };
  }],
  ['POST', '/api/roles/:id/remove', 'users.manage', async ({ u, id }) => { const r = await get('SELECT * FROM roles WHERE id=?', id); need(r && !r.system, 'Không xóa được vai trò này', 409); need(!await get('SELECT 1 FROM users WHERE role_id=?', id), 'Vẫn còn người dùng thuộc vai trò này', 409); await run('DELETE FROM roles WHERE id=?', id); await log(u, 'role-remove', { id, name: r.name }); }],
  ['GET', '/api/audit', 'users.manage', async ({ q }) => (await paged(q, 20, "SELECT a.*,COALESCE(u.name,'') user_name FROM audit a LEFT JOIN users u ON u.id=a.user_id WHERE (?::text='' OR a.user_id::text=?) ORDER BY a.id DESC", q.get('user') || '', q.get('user') || ''))]
].map(([m, p, perm, fn, raw]) => ({ m, raw, w: m === 'POST' || p.endsWith('/export'), re: new RegExp('^' + p.replace(':id', '(\\d{1,9})') + '$'), perm: [perm].flat(), fn }));

const sha = s => createHash('sha256').update(s).digest('hex'), fails = new Map();
const cookie = (v, age) => `sid=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${PROD ? '; Secure' : ''}`;
async function body(req) {
  need((req.headers['content-type'] || '').startsWith('application/json'), 'Yêu cầu không hợp lệ', 415);
  const parts = []; let n = 0; for await (const c of req) { n += c.length; need(n < 1e5, 'Dữ liệu quá lớn', 413); parts.push(c); }
  try { const v = JSON.parse(Buffer.concat(parts).toString() || '{}'); need(v && typeof v === 'object', 'Dữ liệu không hợp lệ'); return v; } catch { throw new Err('Dữ liệu không hợp lệ'); }
}
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' }, FILES = { '/': 'index.html', '/app.css': 'app.css', '/app.js': 'app.js', '/golf.svg': 'golf.svg', '/ext.js': 'ext.js' };
await init();
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), path = url.pathname;
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com");
  const send = (c, v, h = {}) => { res.writeHead(c, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...h }); res.end(JSON.stringify(v ?? { ok: true })); };
  try {
    if (!path.startsWith('/api/')) { need(req.method === 'GET' && Object.hasOwn(FILES, path), 'Không tìm thấy', 404); const f = join(import.meta.dirname, 'public', FILES[path]); res.writeHead(200, { 'Content-Type': TYPES[extname(f)] + '; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(await readFile(f)); }
    const b = req.method === 'POST' ? await body(req) : {}, sid = /(?:^|; )sid=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
    if (req.method === 'POST' && path === '/api/login') {
      const name = String(b.username ?? '').trim().toLowerCase().slice(0, 50), f = fails.get(name); need(!f || f.n < 5 || f.until < Date.now(), 'Sai quá nhiều lần, thử lại sau 5 phút', 429);
      const u = await get('SELECT * FROM users WHERE username=? AND active=1', name);
      if (!u || !checkPw(String(b.password ?? ''), u)) { if (fails.size > 1000) fails.clear(); fails.set(name, { n: (f && f.until > Date.now() ? f.n : 0) + 1, until: Date.now() + 3e5 }); throw new Err('Sai tên đăng nhập hoặc mật khẩu', 401); }
      fails.delete(name); const token = randomBytes(32).toString('hex'); await tx(async () => { await run('DELETE FROM sessions WHERE expires<?', Date.now()); await run('INSERT INTO sessions VALUES(?,?,?)', sha(token), u.id, Date.now() + 12 * 3600e3); await run('UPDATE users SET last_login=? WHERE id=?', now(), u.id); await log(u, 'login', {}); });
      return send(200, { ok: true }, { 'Set-Cookie': cookie(token, 43200) });
    }
    if (req.method === 'POST' && path === '/api/logout') { if (sid) await run('DELETE FROM sessions WHERE token=?', sha(sid)); return send(200, null, { 'Set-Cookie': cookie('', 0) }); }
    for (const r of [...routes, null]) {
      const m = r && r.m === req.method && r.re.exec(path); if (r && !m) continue;
      // Kiểm tra phiên và quyền trong cùng giao dịch với thao tác, nên quyền vừa đổi có hiệu lực ngay.
      const out = await tx(async () => {
        const u = sid && await get('SELECT u.*, r.name role_name, r.system, s.token FROM sessions s JOIN users u ON u.id=s.user_id JOIN roles r ON r.id=u.role_id WHERE s.token=? AND s.expires>? AND u.active=1', sha(sid), Date.now()); need(u, 'Hãy đăng nhập', 401); need(r, 'Không tìm thấy', 404);
        u.perms = await permsOf(u.id); u.can = p => u.perms.has(p); need(r.perm.some(p => p === 'auth' || u.can(p)), 'Bạn không có quyền thực hiện việc này', 403); const a = { u, b, q: url.searchParams, id: +m[1] }; return r.raw ? { raw: a } : await r.fn(a);
      }, r?.w ?? false);
      // Việc gọi ra ngoài chạy ngoài giao dịch để không giữ khóa của người khác trong lúc chờ.
      if (r?.raw) return send(200, await r.fn(out.raw));
      if (out?.data instanceof Buffer && out.type) { res.writeHead(200, { 'Content-Type': out.type, 'Cache-Control': 'private, max-age=86400' }); return res.end(out.data); }
      if (out?.data instanceof Buffer) { res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${out.file}"`, 'Cache-Control': 'no-store' }); return res.end(out.data); }
      return send(200, out);
    }
    throw new Err('Không tìm thấy', 404);
  } catch (e) { if (!(e instanceof Err)) console.error(e); if (!res.headersSent) send(e instanceof Err ? e.code : 500, { error: e instanceof Err ? e.message : 'Lỗi hệ thống' }); else res.end(); }
}).listen(PORT, HOST, () => console.log(`Resort Portal: http://${HOST}:${PORT}`));

// Dữ liệu ban đầu. Ở production chỉ tạo danh mục và tài khoản admin; bản dùng thử có thêm số liệu giả lập.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { all, run, insertMany, hashPw, now, today, addDays } from './db.js';
import { ROLES } from './permissions.js';
export default async function seed() {
  const s = JSON.parse(readFileSync(join(import.meta.dirname, 'seed.json'), 'utf8')), g = s.golf, prod = process.env.NODE_ENV === 'production', demo = !prod && !process.env.NO_DEMO;
  if (prod && (process.env.ADMIN_PASSWORD || '').length < 10) throw new Error('Lần chạy đầu ở production cần ADMIN_PASSWORD (từ 10 ký tự).');
  const ids = a => a.map((r, i) => [i + 1, ...r]), no = i => String(i + 1).padStart(2, '0'), keys = Object.keys(ROLES), seq = n => Array.from({ length: n }, (_, i) => i);
  await insertMany('roles', ['id', 'name', 'system'], keys.map((k, i) => [i + 1, ROLES[k][0], k === 'admin' ? 1 : 0])); await insertMany('role_permissions', ['role_id', 'perm'], keys.flatMap((k, i) => ROLES[k][1].map(p => [i + 1, p])));
  const people = prod ? [['admin', 'Quản trị', 'admin']] : s.users; await insertMany('users', ['id', 'username', 'name', 'role_id', 'salt', 'hash'], people.map(([u, n, r], i) => { const h = hashPw(prod ? process.env.ADMIN_PASSWORD : s.demoPassword); return [i + 1, u, n, keys.indexOf(r) + 1, h.salt, h.hash]; }));
  await insertMany('config', ['key', 'value'], Object.entries({ open: 600, close: 1320, hold: 120, g_open: 330, g_am_end: 690, g_pm_start: 810, g_pm_end: 990, g_step: 8, g_turn: 144, g_pace: 270, g_caddie: 350000, g_buggy: 400000, demo: demo ? 1 : 0 }));
  await insertMany('room_types', ['id', 'name', 'price', 'capacity'], ids(s.roomTypes)); await insertMany('rooms', ['id', 'number', 'type_id'], ids(s.rooms)); await insertMany('tables', ['id', 'name', 'area', 'seats'], ids(s.tables)); await insertMany('menu', ['id', 'name', 'category', 'price'], ids(s.menu));
  await insertMany('golf_types', ['id', 'name', 'wd18', 'we18', 'wd9', 'we9'], ids(g.types)); await insertMany('golf_services', ['id', 'name', 'price'], ids(g.services)); await insertMany('caddies', ['id', 'code', 'name'], seq(g.caddies).map(i => [i + 1, 'C' + no(i), 'Caddie ' + no(i)])); await insertMany('buggies', ['id', 'code'], seq(g.buggies).map(i => [i + 1, 'X' + no(i)]));
  if (!demo) return;
  const T = today(), N = now(), tm = +N.slice(11, 13) * 60 + +N.slice(14, 16), hh = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:00`; let k = 11; const pick = m => ((k = (k * 1103515245 + 12345) % 2147483648) >> 8 & 0xffff) % m, how = ['cash', 'bank', 'card'];
  const D = { bookings: [], charges: [], orders: [], items: [], gb: [], gp: [], gc: [], pay: [], res: [], rt: [] }, add = (a, ...r) => { a.push([a.length + 1, ...r]); return a.length; }, pay = o => D.pay.push([D.pay.length + 1, o.b, o.o, o.r, o.g, o.dep ? 1 : 0, o.m || how[pick(3)], o.a, o.at, 1]);
  const src = ['Trực tiếp', 'Booking.com', 'Agoda', 'Điện thoại', 'Booking.com', 'Công ty'], bk = (guest, room, a, b, rate, status, source, out) => add(D.bookings, guest, '0900000000', room, addDays(T, a), addDays(T, b), rate, source, status, status === 'booked' ? null : addDays(T, a) + ' 14:00:00', out, addDays(T, Math.min(a, 0)) + ' 09:00:00');
  for (let r = 1; r <= s.rooms.length; r++) for (let d = -182 + pick(3); ;) {
    const len = 1 + pick(3), rate = s.roomTypes[s.rooms[r - 1][1] - 1][1]; if (d + len > -2) break; const at = addDays(T, d + len) + ' 11:30:00', id = bk('Khách mẫu ' + (100 + pick(900)), r, d, d + len, rate, 'out', src[pick(6)], at), extra = pick(4) ? 0 : 50000 * (1 + pick(4));
    if (extra) add(D.charges, id, 'Giặt là', extra, at); pay({ b: id, a: rate * len + extra, at }); d += len + pick(3);
  }
  bk('Khách mẫu A', 2, -1, 1, 600000, 'in', 'Trực tiếp'); bk('Khách mẫu B', 4, -2, 0, 900000, 'in', 'Booking.com'); bk('Khách mẫu C', 10, 0, 3, 1400000, 'in', 'Agoda'); bk('Khách mẫu D', 8, 0, 2, 900000, 'booked', 'Điện thoại'); bk('Khách mẫu E', 11, 2, 4, 900000, 'booked', 'Booking.com');
  // Golf: 180 ngày đã chơi, hôm nay theo giờ hiện tại, và vài ngày tới.
  const gs = ['Trực tiếp', 'Đại lý', 'Điện thoại', 'Hội viên', 'Đại lý', 'Công ty'];
  for (let d = -182; d <= 3; d++) {
    const day = addDays(T, d), we = [0, 6].includes(new Date(day).getUTCDay()), fl = [], busyC = new Set(), busyX = {}; for (const [f, n] of [[330, 18], [810, 17]]) for (let i = 0; i < n; i++) fl.push([1, f + i * 8], [10, f + i * 8]);
    let bag = 100, cad = pick(g.caddies); for (const [tee, start] of fl) {
      if (pick(100) >= (we ? 52 : 28) * (d > 0 ? .5 : 1)) continue; const n = 2 + pick(3), type = [1, 1, 2, 2, 3, 4, 4][pick(7)], off = start + 5, end = off + 255, past = d < 0 || d === 0 && end + 25 < tm, cx = d < 0 && pick(16) === 0, st = past ? 'done' : d === 0 && off <= tm ? 'course' : d === 0 && start - 40 <= tm ? 'in' : 'booked', on = st !== 'booked' && !cx, name = `${['Đoàn', 'Nhóm', 'Khách'][pick(3)]} mẫu ${100 + pick(900)}`, at = `${day} ${hh(Math.min(end + 20, 1439))}`;
      const id = add(D.gb, name, '0900000000', gs[pick(6)], day, cx ? 'cancelled' : past ? 'closed' : 'open', cx ? 1 : 0, cx ? 'Khách không đến' : '', 'Dữ liệu mẫu', addDays(day, -2) + ' 09:00:00', past ? 'Dữ liệu mẫu' : null, past ? at : null); let sum = 0; const price = g.types[type - 1][we ? 2 : 1];
      for (let i = 0; i < n; i++) {
        const c = 1 + cad++ % g.caddies, x = 1 + Math.floor(cad / 2) % g.buggies, C = on && (past || !busyC.has(c)), X = on && pick(5) > 0 && (past || (busyX[x] || 0) < 2); if (C && !past) busyC.add(c); if (X && !past) busyX[x] = (busyX[x] || 0) + 1;
        const pid = add(D.gp, id, i ? `${name} (khách ${i + 1})` : name, type, day, tee, start, i + 1, 18, price, cx ? 'cancelled' : st, cx ? 1 : 0, on ? String(++bag) : '', C ? c : null, X ? x : null, on ? `${day} ${hh(start - 30)}` : null, on && st !== 'in' ? off : null, past && !cx ? `${day} ${hh(Math.min(end, 1439))}` : null), ch = (kind, t, a) => { sum += a; add(D.gc, pid, kind, t, a, `${day} ${hh(start - 30)}`); };
        sum += price; if (C) ch('caddie', 'Phí caddie', 350000); if (X) ch('buggy', 'Phí xe điện', 400000); if (on && pick(9) === 0) ch('extra', 'Thuê bộ gậy', 700000);
      }
      if (past && !cx) pay({ g: id, a: sum, at }); else if (d > 0 && pick(3) === 0) pay({ g: id, a: 1000000, dep: 1, m: 'bank', at: addDays(T, -1) + ' 10:00:00' });
    }
  }
  for (let d = -182; d < 0; d++) for (let i = 0, c = 4 + pick(7); i < c; i++) {
    const at = addDays(T, d) + ` ${11 + i}:20:00`, id = add(D.orders, 1 + pick(8), 'paid', at, at); let sum = 0; for (const m of new Set([1 + pick(13), 1 + pick(13), 1 + pick(13), 1 + pick(13)])) { const [name, , price] = s.menu[m - 1], qty = 1 + pick(4); sum += price * qty; D.items.push([id, m, name, price, qty]); } pay({ o: id, a: sum, at });
  }
  const rs = (guest, n, d, start, tables, dep, note = '') => { const id = add(D.res, guest, '0900000000', n, addDays(T, d), start * 60, 120, note, 'Dữ liệu mẫu', N); tables.forEach(t => D.rt.push([id, t])); if (dep) pay({ r: id, a: dep, dep: 1, m: 'bank', at: N }); };
  rs('Tiệc mẫu F', 10, 0, 18, [1, 2], 500000, 'Sinh nhật, cần ghế trẻ em'); rs('Khách mẫu G', 4, 0, 19, [5], 0); rs('Khách mẫu H', 11, 0, 19, [8], 1000000); rs('Khách mẫu K', 2, 1, 12, [3], 0);
  await insertMany('bookings', ['id', 'guest', 'phone', 'room_id', 'checkin', 'checkout', 'rate', 'source', 'status', 'actual_in', 'actual_out', 'created_at'], D.bookings); await insertMany('charges', ['id', 'booking_id', 'description', 'amount', 'created_at'], D.charges); await insertMany('orders', ['id', 'table_id', 'status', 'created_at', 'closed_at'], D.orders); await insertMany('order_items', ['order_id', 'menu_id', 'name', 'price', 'qty'], D.items);
  await insertMany('golf_bookings', ['id', 'name', 'phone', 'source', 'day', 'status', 'noshow', 'cancel_reason', 'created_by', 'created_at', 'closed_by', 'closed_at'], D.gb); await insertMany('golf_players', ['id', 'gbooking_id', 'name', 'type_id', 'day', 'tee', 'start', 'slot', 'holes', 'price', 'status', 'noshow', 'bag', 'caddie_id', 'buggy_id', 'in_at', 'off_min', 'done_at'], D.gp); await insertMany('golf_charges', ['id', 'player_id', 'kind', 'description', 'amount', 'created_at'], D.gc);
  await insertMany('reservations', ['id', 'guest', 'phone', 'guests', 'day', 'start', 'minutes', 'note', 'created_by', 'created_at'], D.res); await insertMany('reservation_tables', ['reservation_id', 'table_id'], D.rt); await insertMany('payments', ['id', 'booking_id', 'order_id', 'reservation_id', 'golf_id', 'deposit', 'method', 'amount', 'created_at', 'user_id'], D.pay);
  await insertMany('locks', ['id', 'room_id', 'from_date', 'to_date', 'reason', 'by_name', 'created_at'], [[1, 13, T, addDays(T, 3), 'Sửa điều hòa', 'Dữ liệu mẫu', N]]); await insertMany('tee_locks', ['id', 'day', 'tee', 'start', 'reason', 'by_name'], seq(6).map(i => [i + 1, addDays(T, 1), 10, 810 + i * 8, 'Bảo trì cỏ', 'Dữ liệu mẫu']));
}

// Khách hàng, đại lý, hội viên giả lập cho bản dùng thử.
export async function demoCrm() {
  const T = today(), y = +T.slice(0, 4), pad = i => String(i).padStart(3, '0'), nat = ['Việt Nam', 'Việt Nam', 'Hàn Quốc', 'Nhật Bản', 'Việt Nam', 'Trung Quốc'];
  await insertMany('companies', ['id', 'name', 'kind', 'tax_code'], [[1, 'Công ty mẫu A', 'Du lịch', '0000000001'], [2, 'Công ty mẫu B', 'Xây dựng', '0000000002']]);
  await insertMany('customers', ['id', 'name', 'phone', 'gender', 'dob', 'nationality', 'company_id'], Array.from({ length: 30 }, (_, i) => [i + 1, 'Khách hàng mẫu ' + pad(i + 1), '09000001' + String(i).padStart(2, '0'), i % 4 ? 'Nam' : 'Nữ', `19${70 + i % 25}-${addDays(T, i * 9 - 20).slice(5).replace('02-29', '02-28')}`, nat[i % 6], i % 5 ? null : 1 + i % 2]));
  await insertMany('agencies', ['id', 'code', 'name', 'type_id', 'company_id', 'contact', 'phone', 'valid_from', 'valid_to'], [[1, 'DL01', 'Đại lý mẫu Hà Nội', 4, 1, 'Liên hệ mẫu 1', '0900000201', `${y}-01-01`, `${y + 1}-12-31`], [2, 'DL02', 'Đại lý mẫu Seoul', 4, null, 'Liên hệ mẫu 2', '0900000202', `${y}-01-01`, `${y + 1}-12-31`], [3, 'DL03', 'Đại lý mẫu Sài Gòn', 4, null, 'Liên hệ mẫu 3', '0900000203', `${y}-01-01`, `${y + 1}-12-31`]]);
  await insertMany('special_prices', ['id', 'agency_id', 'valid_from', 'valid_to', 'dows', 'time_from', 'time_to', 'green18', 'green9', 'caddie', 'buggy', 'note'], [[1, 1, `${y}-01-01`, `${y + 1}-12-31`, '12345', 330, 990, 1750000, 1000000, null, 350000, 'Giá mẫu ngày thường']]);
  await insertMany('card_types', ['id', 'name', 'type_id', 'plays', 'annual_fee'], [[1, 'Vàng', 2, 0, 30000000], [2, 'Bạc', 2, 48, 18000000]]);
  await insertMany('member_cards', ['id', 'code', 'card_type_id', 'customer_id', 'valid_from', 'valid_to'], Array.from({ length: 16 }, (_, i) => [i + 1, 'HV' + pad(i + 1), 1 + i % 2, i + 1, `${y - 1}-01-01`, `${y + 1}-12-31`]));
  await insertMany('card_fees', ['id', 'card_id', 'kind', 'label', 'year', 'amount', 'due_date', 'created_at'], Array.from({ length: 16 }, (_, i) => [i + 1, i + 1, 'annual', 'Phí thường niên ' + y, y, i % 2 ? 18000000 : 30000000, `${y}-03-31`, `${y}-01-05 09:00:00`]));
  const uid = (await all('SELECT MIN(id) id FROM users'))[0].id; await run("INSERT INTO payments(card_fee_id,method,amount,created_at,user_id) SELECT id,'bank',amount,(year||'-02-10 10:00:00')::timestamp,?::int FROM card_fees WHERE id%5<>0", uid);
  await run("UPDATE golf_bookings SET agency_id=1+id%3 WHERE source='Đại lý' AND created_by='Dữ liệu mẫu'"); await run("UPDATE golf_players SET nationality=(ARRAY['Việt Nam','Việt Nam','Hàn Quốc','Nhật Bản','Việt Nam','Trung Quốc'])[1+gbooking_id%6] WHERE nationality=''");
  await run("UPDATE golf_players p SET card_id=c.id,customer_id=c.customer_id FROM member_cards c WHERE p.type_id=2 AND p.card_id IS NULL AND p.status<>'cancelled' AND c.id=1+p.id%16 AND NOT EXISTS(SELECT 1 FROM golf_players q WHERE q.day=p.day AND q.type_id=2 AND q.id%16=p.id%16 AND q.id<p.id)");
  await run("UPDATE caddies SET grp='Nhóm '||(1+id%3),gender='Nữ',contract='Chính thức',level=(ARRAY['A','B','C'])[1+id%3] WHERE grp=''");
}

// Mặt hàng mẫu cho bản dùng thử: [quầy, loại, mã, tên, nhóm, đơn vị, giá bán, giá vốn, tồn, tối thiểu]
export async function demoPos() {
  const T = now(), a = [['kiosk', 'goods', 'K01', 'Nước suối', 'Đồ uống', 'Chai', 20000, 6000, 240, 48], ['kiosk', 'goods', 'K02', 'Nước điện giải', 'Đồ uống', 'Chai', 35000, 14000, 120, 24], ['kiosk', 'goods', 'K03', 'Bia lon', 'Đồ uống', 'Lon', 40000, 17000, 96, 24], ['kiosk', 'goods', 'K04', 'Bánh mì', 'Đồ ăn', 'Cái', 45000, 20000, 18, 20], ['kiosk', 'goods', 'K05', 'Chuối', 'Đồ ăn', 'Quả', 15000, 5000, 40, 10], ['kiosk', 'goods', 'K06', 'Khăn lạnh', 'Khác', 'Chiếc', 10000, 3000, 200, 50],
    ['proshop', 'goods', 'P01', 'Bóng golf hộp 12', 'Bóng', 'Hộp', 950000, 640000, 30, 6], ['proshop', 'goods', 'P02', 'Găng tay', 'Phụ kiện', 'Chiếc', 420000, 260000, 25, 8], ['proshop', 'goods', 'P03', 'Mũ', 'Trang phục', 'Chiếc', 550000, 320000, 16, 5], ['proshop', 'goods', 'P04', 'Áo polo', 'Trang phục', 'Chiếc', 1450000, 880000, 12, 4], ['proshop', 'goods', 'P05', 'Tee gỗ túi 50', 'Phụ kiện', 'Túi', 120000, 55000, 40, 10], ['proshop', 'goods', 'P06', 'Ô golf', 'Phụ kiện', 'Chiếc', 780000, 460000, 3, 4],
    ['driving', 'service', 'S01', 'Rổ bóng 50 quả', 'Bóng tập', 'Rổ', 120000, 0, 0, 0], ['driving', 'service', 'S02', 'Rổ bóng 100 quả', 'Bóng tập', 'Rổ', 210000, 0, 0, 0], ['driving', 'service', 'S03', 'Giờ học với huấn luyện viên', 'Huấn luyện', 'Giờ', 900000, 0, 0, 0], ['driving', 'rental', 'S04', 'Gậy tập lẻ', 'Thuê', 'Cây', 50000, 1500000, 20, 2],
    ['rental', 'rental', 'R01', 'Bộ gậy nam', 'Bộ gậy', 'Bộ', 700000, 18000000, 10, 2], ['rental', 'rental', 'R02', 'Bộ gậy nữ', 'Bộ gậy', 'Bộ', 700000, 16000000, 6, 1], ['rental', 'rental', 'R03', 'Bộ gậy cao cấp', 'Bộ gậy', 'Bộ', 1200000, 42000000, 4, 1], ['rental', 'rental', 'R04', 'Giày golf', 'Giày', 'Đôi', 150000, 1800000, 24, 4], ['rental', 'rental', 'R05', 'Xe kéo tay', 'Khác', 'Chiếc', 100000, 2500000, 8, 1]];
  await insertMany('pos_items', ['id', 'outlet', 'kind', 'code', 'name', 'category', 'unit', 'price', 'cost', 'stock', 'min_stock'], a.map((r, i) => [i + 1, ...r])); await insertMany('pos_moves', ['item_id', 'kind', 'qty', 'after', 'cost', 'note', 'by_name', 'created_at'], a.map((r, i) => [i + 1, 'in', r[8], r[8], r[7], 'Tồn đầu kỳ', 'Dữ liệu mẫu', T]).filter(r => r[2]));
}

// Giải đấu và bảo trì sân mẫu.
export async function demoTour() {
  const T = today(), N = now(), pad = i => String(i).padStart(2, '0');
  await insertMany('tours', ['id', 'name', 'org', 'day', 'start', 'max_players', 'format', 'ranking', 'type_id', 'fee', 'created_by', 'created_at'], [[1, 'Giải giao hữu mẫu', 'Câu lạc bộ mẫu', addDays(T, 9), 810, 40, 'Stroke play', 'net', 1, 1800000, 'Dữ liệu mẫu', N]]);
  await insertMany('tour_players', ['tour_id', 'name', 'phone', 'handicap', 'division'], Array.from({ length: 18 }, (_, i) => [1, 'Golfer mẫu ' + pad(i + 1), '09000003' + pad(i), 4 + i * 1.5, i < 9 ? 'Bảng A' : 'Bảng B']));
  await insertMany('mt_teams', ['id', 'name'], [[1, 'Chăm sóc cỏ'], [2, 'Tưới tiêu'], [3, 'Cơ giới']]);
  await insertMany('mt_staff', ['id', 'code', 'name', 'team_id', 'gender', 'phone', 'contract', 'start_date', 'level'], Array.from({ length: 10 }, (_, i) => [i + 1, 'BT' + pad(i + 1), 'Nhân sự mẫu ' + pad(i + 1), i < 5 ? 1 : i < 8 ? 2 : 3, i % 3 ? 'Nam' : 'Nữ', '09000004' + pad(i), 'Chính thức', addDays(T, -400 - i * 20), 'ABC'[i % 3]]));
  await insertMany('mt_item_groups', ['id', 'name'], [[1, 'Phân bón'], [2, 'Thuốc bảo vệ thực vật'], [3, 'Nhiên liệu'], [4, 'Cát và đất']]); const it = [['VT01', 'Phân NPK', 1, 'Kg', 850, 200, 18000], ['VT02', 'Phân hữu cơ', 1, 'Kg', 1200, 300, 6000], ['VT03', 'Thuốc trừ nấm', 2, 'Lít', 24.5, 10, 420000], ['VT04', 'Dầu diesel', 3, 'Lít', 180, 200, 21000], ['VT05', 'Cát bunker', 4, 'Khối', 35, 10, 650000]];
  await insertMany('mt_items', ['id', 'code', 'name', 'group_id', 'unit', 'stock', 'min_stock', 'cost'], it.map((r, i) => [i + 1, ...r])); await insertMany('mt_moves', ['item_id', 'kind', 'qty', 'after', 'cost', 'note', 'by_name', 'created_at'], it.map((r, i) => [i + 1, 'in', r[4], r[4], r[6], 'Tồn đầu kỳ', 'Dữ liệu mẫu', N]));
  await insertMany('mt_task_groups', ['id', 'name'], [[1, 'Cắt cỏ'], [2, 'Bón phân, phun thuốc'], [3, 'Tưới nước'], [4, 'Bunker và cảnh quan']]); await insertMany('mt_tasks', ['id', 'name', 'group_id', 'area', 'minutes'], [[1, 'Cắt cỏ green', 1, 'Hố 1 - 18', 150], [2, 'Cắt cỏ fairway', 1, 'Hố 1 - 9', 180], [3, 'Bón phân fairway', 2, 'Hố 10 - 18', 120], [4, 'Kiểm tra hệ thống tưới', 3, 'Toàn sân', 90], [5, 'Cào cát bunker', 4, 'Hố 1 - 18', 120]]);
  const pl = []; for (let d = -2; d <= 4; d++) for (const [t, m, s, len] of [[1, 1, 270, 150], [4, 2, 420, 90], [5, 1, 780, 120], [d % 2 ? 2 : 3, 3, 840, 180]]) { const past = d < 0; pl.push([pl.length + 1, addDays(T, d), t, ['', 'Hố 1 - 18', 'Hố 1 - 9', 'Hố 10 - 18', 'Toàn sân', 'Hố 1 - 18'][t], m, s, len, past ? 'done' : 'todo', past ? 100 : 0, 'Dữ liệu mẫu', N]); }
  await insertMany('mt_plans', ['id', 'day', 'task_id', 'area', 'team_id', 'start', 'minutes', 'status', 'progress', 'created_by', 'created_at'], pl); await insertMany('mt_plan_staff', ['plan_id', 'staff_id'], pl.flatMap(p => ({ 1: [1, 2], 2: [6, 7], 3: [9] }[p[4]]).map(s => [p[0], s])));
}

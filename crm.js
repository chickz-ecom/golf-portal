// Khách hàng, công ty, đại lý, giá riêng, thẻ hội viên, phí thẻ, chuyển nhượng.
import { all, get, run, now, today, addDays } from './db.js';
import { ENT, NATIONS, GENDERS } from './entities.js';
import { xlsx } from './xlsx.js';
export default function crm({ need, str, money, date, log, pay, code, paged }) {
  const ent = k => { need(Object.hasOwn(ENT, String(k)), 'Danh mục không hợp lệ'); return ENT[k]; }, VIEW = ['crm.view', 'golf.view', 'settings.golf', 'maint.view'];
  const see = (u, k) => { const e = ent(k); need(u.can(e.view) || u.can(e.edit), 'Bạn không có quyền xem danh mục này', 403); return e; };
  const like = q => `%${String(q || '').slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`;
  function query(k, q) {
    const e = ENT[k], p = [], sel = ['e.*']; if (e.extra) { sel.push(e.extra); if (e.extra.includes('?')) p.push(today()); }
    for (const [f, , t, o] of e.fields) if (t === 'ref') sel.push(`(SELECT ${ENT[o.ent].label} FROM ${o.ent} e WHERE e.id=x.${f}) ${f}_name`);
    // Tham chiếu dùng bí danh e bên trong nên bảng chính bọc lại thành x.
    const main = sel.filter(s => !s.includes('x.')), refs = sel.filter(s => s.includes('x.')), w = ['true'], s = q.get('q');
    if (s) { const a = e.search.map(c => `e.${c} ILIKE ?`); a.forEach(() => p.push(like(s))); if (e.also === 'customer') { a.push('EXISTS(SELECT 1 FROM customers c WHERE c.id=e.customer_id AND (c.name ILIKE ? OR c.phone ILIKE ?))'); p.push(like(s), like(s)); } if (a.length) w.push('(' + a.join(' OR ') + ')'); }
    if (e.filter && +q.get('f')) { w.push(`e.${e.filter}=?`); p.push(+q.get('f')); } if (q.get('active') === '1') w.push('e.active=1');
    return [`SELECT x.*${refs.map(r => ',' + r).join('')} FROM (SELECT ${main.join(',')},ROW_NUMBER() OVER (ORDER BY ${e.order}) rn FROM ${k} e WHERE ${w.join(' AND ')}) x ORDER BY x.rn`, p];
  }
  const card = async (raw, day, except = 0) => {
    const c = await get("SELECT m.*,t.type_id,t.plays,t.name type_name,c.name owner,c.phone,c.nationality,c.gender FROM member_cards m JOIN card_types t ON t.id=m.card_type_id JOIN customers c ON c.id=m.customer_id WHERE lower(m.code)=lower(?)", String(raw).trim()); need(c, `Không tìm thấy thẻ ${raw}`, 404);
    need(c.active, `Thẻ ${c.code} đang bị khóa`, 409); need(c.valid_from <= day && c.valid_to >= day, `Thẻ ${c.code} không còn hiệu lực vào ngày chơi`, 409);
    const n = (await get("SELECT COUNT(*) n FROM golf_players WHERE card_id=? AND id<>? AND status IN('booked','in','course','done') AND EXTRACT(YEAR FROM day)=EXTRACT(YEAR FROM ?::date)", c.id, except, day)).n + c.plays_adj; need(!c.plays || n < c.plays, `Thẻ ${c.code} đã dùng hết ${c.plays} lượt trong năm`, 409);
    const d = await get("SELECT name FROM golf_players WHERE card_id=? AND id<>? AND day=? AND status IN('booked','in','course')", c.id, except, day); need(!d, `Thẻ ${c.code} đã được dùng cho một lượt chơi trong ngày này`, 409); return { ...c, used: n };
  };
  const cardRow = async id => { const c = await get('SELECT m.*,t.name type_name,t.plays,t.annual_fee,c.name owner FROM member_cards m JOIN card_types t ON t.id=m.card_type_id JOIN customers c ON c.id=m.customer_id WHERE m.id=?', id); need(c, 'Không tìm thấy thẻ', 404); return c; };
  const FEES = "SELECT f.*,m.code card,c.name owner,c.phone,COALESCE((SELECT SUM(amount) FROM payments p WHERE p.card_fee_id=f.id),0) paid FROM card_fees f JOIN member_cards m ON m.id=f.card_id JOIN customers c ON c.id=m.customer_id";
  const feeRow = f => ({ ...f, due: f.amount - f.paid, late: f.amount > f.paid && f.due_date < today() });
  const save = async (u, b) => {
    const k = String(b.ent), e = ent(k); need(u.can(e.edit), 'Bạn không có quyền sửa danh mục này', 403); need(!e.hidden, 'Danh mục không hợp lệ'); const id = +b.id || 0, v = {}; let old; if (id) { old = await get(`SELECT * FROM ${k} WHERE id=?`, id); need(old, 'Không tìm thấy', 404); }
    for (const [f, label, t, o] of e.fields) {
      if (id && o.fixed || o.ro) continue; let x = b[f]; if (t === 'bool') { v[f] = x ? 1 : 0; continue; }
      if (x === '' || x == null) { need(!o.req, `Thiếu ${label.toLowerCase()}`); v[f] = o.zero || ['int', 'num'].includes(t) ? 0 : ['date', 'money', 'ref', 'time'].includes(t) ? null : ''; continue; }
      if (t === 'date') x = date(x, label); else if (t === 'money') x = money(+x, label); else if (t === 'num') { x = Math.round(Number(x) * 100) / 100; need(Number.isFinite(x) && x >= 0 && x <= 1e6, `${label} không hợp lệ`); } else if (t === 'int') { x = +x; need(Number.isInteger(x) && Math.abs(x) <= 1e6 && (o.neg || x >= 0), `${label} không hợp lệ`); }
      else if (t === 'time') { x = +x; need(Number.isInteger(x) && x >= 0 && x <= 1440, `${label} không hợp lệ`); } else if (t === 'ref') { x = +x; need(await get(`SELECT 1 FROM ${o.ent} WHERE id=?`, x || 0), `${label} không hợp lệ`); }
      else if (t === 'dows') { x = [...new Set(String(x))].filter(c => '0123456'.includes(c)).sort().join(''); need(x, `Chọn ${label.toLowerCase()}`); } else if (t === 'pick') need(o.list.includes(x), `${label} không hợp lệ`); else x = str(x, label.toLowerCase(), t === 'area' ? 500 : 200);
      if (o.uniq) need(!await get(`SELECT 1 FROM ${k} WHERE lower(${f})=lower(?) AND id<>?`, x, id), `${label} ${x} đã có`, 409); v[f] = x;
    }
    if (v.valid_from && v.valid_to) need(v.valid_from <= v.valid_to, 'Ngày kết thúc phải sau ngày bắt đầu'); if (v.fix_from && v.fix_to) need(v.fix_from <= v.fix_to, 'Ngày bảo trì không hợp lệ'); if (k === 'special_prices') need(v.time_from <= v.time_to, 'Khung giờ không hợp lệ');
    const ks = Object.keys(v); let out = id; if (id) await run(`UPDATE ${k} SET ${ks.map(c => c + '=?').join(',')} WHERE id=?`, ...Object.values(v), id); else out = (await run(`INSERT INTO ${k}(${ks.join(',')}) VALUES(${ks.map(() => '?').join(',')})`, ...Object.values(v))).lastInsertRowid;
    await log(u, id ? 'crm-edit' : 'crm-add', { kind: e.one, id: out, name: v.name || v.code || '' }); return { id: out };
  };
  const routes = [
    ['GET', '/api/crm/defs', VIEW, ({ u }) => ({ ent: Object.fromEntries(Object.entries(ENT).filter(([, e]) => !e.hidden).map(([k, e]) => [k, { title: e.title, one: e.one, prefix: e.prefix, open: e.open, search: e.search.length > 0, filter: e.filter, filterEnt: e.filterEnt || 'agencies', act: e.act, canEdit: u.can(e.edit), fields: e.fields }])), nations: NATIONS, genders: GENDERS })],
    ['GET', '/api/crm/list', VIEW, async ({ u, q }) => { see(u, q.get('ent')); const [sql, p] = query(q.get('ent'), q); return paged(q, 15, sql, ...p); }],
    ['GET', '/api/crm/export', VIEW, async ({ u, q }) => {
      const k = q.get('ent'), e = see(u, k), [sql, p] = query(k, q), rows = await all(sql, ...p); await log(u, 'crm-export', { kind: e.one, count: rows.length }); const val = (r, [f, , t]) => t === 'ref' ? r[f + '_name'] ?? '' : t === 'bool' ? (r[f] ? 'Có' : 'Không') : t === 'date' ? (r[f] || '').split('-').reverse().join('/') : r[f] ?? '';
      return { file: `${k}-${today()}.xlsx`, data: xlsx([{ name: e.title, rows: [e.fields.map(f => f[1]), ...rows.map(r => e.fields.map(f => val(r, f)))] }]) };
    }],
    ['GET', '/api/crm/options', VIEW, async ({ u, q }) => { const k = q.get('ent'), e = see(u, k), s = q.get('q'); return all(`SELECT e.id,${e.label} AS label FROM ${k} e WHERE ${k === 'golf_types' ? 'true' : 'e.active=1'}${s ? ` AND (${e.label}) ILIKE ?` : ''} ORDER BY 2 LIMIT 300`, ...(s ? [like(s)] : [])); }],
    ['POST', '/api/crm/save', VIEW, ({ u, b }) => save(u, b)],
    ['GET', '/api/crm/card', ['golf.view', 'crm.view'], async ({ q }) => { const c = await card(q.get('code') || '', date(q.get('day') || today(), 'Ngày'), +q.get('except') || 0); return { id: c.id, code: c.code, owner: c.owner, type_id: c.type_id, type_name: c.type_name, nationality: c.nationality, gender: c.gender, used: c.used, plays: c.plays, locker: c.locker }; }],
    ['GET', '/api/crm/cards/:id', 'crm.view', async ({ id }) => { const c = await cardRow(id); return { ...c, used: (await get("SELECT COUNT(*) n FROM golf_players WHERE card_id=? AND status IN('in','course','done') AND EXTRACT(YEAR FROM day)=EXTRACT(YEAR FROM ?::date)", id, today())).n + c.plays_adj, fees: (await all(FEES + ' WHERE f.card_id=? ORDER BY f.id DESC', id)).map(feeRow), transfers: await all('SELECT t.*,a.name from_name,b.name to_name FROM card_transfers t JOIN customers a ON a.id=t.from_id JOIN customers b ON b.id=t.to_id WHERE t.card_id=? ORDER BY t.id DESC', id), plays_list: await all("SELECT p.day,p.start,p.holes,p.name FROM golf_players p WHERE p.card_id=? AND p.status IN('in','course','done') ORDER BY p.day DESC,p.id DESC LIMIT 10", id) }; }],
    ['POST', '/api/crm/cards/:id/transfer', 'crm.edit', async ({ u, id, b }) => {
      const c = await cardRow(id), to = +b.customer_id || 0; need(await get('SELECT 1 FROM customers WHERE id=? AND active=1', to), 'Chọn người nhận thẻ'); need(to !== c.customer_id, 'Người nhận đang là chủ thẻ', 409); need(!await get("SELECT 1 FROM card_fees f WHERE f.card_id=? AND f.amount>COALESCE((SELECT SUM(amount) FROM payments p WHERE p.card_fee_id=f.id),0)", id), 'Thẻ còn phí chưa thu, hãy thu trước khi chuyển nhượng', 409);
      const amount = money(b.amount ?? 0, 'Phí chuyển nhượng'); let fee = null; await run('UPDATE member_cards SET customer_id=? WHERE id=?', to, id); if (amount) fee = (await run("INSERT INTO card_fees(card_id,kind,label,year,amount,due_date,created_at) VALUES(?,'transfer','Phí chuyển nhượng',?,?,?,?)", id, +today().slice(0, 4), amount, today(), now())).lastInsertRowid;
      await run('INSERT INTO card_transfers(card_id,from_id,to_id,fee_id,note,by_name,created_at) VALUES(?,?,?,?,?,?,?)', id, c.customer_id, to, fee, str(b.note, 'ghi chú', 500, false), u.name, now()); await log(u, 'card-transfer', { id, from: c.customer_id, to, amount });
    }],
    ['GET', '/api/crm/fees', 'crm.view', async ({ q }) => {
      const y = +q.get('year') || +today().slice(0, 4), st = q.get('state') || '', s = q.get('q') || '', sql = `SELECT * FROM (${FEES}) z WHERE year=? AND (card ILIKE ? OR owner ILIKE ?) AND (?::text='' OR ?::text='due' AND paid<amount OR ?::text='late' AND paid<amount AND due_date<?::date OR ?::text='paid' AND paid>=amount)`, p = [y, like(s), like(s), st, st, st, today(), st];
      const r = await paged(q, 15, sql + ' ORDER BY due_date,id', ...p); return { ...r, year: y, sum: await get(`SELECT COALESCE(SUM(amount),0) amount,COALESCE(SUM(paid),0) paid FROM (${sql}) k`, ...p), rows: r.rows.map(feeRow) };
    }],
    ['POST', '/api/crm/fees/generate', 'crm.edit', async ({ u, b }) => { const y = +b.year; need(Number.isInteger(y) && y >= 2000 && y <= 2100, 'Năm không hợp lệ'); const due = date(b.due_date, 'Hạn nộp'), r = await get("WITH n AS (INSERT INTO card_fees(card_id,kind,label,year,amount,due_date,created_at) SELECT m.id,'annual','Phí thường niên '||?::text,?::int,t.annual_fee,?::date,?::timestamp FROM member_cards m JOIN card_types t ON t.id=m.card_type_id WHERE m.active=1 AND t.annual_fee>0 AND m.valid_from<=?::date AND m.valid_to>=?::date ON CONFLICT DO NOTHING RETURNING id) SELECT COUNT(*) n FROM n", y, y, due, now(), `${y}-12-31`, `${y}-01-01`); await log(u, 'card-fees', { year: y, count: r.n }); return r; }],
    ['POST', '/api/crm/fees/:id/pay', 'golf.pay', async ({ u, id, b }) => { const f = await get(`SELECT * FROM (${FEES}) z WHERE id=?`, id); need(f, 'Không tìm thấy khoản phí', 404); const a = money(b.amount, 'Số tiền', 1); need(a <= f.amount - f.paid, 'Số tiền lớn hơn phần còn phải thu', 409); await pay(u, { cardFee: id, method: b.method, amount: a }); await log(u, 'card-pay', { id, amount: a }); }],
    ['GET', '/api/crm/birthdays', 'crm.view', async ({ q }) => {
      const from = date(q.get('from') || today(), 'Từ ngày'), to = date(q.get('to') || addDays(today(), 30), 'Đến ngày'); need(from <= to && to <= addDays(from, 366), 'Khoảng ngày không hợp lệ');
      return paged(q, 20, "SELECT * FROM (SELECT c.id,c.name,c.phone,c.dob,(SELECT string_agg(m.code,', ') FROM member_cards m WHERE m.customer_id=c.id AND m.active=1) cards,(SELECT MIN(d)::date FROM generate_series(?::date,?::date,'1 day') d WHERE to_char(d,'MM-DD')=to_char(c.dob,'MM-DD')) AS day FROM customers c WHERE c.active=1 AND c.dob IS NOT NULL) z WHERE day IS NOT NULL ORDER BY day,name", from, to);
    }]
  ];
  return { routes, card };
}

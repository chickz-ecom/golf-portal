// Bếp và bar: gửi món theo phiếu, theo dõi trạng thái từng món, hủy món đã gửi.
import { all, get, run, now, today } from './db.js';
export const STATIONS = { kitchen: 'Bếp', bar: 'Bar', none: 'Không cần làm' };
const PERM = { kitchen: 'food.kitchen', bar: 'food.bar' };
export default function kitchen({ need, str, log, code, paged, openOrder }) {
  const ids = v => { const a = [...new Set((Array.isArray(v) ? v : []).map(Number))]; need(a.length && a.length <= 200 && a.every(n => Number.isInteger(n) && n > 0), 'Chọn ít nhất một món'); return a; };
  const J = 'FROM kitchen_lines l JOIN kitchen_tickets t ON t.id=l.ticket_id', station = (u, s) => { need(Object.hasOwn(PERM, String(s)), 'Nơi làm không hợp lệ'); need(u.can(PERM[s]), `Bạn không có quyền xem màn hình ${STATIONS[s].toLowerCase()}`, 403); return s; };
  const TABLE = "(SELECT string_agg(b.name,' + ' ORDER BY b.id) FROM tables b WHERE b.id=o.table_id OR b.id IN (SELECT table_id FROM order_tables x WHERE x.order_id=o.id))", MIN = (a, b) => `FLOOR(EXTRACT(EPOCH FROM ${b}-${a})/60)::int`;
  // Số lượng đã gửi còn hiệu lực của từng món trong hóa đơn
  const sent = async id => Object.fromEntries((await all(`SELECT l.menu_id k,SUM(l.qty) v ${J} WHERE t.order_id=? AND l.status<>'cancelled' GROUP BY 1`, id)).map(r => [r.k, r.v]));
  const attach = async o => { const s = await sent(o.id), st = Object.fromEntries((await all('SELECT m.id k,m.station v FROM menu m JOIN order_items i ON i.menu_id=m.id WHERE i.order_id=?', o.id)).map(r => [r.k, r.v])); return { ...o, items: o.items.map(i => ({ ...i, station: st[i.menu_id], sent: s[i.menu_id] || 0 })), kitchen: await all(`SELECT l.id,l.menu_id,l.name,l.qty,l.note,l.status,l.cancel_reason,t.station,t.created_at ${J} WHERE t.order_id=? ORDER BY l.id`, o.id) }; };
  // Bớt món trong hóa đơn: phần đã gửi phải hủy qua bếp, không bớt thẳng
  const canRemove = async (id, menu) => { const i = await get('SELECT qty FROM order_items WHERE order_id=? AND menu_id=?', id, menu); need(!i || i.qty > ((await sent(id))[menu] || 0), 'Món này đã gửi bếp. Dùng nút Hủy ở phần Đã gửi.', 409); };
  const onVoid = async (u, id) => run(`UPDATE kitchen_lines SET status='cancelled',cancelled_at=?,cancelled_by=?,cancel_reason='Hủy hóa đơn' WHERE status IN('new','cooking','ready') AND ticket_id IN (SELECT id FROM kitchen_tickets WHERE order_id=?)`, now(), u.name, id);
  const onClose = id => run("UPDATE kitchen_lines SET status='served',served_at=? WHERE status='ready' AND ticket_id IN (SELECT id FROM kitchen_tickets WHERE order_id=?)", now(), id), onMerge = (from, to) => run('UPDATE kitchen_tickets SET order_id=? WHERE order_id=?', to, from);
  const live = async list => { const a = await all(`SELECT l.*,t.station,t.order_id ${J} WHERE l.id = ANY(?::int[])`, list); need(a.length === list.length, 'Không tìm thấy món', 404); return a; };
  const routes = [
    ['POST', '/api/orders/:id/send', 'food.order', async ({ u, id, b }) => {
      const o = await attach(await openOrder(id)), notes = b.notes && typeof b.notes === 'object' ? b.notes : {}, a = o.items.filter(i => i.station !== 'none' && i.qty > i.sent); need(a.length, 'Không còn món mới để gửi', 409); const out = [];
      for (const s of ['kitchen', 'bar']) { const ls = a.filter(i => i.station === s); if (!ls.length) continue; const t = (await run('INSERT INTO kitchen_tickets(order_id,station,note,by_name,created_at) VALUES(?,?,?,?,?)', id, s, str(b.note, 'ghi chú', 200, false), u.name, now())).lastInsertRowid; for (const i of ls) await run('INSERT INTO kitchen_lines(ticket_id,menu_id,name,qty,note) VALUES(?,?,?,?,?)', t, i.menu_id, i.name, i.qty - i.sent, str(notes[i.menu_id], 'ghi chú món', 100, false)); out.push(STATIONS[s]); }
      await log(u, 'kitchen-send', { id, count: a.reduce((n, i) => n + i.qty - i.sent, 0) }); return { sent: out };
    }],
    ['GET', '/api/kitchen', ['food.kitchen', 'food.bar'], async ({ u, q }) => {
      const s = station(u, q.get('station')), t = now(), rows = await all(`SELECT l.id,l.ticket_id,l.name,l.qty,l.note,l.status,l.cancel_reason,t.order_id,t.note tnote,t.by_name,t.created_at,${TABLE} place,${MIN('t.created_at', '?::timestamp')} mins ${J} JOIN orders o ON o.id=t.order_id WHERE t.station=? AND (l.status IN('new','cooking','ready') OR l.status='cancelled' AND l.seen=0) ORDER BY t.id,l.id`, t, s), m = new Map();
      for (const r of rows) { if (!m.has(r.ticket_id)) m.set(r.ticket_id, { id: r.ticket_id, order: code('NH', r.order_id), place: r.place, by: r.by_name, at: r.created_at, note: r.tnote, mins: r.mins, lines: [] }); m.get(r.ticket_id).lines.push({ id: r.id, name: r.name, qty: r.qty, note: r.note, status: r.status, reason: r.cancel_reason }); }
      const d = await get(`SELECT COUNT(*) n,ROUND(AVG(EXTRACT(EPOCH FROM l.ready_at-t.created_at))/60) avg ${J} WHERE t.station=? AND l.ready_at>=?::date`, s, today()); return { station: s, last: rows.reduce((x, r) => Math.max(x, r.ticket_id), 0), tickets: [...m.values()], done: d.n, avg: d.avg };
    }],
    ['POST', '/api/kitchen/lines', ['food.kitchen', 'food.bar'], async ({ u, b }) => {
      const a = await live(ids(b.ids)), FROM = { new: ['cooking'], cooking: ['new', 'ready'], ready: ['new', 'cooking'] }; need(Object.hasOwn(FROM, String(b.to)), 'Trạng thái không hợp lệ');
      for (const l of a) { station(u, l.station); need(FROM[b.to].includes(l.status), l.status === 'cancelled' ? `${l.name} vừa bị hủy` : `${l.name} đã đổi trạng thái, hãy xem lại`, 409); const t = now(); await run('UPDATE kitchen_lines SET status=?,started_at=?,ready_at=? WHERE id=?', b.to, b.to === 'new' ? null : l.started_at || t, b.to === 'ready' ? t : null, l.id); }
      await log(u, 'kitchen-' + b.to, { count: a.length });
    }],
    ['POST', '/api/kitchen/ack', ['food.kitchen', 'food.bar'], async ({ u, b }) => { const t = await get('SELECT * FROM kitchen_tickets WHERE id=?', +b.ticket || 0); need(t, 'Không tìm thấy phiếu', 404); station(u, t.station); await run("UPDATE kitchen_lines SET seen=1 WHERE ticket_id=? AND status='cancelled'", t.id); }],
    ['GET', '/api/kitchen/done', ['food.kitchen', 'food.bar'], async ({ u, q }) => { const s = station(u, q.get('station')); return paged(q, 20, `SELECT l.id,l.name,l.qty,l.note,l.status,l.cancel_reason,l.cancelled_by,t.created_at,l.ready_at,l.served_at,l.cancelled_at,${TABLE} place,${MIN('t.created_at', 'l.ready_at')} mins ${J} JOIN orders o ON o.id=t.order_id WHERE t.station=? AND t.created_at>=?::date AND l.status IN('ready','served','cancelled') ORDER BY COALESCE(l.cancelled_at,l.ready_at,l.served_at) DESC,l.id DESC`, s, today()); }],
    // Món làm xong chờ phục vụ mang ra, gộp mọi bàn
    ['GET', '/api/kitchen/ready', 'food.view', () => all(`SELECT l.id,l.name,l.qty,l.note,t.station,t.order_id,${TABLE} place,${MIN('l.ready_at', '?::timestamp')} mins ${J} JOIN orders o ON o.id=t.order_id WHERE l.status='ready' ORDER BY l.ready_at,l.id`, now())],
    ['POST', '/api/kitchen/served', 'food.order', async ({ u, b }) => { const a = await live(ids(b.ids)); for (const l of a) need(l.status === 'ready', l.status === 'served' ? `${l.name} đã mang ra rồi` : `${l.name} chưa làm xong`, 409); await run("UPDATE kitchen_lines SET status='served',served_at=? WHERE id = ANY(?::int[])", now(), a.map(l => l.id)); await log(u, 'kitchen-served', { count: a.length }); }],
    ['POST', '/api/kitchen/lines/:id/cancel', 'food.order', async ({ u, id, b }) => {
      const [l] = await live([id]), n = Number(b.qty), reason = str(b.reason, 'lý do hủy', 200); await openOrder(l.order_id); need(l.status !== 'cancelled', 'Món này đã hủy', 409); need(l.status === 'new' || u.can('food.void'), 'Bếp đã bắt đầu làm: bạn cần quyền hủy món đã làm', 403); need(Number.isInteger(n) && n > 0 && n <= l.qty, 'Số lượng hủy không hợp lệ');
      if (n < l.qty) { await run('UPDATE kitchen_lines SET qty=qty-?::int WHERE id=?', n, id); await run("INSERT INTO kitchen_lines(ticket_id,menu_id,name,qty,note,status,started_at,ready_at,cancelled_at,cancelled_by,cancel_reason) VALUES(?,?,?,?,?,'cancelled',?,?,?,?,?)", l.ticket_id, l.menu_id, l.name, n, l.note, l.started_at, l.ready_at, now(), u.name, reason); }
      else await run("UPDATE kitchen_lines SET status='cancelled',cancelled_at=?,cancelled_by=?,cancel_reason=? WHERE id=?", now(), u.name, reason, id);
      await run('UPDATE order_items SET qty=qty-?::int WHERE order_id=? AND menu_id=?', n, l.order_id, l.menu_id); await run('DELETE FROM order_items WHERE order_id=? AND qty<=0', l.order_id); await log(u, 'kitchen-cancel', { id: l.order_id, name: l.name, count: n, reason });
    }]
  ];
  return { routes, attach, canRemove, onVoid, onClose, onMerge };
}

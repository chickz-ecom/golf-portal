// Bán hàng theo túi gậy hoặc thu tiền ngay, cho thuê, nhập xuất kho của Kiosk, Proshop, sân tập, quầy thuê gậy.
import { all, get, run, now, today, addDays } from './db.js';
export const OUTLETS = { kiosk: 'Kiosk', proshop: 'Proshop', driving: 'Sân tập', rental: 'Thuê gậy' };
// goods: hàng bán có tồn kho; service: dịch vụ không tồn kho; rental: đồ cho thuê, trả lại thì cộng kho.
export const KINDS = { goods: 'Hàng hóa', service: 'Dịch vụ', rental: 'Cho thuê' };
const MOVES = { in: 'Nhập kho', out: 'Xuất hủy', count: 'Kiểm kê', sale: 'Bán', rent: 'Cho thuê', return: 'Trả đồ thuê', void: 'Hủy đơn' };
export default function pos({ need, str, money, date, log, pay, code, paged }) {
  const VIEW = ['pos.sell', 'pos.stock'], like = q => `%${String(q || '').slice(0, 100).replace(/[\\%_]/g, '\\$&')}%`, outlet = (v, any) => { need(any && !v || Object.hasOwn(OUTLETS, String(v)), 'Quầy không hợp lệ'); return v || ''; };
  const int = (v, label, min = 0) => { need(Number.isInteger(v) && v >= min && v <= 1e6, `${label} không hợp lệ`); return v; };
  const span = q => { const from = date(q.get('from') || today(), 'Từ ngày'), to = date(q.get('to') || today(), 'Đến ngày'); need(from <= to && to <= addDays(from, 366), 'Khoảng ngày không hợp lệ, tối đa 1 năm'); return [from, to]; };
  async function move(u, item, kind, qty, o = {}) {
    const x = await get('UPDATE pos_items SET stock=stock+?::int WHERE id=? AND stock+?::int>=0 RETURNING stock', qty, item.id, qty); need(x, `${item.name} chỉ còn ${item.stock} trong kho`, 409);
    await run('INSERT INTO pos_moves(item_id,kind,qty,after,cost,line_id,note,by_name,created_at) VALUES(?,?,?,?,?,?,?,?,?)', item.id, kind, qty, x.stock, o.cost ?? null, o.line ?? null, o.note || '', u.name, now()); return x.stock;
  }
  const itemOf = async id => { const x = await get('SELECT * FROM pos_items WHERE id=?', +id || 0); need(x, 'Không tìm thấy mặt hàng', 404); return x; };
  const orderOf = async id => { const x = await get("SELECT o.*,p.name player,p.bag,p.gbooking_id,p.paid_at,(SELECT y.method FROM payments y WHERE y.pos_order_id=o.id ORDER BY y.id LIMIT 1) AS method FROM pos_orders o LEFT JOIN golf_players p ON p.id=o.golf_player_id WHERE o.id=?", id); need(x, 'Không tìm thấy đơn hàng', 404); return { ...x, code: code('BH', id), lines: await all('SELECT l.*,i.unit,i.code FROM pos_lines l JOIN pos_items i ON i.id=l.item_id WHERE l.order_id=? ORDER BY l.id', id) }; };
  const OUT = 'l.qty-l.returned-l.lost';
  const routes = [
    ['GET', '/api/pos/items', VIEW, async ({ q }) => { const o = outlet(q.get('outlet')); return { items: await all('SELECT id,kind,code,name,category,unit,price,stock,min_stock FROM pos_items WHERE outlet=? AND active=1 ORDER BY category,name,id', o), bags: await all("SELECT p.id,p.name,p.bag,p.start,p.tee,p.status,p.in_at,t.name AS type,c.code caddie FROM golf_players p JOIN golf_bookings b ON b.id=p.gbooking_id JOIN golf_types t ON t.id=p.type_id LEFT JOIN caddies c ON c.id=p.caddie_id WHERE b.status='open' AND p.paid_at IS NULL AND p.status IN('in','course','done') ORDER BY p.bag,p.id") }; }],
    ['GET', '/api/pos/stock', VIEW, async ({ q }) => {
      const o = outlet(q.get('outlet'), true), s = like(q.get('q')), low = q.get('low') === '1' ? '1' : '', sql = `SELECT i.*,(SELECT COALESCE(SUM(${OUT}),0) FROM pos_lines l JOIN pos_orders z ON z.id=l.order_id WHERE l.item_id=i.id AND l.kind='rental' AND z.status='done') AS out FROM pos_items i WHERE (?::text='' OR i.outlet=?) AND (i.name ILIKE ? OR i.code ILIKE ? OR i.category ILIKE ?) AND (?::text='' OR i.kind<>'service' AND i.active=1 AND i.stock<=i.min_stock)`, p = [o, o, s, s, s, low];
      return { ...await paged(q, 20, sql + ' ORDER BY i.outlet,i.category,i.name,i.id', ...p), sum: await get(`SELECT COUNT(*) FILTER (WHERE kind<>'service') items,COUNT(*) FILTER (WHERE kind<>'service' AND active=1 AND stock<=min_stock) low,COALESCE(SUM(stock*cost) FILTER (WHERE kind<>'service'),0) value FROM (${sql}) z`, ...p) };
    }],
    ['POST', '/api/pos/items', 'pos.stock', async ({ u, b }) => {
      const id = +b.id || 0, old = id ? await itemOf(id) : null, kind = old ? old.kind : b.kind, o = outlet(b.outlet); need(Object.hasOwn(KINDS, String(kind)), 'Chọn loại mặt hàng'); const c = str(b.code, 'mã hàng', 30); need(!await get('SELECT 1 FROM pos_items WHERE lower(code)=lower(?) AND id<>?', c, id), `Mã ${c} đã có`, 409);
      const v = [o, c, str(b.name, 'tên hàng', 150), str(b.category, 'nhóm', 50, false), str(b.unit, 'đơn vị', 20, false), money(b.price, 'Giá bán'), int(b.min_stock ?? 0, 'Mức tồn tối thiểu'), b.tax_group || '']; need(['', 'goods', 'golfsvc', 'excise', 'fnb'].includes(v[7]), 'Nhóm thuế không hợp lệ');
      if (old) { await run('UPDATE pos_items SET outlet=?,code=?,name=?,category=?,unit=?,price=?,min_stock=?,tax_group=?,active=? WHERE id=?', ...v, b.active ? 1 : 0, id); await log(u, 'pos-item', { id, name: v[2] }); return { id }; }
      const cost = money(b.cost ?? 0, 'Giá vốn'), first = kind === 'service' ? 0 : int(b.stock ?? 0, 'Tồn đầu kỳ'), n = (await run('INSERT INTO pos_items(outlet,code,name,category,unit,price,min_stock,tax_group,kind,cost) VALUES(?,?,?,?,?,?,?,?,?,?)', ...v, kind, cost)).lastInsertRowid; if (first) await move(u, await itemOf(n), 'in', first, { cost, note: 'Tồn đầu kỳ' }); await log(u, 'pos-item', { id: n, name: v[2] }); return { id: n };
    }],
    ['POST', '/api/pos/items/:id/move', 'pos.stock', async ({ u, id, b }) => {
      const x = await itemOf(id); need(x.kind !== 'service', 'Dịch vụ không có tồn kho', 409); need(['in', 'out', 'count'].includes(b.kind), 'Chọn loại phiếu'); const n = int(b.qty, 'Số lượng', b.kind === 'count' ? 0 : 1), note = str(b.note, b.kind === 'in' ? 'ghi chú' : 'lý do', 200, b.kind !== 'in'); let after, cost;
      // Giá vốn bình quân: tồn cũ theo giá cũ cộng hàng mới theo giá nhập
      if (b.kind === 'in') { cost = money(b.cost ?? x.cost, 'Giá nhập'); await run('UPDATE pos_items SET cost=? WHERE id=?', Math.round((x.stock * x.cost + n * cost) / (x.stock + n)), id); after = await move(u, x, 'in', n, { cost, note }); }
      else { const d = b.kind === 'out' ? -n : n - x.stock; need(d, 'Số đếm khớp với tồn kho, không cần điều chỉnh', 409); after = await move(u, x, b.kind, d, { cost: x.cost, note }); }
      await log(u, 'pos-move', { id, name: x.name, kind: MOVES[b.kind], count: n }); return { stock: after };
    }],
    ['GET', '/api/pos/moves', 'pos.stock', async ({ q }) => {
      const [from, to] = span(q), o = outlet(q.get('outlet'), true), k = q.get('kind') || '', i = +q.get('item') || 0, s = like(q.get('q')); need(!k || Object.hasOwn(MOVES, k), 'Loại phiếu không hợp lệ');
      const r = await paged(q, 20, "SELECT m.*,i.code,i.name,i.unit,i.outlet,l.order_id FROM pos_moves m JOIN pos_items i ON i.id=m.item_id LEFT JOIN pos_lines l ON l.id=m.line_id WHERE m.created_at>=?::date AND m.created_at<?::date+1 AND (?::text='' OR i.outlet=?) AND (?::text='' OR m.kind=?) AND (?::int=0 OR m.item_id=?) AND (i.name ILIKE ? OR i.code ILIKE ?) ORDER BY m.id DESC", from, to, o, o, k, k, i, i, s, s); return { ...r, kinds: MOVES, rows: r.rows.map(m => ({ ...m, kind_name: MOVES[m.kind], order: m.order_id ? code('BH', m.order_id) : '' })) };
    }],
    ['POST', '/api/pos/orders', 'pos.sell', async ({ u, b }) => {
      const o = outlet(b.outlet), src = Array.isArray(b.lines) ? b.lines : [], ids = src.map(l => +l.id); need(src.length && src.length <= 100 && new Set(ids).size === ids.length, 'Đơn hàng chưa có mặt hàng'); const lines = []; let total = 0, p = null;
      for (const l of src) { const x = await itemOf(l.id); need(x.active && x.outlet === o, `${x.name} không còn bán tại quầy này`, 409); const qty = int(l.qty, 'Số lượng', 1); need(x.kind === 'service' || x.stock >= qty, `${x.name} chỉ còn ${x.stock} trong kho`, 409); lines.push({ x, qty }); total += x.price * qty; }
      need(b.expected === total, 'Giá vừa thay đổi, hãy kiểm tra lại đơn hàng', 409);
      if (b.golf_player_id) { p = await get("SELECT p.* FROM golf_players p JOIN golf_bookings b ON b.id=p.gbooking_id WHERE p.id=? AND b.status='open' AND p.paid_at IS NULL AND p.status IN('in','course','done')", +b.golf_player_id); need(p, 'Túi gậy này chưa check-in hoặc đã thanh toán', 409); }
      const id = (await run('INSERT INTO pos_orders(outlet,golf_player_id,customer,total,note,by_name,created_at) VALUES(?,?,?,?,?,?,?)', o, p?.id ?? null, p ? p.name : str(b.customer, 'tên khách', 200, false), total, str(b.note, 'ghi chú', 200, false), u.name, now())).lastInsertRowid;
      for (const { x, qty } of lines) {
        const line = (await run('INSERT INTO pos_lines(order_id,item_id,kind,name,price,cost,qty) VALUES(?,?,?,?,?,?,?)', id, x.id, x.kind, x.name, x.price, x.cost, qty)).lastInsertRowid; if (x.kind !== 'service') await move(u, x, x.kind === 'rental' ? 'rent' : 'sale', -qty, { cost: x.cost, line });
        if (p) await run("INSERT INTO golf_charges(player_id,kind,description,amount,created_at,pos_line_id) VALUES(?,'pos',?,?,?,?)", p.id, qty > 1 ? `${x.name} x${qty}` : x.name, x.price * qty, now(), line);
      }
      if (!p && total) await pay(u, { posOrder: id, method: b.method, amount: total }); await log(u, 'pos-sale', { id, total, mode: p ? 'túi ' + p.bag : 'thu ngay' }); return { id, code: code('BH', id) };
    }],
    ['GET', '/api/pos/orders', VIEW, async ({ q }) => {
      const [from, to] = span(q), o = outlet(q.get('outlet'), true), st = q.get('state') || '', s = q.get('q') || '', w = like(s), sql = "SELECT o.id,o.outlet,o.golf_player_id,o.customer,o.total,o.status,o.by_name,o.created_at,p.bag,(SELECT string_agg(l.name||CASE WHEN l.qty>1 THEN ' x'||l.qty ELSE '' END,', ' ORDER BY l.id) FROM pos_lines l WHERE l.order_id=o.id) items FROM pos_orders o LEFT JOIN golf_players p ON p.id=o.golf_player_id WHERE o.created_at>=?::date AND o.created_at<?::date+1 AND (?::text='' OR o.outlet=?) AND (?::text='' OR ?::text='void' AND o.status='void' OR ?::text='bag' AND o.status='done' AND o.golf_player_id IS NOT NULL OR ?::text='cash' AND o.status='done' AND o.golf_player_id IS NULL) AND (?::text='' OR o.customer ILIKE ? OR p.bag ILIKE ? OR 'BH'||lpad(o.id::text,6,'0') ILIKE ? OR EXISTS(SELECT 1 FROM pos_lines l WHERE l.order_id=o.id AND l.name ILIKE ?))", p = [from, to, o, o, st, st, st, st, s ? '1' : '', w, w, w, w];
      const r = await paged(q, 20, sql + ' ORDER BY o.id DESC', ...p); return { ...r, sum: await get(`SELECT COUNT(*) FILTER (WHERE status='done') orders,COALESCE(SUM(total) FILTER (WHERE status='done' AND golf_player_id IS NOT NULL),0) bag,COALESCE(SUM(total) FILTER (WHERE status='done' AND golf_player_id IS NULL),0) cash FROM (${sql}) z`, ...p), rows: r.rows.map(x => ({ ...x, code: code('BH', x.id) })) };
    }],
    ['GET', '/api/pos/orders/:id', [...VIEW, 'golf.view'], ({ id }) => orderOf(id)],
    ['POST', '/api/pos/orders/:id/void', 'pos.sell', async ({ u, id, b }) => {
      const o = await orderOf(id), reason = str(b.reason, 'lý do hủy', 200); need(o.status === 'done', 'Đơn này đã hủy', 409); need(o.lines.every(l => !l.returned && !l.lost), 'Đơn đã có đồ thuê được trả hoặc báo mất, không hủy được', 409);
      need(!await get("SELECT 1 FROM invoice_sources WHERE kind='pos' AND ref_id=?", id), 'Đơn đã lập hóa đơn điện tử. Xóa hoặc hủy hóa đơn trước.', 409);
      if (o.golf_player_id) { need(!o.paid_at, 'Túi gậy đã thanh toán, không hủy được đơn', 409); await run('DELETE FROM golf_charges WHERE pos_line_id IN (SELECT id FROM pos_lines WHERE order_id=?)', id); }
      else if (o.total) { need(u.can('finance.refund'), 'Đơn đã thu tiền: bạn cần quyền hoàn tiền', 403); need(o.created_at.slice(0, 10) === today(), 'Chỉ hủy được đơn thu tiền trong ngày', 409); await pay(u, { posOrder: id, method: b.method, amount: -o.total }); }
      for (const l of o.lines) if (l.kind !== 'service') await move(u, await itemOf(l.item_id), 'void', l.qty, { cost: l.cost, line: l.id, note: reason });
      await run("UPDATE pos_orders SET status='void',void_reason=?,void_by=?,void_at=? WHERE id=?", reason, u.name, now(), id); await log(u, 'pos-void', { id, total: o.total, reason });
    }],
    ['GET', '/api/pos/rentals', [...VIEW, 'golf.view'], async ({ q }) => { const s = like(q.get('q')); const r = await paged(q, 20, `SELECT l.id,l.order_id,l.name,l.qty,${OUT} AS out,i.unit,o.outlet,o.customer,o.created_at,p.bag,p.paid_at,p.id player_id FROM pos_lines l JOIN pos_orders o ON o.id=l.order_id JOIN pos_items i ON i.id=l.item_id LEFT JOIN golf_players p ON p.id=o.golf_player_id WHERE l.kind='rental' AND o.status='done' AND ${OUT}>0 AND (o.customer ILIKE ? OR p.bag ILIKE ? OR l.name ILIKE ?) ORDER BY o.created_at,l.id`, s, s, s); return { ...r, rows: r.rows.map(x => ({ ...x, code: code('BH', x.order_id), old: x.created_at.slice(0, 10) < today() })) }; }],
    ['POST', '/api/pos/lines/:id/return', 'pos.sell', async ({ u, id, b }) => {
      const l = await get(`SELECT l.*,o.status,${OUT} AS out FROM pos_lines l JOIN pos_orders o ON o.id=l.order_id WHERE l.id=?`, id); need(l && l.kind === 'rental' && l.status === 'done', 'Không tìm thấy đồ thuê', 404); const back = int(b.returned ?? 0, 'Số lượng trả'), lost = int(b.lost ?? 0, 'Số lượng mất, hỏng'); need(back + lost > 0, 'Nhập số lượng trả hoặc mất, hỏng'); need(back + lost <= l.out, `Khách chỉ còn giữ ${l.out}`, 409);
      await run('UPDATE pos_lines SET returned=returned+?::int,lost=lost+?::int WHERE id=?', back, lost, id); if (back) await move(u, await itemOf(l.item_id), 'return', back, { line: id }); await log(u, 'pos-return', { id: l.order_id, name: l.name, count: back, lost });
    }]
  ];
  // Hàng ghi vào túi gậy vào doanh thu khi túi thanh toán (golf.js). Ở đây là phần thu tiền ngay.
  const revenue = async (from, to) => (await all("SELECT l.id,l.kind,l.name,l.qty,l.price*l.qty amount,o.created_at::date AS day,o.outlet FROM pos_lines l JOIN pos_orders o ON o.id=l.order_id WHERE o.status='done' AND o.golf_player_id IS NULL AND l.price>0 AND o.created_at>=?::date AND o.created_at<?::date+1 ORDER BY l.id", from, to)).map(l => ({ seg: 'golf', day: l.day, party: 'Khách lẻ', partyCode: 'KHACHLE', kind: l.kind === 'goods' ? 'goods' : 'golfsvc', doc: code('BL', l.id), amount: l.amount, text: `${OUTLETS[l.outlet]}: ${l.name}${l.qty > 1 ? ' x' + l.qty : ''}` }));
  const renting = async ids => Object.fromEntries((await all(`SELECT o.golf_player_id k,SUM(${OUT}) v FROM pos_lines l JOIN pos_orders o ON o.id=l.order_id WHERE l.kind='rental' AND o.status='done' AND o.golf_player_id = ANY(?::int[]) GROUP BY 1`, ids)).map(r => [r.k, r.v]));
  return { routes, revenue, renting };
}

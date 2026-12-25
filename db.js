import pg from 'pg';
import { AsyncLocalStorage } from 'node:async_hooks';
import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
if (!process.env.DATABASE_URL) throw new Error('Thiếu DATABASE_URL. Xem README.md để tạo file .env.');
// Ngày giờ giữ dạng chuỗi theo giờ Việt Nam; số tiền BIGINT đọc thành Number (dưới 9 triệu tỷ là an toàn).
for (const t of [1082, 1114]) pg.types.setTypeParser(t, v => v); for (const t of [20, 1700]) pg.types.setTypeParser(t, Number);
export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10, options: process.env.DB_SCHEMA ? `-c search_path=${process.env.DB_SCHEMA}` : undefined });
pool.on('error', e => console.error('Mất kết nối PostgreSQL:', e.message));
export const ctx = new AsyncLocalStorage();
const NO_ID = /^INSERT INTO (user_avatars|invoice_sources|acc_config|acc_dict|mt_plan_staff|caddie_days|caddie_queue|sessions|reservation_tables|order_tables|order_items|daynotes|config|role_permissions|user_permissions)\b/;
const query = (q, p) => { let i = 0; return (ctx.getStore()?.client || pool).query(q.replace(/\?/g, () => '$' + ++i), p.map(v => v === undefined ? null : v)); };
export const all = async (q, ...p) => (await query(q, p)).rows;
export const get = async (q, ...p) => (await query(q, p)).rows[0];
export const run = async (q, ...p) => { const r = await query(/^INSERT/.test(q) && !NO_ID.test(q) ? q + ' RETURNING id' : q, p); return { changes: r.rowCount, lastInsertRowid: r.rows[0]?.id }; };
// Việc ghi được xếp hàng bằng một khóa chung, nên hai người không thể cùng đặt một tee, phòng hoặc bàn.
export async function tx(fn, write = true) {
  const client = await pool.connect(); let bad;
  try {
    await client.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'); if (write) await client.query('SELECT pg_advisory_xact_lock(724001)');
    const r = await ctx.run({ client }, async () => { ctx.getStore().cfg = await loadCfg(); return fn(); }); await client.query('COMMIT'); return r;
  } catch (e) { await client.query('ROLLBACK').catch(x => { bad = x; }); throw e; } finally { client.release(bad); }
}
const loadCfg = async () => { try { return Object.fromEntries((await all('SELECT * FROM config')).map(c => [c.key, c.value])); } catch (e) { if (e.code === '42P01') return {}; throw e; } };
export const cfg = () => ctx.getStore().cfg;
export const mapA = async (a, f) => { const r = []; for (let i = 0; i < a.length; i++) r.push(await f(a[i], i, a)); return r; };
export const eachA = async (a, f) => { for (let i = 0; i < a.length; i++) await f(a[i], i, a); };
export const filterA = async (a, f) => { const r = []; for (const x of a) if (await f(x)) r.push(x); return r; };
export async function insertMany(table, cols, rows) {
  const n = Math.floor(60000 / cols.length); for (let i = 0; i < rows.length; i += n) { const part = rows.slice(i, i + n); await query(`INSERT INTO ${table}(${cols.join(',')}) VALUES ${part.map(() => `(${cols.map(() => '?').join(',')})`).join(',')}`, part.flat()); }
  if (cols[0] === 'id' && rows.length) await query(`SELECT setval(pg_get_serial_sequence('${table}','id'),(SELECT MAX(id) FROM ${table}))`, []);
}
export const now = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
export const today = () => now().slice(0, 10);
export const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
export const diffDays = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
export function hashPw(pw, salt = randomBytes(16).toString('hex')) { return { salt, hash: scryptSync(pw, salt, 64).toString('hex') }; }
export const checkPw = (pw, u) => timingSafeEqual(Buffer.from(hashPw(pw, u.salt).hash, 'hex'), Buffer.from(u.hash, 'hex'));
export async function init() {
  const c = await pool.connect();
  try { await c.query('BEGIN'); await c.query('SELECT pg_advisory_xact_lock(724001)'); await c.query(readFileSync(join(import.meta.dirname, 'schema.sql'), 'utf8')); await c.query('COMMIT'); } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  await tx(async () => { if (!await get('SELECT 1 FROM users')) await (await import('./seed.js')).default(); await upgrade(); await upgradePos(); await upgradeKitchen(); await upgradeVoucher(); await upgradeTour(); await upgradeInvoice(); await upgradeAcc(); });
}
// Chuyển dữ liệu cũ sang cách tính tiền theo túi gậy; chỉ chạy một lần.
async function upgrade() {
  if (await get("SELECT 1 FROM config WHERE key='v_desk'")) return;
  await run("UPDATE golf_players p SET paid_at=b.closed_at,paid_by=b.closed_by,locker_back=1 FROM golf_bookings b WHERE b.id=p.gbooking_id AND b.status='closed' AND p.status<>'cancelled' AND p.paid_at IS NULL");
  await run("UPDATE golf_players p SET cancelled_at=b.closed_at,cancelled_by=b.closed_by,cancel_reason=b.cancel_reason FROM golf_bookings b WHERE b.id=p.gbooking_id AND b.status='cancelled' AND p.status='cancelled' AND p.cancelled_at IS NULL");
  await run("UPDATE orders o SET golf_player_id=(SELECT p.id FROM golf_players p WHERE p.gbooking_id=o.golf_id AND p.status<>'cancelled' ORDER BY p.id LIMIT 1) WHERE o.golf_id IS NOT NULL AND o.golf_player_id IS NULL");
  for (const [has, add] of [['golf.book', 'crm.view'], ['golf.book', 'crm.edit'], ['finance.view', 'crm.view'], ['finance.view', 'golf.view']]) await run('INSERT INTO role_permissions SELECT r.id,?::text FROM roles r JOIN role_permissions p ON p.role_id=r.id AND p.perm=? ON CONFLICT DO NOTHING', add, has);
  await run('INSERT INTO role_permissions SELECT id,x FROM roles CROSS JOIN unnest(?::text[]) x WHERE system=1 ON CONFLICT DO NOTHING', ['crm.view', 'crm.edit']);
  if (cfg().demo || (await get("SELECT value FROM config WHERE key='demo'"))?.value) await (await import('./seed.js')).demoCrm();
  await run("INSERT INTO config VALUES('v_desk',1)");
}
// Thêm quyền bán hàng cho người đang điều hành golf; chỉ chạy một lần.
async function upgradePos() {
  if (await get("SELECT 1 FROM config WHERE key='v_pos'")) return;
  await run("INSERT INTO role_permissions SELECT role_id,'pos.sell' FROM role_permissions WHERE perm='golf.operate' ON CONFLICT DO NOTHING"); await run("INSERT INTO role_permissions SELECT r.id,x FROM roles r CROSS JOIN unnest(ARRAY['pos.sell','pos.stock']) x WHERE r.system=1 ON CONFLICT DO NOTHING");
  if ((await get("SELECT value FROM config WHERE key='demo'"))?.value) await (await import('./seed.js')).demoPos(); await run("INSERT INTO config VALUES('v_pos',1)");
}
// Đồ uống chuyển sang bar, thêm vai trò Bếp và bar; chỉ chạy một lần.
async function upgradeKitchen() {
  if (await get("SELECT 1 FROM config WHERE key='v_kitchen'")) return;
  await run("UPDATE menu SET station='bar' WHERE category ILIKE '%uống%' OR category ILIKE '%bar%'"); await run("INSERT INTO roles(name) VALUES('Bếp và bar') ON CONFLICT DO NOTHING");
  await run("INSERT INTO role_permissions SELECT r.id,x FROM roles r CROSS JOIN unnest(ARRAY['food.kitchen','food.bar']) x WHERE r.system=1 OR r.name='Bếp và bar' OR EXISTS(SELECT 1 FROM role_permissions p WHERE p.role_id=r.id AND p.perm='food.void') ON CONFLICT DO NOTHING"); await run("INSERT INTO config VALUES('v_kitchen',1)");
}
async function upgradeVoucher() {
  if (await get("SELECT 1 FROM config WHERE key='v_voucher'")) return;
  await run("INSERT INTO role_permissions SELECT r.id,x FROM roles r CROSS JOIN unnest(ARRAY['voucher.manage','voucher.approve']) x WHERE r.system=1 ON CONFLICT DO NOTHING"); await run("INSERT INTO config VALUES('v_voucher',1)");
}
async function upgradeTour() {
  if (await get("SELECT 1 FROM config WHERE key='v_tour'")) return;
  await run("INSERT INTO role_permissions SELECT p.role_id,x FROM role_permissions p CROSS JOIN unnest(ARRAY['tour.view','tour.edit']) x WHERE p.perm='golf.book' ON CONFLICT DO NOTHING"); await run("INSERT INTO roles(name) VALUES('Bảo trì sân') ON CONFLICT DO NOTHING");
  await run("INSERT INTO role_permissions SELECT r.id,x FROM roles r CROSS JOIN unnest(ARRAY['tour.view','tour.edit','maint.view','maint.work','maint.edit']) x WHERE r.system=1 OR r.name='Bảo trì sân' AND x LIKE 'maint%' ON CONFLICT DO NOTHING");
  if ((await get("SELECT value FROM config WHERE key='demo'"))?.value) await (await import('./seed.js')).demoTour(); await run("INSERT INTO config VALUES('v_tour',1)");
}
// Thuế suất khởi tạo, kế toán phải xác nhận trước khi phát hành. Mức giảm 8% hết hiệu lực sau 31/12/2026.
async function upgradeInvoice() {
  if (await get("SELECT 1 FROM config WHERE key='v_invoice'")) return;
  for (const g of ['golf', 'golfsvc', 'excise']) await run('INSERT INTO invoice_taxes(grp,from_day,rate) VALUES(?,?,?) ON CONFLICT DO NOTHING', g, '2020-01-01', 10);
  for (const g of ['room', 'service', 'fnb', 'goods']) for (const [d, r] of [['2020-01-01', 10], ['2025-07-01', 8], ['2027-01-01', 10]]) await run('INSERT INTO invoice_taxes(grp,from_day,rate) VALUES(?,?,?) ON CONFLICT DO NOTHING', g, d, r);
  await run("UPDATE menu SET tax_group='excise' WHERE name ~* '(bia|rượu)'"); await run("UPDATE pos_items SET tax_group='excise' WHERE name ~* '(bia|rượu)'");
  for (const [has, add] of [['golf.pay', 'invoice.view'], ['golf.pay', 'invoice.edit'], ['finance.export', 'invoice.view'], ['finance.export', 'invoice.edit'], ['finance.export', 'invoice.issue']]) await run('INSERT INTO role_permissions SELECT role_id,?::text FROM role_permissions WHERE perm=? ON CONFLICT DO NOTHING', add, has);
  await run("INSERT INTO role_permissions SELECT r.id,x FROM roles r CROSS JOIN unnest(ARRAY['invoice.view','invoice.edit','invoice.issue']) x WHERE r.system=1 ON CONFLICT DO NOTHING"); await run("INSERT INTO config VALUES('v_invoice',1)");
}
async function upgradeAcc() {
  if (await get("SELECT 1 FROM config WHERE key='v_acc'")) return;
  await run("INSERT INTO role_permissions SELECT DISTINCT r.id,'finance.sync' FROM roles r LEFT JOIN role_permissions p ON p.role_id=r.id AND p.perm='finance.export' WHERE r.system=1 OR p.perm IS NOT NULL ON CONFLICT DO NOTHING"); await run("INSERT INTO config VALUES('v_acc',1)");
}

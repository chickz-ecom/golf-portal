// Sao lưu khi hệ thống đang chạy: npm run backup. Cần pg_dump, hoặc đặt PG_CONTAINER là tên container PostgreSQL.
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
const u = new URL(process.env.DATABASE_URL), box = process.env.PG_CONTAINER, dir = process.env.BACKUP_DIR || join(import.meta.dirname, 'backups'), db = decodeURIComponent(u.pathname.slice(1));
mkdirSync(dir, { recursive: true, mode: 0o700 }); const out = join(dir, `${db}-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`), args = ['-Fc', '-U', decodeURIComponent(u.username), '-h', box ? '127.0.0.1' : u.hostname, '-p', box ? '5432' : u.port || '5432', db];
const p = spawn(box ? 'docker' : 'pg_dump', box ? ['exec', '-e', 'PGPASSWORD', box, 'pg_dump', ...args] : args, { env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password) }, stdio: ['ignore', 'pipe', 'inherit'] }), end = new Promise((r, j) => { p.on('error', j); p.on('close', r); });
try { const [c] = await Promise.all([end, pipeline(p.stdout, createWriteStream(out + '.part', { mode: 0o600 }))]); if (c) throw new Error('pg_dump lỗi, mã ' + c); renameSync(out + '.part', out); console.log('Đã sao lưu:', out); } catch (e) { rmSync(out + '.part', { force: true }); console.error('Sao lưu thất bại:', e.message); process.exitCode = 1; }

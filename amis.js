// Kết nối AMIS Kế toán theo tài liệu developer.misa.vn/products-openapi/AMISKT (đọc ngày 25/12/2026). Chưa thử với tài khoản thật.
import { createHash } from 'node:crypto';
import { low, safe } from './meinvoice.js';
const E = process.env, NEED = ['AMIS_CLIENT_ID', 'AMIS_ACCESS_CODE'], BASE = safe(E.AMIS_BASE_URL || 'https://developer.misa.vn/apis/amiskt/v1'), WAIT = +E.AMIS_TIMEOUT || 30000;
export const config = () => ({ missing: NEED.filter(k => !E[k]), ready: NEED.every(k => E[k]), company: E.AMIS_COMPANY || 'resort' });
// sure: chắc chắn AMIS chưa nhận. Gửi lại cùng org_refid chỉ cập nhật, không sinh chứng từ thứ hai.
export class AmisError extends Error { constructor(msg, sure) { super(msg); this.sure = sure; } }
const STALE = /^(InvalidToken|ExpiredToken|InvalidAccessToken)$/i, why = (d, s) => [d?.errorcode, d?.errormessage || d?.descriptionerrorcode].filter(x => typeof x === 'string' && x).join(', ').slice(0, 300) || `AMIS từ chối yêu cầu (${s})`; let token = null;
async function http(path, body, auth, method = 'POST') {
  let r; try { r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ClientID: E.AMIS_CLIENT_ID, ...(auth && { 'X-MISA-AccessToken': auth }) }, body: JSON.stringify(body), signal: AbortSignal.timeout(WAIT), redirect: 'error' }); } catch (e) { throw new AmisError(e.name === 'TimeoutError' ? 'AMIS không trả lời kịp' : 'Không kết nối được AMIS', false); }
  const t = await r.text().catch(() => ''); let d; try { d = low(JSON.parse(t)); } catch { d = null; } return { s: r.status, d };
}
async function login(force) {
  if (token && !force && token.until > Date.now()) return token.v; let r; try { r = await http('/token', { access_code: E.AMIS_ACCESS_CODE, org_company_code: config().company }); } catch (e) { throw new AmisError(e.message, true); }
  const v = r.d?.data?.access_token; if (r.s !== 200 || r.d?.success === false || !v) { token = null; throw new AmisError('Không lấy được mã truy cập AMIS: ' + why(r.d, r.s), true); } token = { v, until: Date.now() + 12 * 36e5 }; return v;
}
async function call(path, body, method) {
  const go = async f => http(path, body, await login(f), method); let r = await go(false); if (r.s === 401 || STALE.test(r.d?.errorcode || '')) r = await go(true);
  if (r.d?.success === false || r.s >= 400 && r.s < 500) throw new AmisError(why(r.d, r.s), r.s !== 408); if (r.s !== 200 || r.d?.success !== true) throw new AmisError('AMIS trả lời không rõ kết quả', false); return r.d.data;
}
const guid = s => { const h = createHash('sha256').update('resort-portal|' + config().company + '|' + s).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
export async function branches() { const d = await call('/get_dictionary', { data_type: 6, skip: 0, take: 1000, last_sync_time: null, branch_id: null }); return (Array.isArray(d) ? d : []).filter(x => [1, 2].includes(+x.organization_unit_type_id) && x.organization_unit_id).map(x => ({ id: String(x.organization_unit_id), name: String(x.organization_unit_name || x.organization_unit_code || '') })); }
export const dictionary = (people, items, s) => call('/save_dictionary', { org_company_code: config().company, dictionary: [
  ...people.map(p => ({ dictionary_type: 1, branch_id: s.branch, account_object_id: guid('p|' + p.code), account_object_code: p.code, account_object_name: p.name, account_object_type: p.org ? 0 : 1, gender: 1, address: p.address, company_tax_code: p.tax, is_customer: true, is_vendor: false, is_employee: false, inactive: false })),
  ...items.map(i => ({ dictionary_type: 3, branch_id: s.branch, inventory_item_id: guid('i|' + i.code), inventory_item_code: i.code, inventory_item_name: i.name, inventory_item_type: 2, description: i.name, unit_name: 'Lần', sale_account: i.account, inactive: false }))] });
// Loại chứng từ và lý do thu chi theo tài liệu và ví dụ của MISA
const TYPE = { sale: [13, 3570], cash_in: [5, 1010, 13], cash_out: [4, 1020, 23], bank_in: [1, 1500, 34], bank_out: [3, 1520, 43], other: [6, 4010] };
export function voucher(v, s) {
  const [type, reftype, reason] = TYPE[v.kind], who = { account_object_code: v.code, account_object_name: v.name }, two = (k, n) => ({ [k + '_oc']: n, [k]: n }), sum = k => v.lines.reduce((n, l) => n + (l[k] || 0), 0), head = { voucher_type: type, reftype, org_refid: v.ref, org_refno: v.doc, org_reftype: reftype, org_reftype_name: 'Resort Portal', refno_finance: v.doc, branch_id: s.branch, refdate: v.day, posted_date: v.day, journal_memo: v.text, currency_id: 'VND', exchange_rate: 1, ...who, account_object_address: v.address };
  if (v.kind === 'sale') return { ...head, account_object_tax_code: v.tax, is_sale_with_outward: false, include_invoice: 0, discount_type: sum('cut') ? 1 : 0, discount_rate_voucher: 0, ...two('total_sale_amount', sum('amount')), ...two('total_discount_amount', sum('cut')), ...two('total_vat_amount', v.vat), ...two('total_amount', v.total), detail: v.lines.map((l, i) => ({ sort_order: i + 1, inventory_item_code: s['i_' + l.grp], inventory_item_name: l.text, inventory_item_type: 2, description: l.text, is_description: false, ...who, unit_name: 'Lần', main_unit_name: 'Lần', quantity: 1, main_quantity: 1, main_convert_rate: 1, exchange_rate_operator: '*', unit_price: l.amount, main_unit_price: l.amount, ...two('amount', l.amount), discount_rate: l.cut ? Math.round(l.cut / l.amount * 1e6) / 1e4 : 0, ...two('discount_amount', l.cut), discount_account: l.cut ? s.a_discount : null, debit_account: s.a_receivable, credit_account: s['a_' + l.grp], sale_account: s['a_' + l.grp], vat_rate: l.rate, ...two('vat_amount', l.vat), vat_account: s.a_vat, vat_description: 'Thuế GTGT ' + l.text.toLowerCase() })) };
  if (v.kind === 'other') { const f = v.lines[0]; return { ...head, account_object_code: v.code || f.d.code, account_object_name: v.name || f.d.name, gl_voucher_type: 0, ...two('total_amount', v.total), ...two('total_sale_amount', v.total), ...two('total_discount_amount', 0), ...two('total_vat_amount', 0), detail: v.lines.map((l, i) => ({ sort_order: i + 1, description: l.text, debit_account: l.debit, credit_account: l.credit, ...two('amount', l.amount), account_object_code: l.d.code, account_object_name: l.d.name, credit_account_object_code: l.c.code, credit_account_object_name: l.c.name })) }; }
  const bank = v.kind.startsWith('bank') && s.bank_no ? { bank_account_number: s.bank_no } : {}; return { ...head, ...bank, account_object_contact_name: v.name, reason_type_id: reason, ...two('total_amount', v.total), detail: v.lines.map((l, i) => ({ sort_order: i + 1, description: l.text, debit_account: l.debit, credit_account: l.credit, ...two('amount', l.amount), ...who, ...bank })) };
}
export const save = (V, s) => call('/save', { org_company_code: config().company, voucher: V.map(v => voucher(v, s)) });
export const remove = V => call('/delete', { org_company_code: config().company, voucher: V.map(v => ({ voucher_type: TYPE[v.kind][0], org_refid: v.ref })) }, 'DELETE');
export async function status(refs) { const d = await call('/get_voucher_request_status', refs); return (Array.isArray(d) ? d : []).filter(x => x.org_refid).map(x => ({ ref: String(x.org_refid).toLowerCase(), status: +x.status, error: String(x.error_message || x.error_code || ''), no: String(x.refno_finance || '') })); }
// Lỗi xử lý ngầm bình thường AMIS báo qua callback; phần mềm chưa mở ra internet nên hỏi danh sách lỗi.
export async function failures(from, to) {
  const out = new Map(), go = v => { if (!v || typeof v !== 'object') return; if (!Array.isArray(v) && v.org_refid && v.success === false) out.set(String(v.org_refid).toLowerCase(), String(v.error_message || v.error_code || 'AMIS báo lỗi')); Object.values(v).forEach(go); };
  for (let i = 0; i < 5; i++) { const d = await call('/get_call_back_detail_error', { from_date: from, to_date: to, skip: i * 100, take: 100 }); go(d); if (!Array.isArray(d) || d.length < 100) break; } return out;
}

// Kết nối MISA meInvoice theo tài liệu developer.misa.vn/products-openapi/MEINVOICE (đọc ngày 25/12/2026). Chưa thử với tài khoản thật.
// MISA dùng chung một địa chỉ cho tài khoản thử và tài khoản thật, nên MEINVOICE_ENV chỉ là lời khai để hiện cảnh báo cho đúng.
import { createHmac } from 'node:crypto';
const E = process.env, NEED = ['MEINVOICE_CLIENT_ID', 'MEINVOICE_CLIENT_SECRET', 'MEINVOICE_TAXCODE', 'MEINVOICE_USER', 'MEINVOICE_PASS', 'MEINVOICE_SERIES'];
export const safe = u => { const x = new URL(u); if (x.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(x.hostname)) throw new Error('Địa chỉ meInvoice phải dùng https'); return u.replace(/\/$/, ''); };
const BASE = safe(E.MEINVOICE_BASE_URL || 'https://developer.misa.vn/apis/itg/meinvoice'), WAIT = +E.MEINVOICE_TIMEOUT || 30000, PAUSE = +E.MEINVOICE_RETRY || 3000, sleep = ms => new Promise(r => setTimeout(r, ms));
// Ký hiệu cho biết loại hóa đơn, ví dụ 1C26TAA: 1 là GTGT, C có mã hoặc K không mã, T thường hoặc M máy tính tiền.
export function config() {
  const series = (E.MEINVOICE_SERIES || '').trim().toUpperCase(), calcu = series[4] === 'M', signType = +E.MEINVOICE_SIGN_TYPE || (calcu ? 5 : 2), missing = NEED.filter(k => !E[k]);
  const problem = missing.length ? '' : !/^1[CK]\d\d[TM][A-Z0-9]{2}$/.test(series) ? 'MEINVOICE_SERIES phải là ký hiệu hóa đơn GTGT, ví dụ 1C26TAA hoặc 1C26MAA' : ![2, 5].includes(signType) || signType === 5 && !calcu ? 'MEINVOICE_SIGN_TYPE là 2 (ký số từ xa), hoặc 5 nếu ký hiệu là hóa đơn máy tính tiền' : '';
  return { missing, problem, ready: !missing.length && !problem, mode: E.MEINVOICE_ENV === 'test' ? 'test' : 'production', series, taxcode: E.MEINVOICE_TAXCODE || '', signType, withCode: series[1] === 'C', calcu };
}
// Lỗi chắc chắn chưa phát hành (sure) khác với lỗi chưa rõ kết quả, khi đó phải tra lại trước khi gửi lại.
export class InvoiceError extends Error { constructor(msg, sure, code) { super(msg); this.sure = sure; this.code = code || ''; } }
const UNSURE = /^(DuplicateInvoiceRefID|DuplicateRefID|InvoiceDuplicated|SystemError|Exception)$/i, STALE = /^(TokenExpiredCode|InvalidTokenCode|UnAuthorize)$/i;
let token = null, twofa = null, lane = Promise.resolve();
export const low = v => Array.isArray(v) ? v.map(low) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k.toLowerCase(), low(x)])) : typeof v === 'string' && /^\s*[[{]/.test(v) ? (() => { try { return low(JSON.parse(v)); } catch { return v; } })() : v;
const why = d => [d?.errorcode, d?.descriptionerrorcode || d?.errormessage || d?.message || (Array.isArray(d?.errors) ? d.errors.filter(x => typeof x === 'string').join('; ') : d?.errors)].filter(x => typeof x === 'string' && x).join(', ').slice(0, 300);
const find = (d, ref) => { let out; const go = v => { if (out || !v || typeof v !== 'object') return; if (!Array.isArray(v) && String(v.refid || '').toLowerCase() === ref.toLowerCase()) { out = v; return; } Object.values(v).forEach(go); }; go(d); return out; };
async function http(path, body, { auth, secret, method = 'POST' } = {}) {
  let r; try { r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ClientID: E.MEINVOICE_CLIENT_ID, ...(secret && { ClientSecret: E.MEINVOICE_CLIENT_SECRET }), ...(auth && { Authorization: 'Bearer ' + auth }) }, body: method === 'GET' ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(WAIT), redirect: 'error' }); } catch (e) { throw new InvoiceError(e.name === 'TimeoutError' ? 'meInvoice không trả lời kịp' : 'Không kết nối được meInvoice', false); }
  const t = await r.text().catch(() => ''); let d; try { d = low(JSON.parse(t)); } catch { d = null; } return { s: r.status, d };
}
const device = () => createHmac('sha256', E.MEINVOICE_CLIENT_SECRET).update('resort-portal|' + E.MEINVOICE_TAXCODE + '|' + E.MEINVOICE_USER).digest('hex').slice(0, 32);
const keep = r => { const v = typeof r.d?.data === 'string' ? r.d.data : r.d?.data?.accesstoken || ''; if (r.s !== 200 || r.d?.success === false || !v) return ''; token = { v, until: Date.now() + 12 * 36e5 }; twofa = null; return v; };
// Token của MISA dùng được 14 ngày và chỉ được lấy 10 lần mỗi phút, nên giữ lại dùng chung.
export async function login(force) {
  if (token && !force && token.until > Date.now()) return token.v; const c = config(); if (!c.ready) throw new InvoiceError(c.problem || 'Chưa khai đủ thông tin meInvoice trong .env', true);
  let r; try { r = await http('/invoice/token', { taxcode: E.MEINVOICE_TAXCODE, username: E.MEINVOICE_USER, password: E.MEINVOICE_PASS, deviceId: device() }, { secret: true }); } catch (e) { throw new InvoiceError(e.message, true); }
  const v = keep(r); if (v) return v; token = null; if (/^TwoFactorAuthen/i.test(r.d?.errorcode || '')) { const x = r.d.customdata?.data; twofa = { user: x?.user?.id || '', app: !!x?.default?.appauthenticator }; throw new InvoiceError('Tài khoản meInvoice cần mã xác thực hai lớp. Mở thẻ Kết nối và bấm Kiểm tra kết nối để nhập mã.', true, '2fa'); }
  throw new InvoiceError(`Đăng nhập meInvoice không thành công${why(r.d) ? ': ' + why(r.d) : ` (${r.s})`}`, true);
}
export async function otp(code) {
  if (!twofa?.user) throw new InvoiceError('Bấm Kiểm tra kết nối trước để nhận mã', true); const r = await http('/invoice/token/2fa', { UserID: twofa.user, DeviceID: device(), Remember: true, Code: code, TaxCode: E.MEINVOICE_TAXCODE, HasAuthenticator: twofa.app, UserName: E.MEINVOICE_USER }, { secret: true });
  if (!keep(r)) throw new InvoiceError(`Mã xác thực không được chấp nhận${why(r.d) ? ': ' + why(r.d) : ''}`, true);
}
async function call(path, body, method) { const go = async f => http(path, body, { auth: await login(f), method }); let r = await go(false); if (r.s === 401 || STALE.test(r.d?.errorcode || '')) r = await go(true); return r; }
// Thử kết nối: đăng nhập, ký hiệu có trong danh sách mẫu, và có chữ ký số từ xa nếu ký kiểu 2.
export async function check(year, fresh) {
  await login(!fresh); const c = config(), same = s => s.slice(0, 2) + s.slice(4), t = await call(`/invoice/templates?invoiceWithCode=${c.withCode}&ticket=false&year=${year}`, null, 'GET'); if (t.s !== 200 || t.d?.success === false || !Array.isArray(t.d?.data)) throw new InvoiceError('Đăng nhập được nhưng không lấy được mẫu hóa đơn' + (why(t.d) ? ': ' + why(t.d) : ''), true);
  const list = t.d.data.filter(x => !x.inactive).map(x => String(x.invseries || '').toUpperCase()).filter(Boolean); if (!list.some(s => same(s) === same(c.series))) throw new InvoiceError(`Đăng nhập được nhưng không có mẫu ký hiệu ${c.series}. ${list.length ? 'Đang có: ' + list.slice(0, 10).join(', ') : 'Tài khoản chưa có mẫu nào'}`, true);
  if (c.signType === 2) { const k = await call('/invoice/get-certificates', null, 'GET'); if (k.s !== 200 || k.d?.success === false) throw new InvoiceError('Không kiểm tra được chữ ký số' + (why(k.d) ? ': ' + why(k.d) : ''), true); if (Array.isArray(k.d?.data) && !k.d.data.length) throw new InvoiceError('Đăng nhập được nhưng đơn vị chưa có chữ ký số từ xa (HSM hoặc MISA eSign), nên chưa phát hành được kiểu ký 2', true); }
}
const S = ['', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
export function words(n) {
  if (!n) return 'Không đồng.'; const three = (x, full) => { const a = Math.floor(x / 100), b = Math.floor(x / 10) % 10, c = x % 10, o = []; if (a || full) o.push((S[a] || 'không') + ' trăm'); if (b > 1) o.push(S[b] + ' mươi'); else if (b === 1) o.push('mười'); else if (c && (a || full)) o.push('lẻ'); if (c) o.push(c === 1 && b > 1 ? 'mốt' : c === 5 && b ? 'lăm' : S[c]); return o.join(' '); };
  const unit = ['', ' nghìn', ' triệu'], big = (x, full) => { const o = []; for (let i = 2; i >= 0; i--) { const p = Math.floor(x / 1000 ** i) % 1000; if (p) o.push(three(p, full || o.length > 0) + unit[i]); } return o.join(' '); }, hi = Math.floor(n / 1e9), lo = n % 1e9, t = [hi ? big(hi, false) + ' tỷ' : '', lo ? big(lo, hi > 0) : ''].filter(Boolean).join(' '); return t[0].toUpperCase() + t.slice(1) + ' đồng.';
}
const text = v => String(v ?? '').replace(/\p{Extended_Pictographic}|\u200d|\ufe0f/gu, '').replace(/\s+/g, ' ').trim() || null;
export function payload(v) {
  const c = config(), name = r => r + '%', rates = {}; for (const l of v.lines) { const x = rates[l.rate] ??= { net: 0, vat: 0 }, k = l.type === 3 ? -1 : 1; x.net += k * l.net; x.vat += k * l.vat; } const cut = v.lines.filter(l => l.type === 3).reduce((s, l) => s + l.net, 0); let n = 0;
  return { RefID: v.ref, InvSeries: c.series, InvDate: v.day, CurrencyCode: 'VND', ExchangeRate: 1, PaymentMethodName: v.pay_method, IsInvoiceSummary: false, IsSendEmail: false, BuyerLegalName: text(v.buyer_unit) || (v.buyer_tax ? text(v.buyer_name) : null), BuyerTaxCode: text(v.buyer_tax), BuyerAddress: text(v.buyer_address), BuyerFullName: text(v.buyer_name), BuyerPhoneNumber: text(v.buyer_phone), BuyerEmail: text(v.buyer_email),
    // Theo công thức của MISA, tổng tiền bán hàng đã trừ các dòng chiết khấu (ItemType 3)
    TotalSaleAmountOC: v.net, TotalSaleAmount: v.net, TotalDiscountAmountOC: cut, TotalDiscountAmount: cut, TotalAmountWithoutVATOC: v.net, TotalAmountWithoutVAT: v.net, TotalVATAmountOC: v.vat, TotalVATAmount: v.vat, TotalAmountOC: v.gross, TotalAmount: v.gross, TotalAmountInWords: words(v.gross),
    OriginalInvoiceDetail: v.lines.map((l, i) => ({ ItemType: l.type, SortOrder: l.type === 3 ? null : ++n, LineNumber: i + 1, ItemName: text(l.name), UnitName: l.type === 3 ? null : text(l.unit), Quantity: l.type === 3 ? 0 : l.qty, UnitPrice: l.type === 3 ? 0 : Math.round(l.net / l.qty * 100) / 100, AmountOC: l.net, Amount: l.net, DiscountRate: 0, DiscountAmountOC: 0, DiscountAmount: 0, AmountWithoutVATOC: l.net, AmountWithoutVAT: l.net, VATRateName: name(l.rate), VATAmountOC: l.vat, VATAmount: l.vat })),
    TaxRateInfo: Object.entries(rates).map(([r, x]) => ({ VATRateName: name(r), AmountWithoutVATOC: x.net, VATAmountOC: x.vat })), OptionUserDefined: { MainCurrency: 'VND', AmountDecimalDigits: '0', AmountOCDecimalDigits: '0', UnitPriceOCDecimalDigits: '2', UnitPriceDecimalDigits: '2', QuantityDecimalDigits: '2', CoefficientDecimalDigits: '2', ExchangRateDecimalDigits: '0' } };
}
const done = x => ({ series: String(x.invseries || ''), number: String(x.invno || ''), lookup: String(x.transactionid || ''), cqt: String(x.invoicecode || x.invcode || '') });
async function send(v) {
  const r = await call('/invoice/publishing', { SignType: config().signType, InvoiceData: [payload(v)], PublishInvoiceData: null }), x = find(r.d?.publishinvoiceresult, v.ref), bad = x?.errorcode ? x : r.d?.errorcode ? r.d : null;
  if (bad) throw new InvoiceError(why(bad), !UNSURE.test(bad.errorcode), bad.errorcode); if (x && r.s === 200 && (x.transactionid || x.invno)) return done(x);
  if (r.s >= 400 && r.s < 500 && r.s !== 408) throw new InvoiceError(why(r.d) || `meInvoice từ chối yêu cầu (${r.s})`, true); throw new InvoiceError('meInvoice trả lời không rõ kết quả', false);
}
// MISA bắt buộc gửi tuần tự theo từng ký hiệu; lỗi số không liên tục thì chờ rồi gửi lại cùng RefID.
export function publish(v) {
  if (v.lines.length > 400) return Promise.reject(new InvoiceError('Hóa đơn quá 400 dòng, hãy tách thành nhiều hóa đơn', true));
  const p = lane.then(async () => { await login(); try { return await send(v); } catch (e) { if (e.code !== 'InvoiceNumberNotCotinuous') throw e; await sleep(PAUSE); return send(v); } }); lane = p.catch(() => {}); return p;
}
// Trả về null nếu meInvoice chưa có hóa đơn này
export async function status(v) {
  const c = config(), s = (v.series || c.series).toUpperCase(), r = await call(`/invoice/status?inputType=2&invoiceWithCode=${s[1] === 'C'}&invoiceCalcu=${s[4] === 'M'}`, [v.ref]); if (r.s !== 200 || r.d?.success === false) throw new InvoiceError(why(r.d) || `Không tra được trạng thái (${r.s})`, false);
  const x = find(r.d?.data, v.ref); if (!x) { if (Array.isArray(r.d?.data) && !r.d.data.length) return null; throw new InvoiceError('meInvoice trả lời không rõ kết quả', false); } if (x.publishstatus != null && +x.publishstatus !== 1) throw new InvoiceError('meInvoice đang xử lý hóa đơn này, chờ vài giây rồi kiểm tra lại', false);
  const e = +x.einvoicestatus, f = +x.refinvoicestatus, tax = ['Chưa gửi cơ quan thuế', 'Đã gửi cơ quan thuế', 'Cơ quan thuế chấp nhận', 'Cơ quan thuế từ chối', 'Thông điệp gửi thuế không hợp lệ'][x.sendtaxstatus ?? -1] || ''; return { ...done(x), deleted: e === 2, reason: 'Đã hủy trên meInvoice', tax: [e === 1 && f === 3 ? 'Đã bị thay thế trên meInvoice' : e === 1 && f === 5 ? 'Đã bị điều chỉnh trên meInvoice' : '', tax].filter(Boolean).join(', ') };
}

// Danh mục quyền. Vai trò gom nhiều quyền; từng tài khoản có thể được thêm hoặc bớt quyền so với vai trò.
export const CATALOG = [
  ['Golf', [['golf.view', 'Xem lịch tee và đặt golf'], ['golf.book', 'Đặt, sửa, đổi giờ, hủy, khóa tee'], ['golf.operate', 'Check-in, ra sân, caddie, xe điện, dịch vụ'], ['golf.pay', 'Thu tiền và thanh toán golf']]],
  ['Khách hàng golf', [['crm.view', 'Xem khách hàng, hội viên, đại lý'], ['crm.edit', 'Thêm, sửa khách hàng, thẻ, đại lý']]],
  ['Giải đấu', [['tour.view', 'Xem giải đấu và kết quả'], ['tour.edit', 'Tạo giải, đăng ký, xếp giờ, nhập điểm']]],
  ['Bảo trì sân', [['maint.view', 'Xem kế hoạch, tiến độ, vật tư'], ['maint.work', 'Cập nhật tiến độ, ghi vật tư đã dùng'], ['maint.edit', 'Lập kế hoạch, quản lý nhân sự và kho']]],
  ['Voucher golf', [['voucher.manage', 'Tạo lô, xem mã, đổi và hủy mã'], ['voucher.approve', 'Duyệt lô voucher']]],
  ['Bán hàng golf', [['pos.sell', 'Bán hàng, cho thuê, thu tiền tại quầy'], ['pos.stock', 'Quản lý mặt hàng, nhập xuất kho']]],
  ['Khách sạn', [['hotel.view', 'Xem lịch phòng và thông tin khách'], ['hotel.book', 'Đặt, sửa, hủy, khóa phòng'], ['hotel.checkin', 'Nhận phòng, trả phòng, thêm dịch vụ'], ['hotel.pay', 'Thu tiền phòng'], ['hotel.hk', 'Cập nhật dọn phòng']]],
  ['Nhà hàng', [['food.view', 'Xem bàn và thực đơn'], ['food.reserve', 'Đặt bàn, sửa, hủy đặt bàn'], ['food.order', 'Mở bàn, gọi món, chuyển và gộp bàn'], ['food.pay', 'Thu tiền, ghi nợ về phòng hoặc golf'], ['food.void', 'Hủy hóa đơn, hủy món bếp đã làm'], ['food.kitchen', 'Màn hình bếp'], ['food.bar', 'Màn hình bar']]],
  ['Phân tích', [['analytics.golf', 'Phân tích golf'], ['analytics.hotel', 'Phân tích khách sạn'], ['analytics.food', 'Phân tích nhà hàng']]],
  ['Tài chính', [['finance.view', 'Xem doanh thu và báo cáo'], ['finance.export', 'Xuất Excel cho MISA'], ['finance.sync', 'Sửa tài khoản kế toán, gửi chứng từ sang AMIS'], ['finance.refund', 'Hoàn tiền, hủy đặt chỗ có cọc'], ['deposits.view', 'Xem sổ đặt cọc']]],
  ['Hóa đơn điện tử', [['invoice.view', 'Xem hóa đơn điện tử'], ['invoice.edit', 'Lập và sửa hóa đơn nháp'], ['invoice.issue', 'Phát hành, hủy, sửa thuế suất']]],
  ['Quản trị', [['settings.golf', 'Cài đặt golf'], ['settings.hotel', 'Cài đặt khách sạn'], ['settings.food', 'Cài đặt nhà hàng'], ['users.manage', 'Quản lý người dùng, vai trò, nhật ký']]]
];
export const PERMS = CATALOG.flatMap(g => g[1].map(p => p[0]));
const by = (...k) => PERMS.filter(p => k.some(x => p === x || p.startsWith(x + '.')));
export const ROLES = {
  admin: ['Quản trị', PERMS], letan: ['Lễ tân', by('golf', 'crm', 'pos.sell', 'tour', 'hotel', 'food', 'analytics', 'finance.refund', 'deposits', 'invoice.view', 'invoice.edit')], golf: ['Điều hành golf', by('golf', 'crm', 'pos.sell', 'tour', 'analytics.golf', 'finance.refund', 'invoice.view', 'invoice.edit')],
  phucvu: ['Phục vụ', by('food.view', 'food.reserve', 'food.order', 'food.pay', 'analytics.food')], buongphong: ['Buồng phòng', ['hotel.hk']], ketoan: ['Kế toán', by('crm.view', 'golf.view', 'analytics', 'finance.view', 'finance.export', 'finance.sync', 'deposits', 'invoice')], bep: ['Bếp và bar', ['food.kitchen', 'food.bar']], baotri: ['Bảo trì sân', by('maint')]
};

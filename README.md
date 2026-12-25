# Resort Portal

Phần mềm quản lý resort, trọng tâm là golf: đặt tee, check-in, thu tiền theo túi gậy, caddie, xe điện, giải đấu, bảo trì sân, bán hàng; kèm khách sạn, nhà hàng, hóa đơn điện tử và kết nối kế toán MISA.

Backend Node.js + PostgreSQL (thư viện duy nhất: `pg`), giao diện HTML/CSS/JavaScript thuần, không cần bước build.

## Chạy nhanh bằng Docker (nên dùng)

Cần cài [Docker Desktop](https://www.docker.com/products/docker-desktop/) và mở nó lên. Không cần cài Node.js hay PostgreSQL.

```bash
git clone git@github.com:chickz-ecom/golf-portal.git
cd golf-portal
docker compose up -d --build
```

Mở http://localhost:4620. Lần đầu mất vài phút để tải và tạo dữ liệu mẫu.

### Đăng nhập

Mật khẩu chung của các tài khoản mẫu là giá trị `demoPassword` trong `seed.json`.

| Tài khoản | Vai trò | Dùng để thử |
| --- | --- | --- |
| `admin` | Quản trị | Toàn bộ chức năng |
| `golf` | Điều hành golf | Lịch tee, check-in, caddie, thu tiền golf |
| `letan` | Lễ tân | Đặt golf, phòng, bàn |
| `phucvu` | Phục vụ | Mở bàn, gọi món |
| `buongphong` | Buồng phòng | Dọn phòng |
| `ketoan` | Kế toán | Báo cáo, hóa đơn, kết nối MISA |

### Lệnh hay dùng

| Việc | Lệnh |
| --- | --- |
| Xem log | `docker compose logs -f app` |
| Dừng, giữ dữ liệu | `docker compose down` |
| Chạy lại | `docker compose up -d` |
| Cập nhật bản mới | `git pull` rồi `docker compose up -d --build` |
| Sao lưu | `docker compose exec -T db pg_dump -U resort_portal -Fc resort_portal > resort.dump` |
| Xóa sạch, làm lại từ đầu | `docker compose down -v` (mất toàn bộ dữ liệu) |

## Chạy không dùng Docker

Cần Node.js 22.13 trở lên và PostgreSQL 13 trở lên.

1. Tạo database. Mở `psql` bằng tài khoản quản trị PostgreSQL rồi chạy, thay `MAT_KHAU` bằng mật khẩu của bạn (chỉ dùng chữ và số):

   ```sql
   CREATE ROLE resort_portal LOGIN PASSWORD 'MAT_KHAU';
   CREATE DATABASE resort_portal OWNER resort_portal;
   ```

2. Tạo file cấu hình:

   ```bash
   cp .env.example .env
   ```

   Mở `.env`, sửa dòng `DATABASE_URL`:

   ```
   DATABASE_URL=postgres://resort_portal:MAT_KHAU@127.0.0.1:5432/resort_portal
   ```

3. Cài thư viện và chạy:

   ```bash
   npm install
   npm start
   ```

Mở http://127.0.0.1:4620. Lần chạy đầu tự tạo bảng và dữ liệu mẫu. Dừng bằng Ctrl+C. Sửa file trong `public/` chỉ cần tải lại trang; sửa file khác phải khởi động lại.

## Cấu hình

Mọi thiết lập nằm trong `.env`, có chú thích ở `.env.example`. Không đưa `.env` lên git.

| Biến | Ý nghĩa |
| --- | --- |
| `DATABASE_URL` | Kết nối PostgreSQL, chỉ dùng khi không chạy Docker |
| `PORT`, `HOST` | Cổng và địa chỉ khi không chạy Docker, mặc định `4620` và `127.0.0.1` |
| `APP_PORT`, `DB_PASSWORD` | Cổng và mật khẩu database khi chạy Docker. Đặt mật khẩu trước lần chạy đầu |
| `NO_DEMO=1` | Lần chạy đầu chỉ tạo danh mục, không tạo dữ liệu mẫu |
| `NODE_ENV`, `ADMIN_PASSWORD` | Dùng khi chạy thật, xem bên dưới |
| `MEINVOICE_*`, `AMIS_*` | Kết nối MISA, để trống thì không gửi gì ra ngoài |

## Lỗi thường gặp

| Hiện tượng | Cách xử lý |
| --- | --- |
| `Cannot connect to the Docker daemon` | Mở Docker Desktop, đợi chạy xong rồi thử lại |
| `port is already allocated` hoặc `EADDRINUSE` | Cổng 4620 đang bận. Docker: đặt `APP_PORT=4700` trong `.env`. Không Docker: đặt `PORT=4700`. Rồi mở cổng 4700 |
| `password authentication failed` | Sai mật khẩu trong `DATABASE_URL`. Với Docker: đã đổi `DB_PASSWORD` sau lần chạy đầu, hãy đặt lại mật khẩu cũ |
| `Thiếu DATABASE_URL` | Chưa tạo file `.env` (bước 2) |
| `Permission denied (publickey)` khi clone | Tài khoản GitHub chưa có quyền vào repo hoặc chưa thêm khóa SSH |

## Phân quyền

Mục Người dùng gồm tài khoản, vai trò và nhật ký. Vai trò là bộ quyền mẫu; mỗi tài khoản có thể thêm hoặc bớt quyền so với vai trò.
Danh mục quyền ở `permissions.js`. Máy chủ kiểm tra quyền ở mọi yêu cầu, quyền vừa đổi có hiệu lực ngay.
Không ai cấp được quyền cao hơn quyền mình đang có. Vai trò Quản trị luôn đủ quyền.

## File

| File | Nội dung |
| --- | --- |
| `schema.sql` | Bảng PostgreSQL |
| `db.js` | Kết nối, giao dịch |
| `server.js` | API khách sạn, nhà hàng, báo cáo, người dùng |
| `golf.js` | Lịch tee, đặt golf, giá, doanh thu golf |
| `golf-desk.js` | Check-in, thu tiền theo túi gậy và đại lý, flight, nốt caddie, báo cáo golf |
| `pos.js` | Bán hàng, cho thuê, nhập xuất kho |
| `invoice.js`, `meinvoice.js` | Hóa đơn điện tử; kết nối MISA meInvoice |
| `acc.js`, `amis.js` | Chứng từ kế toán, Excel cho MISA SME; kết nối AMIS Kế toán |
| `tour.js` | Giải đấu: đăng ký, xếp giờ, điểm |
| `maint.js` | Bảo trì sân: vật tư, kế hoạch, tiến độ |
| `voucher.js` | Lô voucher, duyệt, mã và dùng voucher |
| `kitchen.js` | Gửi món vào bếp, bar và trạng thái từng món |
| `crm.js`, `entities.js` | Khách hàng, hội viên, đại lý, giá riêng; khai báo trường của từng danh mục |
| `seed.js`, `seed.json` | Danh mục và dữ liệu mẫu |
| `public/app.js`, `public/ext.js` | Giao diện chung và các trang golf bổ sung |

## Lệnh khác

- `npm test`: cần `DATABASE_URL` trong `.env`; chạy kiểm thử trong một schema tạm rồi xóa, không đụng dữ liệu đang dùng.
- `npm run backup`: sao lưu ra `backups/`. Khôi phục bằng `pg_restore`.

## Chạy thật

Dùng database trống, đặt `NODE_ENV=production` và `ADMIN_PASSWORD` (từ 10 ký tự) cho lần chạy đầu: hệ thống chỉ tạo danh mục và tài khoản `admin`, không có dữ liệu mẫu.
Cookie khi đó chỉ gửi qua HTTPS, nên cần Caddy hoặc Nginx phía trước. Chỉ chạy một tiến trình máy chủ. Kiểm tra lại giá trong `seed.json` trước khi chạy.

## Thu tiền golf

Mỗi túi gậy là một phiếu riêng. Doanh thu ghi nhận khi túi đó thanh toán xong. Nếu đại lý trả phí sân, phần này ghi vào mã đại lý (DL...) và theo dõi nợ ở Thanh toán > Đại lý trả.
Tiền cọc chung của đoàn trừ vào túi được chọn; túi cuối cùng của đoàn phải dùng hoặc hoàn hết cọc.

## Bán hàng và kho

Bốn quầy: Kiosk, Proshop, Sân tập, Thuê gậy. Đơn ghi vào túi gậy tính doanh thu khi túi thanh toán; đơn thu tiền ngay tính doanh thu lúc bán.
Tồn kho luôn bằng tổng các phiếu kho. Giá vốn tính bình quân sau mỗi lần nhập. Đồ cho thuê trừ kho khi giao và cộng lại khi trả.
Tài khoản doanh thu của hàng hóa và dịch vụ sửa ở Kết nối kế toán > Tài khoản. Phiếu nhập kho và giá vốn chưa có trong file xuất.

## Bếp và bar

Mỗi món trong thực đơn có nơi làm: Bếp, Bar hoặc Không cần làm. Món chỉ vào bếp khi nhân viên bấm gửi. Món đã gửi không bớt thẳng trên hóa đơn mà phải hủy kèm lý do; bếp đã bắt đầu làm thì cần quyền hủy.
Màn hình bếp và bar tự làm mới mỗi 5 giây.

## Voucher golf

Lô voucher phải được duyệt mới sinh mã. Người tạo không tự duyệt lô của mình, trừ vai trò Quản trị. Mỗi túi gậy dùng một mã.
Số tiền giảm được chốt lúc túi thanh toán và trừ vào doanh thu golf. File MISA ghi khoản giảm là Nợ 5211, Có 131 (sửa tài khoản ở Kết nối kế toán > Tài khoản).

## Giải đấu và bảo trì sân

Xếp giờ giải đấu tạo một đặt golf với nguồn "Giải đấu", nên check-in và thu tiền như khách thường. Phí sân riêng của giải không đổi khi check-in.
Tee khóa với lý do bắt đầu bằng mã giải (GG...) chỉ người chơi của giải đó mới xếp vào được.
Tồn vật tư bằng tổng các phiếu kho. Một nhân sự không nhận hai việc trùng giờ. Tiền vật tư bảo trì chưa đưa vào file MISA.

## Hóa đơn điện tử

Giá bán được hiểu là đã gồm thuế GTGT, nên tổng hóa đơn bằng số tiền khách trả. Thuế suất theo nhóm và theo ngày hoàn thành dịch vụ, sửa ở Hóa đơn điện tử > Thuế suất. Kế toán phải xác nhận bảng thuế trước khi phát hành.

Kết nối meInvoice viết theo tài liệu chính thức https://developer.misa.vn/products-openapi/MEINVOICE và **chưa thử với tài khoản thật**. Các bước bật:

1. Ở developer.misa.vn: đăng nhập MISA ID, tạo ứng dụng, gửi yêu cầu tích hợp meInvoice, nhận Client ID và Client Secret. Hỏi MISA để được cấp tài khoản thử (sandbox).
2. Điền các dòng `MEINVOICE_*` trong `.env` theo `.env.example`, khởi động lại máy chủ.
3. Bấm Kiểm tra kết nối ở thẻ Kết nối. Nếu đạt, phát hành thử đủ loại: có mã số thuế, khách lẻ, có chiết khấu, nhiều thuế suất. Kế toán xem lại trên app3.meinvoice.vn, nhất là dòng chiết khấu.
4. Khi đã đạt mới thay bằng thông tin tài khoản thật và đổi `MEINVOICE_ENV=production`. MISA dùng chung một địa chỉ cho thử và thật, nên thông tin tài khoản quyết định hóa đơn là thật hay thử.

Nếu mất kết nối khi đang gửi, hóa đơn chuyển sang "Chưa rõ kết quả" và phải bấm Kiểm tra lại trước khi gửi lại, để không phát hành trùng. Hủy, thay thế, điều chỉnh làm trên meInvoice.

## Kết nối kế toán

Menu Kết nối kế toán gom doanh thu và tiền thu chi thành chứng từ, theo cùng cách tính thuế với hóa đơn điện tử. Hai đường dùng chung số liệu, chọn một:

- **MISA SME**: tải từng file Excel (danh mục, bán hàng, phiếu thu chi, tiền gửi, nghiệp vụ khác) rồi nhập ở từng phân hệ. Tên cột đặt theo mẫu thường gặp của MISA, **chưa đối chiếu với file mẫu của bản đang dùng**; MISA cho ghép cột khi nhập.
- **AMIS Kế toán**: đẩy qua API theo https://developer.misa.vn/products-openapi/AMISKT, điền `AMIS_*` trong `.env`. **Chưa thử với tài khoản thật**; nên thử trên bộ dữ liệu thử của AMIS trước.

Không dùng cả hai đường cho cùng một ngày, doanh thu sẽ bị ghi hai lần. Nếu meInvoice đang tự đồng bộ hóa đơn sang AMIS thì cũng phải tắt một bên.

Tài khoản, mã hàng, cách gộp (theo ngày hoặc từng phiếu) sửa ở thẻ Tài khoản; mặc định nằm ở `DEF` trong `acc.js` và cần kế toán xác nhận. Doanh thu ghi theo ngày khách tất toán. Tiền giữ cọc khi khách hủy vào 711, không tính thuế GTGT. Chưa hạch toán: thuế tiêu thụ đặc biệt của phí sân golf và bia rượu, giá vốn và tồn kho, phí ngân hàng khi quẹt thẻ.

File Xuất Excel đối chiếu ở Báo cáo doanh thu gồm Doanh thu, Thu chi tiền, Cấn trừ cọc, dùng để kế toán soát số, không dùng để nhập.


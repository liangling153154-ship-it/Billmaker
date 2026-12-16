# Connector MCP cho Sen's Billmaker

Máy chủ MCP từ xa (Streamable HTTP, không giữ phiên) để Claude đọc/ghi dữ liệu Billmaker,
xuất hóa đơn PNG/PDF giống hệt nút "Tải PNG" trên web, và kiểm tra phòng trống.

| Tool | Loại | Ghi chú |
|---|---|---|
| `xuat_hoa_don` | đọc (+ ghi nếu `mark_sent`) | PNG/PDF, trả ảnh + link `/files/<token>` hết hạn sau 15 phút |
| `kiem_tra_phong_trong` | đọc | đối chiếu `database lịch` với hóa đơn Billmaker |
| `tim_khach`, `xem_hoa_don`, `khach_sap_den`, `lich_xe_may`, `tong_ket_thang` | đọc | |
| `tao_hoa_don`, `sua_hoa_don`, `ghi_thanh_toan` | ghi | mặc định `dry_run=true`; mỗi lần ghi thật có một dòng `mcp_audit` |

Mọi phép tính tiền dùng chung `../billing.js` với web (vi.html, en.html, xe.html), nên con số luôn khớp web.

## Biến môi trường (chỉ đặt trong Railway Variables)

Repo đang công khai: **không commit giá trị thật, không commit file `.env`.**

| Biến | Giá trị |
|---|---|
| `SEN_SUPABASE_URL` | `https://hqomllgssmutrqtguedh.supabase.co` |
| `SEN_SERVICE_KEY` | service_role key (secret) của project hqomllgssmutrqtguedh |
| `LICH_SUPABASE_URL` | `https://uziotwcaflxfxonnaqko.supabase.co` |
| `LICH_SERVICE_KEY` | service_role key của project uziotwcaflxfxonnaqko (connector chỉ đọc) |
| `BILLMAKER_URL` | địa chỉ GitHub Pages của web, có `/` cuối, ví dụ `https://liangling153154-ship-it.github.io/Billmaker/` |
| `PUBLIC_BASE_URL` | domain Railway của connector, không có `/` cuối |
| `ADMIN_PASSWORD` | mật khẩu đăng nhập khi kết nối connector |
| `TOKEN_SECRET` | chuỗi ngẫu nhiên ≥ 32 ký tự, ví dụ `openssl rand -base64 48` |
| `RAILWAY_DOCKERFILE_PATH` | `mcp/Dockerfile` |

## Triển khai Railway

1. Merge nhánh vào `main` để GitHub Pages có bản web mới (chế độ `&export=1` và `billing.js`).
   Connector mở trang web trên Pages để chụp hóa đơn, nên phải có bản web mới trước.
2. Tạo service từ repo, Root Directory để trống (build từ gốc repo), đặt các biến ở trên.
3. Watch paths: `mcp/**` và `billing.js`.
4. Tạo domain công khai, điền vào `PUBLIC_BASE_URL`, deploy lại.
5. Kiểm tra `https://<domain>/health` trả `ok`.
6. Trong Claude: Settings → Connectors → Add custom connector, URL `https://<domain>/mcp`.
   Claude mở trang đăng nhập, nhập `ADMIN_PASSWORD`.

Chạy thử trên máy: tạo `mcp/.env` (đã bị gitignore), rồi `cd mcp && npm ci && npm run dev`.

## Đăng nhập (OAuth 2.1)

- PKCE + đăng ký client động. Client id, mã cấp quyền, access token, refresh token đều là chuỗi ký bằng
  `TOKEN_SECRET`, nên server không cần lưu gì và token vẫn dùng được sau khi deploy lại.
- Access token hạn 30 ngày; refresh token xoay vòng; mã cấp quyền dùng một lần, hạn 5 phút.
- Sai mật khẩu 5 lần trong 15 phút thì khóa đăng nhập 15 phút.
- **Đăng xuất mọi nơi:** đổi `TOKEN_SECRET` rồi deploy lại. Thu hồi từng token chỉ nhớ trong RAM
  (mất khi khởi động lại), vì vậy đổi `TOKEN_SECRET` là cách chắc chắn.

## Những điểm cần biết

### Ý nghĩa `blocked_days` (ngược với giả định trong đề bài)

Đối chiếu dữ liệu thật: một đặt phòng nhận ngày A, trả ngày B được ghi là
A = `before_1330`, các ngày giữa = `full`, B = `after_1300`.
Ví dụ phòng 104, khách nhận 18/12 trả 21/12: `before_1330` 18/12, `full` 19–20/12, `after_1300` 21/12.

Vì vậy **đêm của ngày D bận khi `block_type` là `full` hoặc `before_1330`**. `after_1300`/`after_1330`
là ngày trả phòng, đêm đó vẫn trống. Logic nằm ở `src/tools/rooms.ts` (`BUSY_TYPES`).

### Ảnh xuất ra

- PNG được tạo bằng chính lệnh html2canvas của nút "Tải PNG" (`window.__exportPNG`), nên giống web từng điểm ảnh
  (đã so 5 kiểu hóa đơn: 0 điểm ảnh khác).
- Chế độ `&export=1` **không ẩn form**: ẩn form làm html2canvas vẽ lệch khoảng 1%. Form chỉ bị ẩn khi xuất PDF
  (và khi phải dùng cách chụp màn hình dự phòng).
- Ở chế độ export, trang không lưu nháp, không đồng bộ, không đổi trạng thái; trình duyệt của connector còn
  chặn mọi request ghi tới Supabase.
- Trước khi trả kết quả, connector đọc lại hóa đơn để chắc `updated_at` và `status` không đổi (`du_lieu_khong_doi`).

### Nội dung chuyển khoản

Hàm `defaultQRNote` của web có `.replace(/s+/g,' ')` (thiếu `\`), nên chữ "s" bị thay bằng khoảng trắng
trong nội dung tự tạo. `billing.js` giữ nguyên lỗi này để ảnh khớp web. Muốn sửa thì sửa một chỗ trong
`billing.js`, cả web và connector sẽ đổi cùng lúc.

### Khác đề bài

- Tham số cơ sở tên là `branch` (`sen` | `hoaan`), không phải `property`, cho khớp cột `branch` của Billmaker.
- Bảng `payments` không có cột `branch`, nên `ghi_thanh_toan` và `tong_ket_thang` xác định cơ sở qua hóa đơn/combo mà khoản thu gắn vào.

### An toàn ghi

- Không xóa cứng. Hủy hóa đơn = đặt `cancelled_at` (`sua_hoa_don` với `huy=true`), khôi phục bằng `huy=false`.
- `sua_hoa_don` ghi thật phải kèm `updated_at_xem_truoc` lấy từ lần dry run, và chỉ ghi khi `updated_at` chưa đổi,
  để không đè lên chỉnh sửa trên web.
- Bảng `mcp_audit` (migration `supabase/010_mcp_audit.sql`) bật RLS, không có policy: chỉ service key ghi được.
- Connector không ghi `database lịch` (`ical_sources`, `sync_log`, `hourly_open_overrides`, ...).
- Giới hạn: khoảng 60 lần gọi/phút, tối đa 2 lần render cùng lúc.

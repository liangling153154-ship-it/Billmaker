-- 010: nhật ký ghi của connector MCP (mcp/).
-- Mỗi lần connector ghi thật (tạo / sửa / hủy hóa đơn, ghi thu tiền, đánh dấu đã gửi) thêm một dòng.
-- Số điện thoại trong input / before / after đã bị che trước khi ghi.
-- Bật RLS và không có policy nào: key publishable của web không đọc, không ghi được bảng này;
-- chỉ service key (connector trên Railway) dùng được.

create table if not exists mcp_audit (
  id     bigint generated always as identity primary key,
  at     timestamptz not null default now(),
  tool   text not null,
  input  jsonb,
  ref    text,
  before jsonb,
  after  jsonb,
  ok     boolean not null default true,
  error  text
);
create index if not exists mcp_audit_at  on mcp_audit (at desc);
create index if not exists mcp_audit_ref on mcp_audit (ref);

alter table mcp_audit enable row level security;
revoke all on mcp_audit from anon, authenticated;

// Cấu hình đọc từ biến môi trường (Railway Variables). Không có giá trị mặc định cho bí mật.
function need(name: string): string {
  const v = process.env[name];
  if (!v || !v.trim()) throw new Error(`Thiếu biến môi trường ${name}`);
  return v.trim();
}

const tokenSecret = need('TOKEN_SECRET');
if (tokenSecret.length < 32) throw new Error('TOKEN_SECRET phải dài ít nhất 32 ký tự');

export const cfg = {
  port: Number(process.env.PORT || 8080),
  senUrl: need('SEN_SUPABASE_URL'),
  senKey: need('SEN_SERVICE_KEY'),
  lichUrl: need('LICH_SUPABASE_URL'),
  lichKey: need('LICH_SERVICE_KEY'),
  // GitHub Pages của Billmaker, có dấu / ở cuối
  billmakerUrl: need('BILLMAKER_URL').replace(/\/*$/, '/'),
  // domain Railway, không có dấu / ở cuối
  publicBase: need('PUBLIC_BASE_URL').replace(/\/+$/, ''),
  adminPassword: need('ADMIN_PASSWORD'),
  tokenSecret,
  fileTtlMs: 15 * 60 * 1000,
  tokenTtlSec: 30 * 24 * 3600,
  maxCallsPerMinute: 60,
  maxConcurrentRenders: 2,
};

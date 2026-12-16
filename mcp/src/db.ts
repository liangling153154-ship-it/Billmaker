// Hai database Supabase (service key, chỉ ở server) và các hàm nhỏ dùng chung.
import { createClient } from '@supabase/supabase-js';
import { cfg } from './config.js';

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
/** database_seninvoice: khách, hóa đơn, thu tiền, combo, việc */
export const sen = createClient(cfg.senUrl, cfg.senKey, opts);
/** database lịch: phòng, ngày bị chặn, đơn theo giờ (chỉ đọc) */
export const lich = createClient(cfg.lichUrl, cfg.lichKey, opts);

/** Lỗi hiển thị nguyên văn cho người dùng (không lộ chi tiết kỹ thuật). */
export class UserError extends Error {}

/** Chạy một truy vấn supabase, ném lỗi gọn nếu hỏng. */
export async function q<T = any>(p: PromiseLike<{ data: T | null; error: any }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error('Lỗi database: ' + (error.message || error.code || 'không rõ'));
  return data as T;
}

/** Lấy hết các dòng, mỗi lần 1000 dòng (PostgREST giới hạn số dòng mỗi lần). Truy vấn phải có order ổn định. */
export async function all<T = any>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const page = await q<T[]>(build(from, from + 999));
    out.push(...page);
    if (page.length < 1000) return out;
    if (from > 200000) throw new Error('Quá nhiều dòng');
  }
}

export type Branch = 'sen' | 'hoaan';

/** Hôm nay theo giờ Việt Nam, dạng YYYY-MM-DD. */
export function todayVN(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** Chữ thường, bỏ dấu, gộp khoảng trắng: để tìm "nguyen van a" ra "Nguyễn Văn A". */
export function normText(s: unknown): string {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Giống hàm norm_phone trong database: chỉ còn chữ số, 84 + 9 số đổi thành 0 + 9 số. */
export function normPhone(p: unknown): string {
  const d = String(p ?? '').replace(/\D/g, '');
  return /^84\d{9}$/.test(d) ? '0' + d.slice(2) : d;
}

/** Che số điện thoại trước khi ghi log: 0912345678 → 091****678. */
export function maskPhone(v: unknown): string {
  const s = String(v ?? '');
  const d = s.replace(/\D/g, '');
  if (d.length < 6) return s ? '***' : '';
  return d.slice(0, 3) + '*'.repeat(d.length - 6) + d.slice(-3);
}
export function maskDeep(v: any, key = ''): any {
  if (v == null) return v;
  if (/phone|sdt/i.test(key) && (typeof v === 'string' || typeof v === 'number')) return maskPhone(v);
  if (Array.isArray(v)) return v.map(x => maskDeep(x));
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskDeep(x, k)]));
  return v;
}

export const vnd = (n: number) => Math.round(n || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.') + 'đ';

/** Các ngày từ a đến b (cả hai đầu), YYYY-MM-DD. */
export function daysBetween(a: string, b: string): string[] {
  const out: string[] = [];
  const d = new Date(a + 'T00:00:00Z'), end = new Date(b + 'T00:00:00Z');
  while (d <= end) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}
export function addDays(s: string, n: number): string {
  const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
export function monthRange(month: string): [string, string] {
  const first = month + '-01';
  const last = addDays(addDays(first, 32).slice(0, 7) + '-01', -1);
  return [first, last];
}

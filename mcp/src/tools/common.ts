// Phần dùng chung của các tool: tham số, định dạng kết quả, bắt lỗi, giới hạn số lần gọi, truy vấn hay dùng.
import { z } from 'zod';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { cfg } from '../config.js';
import { sen, q, all, UserError, type Branch } from '../db.js';

export const zBranch = z.enum(['sen', 'hoaan']).default('sen').describe("Cơ sở: 'sen' (Sen's Homestay, mặc định) hoặc 'hoaan' (Hòa An)");
export const zDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD');
export const zMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Tháng dạng YYYY-MM');
export const zDryRun = z.boolean().default(true).describe('true (mặc định): chỉ xem trước, không ghi gì. Chỉ ghi thật khi gọi lại với false.');

export const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
export const WRITE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;

/** Kết quả: một dòng tóm tắt tiếng Việt + JSON. */
export function result(summary: string, data: unknown, extra: CallToolResult['content'] = []): CallToolResult {
  return { content: [...extra, { type: 'text', text: summary + '\n' + JSON.stringify(data) }] };
}

// ── giới hạn khoảng 60 lần gọi tool mỗi phút (cả server, vì chỉ một người dùng) ──
const calls: number[] = [];
function rateOk() {
  const now = Date.now();
  while (calls.length && calls[0] < now - 60_000) calls.shift();
  if (calls.length >= cfg.maxCallsPerMinute) return false;
  calls.push(now);
  return true;
}

/** Bọc handler: giới hạn tần suất, log Railway (không có dữ liệu khách), đổi lỗi thành kết quả isError. */
export function wrap<A>(tool: string, fn: (args: A) => Promise<CallToolResult>) {
  return async (args: A): Promise<CallToolResult> => {
    const t0 = Date.now();
    if (!rateOk()) return { isError: true, content: [{ type: 'text', text: `Gọi quá ${cfg.maxCallsPerMinute} lần trong một phút. Đợi một chút rồi thử lại.` }] };
    try {
      const r = await fn(args);
      console.log(`[tool] ${tool} ok ${Date.now() - t0}ms`);
      return r;
    } catch (e) {
      const user = e instanceof UserError;
      console.error(`[tool] ${tool} lỗi ${Date.now() - t0}ms: ${user ? 'người dùng' : (e as Error).message}`);
      return { isError: true, content: [{ type: 'text', text: user ? (e as Error).message : 'Lỗi: ' + (e as Error).message }] };
    }
  };
}

export const INVOICE_COLS = 'id,status,lang,invoice_type,guest,phone,room,checkin,checkout,subtotal,balance,data,customer_id,branch,cancelled_at,deleted_at,created_at,updated_at';

/** Một hóa đơn của cơ sở (kể cả đã hủy / đã xóa: người gọi tự kiểm tra). */
export async function getInvoice(id: string, branch: Branch) {
  const rows = await q<any[]>(sen.from('invoices').select(INVOICE_COLS).eq('id', id).eq('branch', branch).limit(1));
  return rows[0] || null;
}

/** Dòng view bills (tổng, đã thu, còn thu, trạng thái) của một hóa đơn hoặc combo. */
export async function getBill(kind: 'invoice' | 'combo', ref: string, branch: Branch) {
  const rows = await q<any[]>(sen.from('bills').select('*').eq('kind', kind).eq('ref', ref).eq('branch', branch).limit(1));
  return rows[0] || null;
}

/** Sổ thu của một đơn (bỏ dòng đã xóa). */
export async function paymentsOf(kind: 'invoice' | 'combo', ref: string) {
  return q<any[]>(sen.from('payments').select('id,amount,paid_on,account,note,customer_id,created_at')
    .eq(kind === 'invoice' ? 'invoice_id' : 'combo_code', ref).is('deleted_at', null).order('paid_on').order('created_at'));
}
export const sumAmount = (ps: { amount: number | string }[]) => ps.reduce((s, p) => s + Number(p.amount || 0), 0);

/** Toàn bộ dòng bills của cơ sở (có thể lọc thêm). */
export async function billsOf(branch: Branch, filter?: (qb: any) => any) {
  return all<any>((from, to) => {
    let qb: any = sen.from('bills').select('*').eq('branch', branch);
    if (filter) qb = filter(qb);
    return qb.order('kind').order('ref').range(from, to);
  });
}

export const n = (v: unknown) => Math.round(Number(v) || 0);
export function webLink(id: string, lang: string, branch: Branch) {
  return `${cfg.billmakerUrl}${lang === 'en' ? 'en.html' : 'vi.html'}?open=${encodeURIComponent(id)}&cs=${branch}`;
}
export function assertRange(a: string, b: string, maxDays: number, what = 'khoảng ngày') {
  if (b < a) throw new UserError(`Ngày kết thúc phải sau ngày bắt đầu (${what}).`);
  const days = (Date.parse(b) - Date.parse(a)) / 864e5;
  if (days > maxDays) throw new UserError(`${what} tối đa ${maxDays} ngày.`);
}

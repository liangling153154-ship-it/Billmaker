// xuat_hoa_don: trả ảnh PNG (hoặc PDF) của một hóa đơn, giống ảnh nút Tải PNG trên web.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Billing } from '../billing.js';
import { sen, q, UserError, type Branch } from '../db.js';
import { renderInvoice } from '../render.js';
import { saveFile } from '../files.js';
import { audit } from '../audit.js';
import { autoDeposit } from './invoice.js';
import { zBranch, result, wrap, getInvoice, getBill, n } from './common.js';

type Args = { id: string; lang?: 'vi' | 'en'; format: 'png' | 'pdf'; mark_sent: boolean; branch: Branch };

export function registerExport(server: McpServer) {
  server.registerTool('xuat_hoa_don', {
    title: 'Xuất hóa đơn (PNG/PDF)',
    description: 'Xuất file ảnh PNG (mặc định) hoặc PDF của một hóa đơn Billmaker, giống hệt ảnh nút Tải PNG trên web. Xuất file không đổi gì trong dữ liệu. Chỉ khi mark_sent=true mới đánh dấu hóa đơn "đã gửi" (status final) và tự ghi khoản cọc vào sổ thu như web.',
    inputSchema: {
      id: z.string().min(1).describe('Mã hóa đơn (cột id, vd 1796641610280-poj8ub)'),
      lang: z.enum(['vi', 'en']).optional().describe('Mẫu tiếng Việt hay tiếng Anh; mặc định theo ngôn ngữ của hóa đơn'),
      format: z.enum(['png', 'pdf']).default('png'),
      mark_sent: z.boolean().default(false).describe('true: đánh dấu đã gửi khách (status final) và tự ghi cọc như khi bấm Tải PNG trên web. Có ghi dữ liệu.'),
      branch: zBranch,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, wrap('xuat_hoa_don', async (a: Args) => {
    const inv = await getInvoice(a.id, a.branch);
    if (!inv) throw new UserError(`Không tìm thấy hóa đơn ${a.id} ở cơ sở ${a.branch}.`);
    if (inv.deleted_at) throw new UserError(`Hóa đơn ${a.id} đã bị xóa, không xuất.`);
    if (inv.cancelled_at) throw new UserError(`Hóa đơn ${a.id} đã hủy, không xuất. Khôi phục bằng sua_hoa_don (huy: false) nếu cần.`);
    const lang = a.lang || (inv.lang === 'en' || inv.data?.lang === 'en' ? 'en' : 'vi');

    const r = await renderInvoice({ id: a.id, lang, branch: a.branch, format: a.format });
    const data = inv.data || {};
    const fileName = Billing.fileName({ invoice_type: inv.invoice_type, guest: data.guest ?? inv.guest }, lang, a.format);
    const buf = a.format === 'pdf' ? r.pdf! : r.png!;
    const link = await saveFile(buf, fileName, a.format === 'pdf' ? 'application/pdf' : 'image/png');

    // xuất file không được đổi hóa đơn
    const after = await getInvoice(a.id, a.branch);
    const unchanged = after && after.updated_at === inv.updated_at && after.status === inv.status;

    const bill = await getBill('invoice', a.id, a.branch);
    const out: Record<string, any> = {
      file_url: link.file_url, expires_at: link.expires_at, file_name: fileName,
      guest: inv.guest, subtotal: n(inv.subtotal), con_thu: bill ? n(bill.remaining) : null,
      lang, du_lieu_khong_doi: !!unchanged,
    };
    if (!unchanged) out.canh_bao = 'Hóa đơn vừa được sửa (có thể từ web) trong lúc xuất file.';

    if (a.mark_sent) {
      const before = { status: inv.status };
      if (inv.status !== 'final') {
        await q(sen.from('invoices').update({ status: 'final', data: { ...data, status: 'final' } }).eq('id', a.id).eq('branch', a.branch));
      }
      let dep: any = { ghi: 0 };
      if (!Billing.isDepositMode(inv.invoice_type, data.bus_mode))
        dep = await autoDeposit({ kind: 'invoice', ref: a.id, customer_id: inv.customer_id || data.customer_id, deposit: data.deposit });
      out.da_danh_dau_gui = true;
      out.tu_ghi_coc = dep.ghi;
      const warn = await audit({ tool: 'xuat_hoa_don', input: a, ref: a.id, before, after: { status: 'final', tu_ghi_coc: dep.dong || null }, ok: true });
      if (warn) out.canh_bao_log = warn;
    }

    const summary = `Hóa đơn ${inv.guest || a.id} (${fileName}), tổng ${n(inv.subtotal).toLocaleString('vi-VN')}đ` +
      (bill ? `, còn thu ${n(bill.remaining).toLocaleString('vi-VN')}đ` : '') + `. Link tải hết hạn sau 15 phút.` +
      (a.mark_sent ? ' Đã đánh dấu đã gửi' + (out.tu_ghi_coc ? `, tự ghi cọc ${out.tu_ghi_coc.toLocaleString('vi-VN')}đ.` : '.') : '');
    const extra = a.format === 'png' ? [{ type: 'image' as const, data: buf.toString('base64'), mimeType: 'image/png' }] : [];
    return result(summary, out, extra);
  }));
}

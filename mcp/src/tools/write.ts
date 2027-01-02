// Các tool ghi: tao_hoa_don, sua_hoa_don, ghi_thanh_toan.
// Mặc định dry_run = true (chỉ xem trước). Không bao giờ xóa cứng. Mỗi lần ghi thật có một dòng mcp_audit.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Billing } from '../billing.js';
import { sen, q, todayVN, normPhone, UserError, type Branch } from '../db.js';
import { audit } from '../audit.js';
import { zBranch, zDate, zDryRun, WRITE, result, wrap, getInvoice, getBill, paymentsOf, sumAmount, n, webLink } from './common.js';
import { buildPayload, money, type InvoiceFields } from './invoice.js';
import { checkRooms } from './rooms.js';

const zItem = z.object({
  n: z.string().describe('Tên dịch vụ, vd "The Pine Room", "Honda Wave Alpha"'),
  q: z.number().optional().describe('Số lượng, mặc định 1'),
  u: z.string().optional().describe('Đơn vị: đêm, ngày, người, suất…'),
  p: z.number().describe('Đơn giá VND'),
  disc: z.number().min(0).max(100).optional().describe('Giảm giá %'),
  note: z.string().optional(),
  bus: z.object({ co: z.string().optional(), date: z.string().optional(), time: z.string().optional(), from: z.string().optional(), to: z.string().optional(), tk: z.string().optional() })
    .optional().describe('Chỉ hóa đơn vé xe: nhà xe (co), ngày, giờ, điểm đón, điểm trả, loại vé (tk)'),
});
const fieldShape = {
  guest: z.string().optional(),
  phone: z.string().optional(),
  customer_id: z.string().optional().describe('Gắn vào hồ sơ khách có sẵn, vd KH-0120'),
  lang: z.enum(['vi', 'en']).optional().describe('Mẫu hóa đơn tiếng Việt (vi, mặc định) hay tiếng Anh (en, không có QR và vé xe)'),
  invoice_type: z.enum(['full', 'deposit', 'bus']).optional().describe('full: hóa đơn đầy đủ (mặc định); deposit: hóa đơn đặt cọc; bus: vé xe đặt hộ'),
  room: z.string().optional().describe('Chữ tự do, vd "101,103"'),
  checkin: zDate.optional(),
  checkout: zDate.optional(),
  items: z.array(zItem).optional().describe('Các dòng dịch vụ'),
  deposit: z.number().optional().describe('Hóa đơn full: tiền cọc ĐÃ nhận, trừ ra phần còn lại'),
  deposit_pct: z.number().min(1).max(100).optional().describe('Hóa đơn cọc / vé xe đặt cọc: % cần cọc, mặc định 50'),
  bus_mode: z.enum(['pay', 'deposit', 'onbus']).optional().describe('Vé xe: pay thu đủ, deposit đặt cọc theo %, onbus khách trả nhà xe'),
  qr_account: z.enum(['none', 'homestay', 'personal', 'hung', 'hongmai', 'hoaian', 'hoaan']).optional().describe('Tài khoản in QR; mặc định none (Sen) / hoaan (Hòa An)'),
  qr_note: z.string().optional().describe('Nội dung chuyển khoản tự chọn; để trống thì tự tạo như web'),
  note: z.string().optional(),
  rate: z.number().positive().optional().describe('Tỷ giá USD, mặc định 26323'),
};
const FIELD_KEYS = Object.keys(fieldShape) as (keyof InvoiceFields)[];

function pick(o: any): InvoiceFields {
  const f: any = {};
  for (const k of FIELD_KEYS) if (o[k] !== undefined) f[k] = o[k];
  return f;
}
function checkFields(f: InvoiceFields) {
  if (f.lang === 'en' && f.invoice_type === 'bus') throw new UserError('Mẫu tiếng Anh không có hóa đơn vé xe.');
  if (f.checkin && f.checkout && f.checkout <= f.checkin) throw new UserError('checkout phải sau checkin.');
}

/** Kiểm tra phòng trống cho các số phòng ghi trong hóa đơn (bỏ qua chính hóa đơn đang sửa). */
async function roomCheck(p: any, branch: Branch, ignoreInvoiceId?: string) {
  if (p.invoice_type === 'bus' || !p.checkin || !p.checkout || p.checkout <= p.checkin) return null;
  let rooms = Billing.roomsOf(p.room);
  if (!rooms.length) rooms = Billing.roomsOf((p.items || []).map((i: any) => i.n).join(' | '));
  if (!rooms.length) return { ghi_chu: 'Chưa ghi số phòng nên chưa kiểm tra phòng trống.' };
  try {
    const r = await checkRooms({ checkin: p.checkin, checkout: p.checkout, rooms, branch, ignoreInvoiceId });
    return {
      phong: rooms, trong: r.phong_trong.map(x => x.room), ban: r.phong_ban,
      trung_billmaker: r.canh_bao.filter(c => c.loai === 'trung_phong_billmaker' || c.loai === 'co_the_trung_hoa_don' || c.loai === 'billmaker_chua_chan_lich'),
      ok: r.phong_ban.length === 0,
    };
  } catch (e) { return { ghi_chu: 'Không kiểm tra được phòng trống: ' + (e as Error).message }; }
}

/** Các trường khác nhau giữa hai payload (so sánh JSON). */
function diff(a: any, b: any) {
  const keys = [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].filter(k => k !== 'subtotal' && k !== 'balance' && k !== 'nights');
  return keys.filter(k => JSON.stringify(a?.[k] ?? null) !== JSON.stringify(b?.[k] ?? null));
}
const brief = (p: any) => p && ({ guest: p.guest, phone: p.phone, room: p.room, checkin: p.checkin, checkout: p.checkout, invoice_type: p.invoice_type, lang: p.lang,
  items: p.items, bus_mode: p.bus_mode, qr_account: p.qr_account, qr_note: p.qr_note, note: p.note, customer_id: p.customer_id, ...money(p) });

export function registerWrite(server: McpServer) {
  // ── tao_hoa_don ──
  server.registerTool('tao_hoa_don', {
    title: 'Tạo hóa đơn',
    description: 'Tạo hóa đơn mới (luôn ở trạng thái nháp). Gọi lần đầu với dry_run=true (mặc định) để xem trước tiền và phòng trống; khi đã đúng thì gọi lại y nguyên với dry_run=false để lưu.',
    inputSchema: {
      ...fieldShape,
      guest: z.string().min(1).describe('Tên khách'),
      tao_khach_moi: z.boolean().default(false).describe('true: tạo hồ sơ khách mới (hoặc gắn vào khách đã có cùng số điện thoại) qua add_customer'),
      dry_run: zDryRun,
      branch: zBranch,
    },
    annotations: WRITE,
  }, wrap('tao_hoa_don', async (a: any) => {
    const branch: Branch = a.branch;
    const f = pick(a);
    checkFields(f);
    if (!f.items?.length) throw new UserError('Cần ít nhất một dòng dịch vụ (items).');
    const notes: string[] = [];
    if (f.customer_id) {
      const c = await q<any[]>(sen.from('customers').select('id,name').eq('id', f.customer_id).eq('branch', branch).is('deleted_at', null));
      if (!c.length) throw new UserError(`Không có hồ sơ khách ${f.customer_id} ở cơ sở ${branch}.`);
    } else if (!a.tao_khach_moi && f.phone && normPhone(f.phone)) {
      const c = await q<any[]>(sen.from('customers').select('id,name').eq('branch', branch).eq('phone_norm', normPhone(f.phone)).is('deleted_at', null).limit(1));
      if (c.length) notes.push(`Số điện thoại này đã có hồ sơ ${c[0].id} (${c[0].name}). Truyền customer_id: "${c[0].id}" để gắn hóa đơn vào khách.`);
    }
    const id = Billing.newInvoiceId();
    const p = buildPayload({ ...f, id, status: 'draft', created_at: new Date().toISOString() }, branch);
    const preview = { ...brief(p), file_name: Billing.fileName(p, p.lang), phong_trong: await roomCheck(p, branch) };
    if (a.dry_run) {
      if (a.tao_khach_moi && !f.customer_id) notes.push('Khi lưu sẽ tạo hồ sơ khách mới (hoặc gắn vào khách đã có cùng số điện thoại).');
      return result(`XEM TRƯỚC, chưa lưu: ${p.guest}, tổng ${n(p.subtotal).toLocaleString('vi-VN')}đ. Gọi lại với dry_run=false để tạo.`, { dry_run: true, xem_truoc: preview, ghi_chu: notes });
    }
    let customer: any = null;
    if (a.tao_khach_moi && !f.customer_id) {
      customer = await q<any>(sen.rpc('add_customer', { p_name: p.guest, p_phone: p.phone, p_note: '', p_branch: branch }));
      if (customer?.id) p.customer_id = customer.id;
    }
    const row = { ...Billing.invoiceRow(p), branch };
    const ins = await q<any[]>(sen.from('invoices').insert(row).select('id,updated_at'));
    const warn = await audit({ tool: 'tao_hoa_don', input: a, ref: id, before: null, after: { ...row, khach_moi: customer }, ok: true });
    return result(`Đã tạo hóa đơn nháp ${id} cho ${p.guest}, tổng ${n(p.subtotal).toLocaleString('vi-VN')}đ.`, {
      id, updated_at: ins[0]?.updated_at, link_web: webLink(id, p.lang, branch),
      ...(customer ? { khach: customer.existed ? `Gắn vào khách đã có ${customer.id}` : `Đã tạo khách mới ${customer.id}` } : {}),
      da_luu: preview, ...(warn ? { canh_bao_log: warn } : {}),
    });
  }));

  // ── sua_hoa_don ──
  server.registerTool('sua_hoa_don', {
    title: 'Sửa, hủy hoặc khôi phục hóa đơn',
    description: 'Sửa một phần hóa đơn (changes), hoặc hủy (huy=true đặt cancelled_at) / khôi phục (huy=false). Tiền được tính lại toàn bộ. Gọi lần đầu với dry_run=true để xem trước và lấy updated_at; gọi lại với dry_run=false kèm updated_at_xem_truoc đó. Nếu hóa đơn đã bị sửa (vd trên web) sau lúc xem trước thì dừng, không ghi đè.',
    inputSchema: {
      id: z.string().min(1),
      changes: z.object(fieldShape).partial().optional().describe('Chỉ các trường cần đổi. items (nếu có) thay toàn bộ danh sách dòng.'),
      huy: z.boolean().optional().describe('true: hủy hóa đơn; false: khôi phục hóa đơn đã hủy'),
      updated_at_xem_truoc: z.string().optional().describe('Giá trị updated_at nhận được ở lần dry_run; bắt buộc khi dry_run=false'),
      dry_run: zDryRun,
      branch: zBranch,
    },
    annotations: WRITE,
  }, wrap('sua_hoa_don', async (a: any) => {
    const branch: Branch = a.branch;
    const inv = await getInvoice(a.id, branch);
    if (!inv) throw new UserError(`Không tìm thấy hóa đơn ${a.id} ở cơ sở ${branch}.`);
    if (inv.deleted_at) throw new UserError(`Hóa đơn ${a.id} đã bị xóa.`);
    const ch = pick(a.changes || {});
    if (!Object.keys(ch).length && a.huy === undefined) throw new UserError('Không có gì để đổi: truyền changes hoặc huy.');
    const data = inv.data || {};
    const merged: any = { ...data, customer_id: inv.customer_id || data.customer_id, ...ch };
    checkFields(merged);
    if (ch.customer_id) {
      const c = await q<any[]>(sen.from('customers').select('id').eq('id', ch.customer_id).eq('branch', branch).is('deleted_at', null));
      if (!c.length) throw new UserError(`Không có hồ sơ khách ${ch.customer_id} ở cơ sở ${branch}.`);
    }
    const fixed = { id: inv.id, status: inv.status, created_at: data.created_at || inv.created_at };
    const p = Object.keys(ch).length
      ? buildPayload({ ...merged, ...fixed, lang: ch.lang || data.lang || inv.lang }, branch)
      : null;
    // so với chính hóa đơn cũ dựng lại cùng cách, để chỉ thấy trường thật sự đổi
    const base = buildPayload({ ...data, customer_id: inv.customer_id || data.customer_id, ...fixed, lang: data.lang || inv.lang }, branch);
    const changed = p ? diff(base, p) : [];
    const cancelChange = a.huy === undefined ? null : a.huy ? (inv.cancelled_at ? null : 'hủy') : (inv.cancelled_at ? 'khôi phục' : null);
    const truoc = { ...brief({ ...data, lang: data.lang || inv.lang }), cancelled_at: inv.cancelled_at, status: inv.status };
    const sau = p ? { ...brief(p), cancelled_at: cancelChange === 'hủy' ? '(bây giờ)' : cancelChange === 'khôi phục' ? null : inv.cancelled_at, status: inv.status } : { cancelled_at: cancelChange === 'hủy' ? '(bây giờ)' : cancelChange === 'khôi phục' ? null : inv.cancelled_at };
    const room = p && (ch.room !== undefined || ch.checkin !== undefined || ch.checkout !== undefined || ch.items !== undefined) ? await roomCheck(p, branch, inv.id) : null;
    const what = [changed.length ? `đổi ${changed.join(', ')}` : '', cancelChange || ''].filter(Boolean).join(', ') || 'không có thay đổi';

    if (a.dry_run) {
      return result(`XEM TRƯỚC, chưa lưu: hóa đơn ${inv.guest || inv.id}: ${what}. Gọi lại với dry_run=false và updated_at_xem_truoc="${inv.updated_at}".`,
        { dry_run: true, id: inv.id, updated_at: inv.updated_at, truong_doi: changed, huy: cancelChange, truoc, sau, ...(room ? { phong_trong: room } : {}) });
    }
    if (!a.updated_at_xem_truoc) throw new UserError(`Thiếu updated_at_xem_truoc. Gọi dry_run=true trước để xem thay đổi, rồi gửi lại updated_at nhận được (hiện là ${inv.updated_at}).`);
    if (a.updated_at_xem_truoc !== inv.updated_at) throw new UserError(`Hóa đơn đã bị sửa sau lúc xem trước (updated_at ${a.updated_at_xem_truoc} → ${inv.updated_at}), có thể từ web. Không ghi để tránh đè lên. Xem trước lại rồi làm lại.`);
    if (!changed.length && !cancelChange) return result('Không có gì thay đổi, không ghi.', { id: inv.id, truong_doi: [] });

    const upd: any = {};
    if (p) { const row = Billing.invoiceRow(p); delete row.id; delete row.created_at; Object.assign(upd, row); }
    if (cancelChange) upd.cancelled_at = cancelChange === 'hủy' ? new Date().toISOString() : null;
    // ghi có điều kiện: chỉ khi updated_at vẫn đúng như lúc xem trước
    const rows = await q<any[]>(sen.from('invoices').update(upd).eq('id', inv.id).eq('branch', branch).eq('updated_at', inv.updated_at).select('updated_at,cancelled_at'));
    if (!rows.length) throw new UserError('Hóa đơn vừa bị sửa ở nơi khác trong lúc ghi. Không ghi. Xem trước lại rồi làm lại.');
    const warn = await audit({ tool: 'sua_hoa_don', input: a, ref: inv.id,
      before: { data, cancelled_at: inv.cancelled_at, updated_at: inv.updated_at }, after: { ...upd, updated_at: rows[0].updated_at }, ok: true });
    return result(`Đã lưu hóa đơn ${inv.guest || inv.id}: ${what}.`, { id: inv.id, updated_at: rows[0].updated_at, cancelled_at: rows[0].cancelled_at, truong_doi: changed, huy: cancelChange, truoc, sau, link_web: webLink(inv.id, (p || data).lang || inv.lang, branch), ...(warn ? { canh_bao_log: warn } : {}) });
  }));

  // ── ghi_thanh_toan ──
  server.registerTool('ghi_thanh_toan', {
    title: 'Ghi tiền thu / hoàn',
    description: 'Ghi một khoản thu (số dương) hoặc hoàn tiền (số âm) vào sổ thu của một hóa đơn hoặc combo. Gọi lần đầu với dry_run=true (mặc định) để xem sổ thu sau khi ghi; gọi lại với dry_run=false để ghi thật.',
    inputSchema: {
      invoice_id: z.string().optional().describe('Mã hóa đơn (chọn một trong invoice_id hoặc combo_code)'),
      combo_code: z.string().optional().describe('Mã combo'),
      amount: z.number().int().describe('Số tiền VND; âm là hoàn tiền'),
      paid_on: zDate.optional().describe('Ngày thu, mặc định hôm nay'),
      account: z.enum(['', 'Chuyển khoản', 'Tiền mặt']).default('').describe("'' (để trống), 'Chuyển khoản' hoặc 'Tiền mặt'"),
      note: z.string().default(''),
      dry_run: zDryRun,
      branch: zBranch,
    },
    annotations: WRITE,
  }, wrap('ghi_thanh_toan', async (a: any) => {
    const branch: Branch = a.branch;
    if (!!a.invoice_id === !!a.combo_code) throw new UserError('Truyền đúng một trong invoice_id hoặc combo_code.');
    if (!a.amount) throw new UserError('Số tiền phải khác 0.');
    const kind: 'invoice' | 'combo' = a.invoice_id ? 'invoice' : 'combo';
    const ref: string = a.invoice_id || a.combo_code;
    let owner: any;
    if (kind === 'invoice') {
      owner = await getInvoice(ref, branch);
      if (!owner || owner.deleted_at) throw new UserError(`Không tìm thấy hóa đơn ${ref} ở cơ sở ${branch}.`);
    } else {
      const r = await q<any[]>(sen.from('combos').select('code,guest,customer_id,total,cancelled_at,deleted_at').eq('code', ref).eq('branch', branch).limit(1));
      owner = r[0];
      if (!owner || owner.deleted_at) throw new UserError(`Không tìm thấy combo ${ref} ở cơ sở ${branch}.`);
    }
    const customer_id = owner.customer_id || owner.data?.customer_id || null;
    const [bill, pays] = await Promise.all([getBill(kind, ref, branch), paymentsOf(kind, ref)]);
    const tong = bill ? n(bill.total) : n(owner.subtotal ?? owner.total);
    const da_thu = sumAmount(pays);
    const row = { customer_id, invoice_id: kind === 'invoice' ? ref : null, combo_code: kind === 'combo' ? ref : null,
      amount: Math.round(a.amount), paid_on: a.paid_on || todayVN(), account: a.account || '', note: a.note || '' };
    const canh_bao: string[] = [];
    if (da_thu + row.amount > tong) canh_bao.push(`Thu vượt tổng: đã thu sẽ là ${(da_thu + row.amount).toLocaleString('vi-VN')}đ, tổng chỉ ${tong.toLocaleString('vi-VN')}đ.`);
    if (da_thu + row.amount < 0) canh_bao.push('Hoàn nhiều hơn số đã thu.');
    if (owner.cancelled_at) canh_bao.push('Đơn này đã hủy.');
    if (!customer_id) canh_bao.push('Đơn chưa gắn hồ sơ khách: khoản thu sẽ không hiện trong hồ sơ khách.');
    const khach = owner.guest || ref;
    if (a.dry_run) {
      return result(`XEM TRƯỚC, chưa ghi: ${row.amount < 0 ? 'hoàn' : 'thu'} ${Math.abs(row.amount).toLocaleString('vi-VN')}đ cho ${khach}. Sau khi ghi: đã thu ${(da_thu + row.amount).toLocaleString('vi-VN')}đ / ${tong.toLocaleString('vi-VN')}đ.`,
        { dry_run: true, dong_se_ghi: row, tong, da_thu_truoc: da_thu, da_thu: da_thu + row.amount, con_thu: tong - da_thu - row.amount, canh_bao });
    }
    const ins = await q<any[]>(sen.from('payments').insert(row).select('id,amount,paid_on,account,note,created_at'));
    const warn = await audit({ tool: 'ghi_thanh_toan', input: a, ref, before: { da_thu, so_dong: pays.length }, after: ins[0], ok: true });
    const after = await paymentsOf(kind, ref);
    const dt = sumAmount(after);
    return result(`Đã ghi ${row.amount < 0 ? 'hoàn' : 'thu'} ${Math.abs(row.amount).toLocaleString('vi-VN')}đ cho ${khach}. Đã thu ${dt.toLocaleString('vi-VN')}đ / ${tong.toLocaleString('vi-VN')}đ, còn thu ${(tong - dt).toLocaleString('vi-VN')}đ.`,
      { tong, da_thu: dt, con_thu: tong - dt, dong_vua_them: { ...ins[0], amount: n(ins[0].amount) }, so_thu: after.map(p => ({ ...p, amount: n(p.amount) })), canh_bao, ...(warn ? { canh_bao_log: warn } : {}) });
  }));
}

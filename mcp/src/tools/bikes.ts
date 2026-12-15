// lich_xe_may: chép nguyên cách đọc của xe.html (billing.js: bikeRentals, debtRows, debtByModel).
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Billing, type Rental } from '../billing.js';
import { sen, all, todayVN, addDays, daysBetween, UserError, type Branch } from '../db.js';
import { zBranch, zDate, zMonth, READ, result, wrap, billsOf, assertRange } from './common.js';

/** Đọc dữ liệu như load() của xe.html: bills chưa hủy, hóa đơn và combo còn hiệu lực, khách, trạng thái giao/nhận. */
export async function loadRentals(branch: Branch): Promise<{ rent: Rental[]; st: Record<string, string> }> {
  const [bills, invs, combos, custs, tasks] = await Promise.all([
    billsOf(branch, qb => qb.neq('state', 'cancelled')),
    all<any>((f, t) => sen.from('invoices').select('id,room,checkin,checkout,guest,customer_id,created_at,data')
      .eq('branch', branch).is('deleted_at', null).is('cancelled_at', null).order('id').range(f, t)),
    all<any>((f, t) => sen.from('combos').select('code,guest,customer_id,pax,data')
      .eq('branch', branch).is('deleted_at', null).is('cancelled_at', null).order('code').range(f, t)),
    all<any>((f, t) => sen.from('customers').select('id,name').eq('branch', branch).is('deleted_at', null).order('id').range(f, t)),
    all<any>((f, t) => sen.from('tasks').select('ref,status').eq('branch', branch).not('ref', 'is', null).is('deleted_at', null).order('id').range(f, t)),
  ]);
  const st: Record<string, string> = {};
  tasks.forEach(t => { st[t.ref] = t.status || ''; });
  return { rent: Billing.bikeRentals(bills, invs, combos, custs), st };
}

const sumQ = (a: Rental[]) => a.reduce((s, r) => s + r.qty, 0);

/** Công nợ thuê xe một tháng: số xe × số ngày trong tháng × giá. */
export function monthDebt(rent: Rental[], month: string) {
  const rows = Billing.debtRows(rent, month);
  const by = Billing.debtByModel(rows);
  return {
    thang: month,
    tong: by.total,
    theo_loai_xe: by.models.map(x => ({ loai_xe: x.m, so_xe_x_ngay: x.xd, gia_ngay: x.price, thanh_tien: x.price === null ? null : x.amount })),
    xe_chua_co_gia: by.missing.map(x => x.m),
    luot_thue: rows.map(r => ({ khach: r.who, phong_hoac_combo: r.room, loai_xe: r.model, so_xe: r.qty, tu: r.a, den: r.b, so_ngay: r.days, gia_ngay: r.price, thanh_tien: r.price === null ? null : r.amount,
      ...(r.a !== r.from || r.b !== r.to ? { ghi_chu: `Thuê ${r.from} → ${r.to}, chỉ tính ngày trong tháng` } : {}) })),
  };
}

export function registerBikes(server: McpServer) {
  server.registerTool('lich_xe_may', {
    title: 'Lịch xe máy',
    description: 'Xe máy cần giao, đang cho thuê, cần nhận lại theo ngày (from → to, mặc định hôm nay đến 7 ngày sau), cùng trạng thái đã giao / đã nhận. Truyền month (YYYY-MM) để lấy công nợ thuê xe của tháng, giống trang Xe máy trên web.',
    inputSchema: {
      from: zDate.optional().describe('Từ ngày, mặc định hôm nay'),
      to: zDate.optional().describe('Đến ngày, mặc định from + 6 ngày'),
      month: zMonth.optional().describe('Tháng cần tính công nợ thuê xe'),
      branch: zBranch,
    },
    annotations: READ,
  }, wrap('lich_xe_may', async (a: { from?: string; to?: string; month?: string; branch: Branch }) => {
    const { rent, st } = await loadRentals(a.branch);
    if (a.month && !a.from && !a.to) {
      const d = monthDebt(rent, a.month);
      return result(`Công nợ thuê xe tháng ${a.month}: ${d.tong.toLocaleString('vi-VN')}đ, ${d.luot_thue.length} lượt` +
        (d.xe_chua_co_gia.length ? `; chưa có giá: ${d.xe_chua_co_gia.join(', ')} (không cộng vào tổng)` : '') + '.', { cong_no: d });
    }
    const from = a.from || todayVN(), to = a.to || addDays(from, 6);
    assertRange(from, to, 62);
    if (to < from) throw new UserError('to phải sau from.');
    const ds = daysBetween(from, to);
    const luot = rent.filter(r => r.to >= from && r.from <= to).sort((x, y) => x.from < y.from ? -1 : x.from > y.from ? 1 : x.who.localeCompare(y.who));
    const luot_thue = luot.map(r => ({
      khach: r.who, phong_hoac_combo: r.room, loai_xe: r.model, so_xe: r.qty, tu: r.from, den: r.to,
      so_ngay: Billing.dayDiff(r.from, r.to) + 1, da_giao: st[r.refOut] === 'done', da_nhan_lai: st[r.refBack] === 'done',
      ...(st[r.refOut] === 'doing' ? { dang_chuan_bi_giao: true } : {}), ...(st[r.refBack] === 'doing' ? { dang_nhan: true } : {}),
      ...(r.note ? { ghi_chu: r.note } : {}),
    }));
    const line = (r: Rental) => ({ khach: r.who, phong_hoac_combo: r.room, loai_xe: r.model, so_xe: r.qty, tu: r.from, den: r.to });
    // như draw() của xe.html: giao = bắt đầu hôm đó; nhận lại = ngày cuối (kể cả thuê và trả trong ngày); đang cho thuê = mọi xe đang ở ngoài
    const theo_ngay = ds.map(day => {
      const outL = rent.filter(r => r.from === day);
      const backL = rent.filter(r => r.to === day && r.from < day).concat(rent.filter(r => r.from === day && r.to === day));
      const active = rent.filter(r => r.from <= day && day <= r.to);
      const models = [...new Set(active.concat(backL).map(r => r.model))].sort();
      return {
        ngay: day,
        can_giao: sumQ(outL), dang_cho_thue: sumQ(active), nhan_lai: sumQ(backL),
        theo_loai_xe: models.map(m => ({ loai_xe: m, giao: sumQ(outL.filter(r => r.model === m)), dang_thue: sumQ(active.filter(r => r.model === m)), nhan_lai: sumQ(backL.filter(r => r.model === m)) })),
        ds_giao: outL.map(r => ({ ...line(r), da_giao: st[r.refOut] === 'done' })),
        ds_nhan_lai: backL.map(r => ({ ...line(r), da_nhan_lai: st[r.refBack] === 'done' })),
      };
    });
    const out: Record<string, any> = { from, to, luot_thue, theo_ngay };
    if (a.month) out.cong_no = monthDebt(rent, a.month);
    const t0 = theo_ngay[0];
    return result(`${from} → ${to}: ${luot_thue.length} lượt thuê. Ngày ${from}: giao ${t0.can_giao} xe, đang cho thuê ${t0.dang_cho_thue}, nhận lại ${t0.nhan_lai}.`, out);
  }));
}

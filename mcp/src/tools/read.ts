// Các tool chỉ đọc: tim_khach, xem_hoa_don, khach_sap_den, tong_ket_thang.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Billing } from '../billing.js';
import { sen, q, all, todayVN, addDays, monthRange, normText, normPhone, UserError, type Branch } from '../db.js';
import { zBranch, zDate, zMonth, READ, result, wrap, getInvoice, getBill, paymentsOf, sumAmount, billsOf, n, webLink } from './common.js';
import { loadRentals, monthDebt } from './bikes.js';

const STATE_VI: Record<string, string> = { draft: 'nháp', sent: 'đã gửi, chờ cọc', deposited: 'đã cọc', paid: 'đã thu đủ', cancelled: 'đã hủy' };

export function registerRead(server: McpServer) {
  // ── tim_khach ──
  server.registerTool('tim_khach', {
    title: 'Tìm khách',
    description: 'Tìm khách theo tên (không cần dấu, không phân biệt hoa thường) hoặc số điện thoại (có hay không có số 0 / +84 đầu). Trả hồ sơ khách kèm các hóa đơn, combo, đã thu, còn thu. Tìm cả hóa đơn chưa gắn hồ sơ khách.',
    inputSchema: {
      q: z.string().min(1).describe('Tên hoặc số điện thoại'),
      limit: z.number().int().min(1).max(50).default(10),
      branch: zBranch,
    },
    annotations: READ,
  }, wrap('tim_khach', async (a: { q: string; limit: number; branch: Branch }) => {
    const raw = a.q.trim();
    const isPhone = /^[\d\s+().-]+$/.test(raw) && /\d{3,}/.test(raw);
    const key = isPhone ? normPhone(raw).replace(/^0+/, '') : normText(raw);
    if (!key) throw new UserError('Từ khóa trống.');
    const tokens = key.split(' ');
    const phoneHit = (p: unknown) => { const d = normPhone(p).replace(/^0+/, ''); return !!d && (isPhone ? (key.length >= 7 ? d.endsWith(key) || d === key : d === key || d.includes(key)) : false); };
    const nameHit = (s: unknown) => { const t = normText(s); return tokens.every(w => t.includes(w)); };

    const [custs, invs, combos, bills] = await Promise.all([
      all<any>((f, t) => sen.from('customers').select('id,name,phone,phone_norm,note,segment,updated_at').eq('branch', a.branch).is('deleted_at', null).order('id').range(f, t)),
      all<any>((f, t) => sen.from('invoices').select('id,status,invoice_type,guest,phone,room,checkin,checkout,subtotal,balance,customer_id,cancelled_at,updated_at').eq('branch', a.branch).is('deleted_at', null).order('id').range(f, t)),
      all<any>((f, t) => sen.from('combos').select('code,guest,phone,start,total,status,customer_id,cancelled_at,updated_at').eq('branch', a.branch).is('deleted_at', null).order('code').range(f, t)),
      billsOf(a.branch),
    ]);
    const B = new Map(bills.map(b => [b.kind + ':' + b.ref, b]));
    const hitC = custs.filter(c => isPhone ? phoneHit(c.phone_norm || c.phone) : nameHit(c.name));
    const hitIds = new Set(hitC.map(c => c.id));
    const invRow = (i: any) => { const b = B.get('invoice:' + i.id); return { id: i.id, status: i.status, invoice_type: i.invoice_type, trang_thai: b ? STATE_VI[b.state] || b.state : (i.cancelled_at ? 'đã hủy' : ''), room: i.room, checkin: i.checkin, checkout: i.checkout, subtotal: n(i.subtotal), da_thu: b ? n(b.paid) : 0, con_thu: b ? n(b.remaining) : n(i.subtotal) }; };
    const comboRow = (c: any) => { const b = B.get('combo:' + c.code); return { code: c.code, start: c.start, total: n(c.total), trang_thai: b ? STATE_VI[b.state] || b.state : '', da_thu: b ? n(b.paid) : 0, con_thu: b ? n(b.remaining) : n(c.total) }; };
    const byRecent = (x: any, y: any) => String(y.checkin || y.start || '').localeCompare(String(x.checkin || x.start || ''));

    const out: any[] = hitC.map(c => ({
      customer_id: c.id, name: c.name, phone: c.phone, segment: c.segment, note: c.note, _u: c.updated_at,
      hoa_don: invs.filter(i => i.customer_id === c.id).sort(byRecent).map(invRow),
      combo: combos.filter(x => x.customer_id === c.id).sort(byRecent).map(comboRow),
    }));
    // hóa đơn / combo chưa gắn hồ sơ khách mà khớp tên hoặc số
    const loose = new Map<string, any>();
    const hitLoose = (g: unknown, p: unknown) => isPhone ? phoneHit(p) : nameHit(g);
    for (const i of invs) if (!i.customer_id && hitLoose(i.guest, i.phone)) {
      const k = normText(i.guest) + '|' + normPhone(i.phone);
      const e = loose.get(k) || { customer_id: null, name: i.guest, phone: i.phone, segment: '', note: 'Chưa gắn hồ sơ khách', _u: i.updated_at, hoa_don: [], combo: [] };
      e.hoa_don.push(invRow(i)); loose.set(k, e);
    }
    for (const c of combos) if (!c.customer_id && hitLoose(c.guest, c.phone)) {
      const k = normText(c.guest) + '|' + normPhone(c.phone);
      const e = loose.get(k) || { customer_id: null, name: c.guest, phone: c.phone, segment: '', note: 'Chưa gắn hồ sơ khách', _u: c.updated_at, hoa_don: [], combo: [] };
      e.combo.push(comboRow(c)); loose.set(k, e);
    }
    // khách có hồ sơ nhưng chỉ khớp qua hóa đơn (vd tên trên hóa đơn khác tên hồ sơ)
    for (const i of invs) if (i.customer_id && !hitIds.has(i.customer_id) && hitLoose(i.guest, i.phone)) {
      const c = custs.find(x => x.id === i.customer_id); if (!c) continue;
      hitIds.add(c.id);
      out.push({ customer_id: c.id, name: c.name, phone: c.phone, segment: c.segment, note: c.note, _u: c.updated_at,
        hoa_don: invs.filter(x => x.customer_id === c.id).sort(byRecent).map(invRow), combo: combos.filter(x => x.customer_id === c.id).sort(byRecent).map(comboRow) });
    }
    const list = [...out, ...loose.values()].sort((x, y) => String(y._u || '').localeCompare(String(x._u || ''))).slice(0, a.limit).map(({ _u, ...r }) => r);
    const total = out.length + loose.size;
    return result(total ? `Tìm thấy ${total} khách khớp "${a.q}"${total > a.limit ? `, hiện ${a.limit}` : ''}.` : `Không có khách nào khớp "${a.q}".`, list);
  }));

  // ── xem_hoa_don ──
  server.registerTool('xem_hoa_don', {
    title: 'Xem hóa đơn',
    description: 'Một hóa đơn đầy đủ: các cột, toàn bộ data (dòng dịch vụ, cọc, QR…), sổ thu, đã thu, còn thu, và tiền tính lại bằng billing.js để đối chiếu.',
    inputSchema: { id: z.string().min(1), branch: zBranch },
    annotations: READ,
  }, wrap('xem_hoa_don', async (a: { id: string; branch: Branch }) => {
    const inv = await getInvoice(a.id, a.branch);
    if (!inv) throw new UserError(`Không tìm thấy hóa đơn ${a.id} ở cơ sở ${a.branch}.`);
    const [pays, bill] = await Promise.all([paymentsOf('invoice', a.id), getBill('invoice', a.id, a.branch)]);
    const da_thu = sumAmount(pays);
    const t = Billing.totals(inv.data || {});
    const tong = bill ? n(bill.total) : t.bills_total;
    const out = {
      ...inv,
      trang_thai: inv.deleted_at ? 'đã xóa' : bill ? STATE_VI[bill.state] || bill.state : '',
      payments: pays.map(p => ({ ...p, amount: n(p.amount) })),
      tong, da_thu, con_thu: tong - da_thu,
      tinh_lai: { subtotal: Math.round(t.subtotal), balance: Math.round(t.balance), ...(t.deposit_mode ? { can_coc: t.can_coc, con_lai: Math.round(t.con_lai) } : {}),
        khop_cot_luu: Math.round(t.subtotal) === n(inv.subtotal) },
      link_web: webLink(inv.id, inv.lang, a.branch),
    };
    return result(`Hóa đơn ${inv.guest || inv.id}: tổng ${tong.toLocaleString('vi-VN')}đ, đã thu ${da_thu.toLocaleString('vi-VN')}đ, còn thu ${(tong - da_thu).toLocaleString('vi-VN')}đ` +
      (n(inv.balance) !== tong - da_thu ? ` (cột balance trên hóa đơn: ${n(inv.balance).toLocaleString('vi-VN')}đ, chỉ trừ cọc ghi trên hóa đơn)` : '') + '.', out);
  }));

  // ── khach_sap_den ──
  server.registerTool('khach_sap_den', {
    title: 'Khách sắp đến',
    description: 'Khách đến trong N ngày tới (hóa đơn và combo, bỏ đơn đã hủy), nhóm theo ngày, kèm tổng, đã thu, còn thu, đến bằng xe khách hay không.',
    inputSchema: {
      from: zDate.optional().describe('Từ ngày, mặc định hôm nay (giờ Việt Nam)'),
      days: z.number().int().min(1).max(62).default(7),
      branch: zBranch,
    },
    annotations: READ,
  }, wrap('khach_sap_den', async (a: { from?: string; days: number; branch: Branch }) => {
    const from = a.from || todayVN(), to = addDays(from, a.days - 1);
    const bills = await billsOf(a.branch, qb => qb.gte('start_date', from).lte('start_date', to).neq('state', 'cancelled'));
    const invIds = bills.filter(b => b.kind === 'invoice').map(b => b.ref), codes = bills.filter(b => b.kind === 'combo').map(b => b.ref);
    const custIds = [...new Set(bills.map(b => b.customer_id).filter(Boolean))];
    const [notesI, notesC, custs] = await Promise.all([
      invIds.length ? q<any[]>(sen.from('invoices').select('id,note:data->>note,lang').in('id', invIds)) : [],
      codes.length ? q<any[]>(sen.from('combos').select('code,note:data->>note,pax').in('code', codes)) : [],
      custIds.length ? q<any[]>(sen.from('customers').select('id,name,phone').in('id', custIds)) : [],
    ]);
    const NI = new Map(notesI.map(x => [x.id, x])), NC = new Map(notesC.map(x => [x.code, x])), C = new Map(custs.map(c => [c.id, c]));
    const groups = new Map<string, any[]>();
    for (const b of bills.sort((x, y) => String(x.start_date).localeCompare(String(y.start_date)) || String(x.guest).localeCompare(String(y.guest)))) {
      const c = C.get(b.customer_id);
      const extra = b.kind === 'invoice' ? NI.get(b.ref) : NC.get(b.ref);
      const k = {
        ten: c?.name || b.guest || '(chưa tên)', sdt: b.phone || c?.phone || '', loai: b.kind === 'invoice' ? 'hóa đơn' : 'combo', ref: b.ref,
        phong: b.detail || '', ngay_den: b.start_date, ngay_di: b.end_date, tong: n(b.total), da_thu: n(b.paid), con_thu: n(b.remaining),
        trang_thai: STATE_VI[b.state] || b.state, den_bang_xe: !!b.via_bus, ...(b.pay_on_bus ? { tra_tien_tren_xe: true } : {}),
        ...(b.customer_id ? { customer_id: b.customer_id } : {}), ...(extra?.pax ? { so_khach: extra.pax } : {}), ghi_chu: extra?.note || '',
      };
      groups.set(b.start_date, [...(groups.get(b.start_date) || []), k]);
    }
    const out = [...groups.entries()].map(([ngay, khach]) => ({ ngay, khach }));
    const conThu = bills.reduce((s, b) => s + Math.max(0, n(b.remaining)), 0);
    return result(`${from} → ${to}: ${bills.length} lượt khách đến${bills.length ? `, còn thu ${conThu.toLocaleString('vi-VN')}đ` : ''}.`, out);
  }));

  // ── tong_ket_thang ──
  server.registerTool('tong_ket_thang', {
    title: 'Tổng kết tháng',
    description: 'Doanh thu (tổng các hóa đơn và combo bắt đầu trong tháng, không tính đơn hủy), số hóa đơn, số đêm phòng, tiền đã thu trong tháng (theo ngày thu), còn thu, công nợ thuê xe, và danh sách đơn còn thu.',
    inputSchema: { month: zMonth.describe('Tháng YYYY-MM'), branch: zBranch },
    annotations: READ,
  }, wrap('tong_ket_thang', async (a: { month: string; branch: Branch }) => {
    const [first, last] = monthRange(a.month);
    const [mb, allBills, pays, rentals] = await Promise.all([
      billsOf(a.branch, qb => qb.gte('start_date', first).lte('start_date', last).neq('state', 'cancelled')),
      billsOf(a.branch),
      all<any>((f, t) => sen.from('payments').select('amount,invoice_id,combo_code,paid_on').is('deleted_at', null).gte('paid_on', first).lte('paid_on', last).order('id').range(f, t)),
      loadRentals(a.branch),
    ]);
    const invIds = mb.filter(b => b.kind === 'invoice').map(b => b.ref);
    const invs = invIds.length ? await all<any>((f, t) => sen.from('invoices').select('id,room,checkin,checkout,invoice_type,nights:data->nights,items:data->items').in('id', invIds).order('id').range(f, t)) : [];
    const I = new Map(invs.map(i => [i.id, i]));

    let dem = 0, demChuaRoPhong = 0;
    const chuaRoPhong: any[] = [];
    for (const b of mb) if (b.kind === 'invoice') {
      const i = I.get(b.ref); if (!i || i.invoice_type === 'bus' || !(n(b.total) > 0)) continue;
      const nights = Number(i.nights) || Billing.nights(i.checkin, i.checkout);
      if (!nights) continue;
      const rooms = Billing.roomsOf(i.room);
      if (rooms.length) dem += Billing.roomStays(i.room, i.items, i.checkin, i.checkout) ? nights : nights * rooms.length;
      else { demChuaRoPhong += nights; chuaRoPhong.push({ ref: b.ref, khach: b.guest, checkin: i.checkin, so_dem: nights }); }
    }
    const refs = new Set(allBills.map(b => b.kind + ':' + b.ref));
    const da_thu = pays.filter(p => refs.has(p.invoice_id ? 'invoice:' + p.invoice_id : 'combo:' + p.combo_code)).reduce((s, p) => s + n(p.amount), 0);
    const doanh_thu = mb.reduce((s, b) => s + n(b.total), 0);
    const nhap = mb.filter(b => b.state === 'draft');
    const conList = mb.filter(b => n(b.remaining) > 0).sort((x, y) => String(x.start_date).localeCompare(String(y.start_date)))
      .map(b => ({ loai: b.kind === 'invoice' ? 'hóa đơn' : 'combo', ref: b.ref, khach: b.guest, ngay_den: b.start_date, tong: n(b.total), da_thu: n(b.paid), con_thu: n(b.remaining), trang_thai: STATE_VI[b.state] || b.state }));
    const xe = monthDebt(rentals.rent, a.month);
    const out = {
      thang: a.month, doanh_thu,
      trong_do_hoa_don_nhap: { so: nhap.length, tong: nhap.reduce((s, b) => s + n(b.total), 0) },
      so_hoa_don: mb.filter(b => b.kind === 'invoice').length, so_combo: mb.filter(b => b.kind === 'combo').length,
      so_dem_phong: dem, dem_chua_ro_phong: demChuaRoPhong,
      da_thu, con_thu: conList.reduce((s, x) => s + x.con_thu, 0),
      cong_no_xe: { tong: xe.tong, xe_chua_co_gia: xe.xe_chua_co_gia, theo_loai_xe: xe.theo_loai_xe },
      hoa_don_con_thu: conList,
      hoa_don_chua_ghi_phong: chuaRoPhong,
      cach_tinh: 'doanh_thu: tổng view bills có ngày bắt đầu trong tháng, bỏ đơn hủy (vé xe trả trên xe tính 0). da_thu: sổ thu có ngày thu trong tháng. so_dem_phong: số đêm × số phòng ghi ở cột room (bỏ vé xe và đơn 0đ).',
    };
    return result(`Tháng ${a.month}: doanh thu ${doanh_thu.toLocaleString('vi-VN')}đ (${out.so_hoa_don} hóa đơn, ${out.so_combo} combo), ${dem} đêm phòng, đã thu ${da_thu.toLocaleString('vi-VN')}đ, còn thu ${out.con_thu.toLocaleString('vi-VN')}đ, công nợ xe ${xe.tong.toLocaleString('vi-VN')}đ.`, out);
  }));
}

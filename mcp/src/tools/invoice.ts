// Logic hóa đơn dùng cho cả tool ghi và xuat_hoa_don: dựng payload như collectPayload, tự ghi cọc như senAutoDeposit.
import { Billing, type Item, type Payload } from '../billing.js';
import { sen, q, todayVN, type Branch } from '../db.js';

export type InvoiceFields = {
  guest?: string; phone?: string; customer_id?: string | null; lang?: 'vi' | 'en';
  invoice_type?: 'full' | 'deposit' | 'bus'; room?: string; checkin?: string | null; checkout?: string | null;
  items?: Item[]; deposit?: number; deposit_pct?: number; bus_mode?: 'pay' | 'deposit' | 'onbus';
  qr_account?: string; qr_note?: string; note?: string; rate?: number;
};

const busDefault = (b: Branch) => ({ time: '20:30', from: 'Bến xe Mỹ Đình, Hà Nội', to: b === 'hoaan' ? 'Hòa An Home Cao Bằng' : "Sen's Homestay Cao Bằng" });

/**
 * Dựng invoices.data giống hệt collectPayload() của vi.html / en.html từ các trường đã gộp.
 * Tiền (subtotal, balance) tính lại bằng billing.js.
 */
export function buildPayload(f: InvoiceFields & { id: string; status: string; created_at: string }, branch: Branch): Payload {
  const lang = f.lang === 'en' ? 'en' : 'vi';
  const type = f.invoice_type || 'full';
  const busMode = type === 'bus' ? (f.bus_mode && ['pay', 'deposit', 'onbus'].includes(f.bus_mode) ? f.bus_mode : 'pay') : undefined;
  const depMode = lang === 'en' ? type === 'deposit' : Billing.isDepositMode(type, busMode);
  const onBus = Billing.isOnBus(type, busMode);
  const items = (f.items || []).map(it => {
    const x: Item = {
      n: String(it.n ?? ''), q: it.q ?? 1, u: String(it.u ?? ''), p: Number(it.p) || 0,
      disc: Math.min(100, Math.max(0, Number(it.disc) || 0)), note: String(it.note ?? ''),
    };
    if (lang === 'vi') x.bus = it.bus ? { ...it.bus } : type === 'bus' ? busDefault(branch) : null;
    return x;
  });
  const sub = Billing.subtotal(items);
  // hóa đơn cọc và vé xe trả trên xe: web xóa ô "tiền cọc đã nhận"
  const dep = depMode || onBus ? 0 : Number(f.deposit) || 0;
  const pct = Number(f.deposit_pct) || 50;
  const p: Payload = {
    id: f.id,
    status: f.status,
    lang,
    created_at: f.created_at,
    guest: f.guest || '',
    phone: f.phone || '',
    room: f.room || '',
    checkin: f.checkin || '',
    checkout: f.checkout || '',
    nights: Billing.nights(f.checkin, f.checkout),
    items,
    deposit: dep,
    note: f.note || '',
    qr_account: lang === 'en' ? 'none' : f.qr_account || (branch === 'hoaan' ? 'hoaan' : 'none'),
    rate: Number(f.rate) || 26323,
    subtotal: sub,
    balance: sub - dep,
    invoice_type: type,
    deposit_pct: depMode ? pct : 0,
  };
  if (lang === 'vi') p.qr_note = (f.qr_note || '').trim();
  if (busMode) p.bus_mode = busMode;
  if (f.customer_id) p.customer_id = f.customer_id;
  return p;
}

/** Tóm tắt tiền của một payload để xem trước. */
export function money(p: Payload) {
  const t = Billing.totals(p);
  const qr = p.lang === 'en' ? null : Billing.qrInfo(p);
  return {
    nights: p.nights,
    subtotal: Math.round(t.subtotal),
    deposit: Math.round(t.deposit),
    balance: Math.round(t.balance),
    ...(t.deposit_mode ? { deposit_pct: t.deposit_pct, can_coc: t.can_coc, con_lai: Math.round(t.con_lai) } : {}),
    ...(t.on_bus ? { thanh_toan_tren_xe: true } : {}),
    tong_tinh_vao_so: t.bills_total,
    usd: Billing.fmtUSD(t.subtotal, p.rate),
    qr: qr ? { tai_khoan: `${qr.bank} ${qr.acc} ${qr.name}`, so_tien: qr.amount, noi_dung: qr.note } : null,
  };
}

/** Chép nguyên senAutoDeposit (sb.js): tự ghi khoản cọc nếu sổ thu chưa đủ, chỉ bù phần thiếu. */
export async function autoDeposit(o: { kind: 'invoice' | 'combo'; ref: string; customer_id?: string | null; deposit?: number }) {
  const dep = Math.round(Number(o.deposit) || 0);
  if (!o.ref || !o.customer_id || dep <= 0) return { ghi: 0 };
  const col = o.kind === 'combo' ? 'combo_code' : 'invoice_id';
  const pays = await q<any[]>(sen.from('payments').select('amount').is('deleted_at', null).eq(col, o.ref));
  const got = pays.reduce((s, x) => s + Math.max(0, Number(x.amount) || 0), 0);
  if (got >= dep) return { ghi: 0 };
  const row = {
    customer_id: o.customer_id, invoice_id: o.kind === 'combo' ? null : o.ref, combo_code: o.kind === 'combo' ? o.ref : null,
    amount: dep - got, paid_on: todayVN(), account: '', note: 'cọc (tự ghi từ hóa đơn)',
  };
  const ins = await q<any[]>(sen.from('payments').insert(row).select('id,amount,paid_on,note'));
  return { ghi: dep - got, dong: ins[0] };
}

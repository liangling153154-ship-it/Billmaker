// kiem_tra_phong_trong: phòng nào trống trong khoảng ngày, đối chiếu lịch OTA (database lịch) với hóa đơn Billmaker.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Billing } from '../billing.js';
import { sen, lich, q, all, UserError, addDays, daysBetween, normText, type Branch } from '../db.js';
import { zBranch, zDate, READ, result, wrap, assertRange } from './common.js';

// Cách đọc blocked_days (đã đối chiếu với dữ liệu thật ngày 15/12/2026, xem mcp/README.md):
// một đặt phòng nhận ngày A, trả ngày B được đồng bộ thành  A: before_1330 · giữa: full · B: after_1300.
//   before_1330 = ngày khách NHẬN phòng (phòng chỉ trống buổi sáng) → đêm đó BẬN
//   after_1300 / after_1330 = ngày khách TRẢ phòng (trống từ buổi chiều) → đêm đó TRỐNG
//   full = cả ngày bận → đêm đó BẬN
export const BUSY_TYPES = new Set(['full', 'before_1330']);

const property = (b: Branch) => (b === 'hoaan' ? 'hoa_an' : 'sen');
/** "105" (Sen) / "201", "HA-201" (Hòa An) → id phòng trong database lịch */
export function roomId(r: string, b: Branch) {
  const s = String(r).trim().toUpperCase();
  return b === 'hoaan' && /^\d{3}$/.test(s) ? 'HA-' + s : s;
}

export type Availability = Awaited<ReturnType<typeof checkRooms>>;

export async function checkRooms(o: { checkin: string; checkout: string; rooms?: string[]; branch: Branch; ignoreInvoiceId?: string }) {
  if (o.checkout <= o.checkin) throw new UserError('checkout phải sau checkin.');
  assertRange(o.checkin, o.checkout, 62, 'Khoảng ngày kiểm tra');
  const nights = daysBetween(o.checkin, addDays(o.checkout, -1));

  let rooms = await q<any[]>(lich.from('rooms').select('id,name,property,is_active').eq('property', property(o.branch)).eq('is_active', true).order('id'));
  if (o.rooms && o.rooms.length) {
    const want = o.rooms.map(r => roomId(r, o.branch));
    const unknown = want.filter(w => !rooms.some(r => r.id === w));
    if (unknown.length) throw new UserError(`Không có phòng ${unknown.join(', ')} trong lịch ${o.branch}. Các phòng: ${rooms.map(r => r.id).join(', ')}.`);
    rooms = rooms.filter(r => want.includes(r.id));
  }
  const ids = rooms.map(r => r.id);
  if (!ids.length) return { nights, phong_trong: [], phong_ban: [], theo_gio: [], canh_bao: [] };

  const [blocked, hourly, invoices] = await Promise.all([
    all<any>((f, t) => lich.from('blocked_days').select('room_id,date,block_type,source,guest_name,ical_uid')
      .in('room_id', ids).gte('date', o.checkin).lte('date', o.checkout).order('room_id').order('date').order('id').range(f, t)),
    all<any>((f, t) => lich.from('hourly_bookings').select('room_id,date,start_time,end_time,guest_name,status,source')
      .in('room_id', ids).gte('date', o.checkin).lte('date', o.checkout).neq('status', 'cancelled').order('date').order('start_time').order('id').range(f, t)),
    // hóa đơn Billmaker còn hiệu lực có ngày ở chồng lên khoảng hỏi
    all<any>((f, t) => sen.from('invoices').select('id,guest,room,checkin,checkout,status,invoice_type,subtotal,items:data->items')
      .eq('branch', o.branch).is('deleted_at', null).is('cancelled_at', null)
      .lt('checkin', o.checkout).gt('checkout', o.checkin).order('id').range(f, t)),
  ]);

  // đêm bận theo lịch OTA
  const busy = new Map<string, any[]>();   // room|date → các dòng chặn
  for (const b of blocked) if (BUSY_TYPES.has(b.block_type) && b.date < o.checkout) {
    // Lịch phòng tự khoá cho hóa đơn đã cọc ('bm:invoice:…'): hóa đơn đã được đọc trực tiếp bên dưới
    if (String(b.ical_uid || '').startsWith('bm:invoice:')) continue;
    const k = b.room_id + '|' + b.date; busy.set(k, [...(busy.get(k) || []), b]);
  }

  // đêm có khách theo Billmaker (bỏ vé xe và nháp 0đ)
  const bm = new Map<string, any[]>();
  const noRoom: any[] = [];
  for (const i of invoices) {
    if (i.id === o.ignoreInvoiceId || i.invoice_type === 'bus') continue;
    if (i.status !== 'final' && !(Number(i.subtotal) > 0)) continue;
    let rs = Billing.roomsOf(i.room);
    if (!rs.length) rs = Billing.roomsOf((i.items || []).map((it: any) => it.n).join(' | '));
    if (!rs.length) { noRoom.push({ ref: i.id, khach: i.guest, checkin: i.checkin, checkout: i.checkout, phong: i.room || '' }); continue; }
    const seg = Billing.roomStays(i.room, i.items, i.checkin, i.checkout);   // đổi phòng giữa các đêm
    for (const d of nights) if (d >= i.checkin && d < i.checkout) for (const r of seg ? seg.filter(x => d >= x.in && d < x.out).map(x => x.room) : rs) {
      const k = roomId(r, o.branch) + '|' + d; bm.set(k, [...(bm.get(k) || []), i]);
    }
  }

  const phong_trong: any[] = [], phong_ban: any[] = [];
  const canh_bao: any[] = [];
  for (const r of rooms) {
    const dem = nights.filter(d => busy.has(r.id + '|' + d));
    if (!dem.length) phong_trong.push({ room: r.id, name: r.name });
    else {
      const rows = dem.flatMap(d => busy.get(r.id + '|' + d)!);
      phong_ban.push({ room: r.id, name: r.name, dem_ban: dem, nguon: [...new Set(rows.map(x => x.source))], khach: [...new Set(rows.map(x => x.guest_name).filter(Boolean))] });
    }
    // Billmaker có khách mà lịch OTA chưa chặn
    const byInv = new Map<string, { i: any; dem: string[] }>();
    for (const d of nights) for (const i of bm.get(r.id + '|' + d) || []) if (!busy.has(r.id + '|' + d)) {
      const e = byInv.get(i.id) || { i, dem: [] }; e.dem.push(d); byInv.set(i.id, e);
    }
    for (const { i, dem: ds } of byInv.values())
      canh_bao.push({ loai: 'billmaker_chua_chan_lich', room: r.id, ref: i.id, khach: i.guest, dem: ds,
        noi_dung: `Billmaker có khách ${i.guest || '(chưa tên)'} ở phòng ${r.id} nhưng lịch OTA chưa chặn ${ds.length} đêm (${ds.join(', ')}): dễ bị khách OTA đặt trùng.` });
    // lịch OTA chặn mà Billmaker không có hóa đơn
    const otaOnly = nights.filter(d => busy.has(r.id + '|' + d) && !bm.has(r.id + '|' + d));
    if (otaOnly.length) {
      const rows = otaOnly.flatMap(d => busy.get(r.id + '|' + d)!);
      canh_bao.push({ loai: 'lich_chan_chua_co_hoa_don', room: r.id, dem: otaOnly, nguon: [...new Set(rows.map(x => x.source))],
        noi_dung: `Lịch đã chặn phòng ${r.id} ${otaOnly.length} đêm (${[...new Set(rows.map(x => x.source))].join(', ')}) nhưng Billmaker chưa có hóa đơn cho các đêm đó (thường là khách OTA chưa lập hóa đơn).` });
    }
    // hai hóa đơn khác khách cùng phòng cùng đêm
    const seen = new Set<string>();
    for (const d of nights) {
      const L = bm.get(r.id + '|' + d) || [];
      const guests = new Set(L.map(i => normText(i.guest)));
      if (L.length > 1) {
        const key = L.map(i => i.id).sort().join(',');
        if (seen.has(key)) continue; seen.add(key);
        canh_bao.push({ loai: guests.size > 1 ? 'trung_phong_billmaker' : 'co_the_trung_hoa_don', room: r.id, tu_dem: d, refs: L.map(i => ({ ref: i.id, khach: i.guest, status: i.status })),
          noi_dung: guests.size > 1 ? `Phòng ${r.id} có ${L.length} hóa đơn Billmaker khác khách cùng đêm ${d}.` : `Phòng ${r.id} đêm ${d} có ${L.length} hóa đơn cùng khách: có thể là bản trùng.` });
      }
    }
  }
  if (!o.rooms?.length) for (const x of noRoom)
    canh_bao.push({ loai: 'hoa_don_chua_ghi_phong', ...x, noi_dung: `Hóa đơn của ${x.khach || '(chưa tên)'} (${x.checkin} → ${x.checkout}) chưa ghi số phòng nên không đối chiếu được.` });

  const theo_gio = hourly.map(h => ({ room: h.room_id, ngay: h.date, tu: String(h.start_time).slice(0, 5), den: String(h.end_time).slice(0, 5), khach: h.guest_name, trang_thai: h.status }));
  return { nights, phong_trong, phong_ban, theo_gio, canh_bao };
}

export function registerRooms(server: McpServer) {
  server.registerTool('kiem_tra_phong_trong', {
    title: 'Kiểm tra phòng trống',
    description: 'Phòng nào trống trong khoảng ngày (các đêm từ checkin đến trước checkout), theo lịch phòng (Booking, Airbnb, nhập tay). Kèm đơn thuê theo giờ và cảnh báo chỗ lệch giữa lịch OTA và hóa đơn Billmaker.',
    inputSchema: {
      checkin: zDate.describe('Ngày nhận phòng YYYY-MM-DD'),
      checkout: zDate.describe('Ngày trả phòng YYYY-MM-DD'),
      room: z.string().optional().describe("Chỉ kiểm tra một phòng, vd '105' (Hòa An: '201' hoặc 'HA-201')"),
      branch: zBranch,
    },
    annotations: READ,
  }, wrap('kiem_tra_phong_trong', async (a: { checkin: string; checkout: string; room?: string; branch: Branch }) => {
    const r = await checkRooms({ checkin: a.checkin, checkout: a.checkout, rooms: a.room ? [a.room] : undefined, branch: a.branch });
    const summary = `${a.checkin} → ${a.checkout} (${r.nights.length} đêm): trống ${r.phong_trong.length} phòng${r.phong_trong.length ? ' (' + r.phong_trong.map(x => x.room).join(', ') + ')' : ''}, bận ${r.phong_ban.length}` +
      (r.theo_gio.length ? `, ${r.theo_gio.length} đơn theo giờ` : '') + (r.canh_bao.length ? `, ${r.canh_bao.length} cảnh báo` : '') + '.';
    return result(summary, { checkin: a.checkin, checkout: a.checkout, dem: r.nights, phong_trong: r.phong_trong, phong_ban: r.phong_ban, theo_gio: r.theo_gio, canh_bao: r.canh_bao });
  }));
}

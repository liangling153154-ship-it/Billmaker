// billing.js — cách tính tiền dùng chung cho web (vi.html, en.html, xe.html) và connector MCP (mcp/).
// Viết bằng JavaScript thường: trình duyệt nạp bằng <script src="billing.js"> (→ window.Billing),
// Node nạp bằng require('../billing.js'). Sửa công thức ở đây là web và connector cùng đổi.
// Mọi hàm ở đây chép nguyên từ code web cũ: đổi gì phải kiểm tra web vẫn ra đúng số cũ.
(function (root) {
  'use strict';

  // ══════════════════════ Hóa đơn (vi.html / en.html) ══════════════════════

  // thành tiền một dòng: q × p × (1 − disc/100); q mặc định 1
  function iRaw(it) { return (it.q ?? 1) * (it.p || 0); }
  function iSum(it) { return iRaw(it) * (1 - (it.disc || 0) / 100); }
  function subtotal(items) { return (items || []).reduce(function (s, i) { return s + iSum(i); }, 0); }

  // số đêm: chỉ lấy khi > 0 (như calcNights)
  function nights(checkin, checkout) {
    if (!checkin || !checkout) return 0;
    var d = Math.round((new Date(checkout) - new Date(checkin)) / 86400000);
    return d > 0 ? d : 0;
  }

  // hóa đơn cọc phòng, hoặc vé xe chế độ "đặt cọc theo %"
  function isDepositMode(invoiceType, busMode) {
    return invoiceType === 'deposit' || (invoiceType === 'bus' && busMode === 'deposit');
  }
  function isOnBus(invoiceType, busMode) { return invoiceType === 'bus' && busMode === 'onbus'; }

  // % cọc đem in: ô nhập để trống → 50, giới hạn 1–100 (như buildHTML)
  function depositPct(pct) { return Math.min(100, Math.max(1, parseFloat(pct) || 50)); }
  // số cần cọc = round(tổng × % / 100)
  function depositDue(sub, pct) { return Math.round(sub * depositPct(pct) / 100); }

  // số tiền in trên QR: số cần cọc (hóa đơn cọc), không thì còn lại khi còn dương, không thì tổng
  function qrAmount(o) {
    if (isOnBus(o.invoice_type, o.bus_mode)) return 0;
    if (isDepositMode(o.invoice_type, o.bus_mode)) return depositDue(o.subtotal, o.deposit_pct);
    var rem = o.subtotal - (o.deposit || 0);
    return rem > 0 ? rem : o.subtotal;
  }

  // Tính toàn bộ tiền của một hóa đơn (payload giống collectPayload / invoices.data).
  // deposit_pct như ô nhập trên web: 0 hoặc trống nghĩa là mặc định 50.
  function totals(p) {
    var type = p.invoice_type || 'full', bm = p.bus_mode;
    var sub = subtotal(p.items);
    var dep = parseFloat(p.deposit) || 0;
    var depMode = isDepositMode(type, bm), onBus = isOnBus(type, bm);
    var pct = depositPct(p.deposit_pct > 0 ? p.deposit_pct : 50);
    var due = depMode ? Math.round(sub * pct / 100) : 0;
    return {
      subtotal: sub,
      deposit: dep,
      balance: sub - dep,
      deposit_mode: depMode,
      on_bus: onBus,
      deposit_pct: depMode ? pct : 0,
      can_coc: due,                       // số cần cọc (hóa đơn cọc)
      con_lai: depMode ? sub - due : 0,   // còn lại sau cọc (hóa đơn cọc)
      qr_amount: qrAmount({invoice_type: type, bus_mode: bm, subtotal: sub, deposit: dep, deposit_pct: pct}),
      // view bills tính tổng = 0 cho vé xe khách trả trên xe
      bills_total: onBus ? 0 : Math.round(sub)
    };
  }

  // giá USD hiển thị
  function fmtUSD(vnd, rate) { return '~$' + (vnd / (parseFloat(rate) || 26323)).toFixed(1); }

  // Nội dung chuyển khoản mặc định (defaultQRNote). Chép nguyên, kể cả .replace(/s+/g,' ')
  // (thiếu dấu \ nên đang thay chữ "s" bằng khoảng trắng): sửa ở đây là QR trên web đổi theo.
  function defaultQRNote(o) {
    var g = String(o.guest || '').trim();
    var r = String(o.room || '').trim();
    var t = o.invoice_type || 'full';
    var prefix = t === 'deposit' ? 'COC ' : t === 'bus' ? (isDepositMode(t, o.bus_mode) ? 'COC VE XE ' : 'VE XE ') : '';
    var ci = o.checkin || '';
    var day = t === 'deposit' && ci ? ci.split('-').reverse().join(' ') : '';   // "20 10 2026": ngân hàng bỏ dấu "/"
    var tail = [t !== 'bus' ? r : '', day].filter(Boolean).join(' ');
    // nội dung tối đa 40 ký tự: cắt tên, không cắt phòng hay ngày
    var room = 40 - prefix.length - (tail ? tail.length + 1 : 0);
    return (prefix + g.slice(0, Math.max(room, 0)).trim() + (tail ? ' ' + tail : '')).replace(/s+/g, ' ').trim() || 'Thanh toan';
  }

  // ── VietQR (NAPAS/EMVCo), tạo tại chỗ ──
  function vqrTLV(id, v) { return id + String(v.length).padStart(2, '0') + v; }
  function vqrCRC(s) {
    var c = 0xFFFF;
    for (var i = 0; i < s.length; i++) {
      c ^= s.charCodeAt(i) << 8;
      for (var j = 0; j < 8; j++) c = (c & 0x8000) ? ((c << 1) ^ 0x1021) & 0xFFFF : (c << 1) & 0xFFFF;
    }
    return c.toString(16).toUpperCase().padStart(4, '0');
  }
  // giống img.vietqr.io: bỏ dấu, chỉ chữ/số/khoảng trắng, tối đa 40 ký tự
  function vqrNote(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^A-Za-z0-9 ]/g, '')
      .replace(/\s+/g, ' ').trim().slice(0, 40).trim();
  }
  function vietqrPayload(bin, acc, amount, info) {
    var amt = Math.round(amount) > 0 ? String(Math.round(amount)) : '';
    var note = vqrNote(info);
    var s = vqrTLV('00', '01') + vqrTLV('01', amt ? '12' : '11')
      + vqrTLV('38', vqrTLV('00', 'A000000727') + vqrTLV('01', vqrTLV('00', bin) + vqrTLV('01', acc)) + vqrTLV('02', 'QRIBFTTA'))
      + vqrTLV('53', '704') + (amt ? vqrTLV('54', amt) : '') + vqrTLV('58', 'VN')
      + (note ? vqrTLV('62', vqrTLV('08', note)) : '') + '6304';
    return s + vqrCRC(s);
  }

  // tài khoản nhận tiền in trên QR
  var BANKS = {
    personal: {bin: '970415', acc: '14862868', name: 'TO THI PHUONG LINH', bank: 'VietinBank', label: 'Tài khoản Cá nhân'},
    homestay: {bin: '970415', acc: '102885812778', name: 'HDK SEN HOMESTAY', bank: 'VietinBank', label: 'Tài khoản Homestay'},
    hung:     {bin: '970405', acc: '8314205207895', name: 'TO VAN HUNG', bank: 'Agribank', label: 'Tài khoản Tô Văn Hùng'},
    hongmai:  {bin: '970418', acc: '8841210909', name: 'DOAN THI HONG MAI', bank: 'BIDV', label: 'Tài khoản Đoàn Thị Hồng Mai'},
    hoaian:   {bin: '970422', acc: '0917294611', name: 'NONG HOAI AN', bank: 'MB Bank', label: 'Tài khoản Nông Hoài An'},
    hoaan:    {bin: '970422', acc: '8868272878', name: 'HKD KHACH SAN HOA AN', bank: 'MB Bank', label: 'Tài khoản HKD Khách sạn Hòa An'}
  };

  // QR của một hóa đơn (chỉ hóa đơn tiếng Việt có QR): null khi không in QR
  function qrInfo(p) {
    var b = BANKS[p.qr_account];
    if (!p.qr_account || p.qr_account === 'none' || !b || isOnBus(p.invoice_type, p.bus_mode)) return null;
    var t = totals(p);
    var info = String(p.qr_note || '').trim() || defaultQRNote(p);
    return {account: p.qr_account, bank: b.bank, acc: b.acc, name: b.name, amount: t.qr_amount, note: vqrNote(info),
      payload: vietqrPayload(b.bin, b.acc, t.qr_amount, info)};
  }

  // tên file ảnh như nút Tải PNG
  function fileName(o, lang, ext) {
    var t = o.invoice_type || 'full', g = String(o.guest || '');
    var base = lang === 'en'
      ? (t === 'deposit' ? 'invoice-deposit' : 'invoice') + '-' + (g || 'guest').replace(/\s+/g, '-')
      : (t === 'deposit' ? 'hoadon-coc' : t === 'bus' ? 'hoadon-vexe' : 'hoadon') + '-' + (g || 'khach').replace(/\s+/g, '-');
    return base + '.' + (ext || 'png');
  }

  // payload → dòng invoices; cả payload nằm trong data để web mở lại nguyên vẹn
  function invoiceRow(p) {
    var row = {id: p.id, status: p.status, lang: p.lang, invoice_type: p.invoice_type || 'full', guest: p.guest || '', phone: p.phone || '',
      room: p.room || '', checkin: p.checkin || null, checkout: p.checkout || null,
      subtotal: Math.round(p.subtotal || 0), balance: Math.round(p.balance || 0), created_at: p.created_at, data: p};
    if (p.customer_id) row.customer_id = p.customer_id;
    return row;
  }

  function newInvoiceId() { return Date.now() + '-' + Math.random().toString(36).slice(2, 8); }

  // số phòng trong ô "phòng" (chữ tự do: "101,103", "102&106") — như roomsOf trong lich.html
  function roomsOf(text) {
    var out = [], s = String(text || ''), re = /(^|\D)(\d{3})(?!\d)/g, m;
    while ((m = re.exec(s))) if (out.indexOf(m[2]) < 0) out.push(m[2]);
    return out;
  }

  // Khách đổi phòng giữa các đêm: "101&103" ở 2 đêm, mỗi phòng 1 dòng 1 đêm → đêm 1 ở 101, đêm 2 ở 103.
  // Trả về [{room,in,out}] theo thứ tự ghi; null = cả các phòng ở suốt đợt (cách hiểu bình thường).
  function roomStays(room, items, checkin, checkout) {
    var codes = roomsOf(room);
    if (codes.length < 2 || !isDate(checkin) || !isDate(checkout) || dayDiff(checkin, checkout) !== codes.length) return null;
    var lines = (items || []).filter(function (it) { return it && !it.bus && /^(đêm|night)s?$/i.test(String(it.u || '').trim()); });
    if (lines.length !== codes.length || !lines.every(function (it) { return Number(it.q) === 1; })) return null;
    return codes.map(function (c, k) { return { room: c, in: addD(checkin, k), out: addD(checkin, k + 1) }; });
  }

  // ══════════════════════ Xe máy (xe.html) ══════════════════════

  var isDate = function (s) { return /^\d{4}-\d{2}-\d{2}$/.test(s || ''); };
  function addD(s, n) { var d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function dayDiff(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5); }

  var IS_BIKE = /wave|future|pg-?1|vision|air ?blade|\blead\b|winner|\bxr\b|xe máy|xe so|xe ga|motor|moto|scooter/i;
  var IS_CAR = /ô tô|o to|\bcar\b|4 chỗ|7 chỗ/i;
  // "Yamaha PG-1 phanh ABS" → "PG-1 ABS" · "Honda Wave Alpha" → "Wave Alpha"
  function model(n) {
    var s = String(n || '').replace(/^\s*(thuê|rent(al)?)\s+/i, '').replace(/^(honda|yamaha)\s+/i, '').trim();
    s = s.replace(/\s*(phanh\s*)?\b(ABS|CBS)\b(\s*brakes?)?/i, ' $2').replace(/\s+/g, ' ').trim();
    return s || 'Xe máy';
  }

  // giá thuê xe (công nợ phải trả mỗi xe mỗi ngày) — sửa ở đây khi đổi giá
  var COST = [
    ['Wave',             /wave/i,              120000],
    ['PG-1 phanh ABS',   /pg-?1.*\babs\b/i,    230000],
    ['PG-1 phanh thường', /pg-?1/i,             180000],   // PG-1, PG-1 CBS
    ['Future',           /future/i,            180000],
    ['Air Blade',        /air ?blade|\bab\b/i, 200000],
    ['Vision',           /vision/i,            140000],
    ['Winner',           /winner/i,            170000]
  ];
  function costOf(m) { for (var i = 0; i < COST.length; i++) if (COST[i][1].test(m)) return COST[i][2]; return null; }

  // Các lượt thuê xe từ hóa đơn (món thuê xe) và combo (mục Xe di chuyển), như vòng lặp load() của xe.html.
  // bills: các dòng view bills có state ≠ cancelled; invoices/combos: còn hiệu lực; customers: để lấy tên.
  function bikeRentals(bills, invoices, combos, customers) {
    var live = {}; (bills || []).forEach(function (b) { live[b.kind + ':' + b.ref] = true; });
    var C = {}; (customers || []).forEach(function (c) { C[c.id] = c; });
    var out = [];
    (invoices || []).forEach(function (i) {
      if (!live['invoice:' + i.id]) return;
      var items = ((i.data && i.data.items) || []).filter(function (it) { return !it.bus && IS_BIKE.test(it.n || '') && !IS_CAR.test(it.n || ''); });
      if (!items.length) return;
      var from = isDate(i.checkin) ? i.checkin : (i.data && isDate(String(i.data.created_at || '').slice(0, 10)) ? i.data.created_at.slice(0, 10) : String(i.created_at || '').slice(0, 10));
      if (!isDate(from)) return;
      var cust = C[i.customer_id], who = (cust && cust.name) || i.guest || '(chưa có tên)';
      var lang = (i.data && i.data.lang) === 'en' ? 'en' : 'vi';
      var href = i.customer_id ? 'khach.html#' + encodeURIComponent(i.customer_id) : (lang === 'en' ? 'en.html' : 'vi.html') + '?open=' + encodeURIComponent(i.id);
      items.forEach(function (it) {
        var q = Math.max(1, Math.round(Number(it.q) || 1)), unit = String(it.u || '').toLowerCase();
        var m = String(it.note || '').match(/(\d+)\s*xe/i);
        var qty = 1, days = q, to;
        if (/xe|bike|chiếc/.test(unit)) { qty = q; to = isDate(i.checkout) && i.checkout > from ? addD(i.checkout, -1) : from; }
        else { if (m) qty = Number(m[1]) || 1; days = /ngày|day/.test(unit) || !unit ? q : 1; to = addD(from, days - 1); }
        if (m && /ngày|day/.test(unit) && qty > 1) to = addD(from, Math.max(1, Math.round(q / qty)) - 1);
        out.push({key: 'i:' + i.id, kind: 'invoice', ref: i.id, who: who, cust: cust, href: href, room: i.room || '', model: model(it.n), item: it.n, qty: qty, from: from, to: to, note: it.note || '',
          refOut: 'inv:' + i.id + ':bike:' + it.n, refBack: 'inv:' + i.id + ':bike-back:' + it.n});
      });
    });
    (combos || []).forEach(function (c) {
      if (!live['combo:' + c.code]) return;
      var b = (c.data || {}).bike; if (!b || !(Number(b.qty) > 0) || !isDate(b.from)) return;
      if (IS_CAR.test(b.type || '')) return;
      var cust = C[c.customer_id], who = (cust && cust.name) || c.guest || '(chưa có tên)';
      out.push({key: 'c:' + c.code, kind: 'combo', ref: c.code, who: who, cust: cust, href: c.customer_id ? 'khach.html#' + encodeURIComponent(c.customer_id) : 'combo.html?open=' + encodeURIComponent(c.code),
        room: 'Combo ' + c.code, model: model(b.type || 'Wave Alpha'), item: b.type || 'Wave Alpha', qty: Number(b.qty), from: b.from, to: isDate(b.to) && b.to >= b.from ? b.to : b.from, note: '',
        refOut: 'combo:' + c.code + ':bike', refBack: 'combo:' + c.code + ':bike-back'});
    });
    return out;
  }

  // công nợ tháng (YYYY-MM): chỉ tính những ngày thuê nằm trong tháng, như debtRows()
  function debtRows(rent, month) {
    var first = month + '-01', last = addD(addD(first, 32).slice(0, 7) + '-01', -1);
    return rent.filter(function (r) { return r.to >= first && r.from <= last; }).map(function (r) {
      var a = r.from > first ? r.from : first, b = r.to < last ? r.to : last;
      var days = dayDiff(a, b) + 1, price = costOf(r.model);
      return Object.assign({}, r, {a: a, b: b, days: days, price: price, amount: price === null ? 0 : r.qty * days * price});
    }).sort(function (x, y) { return x.a < y.a ? -1 : x.a > y.a ? 1 : x.who.localeCompare(y.who); });
  }
  // gộp công nợ theo loại xe; xe chưa có giá không cộng vào tổng
  function debtByModel(rows) {
    var by = {};
    rows.forEach(function (r) { var k = r.model; by[k] = by[k] || {m: k, xd: 0, price: r.price, amount: 0}; by[k].xd += r.qty * r.days; by[k].amount += r.amount; });
    var L = Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return a.m.localeCompare(b.m); });
    return {models: L, total: L.reduce(function (s, x) { return s + x.amount; }, 0), missing: L.filter(function (x) { return x.price === null; })};
  }

  var Billing = {
    iRaw: iRaw, iSum: iSum, subtotal: subtotal, nights: nights, isDepositMode: isDepositMode, isOnBus: isOnBus,
    depositPct: depositPct, depositDue: depositDue, qrAmount: qrAmount, totals: totals, fmtUSD: fmtUSD,
    defaultQRNote: defaultQRNote, vqrTLV: vqrTLV, vqrCRC: vqrCRC, vqrNote: vqrNote, vietqrPayload: vietqrPayload,
    BANKS: BANKS, qrInfo: qrInfo, fileName: fileName, invoiceRow: invoiceRow, newInvoiceId: newInvoiceId, roomsOf: roomsOf, roomStays: roomStays,
    isDate: isDate, addD: addD, dayDiff: dayDiff,
    IS_BIKE: IS_BIKE, IS_CAR: IS_CAR, model: model, COST: COST, costOf: costOf,
    bikeRentals: bikeRentals, debtRows: debtRows, debtByModel: debtByModel
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Billing;
  else root.Billing = Billing;
})(typeof globalThis !== 'undefined' ? globalThis : this);

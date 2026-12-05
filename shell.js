// Khung chung cho máy tính: từ 1100px trở lên có thanh menu cố định bên trái, đánh dấu trang đang mở.
// Điện thoại không đổi gì (mobile first): thanh này ẩn, các trang vẫn dùng nút ☰ Menu như cũ.
(function () {
  const W = 232;
  const CS = typeof SEN_CS !== 'undefined' ? SEN_CS : 'sen';
  const INFO = typeof SEN_CS_INFO !== 'undefined' ? SEN_CS_INFO : {app: "Sen's Billmaker", logo: 'S', color: '#a9541f', dark: '#2b1d14', short: "Sen's"};
  const OTHER = CS === 'sen' ? 'hoaan' : 'sen';
  const OTHER_INFO = typeof SEN_CS_LIST !== 'undefined' ? SEN_CS_LIST[OTHER] : {short: 'Hòa An'};
  const css = `
.sen-back{flex:none;width:38px;height:38px;border-radius:9px;border:1px solid currentColor;background:transparent;color:inherit;font:600 24px/1 system-ui,sans-serif;cursor:pointer;display:grid;place-items:center;padding:0 0 3px;opacity:.9}
.sen-back:focus-visible{outline:2px solid currentColor;outline-offset:2px}
#sen-side{display:none}
@media (min-width:1100px){
  body{padding-left:${W}px}
  #sen-side{display:flex;flex-direction:column;gap:2px;position:fixed;left:0;top:0;bottom:0;width:${W}px;z-index:400;
    background:#2b1d14;color:#f2e6db;padding:18px 12px;font-family:"Be Vietnam Pro",system-ui,sans-serif;overflow-y:auto}
  #sen-side .brand{display:flex;align-items:center;gap:10px;padding:4px 8px 16px;color:#fff;text-decoration:none}
  #sen-side .logo{width:36px;height:36px;border-radius:50%;background:#a9541f;display:grid;place-items:center;font:700 17px Lora,Georgia,serif}
  #sen-side .brand b{font:700 17px Lora,Georgia,serif}
  #sen-side h6{margin:14px 8px 4px;font:600 11px "Be Vietnam Pro",sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#b39c89}
  #sen-side a.i{display:flex;align-items:center;gap:10px;padding:9px 10px;border-radius:9px;color:#f2e6db;text-decoration:none;font-size:14px;font-weight:500}
  #sen-side a.i:hover{background:#3e3027}
  #sen-side a.i[aria-current="page"]{background:#a9541f;color:#fff;font-weight:700}
  #sen-side a.i.en[aria-current="page"]{background:#1e2d40;color:#fff;box-shadow:inset 3px 0 0 #c9a84c}
  #sen-side a.add{display:block;margin:0 4px 6px;padding:11px 12px;border-radius:10px;background:#a9541f;color:#fff;text-decoration:none;font-weight:700;text-align:center}
  #sen-side a.add:hover{background:#7e3c14}
  #sen-side .sw{width:10px;height:10px;border-radius:3px;flex:none}
  #sen-side a.i:focus-visible{outline:2px solid #fff;outline-offset:1px}
  #sen-side .cs-sw{display:flex;align-items:center;gap:8px;margin:0 4px 10px;padding:8px 10px;border-radius:10px;border:1px dashed #ffffff55;background:transparent;color:#f2e6db;font:600 12.5px "Be Vietnam Pro",sans-serif;cursor:pointer;text-align:left}
  #sen-side .cs-sw:hover{background:#ffffff14}
  /* thanh nút cố định dưới đáy chừa chỗ cho menu trái */
  .action-bar,.bar{left:${W}px !important}
  /* đã có menu trái: ẩn nút ☰ Menu trên đầu trang */
  .top a[href="index.html"],.topbar a[href="index.html"]{display:none !important}
}`;
  const items = [
    ['Tổng quan', [['index.html', 'Trang chủ', '#c9b8a8']]],
    ['Hóa đơn nhanh', [['vi.html', 'Phòng & vé xe', '#a9541f'], ['en.html', 'Invoice (English)', '#c9a84c', 'en']]],
    ['Quản lý', [['khach.html', 'Khách hàng', '#c9b8a8'], ['khach.html#follow', 'Cần theo dõi', '#c9b8a8'],
      ['lich.html', 'Lịch công việc', '#c9b8a8'], ['xe.html', 'Xe máy trong ngày', '#c9b8a8'], ['lichsu.html', 'Lịch sử hóa đơn', '#c9b8a8'],
      ['https://sen-nghi-gio-production.up.railway.app/manager/', 'Lịch phòng ↗', '#5b8c5a']]]
  ];
  function current() {
    const page = (location.pathname.split('/').pop() || 'index.html');
    return page === 'khach.html' && location.hash === '#follow' ? 'khach.html#follow' : page;
  }
  function draw() {
    const cur = current();
    nav.innerHTML = '<a class="brand" href="index.html"><span class="logo" aria-hidden="true">' + INFO.logo + '</span><b>' + INFO.app + '</b></a>' +
      '<button type="button" class="cs-sw" id="cs-sw">⇄ Chuyển sang ' + OTHER_INFO.short + '</button>' +
      '<a class="add" href="khach.html#new">＋ Thêm khách</a>' +
      items.map(([h, links]) => '<h6>' + h + '</h6>' + links.map(([href, label, color, cls]) =>
        `<a class="i ${cls || ''}" href="${href}"${href === cur ? ' aria-current="page"' : ''}${/^https?:/.test(href) ? ' target="_blank" rel="noopener"' : ''}><span class="sw" style="background:${color}" aria-hidden="true"></span>${label}</a>`).join('')).join('');
  }
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  const nav = document.createElement('nav'); nav.id = 'sen-side'; nav.setAttribute('aria-label', 'Menu chính');
  draw();
  document.body.prepend(nav);
  nav.addEventListener('click', e => { if (e.target.closest('#cs-sw')) askSwitch(); });
  function askSwitch() {
    if (confirm('Chuyển sang hệ thống ' + OTHER_INFO.short + '?\nKhách, hóa đơn và sổ thu của hai cơ sở tách riêng.')) senSwitchCs(OTHER);
  }
  window.senAskSwitch = askSwitch;

  // Hệ thống Hòa An: đổi màu khung + nhãn cố định trên đầu mọi trang để không nhầm với Sen's
  if (CS !== 'sen') {
    const t = document.createElement('style');
    t.textContent = `#sen-side{background:${INFO.dark}}
#sen-side .logo,#sen-side a.add,#sen-side a.i[aria-current="page"]{background:${INFO.color}}
#sen-side a.i:hover{background:#ffffff14}
.top,.topbar{background:${INFO.dark} !important;color:#fff !important}
.cs-badge{flex:none;display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:999px;background:${INFO.color};color:#fff;font:700 12px/1.2 "Be Vietnam Pro",system-ui,sans-serif;letter-spacing:.02em;border:0;cursor:pointer}`;
    document.head.appendChild(t);
    const head0 = document.querySelector('.top, .topbar');
    if (head0) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'cs-badge';
      b.title = 'Đang ở hệ thống ' + INFO.short + ' · bấm để chuyển';
      b.textContent = '🏨 ' + INFO.short; b.onclick = askSwitch;
      head0.appendChild(b);
    }
    document.title = document.title.replace(/Sen's/g, INFO.short);
  }

  // nút Quay lại ở đầu mọi trang con (cả điện thoại lẫn máy tính)
  const page = location.pathname.split('/').pop() || 'index.html';
  const head = document.querySelector('.top, .topbar');
  if (page !== 'index.html' && head) {
    const back = document.createElement('button');
    back.type = 'button'; back.className = 'sen-back'; back.setAttribute('aria-label', 'Quay lại trang trước'); back.textContent = '‹';
    back.onclick = () => {
      const fromApp = document.referrer && new URL(document.referrer).origin === location.origin;
      if (fromApp && history.length > 1) history.back(); else location.href = 'index.html';
    };
    head.prepend(back);
  }
  window.addEventListener('hashchange', draw);

})();

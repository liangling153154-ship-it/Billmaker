// Mở chính trang Billmaker (vi.html / en.html ?export=1) bằng Chromium headless và lấy ảnh hóa đơn
// bằng đúng lệnh html2canvas của nút Tải PNG → ảnh giống hệt ảnh tải trên web.
// Tối đa cfg.maxConcurrentRenders lần chụp cùng lúc. Trang không được ghi gì lên Supabase:
// mọi request ghi (POST/PATCH/DELETE…) tới Supabase đều bị chặn ngay trong trình duyệt.
import { chromium, type Browser } from 'playwright';
import { cfg } from './config.js';
import { UserError } from './db.js';

let browserP: Promise<Browser> | null = null;
function browser(): Promise<Browser> {
  if (!browserP) {
    browserP = chromium.launch({ headless: true }).then(b => {
      b.on('disconnected', () => { browserP = null; });
      return b;
    }, e => { browserP = null; throw e; });
  }
  return browserP;
}
export async function closeBrowser() { if (browserP) (await browserP).close().catch(() => {}); }

// hàng đợi đơn giản: tối đa N lần chụp cùng lúc
let running = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= cfg.maxConcurrentRenders) await new Promise<void>(r => waiting.push(r));
  running++;
  try { return await fn(); }
  finally { running--; waiting.shift()?.(); }
}

// chỉ để in PDF / chụp dự phòng: ẩn form, đưa khối hóa đơn (bình thường ở left:-9999px) vào góc trên trái
const SHOW_INVOICE = 'body>*:not(#inv-export){display:none!important} #inv-export{position:absolute!important;left:0!important;top:0!important} body{margin:0!important;padding:0!important;min-height:0!important}';

export type RenderResult = { png?: Buffer; pdf?: Buffer; webFileName: string };

export function renderInvoice(o: { id: string; lang: 'vi' | 'en'; branch: string; format: 'png' | 'pdf' }): Promise<RenderResult> {
  return slot(async () => {
    const b = await browser();
    const ctx = await b.newContext({ viewport: { width: 480, height: 900 }, deviceScaleFactor: 3, locale: o.lang === 'en' ? 'en-US' : 'vi-VN', timezoneId: 'Asia/Ho_Chi_Minh' });
    try {
      // chặn mọi lệnh ghi: trang chỉ được đọc
      await ctx.route(/supabase\.co\//, route => {
        const m = route.request().method();
        if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return route.continue();
        console.warn(`[render] đã chặn ${m} tới Supabase từ trang xuất hóa đơn`);
        return route.abort('blockedbyclient');
      });
      const page = await ctx.newPage();
      const url = `${cfg.billmakerUrl}${o.lang === 'en' ? 'en.html' : 'vi.html'}?open=${encodeURIComponent(o.id)}&cs=${encodeURIComponent(o.branch)}&export=1`;
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      try {
        await page.waitForFunction(() => (window as any).__INVOICE_READY === true || !!(window as any).__INVOICE_ERROR, null, { timeout: 30_000 });
      } catch {
        throw new UserError('Trang Billmaker không báo vẽ xong hóa đơn sau 30 giây. Kiểm tra web đã có chế độ &export=1 (vi.html, en.html) và BILLMAKER_URL đúng.');
      }
      const err = await page.evaluate(() => (window as any).__INVOICE_ERROR as string | undefined);
      if (err) throw new UserError('Trang Billmaker báo lỗi: ' + err);
      const webFileName = await page.evaluate(() => (window as any).__exportFileName?.() as string);
      if (o.format === 'pdf') {
        await page.addStyleTag({ content: SHOW_INVOICE });
        const h = await page.evaluate(() => Math.ceil((document.querySelector('#inv-export') as HTMLElement).getBoundingClientRect().height));
        const pdf = await page.pdf({ width: '480px', height: `${h + 2}px`, printBackground: true, margin: { top: '0', right: '0', bottom: '0', left: '0' }, pageRanges: '1' });
        return { pdf, webFileName };
      }
      let png: Buffer | null = null;
      try {
        const dataUrl = await page.evaluate(() => (window as any).__exportPNG() as Promise<string>);
        const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
        if (b64.length > 1000) png = Buffer.from(b64, 'base64');
        else console.warn('[render] html2canvas trả ảnh rỗng, chụp bằng Chromium');
      } catch (e) {
        console.warn('[render] html2canvas lỗi, chụp bằng Chromium:', (e as Error).message);
      }
      if (!png) {
        // dự phòng: Chromium chụp thẳng khối hóa đơn (rộng 480px, deviceScaleFactor 3)
        await page.addStyleTag({ content: SHOW_INVOICE });
        png = await page.locator('#inv-export > *').first().screenshot({ type: 'png' });
      }
      return { png, webFileName };
    } finally {
      await ctx.close().catch(() => {});
    }
  });
}

// Remote MCP server (connector) cho Sen's Billmaker.
// Streamable HTTP, stateless, một endpoint /mcp (POST, GET), đăng nhập OAuth 2.1, /health cho Railway.
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { cfg } from './config.js';
import { provider, mcpUrl, SCOPE } from './auth.js';
import { initFiles, serveFile } from './files.js';
import { closeBrowser } from './render.js';
import { registerExport } from './tools/export.js';
import { registerRooms } from './tools/rooms.js';
import { registerRead } from './tools/read.js';
import { registerBikes } from './tools/bikes.js';
import { registerWrite } from './tools/write.js';

function buildServer() {
  const server = new McpServer(
    { name: 'sens-billmaker', title: "Sen's Billmaker", version: '1.0.0' },
    {
      instructions: [
        "Dữ liệu khách, hóa đơn, sổ thu, lịch phòng và xe máy của Sen's Homestay (branch 'sen', mặc định) và Hòa An (branch 'hoaan').",
        'Ngày dạng YYYY-MM-DD theo giờ Việt Nam, tiền là số nguyên VND.',
        'Các tool ghi (tao_hoa_don, sua_hoa_don, ghi_thanh_toan) mặc định dry_run=true: luôn cho người dùng xem bản xem trước và chỉ gọi lại với dry_run=false khi họ đồng ý.',
        'xuat_hoa_don trả ảnh hóa đơn giống nút Tải PNG trên web; chỉ đặt mark_sent=true khi người dùng nói đã gửi hóa đơn cho khách.',
      ].join(' '),
    },
  );
  registerExport(server);
  registerRooms(server);
  registerRead(server);
  registerBikes(server);
  registerWrite(server);
  return server;
}

const app = express();
app.set('trust proxy', 1);            // Railway đứng sau proxy: lấy đúng IP cho giới hạn đăng nhập
app.disable('x-powered-by');

app.get('/health', (_req, res) => { res.type('text/plain').send('ok'); });
app.get('/files/:token', (req, res, next) => { serveFile(req, res).catch(next); });

const resourceServerUrl = new URL(mcpUrl());
app.use(mcpAuthRouter({
  provider,
  issuerUrl: new URL(cfg.publicBase),
  resourceServerUrl,
  scopesSupported: [SCOPE],
  resourceName: "Sen's Billmaker",
}));

const bearer = requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceServerUrl) });

// stateless: mỗi request một server + transport mới
async function handleMcp(req: express.Request, res: express.Response) {
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    console.error('[mcp] lỗi xử lý request:', (e as Error).message);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Lỗi server' }, id: null });
  }
}
app.post('/mcp', bearer, express.json({ limit: '2mb' }), (req, res) => { void handleMcp(req, res); });
app.get('/mcp', bearer, (req, res) => { void handleMcp(req, res); });
app.delete('/mcp', bearer, (_req, res) => { res.status(405).set('Allow', 'GET, POST').end(); });

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error('[http] lỗi:', err?.message || err);
  if (!res.headersSent) res.status(500).type('text/plain').send('Lỗi server');
});

await initFiles();
const httpServer = app.listen(cfg.port, () => {
  console.log(`Billmaker MCP chạy ở cổng ${cfg.port}, endpoint ${mcpUrl()}`);
});
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, async () => {
  console.log(`[server] nhận ${sig}, đang tắt`);
  httpServer.close();
  await closeBrowser();
  process.exit(0);
});

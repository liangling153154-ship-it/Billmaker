// OAuth 2.1 (authorization code + PKCE, đăng ký client động) cho custom connector của Claude.
// Không lưu trạng thái: client_id, mã đăng nhập và token đều là chuỗi ký bằng TOKEN_SECRET (HMAC-SHA256),
// nên Railway khởi động lại hay deploy lại thì kết nối trong Claude vẫn còn.
// Trang đăng nhập chỉ hỏi một mật khẩu (ADMIN_PASSWORD). Token hết hạn sau 30 ngày.
// Muốn đăng xuất mọi nơi: đổi TOKEN_SECRET trên Railway.
import crypto from 'node:crypto';
import type { Response } from 'express';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { OAuthClientInformationFull, OAuthTokens, OAuthTokenRevocationRequest } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
// thông báo lỗi token đi vào header WWW-Authenticate: chỉ dùng ASCII
import { InvalidGrantError, InvalidTokenError, InvalidClientMetadataError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { cfg } from './config.js';

export const SCOPE = 'billmaker';
const key = (purpose: string) => crypto.createHmac('sha256', cfg.tokenSecret).update('billmaker-mcp:' + purpose).digest();

// ── chuỗi ký: <loại>.<base64url(json)>.<base64url(hmac)> ──
function sign(kind: string, payload: Record<string, unknown>, ttlSec: number): string {
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ ...payload, iat: now, ...(ttlSec ? { exp: now + ttlSec } : {}) })).toString('base64url');
  const mac = crypto.createHmac('sha256', key(kind)).update(kind + '.' + body).digest('base64url');
  return `${kind}.${body}.${mac}`;
}
function verify(kind: string, token: string): Record<string, any> | null {
  if (typeof token !== 'string' || token.length > 8000) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== kind) return null;
  const mac = crypto.createHmac('sha256', key(kind)).update(kind + '.' + parts[1]).digest();
  const got = Buffer.from(parts[2], 'base64url');
  if (got.length !== mac.length || !crypto.timingSafeEqual(got, mac)) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (p.exp && p.exp < Math.floor(Date.now() / 1000)) return null;
    return p;
  } catch { return null; }
}
const clientHash = (clientId: string) => crypto.createHash('sha256').update(clientId).digest('base64url').slice(0, 22);

// ── mã đăng nhập dùng một lần, token đã thu hồi (trong bộ nhớ; mất khi khởi động lại là chấp nhận được) ──
const usedCodes = new Map<string, number>();
const revoked = new Map<string, number>();
setInterval(() => {
  const now = Math.floor(Date.now() / 1000);
  for (const m of [usedCodes, revoked]) for (const [k, exp] of m) if (exp < now) m.delete(k);
}, 10 * 60_000).unref();

// ── chặn dò mật khẩu: 5 lần sai trong 15 phút thì khóa 15 phút (theo IP) ──
const fails = new Map<string, { n: number; until: number }>();
function locked(ip: string) { const f = fails.get(ip); return !!f && f.n >= 5 && f.until > Date.now(); }
function failed(ip: string) {
  const f = fails.get(ip);
  if (!f || f.until < Date.now()) fails.set(ip, { n: 1, until: Date.now() + 15 * 60_000 });
  else f.n++;
}
function samePassword(a: string, b: string) {
  const ha = crypto.createHash('sha256').update(a).digest(), hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const META_KEYS = ['redirect_uris', 'token_endpoint_auth_method', 'grant_types', 'response_types', 'client_name', 'client_uri', 'logo_uri', 'scope', 'software_id', 'software_version'] as const;

const clientsStore: OAuthRegisteredClientsStore = {
  getClient(clientId: string) {
    const p = verify('cl', clientId);
    if (!p) return undefined;
    const m = p.m as Record<string, any>;
    const isPublic = m.token_endpoint_auth_method === 'none';
    return {
      ...m,
      client_id: clientId,
      client_id_issued_at: p.iat,
      ...(isPublic ? {} : { client_secret: crypto.createHmac('sha256', key('client-secret')).update(clientId).digest('base64url'), client_secret_expires_at: 0 }),
    } as OAuthClientInformationFull;
  },
  registerClient(info) {
    const m: Record<string, unknown> = {};
    for (const k of META_KEYS) if ((info as any)[k] !== undefined) m[k] = (info as any)[k];
    const uris = info.redirect_uris || [];
    if (!uris.length || uris.length > 5 || JSON.stringify(m).length > 3000) throw new InvalidClientMetadataError('redirect_uris không hợp lệ');
    for (const u of uris) {
      const url = new URL(String(u));
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new InvalidClientMetadataError('redirect_uri phải là https');
    }
    const clientId = sign('cl', { m }, 0);
    return clientsStore.getClient(clientId) as OAuthClientInformationFull;
  },
};

function esc(s: unknown) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}
function loginPage(res: Response, client: OAuthClientInformationFull, params: AuthorizationParams, error = '') {
  const hidden = {
    client_id: client.client_id, redirect_uri: params.redirectUri, response_type: 'code',
    code_challenge: params.codeChallenge, code_challenge_method: 'S256',
    scope: (params.scopes || []).join(' '), state: params.state, resource: params.resource?.href,
  };
  const inputs = Object.entries(hidden).filter(([, v]) => v).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
  res.status(error ? 401 : 200);
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  res.setHeader('X-Frame-Options', 'DENY');
  res.type('html').send(`<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Đăng nhập Sen's Billmaker</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f6efe8;font:16px/1.5 system-ui,sans-serif;color:#2b1d14}
form{background:#fffdfa;border:1px solid #e6d6c6;border-radius:14px;padding:28px;width:min(360px,calc(100vw - 32px));box-sizing:border-box}
h1{font-size:20px;margin:0 0 4px}p{margin:0 0 18px;color:#6e5a4b;font-size:14px}
input[type=password]{width:100%;box-sizing:border-box;padding:12px;border:1px solid #c9b5a2;border-radius:9px;font-size:16px}
button{margin-top:14px;width:100%;padding:12px;border:0;border-radius:9px;background:#a9541f;color:#fff;font-weight:700;font-size:16px;cursor:pointer}
.err{color:#b3261e;font-size:14px;margin:10px 0 0}</style></head><body>
<form method="post" action="/authorize">${inputs}
<h1>Sen's Billmaker</h1><p>${esc(client.client_name || 'Claude')} muốn đọc và ghi dữ liệu Billmaker. Nhập mật khẩu connector để cho phép.</p>
<input type="password" name="password" autocomplete="current-password" placeholder="Mật khẩu" required autofocus aria-label="Mật khẩu">
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}
<button type="submit">Cho phép</button></form></body></html>`);
}

function issueTokens(clientId: string, scopes: string[], resource?: string): OAuthTokens {
  const c = clientHash(clientId), sc = scopes.length ? scopes : [SCOPE];
  return {
    access_token: sign('at', { c, sc, res: resource }, cfg.tokenTtlSec),
    token_type: 'bearer',
    expires_in: cfg.tokenTtlSec,
    refresh_token: sign('rt', { c, sc, res: resource, n: crypto.randomBytes(8).toString('base64url') }, cfg.tokenTtlSec),
    scope: sc.join(' '),
  };
}

export const mcpUrl = () => cfg.publicBase + '/mcp';

export const provider: OAuthServerProvider = {
  get clientsStore() { return clientsStore; },

  async authorize(client, params, res) {
    const req = res.req;
    const ip = req.ip || 'unknown';
    if (req.method !== 'POST' || typeof req.body?.password !== 'string') return loginPage(res, client, params);
    if (locked(ip)) return loginPage(res, client, params, 'Sai mật khẩu quá nhiều lần. Thử lại sau 15 phút.');
    if (!samePassword(req.body.password, cfg.adminPassword)) {
      failed(ip);
      console.warn('[auth] sai mật khẩu');
      return loginPage(res, client, params, 'Sai mật khẩu.');
    }
    fails.delete(ip);
    const code = sign('code', {
      c: clientHash(client.client_id), r: params.redirectUri, ch: params.codeChallenge,
      sc: params.scopes || [], res: params.resource?.href, n: crypto.randomBytes(12).toString('base64url'),
    }, 300);
    const u = new URL(params.redirectUri);
    u.searchParams.set('code', code);
    if (params.state) u.searchParams.set('state', params.state);
    console.log('[auth] đăng nhập thành công');
    res.redirect(302, u.href);
  },

  async challengeForAuthorizationCode(client, code) {
    const p = verify('code', code);
    if (!p || p.c !== clientHash(client.client_id)) throw new InvalidGrantError('Mã đăng nhập không hợp lệ hoặc đã hết hạn');
    return p.ch;
  },

  async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
    const p = verify('code', code);
    if (!p || p.c !== clientHash(client.client_id)) throw new InvalidGrantError('Mã đăng nhập không hợp lệ hoặc đã hết hạn');
    if (usedCodes.has(p.n)) throw new InvalidGrantError('Mã đăng nhập đã được dùng');
    if (redirectUri && redirectUri !== p.r) throw new InvalidGrantError('redirect_uri không khớp');
    usedCodes.set(p.n, p.exp);
    return issueTokens(client.client_id, p.sc || [], p.res);
  },

  async exchangeRefreshToken(client, refreshToken, scopes) {
    const p = verify('rt', refreshToken);
    if (!p || p.c !== clientHash(client.client_id) || revoked.has(refreshToken)) throw new InvalidGrantError('Refresh token không hợp lệ');
    const sc = scopes && scopes.length ? scopes.filter(s => (p.sc || []).includes(s)) : p.sc || [];
    revoked.set(refreshToken, p.exp);   // xoay vòng: refresh token cũ chỉ dùng được một lần
    return issueTokens(client.client_id, sc, p.res);
  },

  async verifyAccessToken(token): Promise<AuthInfo> {
    const p = verify('at', token);
    if (!p || revoked.has(token)) throw new InvalidTokenError('Invalid or expired token');
    if (p.res && p.res.replace(/\/$/, '') !== mcpUrl()) throw new InvalidTokenError('Token was not issued for this server');
    return { token, clientId: p.c, scopes: p.sc || [], expiresAt: p.exp, ...(p.res ? { resource: new URL(p.res) } : {}) };
  },

  async revokeToken(_client, request: OAuthTokenRevocationRequest) {
    const p = verify('at', request.token) || verify('rt', request.token);
    if (p) revoked.set(request.token, p.exp);
  },
};

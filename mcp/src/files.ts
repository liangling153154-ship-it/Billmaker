// File tạm cho link /files/<token>: token ngẫu nhiên 32 byte, hết hạn sau 15 phút, xóa file khi hết hạn.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';
import { cfg } from './config.js';

const dir = path.join(os.tmpdir(), 'billmaker-mcp-files');
const files = new Map<string, { file: string; name: string; mime: string; exp: number }>();

export async function initFiles() {
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  setInterval(sweep, 60_000).unref();
}

async function sweep() {
  const now = Date.now();
  for (const [t, f] of files) {
    if (f.exp <= now) { files.delete(t); await fs.rm(f.file, { force: true }).catch(() => {}); }
  }
}

export async function saveFile(buf: Buffer, name: string, mime: string): Promise<{ file_url: string; expires_at: string }> {
  const token = crypto.randomBytes(32).toString('base64url');
  const file = path.join(dir, token);
  await fs.writeFile(file, buf);
  const exp = Date.now() + cfg.fileTtlMs;
  files.set(token, { file, name, mime, exp });
  return { file_url: `${cfg.publicBase}/files/${token}`, expires_at: new Date(exp).toISOString() };
}

export async function serveFile(req: Request, res: Response) {
  const token = String(req.params.token || '');
  const f = files.get(token);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (!f || f.exp <= Date.now()) { res.status(404).type('text/plain').send('Link đã hết hạn hoặc không tồn tại.'); return; }
  const ascii = f.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.send(await fs.readFile(f.file));
}

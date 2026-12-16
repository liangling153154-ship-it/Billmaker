// Mỗi lần ghi thật → một dòng trong bảng mcp_audit (database_seninvoice). Số điện thoại bị che.
import { sen, maskDeep } from './db.js';

export async function audit(e: { tool: string; input: unknown; ref?: string | null; before?: unknown; after?: unknown; ok: boolean; error?: string | null }): Promise<string | null> {
  const { error } = await sen.from('mcp_audit').insert({
    tool: e.tool,
    input: maskDeep(e.input ?? null),
    ref: e.ref ?? null,
    before: maskDeep(e.before ?? null),
    after: maskDeep(e.after ?? null),
    ok: e.ok,
    error: e.error ?? null,
  });
  if (error) {
    console.error(`[audit] không ghi được log cho ${e.tool}: ${error.message}`);
    return 'Chưa ghi được dòng log vào mcp_audit: ' + error.message;
  }
  return null;
}

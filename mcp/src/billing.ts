// Nạp billing.js ở gốc repo: cùng một file cách tính tiền với web Billmaker.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));   // mcp/dist

export type Item = { n?: string; q?: number | null; u?: string; p?: number; disc?: number; note?: string; bus?: Record<string, string> | null };
export type Payload = Record<string, any> & {
  items?: Item[]; invoice_type?: string; bus_mode?: string; deposit?: number; deposit_pct?: number; subtotal?: number;
};
export type Totals = {
  subtotal: number; deposit: number; balance: number; deposit_mode: boolean; on_bus: boolean; deposit_pct: number;
  can_coc: number; con_lai: number; qr_amount: number; bills_total: number;
};
export type Rental = {
  key: string; kind: 'invoice' | 'combo'; ref: string; who: string; room: string; model: string; item: string; qty: number;
  from: string; to: string; note: string; refOut: string; refBack: string;
};
export type DebtRow = Rental & { a: string; b: string; days: number; price: number | null; amount: number };

export interface BillingApi {
  iRaw(it: Item): number;
  iSum(it: Item): number;
  subtotal(items: Item[] | undefined): number;
  nights(checkin?: string | null, checkout?: string | null): number;
  isDepositMode(type?: string, busMode?: string): boolean;
  isOnBus(type?: string, busMode?: string): boolean;
  depositPct(p: unknown): number;
  depositDue(sub: number, pct: unknown): number;
  totals(p: Payload): Totals;
  fmtUSD(vnd: number, rate?: number): string;
  defaultQRNote(o: Payload): string;
  vqrNote(s: string): string;
  BANKS: Record<string, { bin: string; acc: string; name: string; bank: string; label: string }>;
  qrInfo(p: Payload): null | { account: string; bank: string; acc: string; name: string; amount: number; note: string; payload: string };
  fileName(o: { invoice_type?: string; guest?: string }, lang: string, ext?: string): string;
  invoiceRow(p: Payload): Record<string, any>;
  newInvoiceId(): string;
  roomsOf(text: string): string[];
  roomStays(room: unknown, items: any[], checkin: string, checkout: string): { room: string; in: string; out: string }[] | null;
  addD(s: string, n: number): string;
  dayDiff(a: string, b: string): number;
  isDate(s: unknown): boolean;
  model(n: string): string;
  COST: [string, RegExp, number][];
  costOf(m: string): number | null;
  bikeRentals(bills: any[], invoices: any[], combos: any[], customers: any[]): Rental[];
  debtRows(rent: Rental[], month: string): DebtRow[];
  debtByModel(rows: DebtRow[]): { models: { m: string; xd: number; price: number | null; amount: number }[]; total: number; missing: { m: string }[] };
}

export const Billing: BillingApi = require(process.env.BILLING_JS || path.resolve(here, '../../billing.js'));

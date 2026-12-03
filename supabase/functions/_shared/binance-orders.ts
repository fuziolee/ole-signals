// OLE Signals - supabase/functions/_shared/binance-orders.ts
// Helper bersama untuk pengiriman + sinkronisasi order Binance Futures
// (Ronde 103b). DIPAKAI binance-send-order, binance-sync-orders, dan
// settle-signals (cancel pass Q6).
//
// Aturan:
// - TIDAK ADA secret di sini: key/secret dibaca server lewat RPC
//   read_binance_key (service_role saja), tidak pernah lewat klien.
// - SL/TP selalu reduceOnly, workingType MARK_PRICE (keputusan Q7).
// - Entry: LIMIT (GTC) untuk sinyal Limit, STOP_MARKET untuk sinyal Stop
//   (keputusan Q5 R103).
// - Q1 reduceOnly: SL/TP reduceOnly DIKIRIM bersama entry. Bila testnet
//   menolak (-2022), pemanggil harus membatalkan entry dan mengembalikan
//   'reduce_only_rejected' (JANGAN memutuskan sendiri opsi A/B/C).
import { signBinance } from "./binance.ts";

// --- Pembulatan harga/kuantitas (cermin risk.js + sql/50 Q10) -------------
export function roundToTick(price: number, tickSize: number): number {
  const ticks = Math.round(price / tickSize);
  return ticks * tickSize;
}

// qty = floor(notional / entry / step) * step (bulat ke BAWAH, Q10).
export function calcQty(notional: number, entry: number, stepSize: number): number {
  const raw = notional / entry / stepSize;
  const floored = Math.floor(raw + 1e-9);
  return floored * stepSize;
}

// id klien deterministik: "ole" + 31 hex dari uuid + huruf peran
// (e/s/t) = 35 karakter. Sama untuk retry pengiriman yang sama
// (idempotensi sisi Binance), BARU untuk replace.
export function clientOrderIds(copyId: string, suffix?: string): { entry: string; sl: string; tp: string } {
  const hex = copyId.replace(/-/g, "").slice(0, 31);
  const s = suffix ? suffix.slice(0, 8) : "";
  const base = ("ole" + hex).slice(0, 34 - s.length);
  return {
    entry: base + "e" + s,
    sl: base + "s" + s,
    tp: base + "t" + s,
  };
}

// --- Pemetaan kode error Binance -> kode ringkas kita ----------------------
const BINANCE_CODE_MAP: Record<number, string> = {
  [-2014]: "invalid_key",
  [-2015]: "invalid_permissions",
  [-1021]: "timestamp",
  [-1022]: "signature",
  [-1003]: "rate_limit",
  [-1013]: "invalid_order",
  [-1104]: "params_not_read",
  [-1111]: "precision",
  [-2010]: "order_rejected",
  [-2018]: "insufficient_balance",
  [-2019]: "margin_insufficient",
  [-2022]: "reduce_only_rejected",
  [-2011]: "order_not_found",
};

export function mapBinanceCode(code: number, msg?: string): string {
  if (code === -2010 && msg && /insufficient balance/i.test(msg)) return "insufficient_balance";
  return BINANCE_CODE_MAP[code] ?? "unknown";
}

// --- Bentuk order Binance (bentuk umum yang dipakai sync + cancel) --------
export type BinanceOrderStatus =
  | "NEW"
  | "PARTIALLY_FILLED"
  | "FILLED"
  | "CANCELED"
  | "EXPIRED"
  | "REJECTED";

export interface ParsedOrder {
  orderId: number;
  clientOrderId: string;
  status: BinanceOrderStatus;
  executedQty: number;
  origQty: number;
  price: number;
  type: string;
  side: string;
  reduceOnly: boolean;
}

export function parseOrder(raw: Record<string, unknown>): ParsedOrder {
  return {
    orderId: Number(raw.orderId),
    clientOrderId: String(raw.clientOrderId ?? ""),
    status: String(raw.status) as BinanceOrderStatus,
    executedQty: Number(raw.executedQty ?? 0),
    origQty: Number(raw.origQty ?? 0),
    price: Number(raw.price ?? 0),
    type: String(raw.type ?? ""),
    side: String(raw.side ?? ""),
    reduceOnly: raw.reduceOnly === true,
  };
}

// --- Klien Binance (signed, fetch bisa di-inject untuk tes) ---------------
export interface BinanceCredentials {
  apiKey: string;
  apiSecret: string;
}

export interface BinanceError extends Error {
  code?: number;
  httpStatus?: number;
}

export class BinanceClient {
  private baseUrl: string;
  private creds: BinanceCredentials;
  private fetchFn: typeof fetch;

  constructor(creds: BinanceCredentials, fetchFn: typeof fetch = fetch, baseUrl = "https://testnet.binancefuture.com") {
    this.creds = creds;
    this.fetchFn = fetchFn;
    this.baseUrl = baseUrl;
  }

  private async signed<T>(method: "GET" | "POST" | "DELETE", path: string, params: Record<string, string | number | boolean> = {}): Promise<T> {
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) query.set(k, String(v));
    const timestamp = Date.now();
    query.set("timestamp", String(timestamp));
    const signature = await signBinance(this.creds.apiSecret, query.toString());
    query.set("signature", signature);
    const url = this.baseUrl + path + "?" + query.toString();
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method,
        headers: { "X-MBX-APIKEY": this.creds.apiKey },
      });
    } catch (e) {
      const err = new Error("network: " + (e instanceof Error ? e.message : String(e))) as BinanceError;
      throw err;
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      // R103b-fix2: catat galat Binance SEKALI sebelum throw, supaya
      // kegagalan kirim/sync terlacak di log fungsi (V1-ulang gagal
      // 'unknown' tanpa jejak apa pun). Hanya method/path/status/
      // code/msg; body galat Binance tidak mengandung secret, dan
      // query (berisi signature) TIDAK pernah di-log.
      const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
      console.error("binance-error " + method + " " + path + " http=" + res.status + " code=" + String(b.code ?? "?") + " msg=" + String(b.msg ?? ""));
      const err = new Error("binance " + res.status + ": " + JSON.stringify(body)) as BinanceError;
      err.httpStatus = res.status;
      if (typeof body === "object" && body !== null && typeof (body as Record<string, unknown>).code === "number") {
        err.code = (body as Record<string, unknown>).code as number;
      }
      throw err;
    }
    return body as T;
  }

  getAccount(): Promise<Record<string, unknown>> {
    return this.signed<Record<string, unknown>>("GET", "/fapi/v2/account", {});
  }

  placeOrder(params: Record<string, string | number | boolean>): Promise<Record<string, unknown>> {
    return this.signed<Record<string, unknown>>("POST", "/fapi/v1/order", params);
  }

  cancelOrder(symbol: string, orderId: number): Promise<Record<string, unknown>> {
    return this.signed<Record<string, unknown>>("DELETE", "/fapi/v1/order", { symbol, orderId });
  }

  getOrder(symbol: string, orderId: number): Promise<ParsedOrder> {
    return this.signed<Record<string, unknown>>("GET", "/fapi/v1/order", { symbol, orderId }).then(parseOrder);
  }

  getPositionRisk(symbol: string): Promise<Record<string, unknown>[]> {
    return this.signed<Record<string, unknown>[]>("GET", "/fapi/v2/positionRisk", { symbol });
  }
}

// --- Paket order salinan (entry + SL + TP) --------------------------------
// Bentuk yang dipakai binance-send-order; dipisah supaya bisa diuji
// tanpa jaringan.
export interface CopyOrderSpec {
  symbol: string;
  side: "BUY" | "SELL";
  entry: number;
  stopLoss: number;
  takeProfit: number;
  qty: number;
  entryType: "stop" | "limit";
  tickSize: number;
}

export function buildCloseParams(
  symbol: string,
  closeSide: "BUY" | "SELL",
  qty: number,
  stopLoss: number,
  takeProfit: number,
  tickSize: number,
  ids: { sl: string; tp: string },
): {
  sl: Record<string, string | number | boolean>;
  tp: Record<string, string | number | boolean>;
} {
  return {
    sl: {
      symbol,
      side: closeSide,
      type: "STOP_MARKET",
      quantity: qty,
      stopPrice: roundToTick(stopLoss, tickSize),
      newClientOrderId: ids.sl,
      timeInForce: "GTC",
      reduceOnly: true,
      workingType: "MARK_PRICE",
    },
    tp: {
      symbol,
      side: closeSide,
      type: "TAKE_PROFIT_MARKET",
      quantity: qty,
      stopPrice: roundToTick(takeProfit, tickSize),
      newClientOrderId: ids.tp,
      timeInForce: "GTC",
      reduceOnly: true,
      workingType: "MARK_PRICE",
    },
  };
}

export function buildOrderParams(spec: CopyOrderSpec, ids: { entry: string; sl: string; tp: string }): {
  entry: Record<string, string | number | boolean>;
  sl: Record<string, string | number | boolean>;
  tp: Record<string, string | number | boolean>;
} {
  const entryPrice = roundToTick(spec.entry, spec.tickSize);
  const entry = spec.entryType === "stop"
    ? {
      symbol: spec.symbol,
      side: spec.side,
      type: "STOP_MARKET",
      quantity: spec.qty,
      stopPrice: entryPrice,
      newClientOrderId: ids.entry,
      timeInForce: "GTC",
    }
    : {
      symbol: spec.symbol,
      side: spec.side,
      type: "LIMIT",
      quantity: spec.qty,
      price: entryPrice,
      newClientOrderId: ids.entry,
      timeInForce: "GTC",
    };
  const closeSide = spec.side === "BUY" ? "SELL" : "BUY";
  const { sl, tp } = buildCloseParams(
    spec.symbol, closeSide, spec.qty, spec.stopLoss, spec.takeProfit, spec.tickSize, ids,
  );
  return { entry, sl, tp };
}

// --- Cancel pass Q6 (dipakai settle-signals + binance-sync-orders) ---------
// Untuk setiap salinan yang sinyalnya sudah berakhir (WIN/LOSS/CANCELLED/
// EXPIRED) dan order entry-nya masih NEW: batalkan entry + SL + TP.
// Entry PARTIALLY_FILLED: batalkan sisa entry + sesuaikan SL/TP ke
// kuantitas terisi (Q7). Entry FILLED: JANGAN batalkan apa pun (Q9.2,
// posisi dibiarkan jalan).
export interface EndedCopyRow {
  copyId: string;
  symbol: string;
  entryOrderId: number | null;
  slOrderId: number | null;
  tpOrderId: number | null;
  orderStatus: string | null;
  filledQty: number | null;
  stopLoss: number;
  takeProfit: number;
  tickSize: number;
}

export interface CancelPassResult {
  copyId: string;
  action: "cancelled" | "adjusted" | "left_running" | "failed";
  detail?: string;
}

export async function cancelOrdersForEndedSignals(
  client: BinanceClient,
  rows: EndedCopyRow[],
  onUpdate: (copyId: string, patch: { orderStatus: string; slOrderId?: number | null; tpOrderId?: number | null }) => Promise<void>,
): Promise<CancelPassResult[]> {
  const out: CancelPassResult[] = [];
  for (const row of rows) {
    try {
      if (!row.entryOrderId) {
        out.push({ copyId: row.copyId, action: "left_running", detail: "no order" });
        continue;
      }
      if (row.orderStatus === "filled" || row.orderStatus === "tp_hit" || row.orderStatus === "sl_hit") {
        out.push({ copyId: row.copyId, action: "left_running", detail: "position open" });
        continue;
      }
      if (row.orderStatus === "partial") {
        const entry = await client.getOrder(row.symbol, row.entryOrderId);
        const filled = entry.executedQty;
        await client.cancelOrder(row.symbol, row.entryOrderId);
        let newSl: number | null = null;
        let newTp: number | null = null;
        if (row.slOrderId) await client.cancelOrder(row.symbol, row.slOrderId);
        if (row.tpOrderId) await client.cancelOrder(row.symbol, row.tpOrderId);
        if (filled > 0) {
          const ids = clientOrderIds(row.copyId, "adj" + String(Date.now()).slice(-4));
          const closeSide = entry.side === "BUY" ? "SELL" : "BUY";
          const close = buildCloseParams(row.symbol, closeSide, filled, row.stopLoss, row.takeProfit, row.tickSize, ids);
          const sl = await client.placeOrder(close.sl);
          newSl = Number((sl as Record<string, unknown>).orderId);
          const tp = await client.placeOrder(close.tp);
          newTp = Number((tp as Record<string, unknown>).orderId);
        }
        await onUpdate(row.copyId, { orderStatus: "cancelled_signal", slOrderId: newSl, tpOrderId: newTp });
        out.push({ copyId: row.copyId, action: "adjusted", detail: "filled=" + filled });
        continue;
      }
      if (row.slOrderId) await client.cancelOrder(row.symbol, row.slOrderId);
      if (row.tpOrderId) await client.cancelOrder(row.symbol, row.tpOrderId);
      await client.cancelOrder(row.symbol, row.entryOrderId);
      await onUpdate(row.copyId, { orderStatus: "cancelled_signal" });
      out.push({ copyId: row.copyId, action: "cancelled" });
    } catch (e) {
      const err = e as BinanceError;
      if (err.code === -2011) {
        await onUpdate(row.copyId, { orderStatus: "cancelled_signal" });
        out.push({ copyId: row.copyId, action: "cancelled", detail: "already gone (-2011)" });
      } else {
        out.push({ copyId: row.copyId, action: "failed", detail: err.message });
      }
    }
  }
  return out;
}

// OLE Signals - supabase/functions/_shared/binance-orders.ts
// Helper bersama untuk pengiriman + sinkronisasi order Binance Futures
// (Ronde 103b). DIPAKAI binance-send-order, binance-sync-orders, dan
// settle-signals (cancel pass Q6).
//
// Aturan:
// - TIDAK ADA secret di sini: key/secret dibaca server lewat RPC
//   read_binance_key (service_role saja), tidak pernah lewat klien.
// - SL/TP reduceOnly, workingType MARK_PRICE (keputusan Q7);
//   KECUALI di Hedge mode (R103b-fix46): Binance menolak
//   reduceOnly di kedua endpoint (-1106); positionSide saja
//   yang menentukan penutupan.
// - Entry: LIMIT (GTC) untuk sinyal Limit, STOP_MARKET untuk sinyal Stop
//   (keputusan Q5 R103).
// - R103b-fix3: order kondisional (entry Stop, SL, TP) TIDAK LAGI lewat
//   POST /fapi/v1/order: Binance menolaknya dengan -4120 sejak migrasi
//   2025-12-09. Order kondisional lewat Algo Order API
//   (POST/GET/DELETE /fapi/v1/algoOrder, algoType=CONDITIONAL,
//   triggerPrice bukan stopPrice, clientAlgoId bukan newClientOrderId,
//   ID yang disimpan = algoId). Entry LIMIT tetap /fapi/v1/order.
// - Q1 reduceOnly (R103b-fix4, opsi B diputuskan user 2026-12-03):
//   SL/TP yang BISA dipasang dipasang bersama entry; kaki yang
//   ditolak -2021 (trigger sudah terlewat pasar) DITUNDA, ID-nya
//   tetap NULL, dan sync menempatkannya saat entry terisi (saat
//   terisi, harga ada di entry sehingga kaki tidak mungkin
//   terlewat lagi). -2022 tetap kegagalan, bukan ditunda.
//   Bila kaki tertunda gagal -2021 LAGI di sync (harga lewat
//   trigger antara fill dan sync), posisi DITUTUP DI MARKET
//   (lihat placeMissingCloseLegs).
// - R103b-fix9 (leverage + margin type): sebelum entry, server mengatur
//   margin type ke CROSSED (R103b-fix11 membalikkan Q2: ISOLATED ->
//   CROSSED, perintah user 2026-12-04 20:38 WIB) lalu leverage dari
//   copies, lewat POST /fapi/v1/marginType dan POST /fapi/v1/leverage
//   (helper ensureCrossedMargin / ensureLeverage). Keduanya
//   fail-closed: ditolak -> kirim gagal, tidak pernah lanjut
//   diam-diam. -4046 (sudah CROSSED) = sukses; -4047/-4048
//   (order/posisi terbuka) = margin_type_blocked. Di replace,
//   leverage diatur sebelum batal paket lama (pre_cancel), marginType
//   sesudah batal (post_cancel) karena -4047 melarang ubah margin
//   selagi ada order terbuka.
// - R103b-fix13 (fix12, F-07): ensureCrossedMargin membaca mode dulu
//   lewat GET /fapi/v2/positionRisk dan MELEWATI POST bila sudah
//   CROSSED (POST ditolak -4067 bila ada order terbuka padahal mode
//   sudah benar, log live 2026-12-04 17:37:19Z). -4067 dipetakan ke
//   margin_type_blocked seperti -4047/-4048. Baca gagal -> POST seperti
//   perilaku lama (fail-safe, jangan gagalkan kirim).
// - R103b-fix13 (F-06 + fix8-A): SATU helper verifyAlgoOrderStatus
//   untuk verifikasi-setelah-pasang, verifikasi-setelah-batal, dan
//   gap-close. cancelCloseLeg kini tri-state (gone/open/unknown);
//   hanya "gone" yang men-null-kan ID + menghitung legs_cleaned.
//   Gap-close (maybeGapClosePosition) hanya cadangan: tutup market
//   bila kaki hilang/mati DAN mark sudah menyentuh SL/TP.
import { signBinance } from "./binance.ts";
import { timedFetch } from "./http.ts";

// --- Pembulatan harga/kuantitas (cermin risk.js + sql/50 Q10) -------------
// R103b-fix4 (-1111): aritmetika float mentah menghasilkan ekor
// desimal (roundToTick(52280.57, 0.10) = 52280.600000000006;
// 93 * 0.0001 = 0.009300000000000001) yang ditolak Binance.
// Semua angka kirim HARUS lewat helper di bawah: hitung dalam
// satuan tick/step bulat, lalu format ke jumlah desimal tick/step
// persis dengan toFixed sebelum dikembalikan sebagai number.
function decimalsOf(step: number): number {
  const s = String(step);
  if (s.includes("e") || s.includes("E")) {
    const [mant, exp] = s.split(/[eE]/);
    const mDec = (mant.split(".")[1] || "").length;
    return Math.max(0, mDec - Number(exp));
  }
  return (s.split(".")[1] || "").length;
}

export function roundToTick(price: number, tickSize: number): number {
  const ticks = Math.round(price / tickSize);
  return Number((ticks * tickSize).toFixed(decimalsOf(tickSize)));
}

// qty = floor(notional / entry / step) * step (bulat ke BAWAH, Q10).
export function calcQty(notional: number, entry: number, stepSize: number): number {
  const raw = notional / entry / stepSize;
  const floored = Math.floor(raw + 1e-9);
  return Number((floored * stepSize).toFixed(decimalsOf(stepSize)));
}

// Kuantitas yang sudah terisi (executedQty dari Binance) dibulatkan
// ke step TERDEKAT: nilainya sudah kelipatan step menurut Binance,
// round hanya membersihkan noise float, bukan mengubah nilai.
export function roundToStep(qty: number, stepSize: number): number {
  const steps = Math.round(qty / stepSize);
  return Number((steps * stepSize).toFixed(decimalsOf(stepSize)));
}

// id klien deterministik: "ole" + 31 hex dari uuid + huruf peran
// (e/s/t/c) = 35 karakter. Sama untuk retry pengiriman yang sama
// (idempotensi sisi Binance), BARU untuk replace. 'c' = order tutup
// market (R103b-fix4).
export function clientOrderIds(copyId: string, suffix?: string): { entry: string; sl: string; tp: string; close: string } {
  const hex = copyId.replace(/-/g, "").slice(0, 31);
  const s = suffix ? suffix.slice(0, 8) : "";
  const base = ("ole" + hex).slice(0, 34 - s.length);
  return {
    entry: base + "e" + s,
    sl: base + "s" + s,
    tp: base + "t" + s,
    close: base + "c" + s,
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
  [-2021]: "trigger_passed",
  [-2011]: "order_not_found",
  [-4120]: "algo_order_required",
  // R103b-fix45: akun Hedge menolak order tanpa positionSide.
  [-4061]: "position_side_mismatch",
  // R103b-fix46: akun Hedge menolak reduceOnly di kedua endpoint.
  [-1106]: "reduce_only_not_allowed",
};

export function mapBinanceCode(code: number | undefined, msg?: string): string {
  if (code === -2010 && msg && /insufficient balance/i.test(msg)) return "insufficient_balance";
  return (code === undefined ? undefined : BINANCE_CODE_MAP[code]) ?? "unknown";
}

// --- Klasifikasi kode gagal replace (r103b-fix31) --------------------------
// TRANSIENT: gangguan waktu/beban/jam yang bisa sembuh sendiri; retry
// selama sinyal masih PENDING. 'network' dihasilkan pemanggil bila
// galat tidak membawa kode Binance (fetch gagal).
// R103b-fix37: "cancel_unverified" transient: batal kaki tak terverifikasi
// hilang bisa sembuh sendiri tick berikut (kaki hilang, atau GET verifikasi
// berhasil); retry, jangan fail-fast ke 'failed'.
// DETERMINISTIK: tidak sembuh sendiri bila angka/keadaan sama; fail-fast
// (batal terverifikasi + 'failed'). 'unknown' deterministik atas
// perintah tugas: kode tak terpetakan tidak bisa dibedakan transient
// atau bukan dari string kodenya saja. Jaring pengamannya pemulihan:
// preflight lokal tidak bisa mereproduksi 'unknown', jadi upaya
// berikutnya jalan; bila penyebabnya transient (-1000 misalnya),
// upaya itu berhasil.
export const TRANSIENT_REPLACE_CODES = new Set(["network", "rate_limit", "timestamp", "signature", "cancel_unverified"]);
export const CLAMPABLE_REPLACE_CODES = new Set(["leverage", "maxleverage"]);
export const DETERMINISTIC_REPLACE_CODES = new Set([
  "invalid_key", "invalid_permissions", "invalid_order", "params_not_read",
  "precision", "order_rejected", "insufficient_balance", "margin_insufficient",
  "reduce_only_rejected", "trigger_passed", "order_not_found", "algo_order_required",
  "position_side_mismatch", "reduce_only_not_allowed",
  "invalid", "risk", "leverage", "maxleverage", "minnotional", "no_trade",
  "unknown", "leverage_rejected", "margin_type_blocked", "margin_type_rejected",
]);
export function isTransientReplaceCode(code: string | null | undefined): boolean {
  return !!code && TRANSIENT_REPLACE_CODES.has(code);
}
export function isDeterministicReplaceCode(code: string | null | undefined): boolean {
  return !!code && DETERMINISTIC_REPLACE_CODES.has(code);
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

// --- Bentuk order algo (R103b-fix3) ----------------------------------------
// Respons place/query algo: algoId (bukan orderId), algoStatus (bukan
// status), actualOrderId ("" bila belum terpicu; orderId order biasa
// bila terpicu), actualQty (hanya bila terisi/sebagian terisi).
export type AlgoOrderStatus =
  | "NEW"
  | "TRIGGERING"
  | "TRIGGERED"
  | "FINISHED"
  | "REJECTED"
  | "CANCELED"
  | "EXPIRED";

export interface ParsedAlgo {
  algoId: number;
  clientAlgoId: string;
  algoStatus: AlgoOrderStatus;
  orderType: string;
  side: string;
  quantity: number;
  triggerPrice: number;
  actualOrderId: number | null;
  actualQty: number | null;
  actualPrice: number;
  reduceOnly: boolean;
}

export function parseAlgoOrder(raw: Record<string, unknown>): ParsedAlgo {
  const actualId = raw.actualOrderId;
  const actualQty = raw.actualQty;
  return {
    algoId: Number(raw.algoId),
    clientAlgoId: String(raw.clientAlgoId ?? ""),
    algoStatus: String(raw.algoStatus) as AlgoOrderStatus,
    orderType: String(raw.orderType ?? ""),
    side: String(raw.side ?? ""),
    quantity: Number(raw.quantity ?? 0),
    triggerPrice: Number(raw.triggerPrice ?? 0),
    actualOrderId: actualId === "" || actualId == null ? null : Number(actualId),
    actualQty: actualQty === "" || actualQty == null ? null : Number(actualQty),
    actualPrice: Number(raw.actualPrice ?? 0),
    reduceOnly: raw.reduceOnly === true,
  };
}

// --- Bentuk order algo terbuka (R103b-fix6, D2) ----------------------------
// Entri daftar GET /fapi/v1/openAlgoOrders. Bentuk respons endpoint ini
// TIDAK sepenuhnya terkonfirmasi dari dokumen resmi (halaman USD-M
// tidak termuat saat verifikasi 2026-12-03; yang terkonfirmasi dari
// konektor JS resmi: endpoint ada, symbol opsional, bobot 1/40).
// Karena itu parse defensif: tanpa algoId yang valid -> null (entri
// dilewati); field lain yang hilang/tipe salah -> nilai netral yang
// TIDAK PERNAH cocok di findExistingLeg (fail-safe: tempatkan baru).
export interface OpenAlgoOrder {
  algoId: number;
  clientAlgoId: string;
  side: string;
  triggerPrice: number;
  quantity: number;
  reduceOnly: boolean;
  algoStatus: string;
}

export function parseOpenAlgoOrder(raw: Record<string, unknown>): OpenAlgoOrder | null {
  const algoId = Number(raw.algoId);
  if (!Number.isFinite(algoId)) return null;
  return {
    algoId,
    clientAlgoId: typeof raw.clientAlgoId === "string" ? raw.clientAlgoId : "",
    side: typeof raw.side === "string" ? raw.side : "",
    triggerPrice: Number(raw.triggerPrice ?? NaN),
    quantity: Number(raw.quantity ?? NaN),
    reduceOnly: raw.reduceOnly === true,
    algoStatus: typeof raw.algoStatus === "string" ? raw.algoStatus : "",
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
  // R103b-fix45: mode posisi akun, memoize per instance (undefined =
  // belum dibaca, null = baca gagal). Lihat getHedgeMode.
  private hedgeMode: boolean | null | undefined;

  constructor(creds: BinanceCredentials, fetchFn: typeof fetch = timedFetch, baseUrl = "https://testnet.binancefuture.com") {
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

  // R103b-fix3: Algo Order API (migrasi Binance 2025-12-09). Order
  // kondisional (STOP_MARKET/TAKE_PROFIT_MARKET) hanya lewat sini.
  placeAlgoOrder(params: Record<string, string | number | boolean>): Promise<ParsedAlgo> {
    return this.signed<Record<string, unknown>>("POST", "/fapi/v1/algoOrder", params).then(parseAlgoOrder);
  }

  cancelAlgoOrder(algoId: number): Promise<Record<string, unknown>> {
    return this.signed<Record<string, unknown>>("DELETE", "/fapi/v1/algoOrder", { algoId });
  }

  getAlgoOrder(algoId: number): Promise<ParsedAlgo> {
    return this.signed<Record<string, unknown>>("GET", "/fapi/v1/algoOrder", { algoId }).then(parseAlgoOrder);
  }

  // R103b-fix6 (D2, A2): daftar order algo TERBUKA untuk satu symbol.
  // Parameter symbol OPSIONAL menurut dokumen resmi Binance (konektor
  // JS resmi: bobot 1 bila symbol dikirim, 40 bila tidak; "If the
  // symbol is not sent, orders for all symbols will be returned").
  // Kami SELALU mengirim symbol (bobot 1 + daftar sudah tersaring).
  // Respons BUKAN array -> [] (pemanggil fail-safe: adopsi luput,
  // tempatkan baru). Entri yang tidak bisa diparse dilewati.
  async listOpenAlgoOrders(symbol: string): Promise<OpenAlgoOrder[]> {
    const raw = await this.signed<unknown>("GET", "/fapi/v1/openAlgoOrders", { symbol });
    if (!Array.isArray(raw)) return [];
    const out: OpenAlgoOrder[] = [];
    for (const item of raw) {
      const parsed = parseOpenAlgoOrder(item as Record<string, unknown>);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  // R103b-fix34: daftar order reguler TERBUKA untuk satu symbol
  // (dipakai adopsi entry Limit; entry Stop memakai
  // listOpenAlgoOrders). GET /fapi/v1/openOrders, signed; symbol
  // selalu dikirim (bobot 1). Respons BUKAN array -> [] (pemanggil
  // fail-safe: adopsi luput, tempatkan baru). Entri tanpa orderId
  // berhingga dilewati.
  async listOpenOrders(symbol: string): Promise<ParsedOrder[]> {
    const raw = await this.signed<unknown>("GET", "/fapi/v1/openOrders", { symbol });
    if (!Array.isArray(raw)) return [];
    const out: ParsedOrder[] = [];
    for (const item of raw) {
      const parsed = parseOrder(item as Record<string, unknown>);
      if (Number.isFinite(parsed.orderId)) out.push(parsed);
    }
    return out;
  }

  getPositionRisk(symbol: string): Promise<Record<string, unknown>[]> {
    return this.signed<Record<string, unknown>[]>("GET", "/fapi/v2/positionRisk", { symbol });
  }

  // R103b-fix45: mode posisi akun (Hedge vs One-way).
  // GET /fapi/v1/positionSide/dual (signed, bobot 30) ->
  // { dualSidePosition: true/false }. Memoize per instance:
  // send-order 1 client per invokasi, sync 1 client per follower
  // per tick (clientByFollower), settle 1 client per grup. Baca
  // gagal -> null (fail-safe: kirim seperti perilaku lama; akun
  // Hedge lalu gagal deterministik -4061 dengan kode jelas).
  async getHedgeMode(): Promise<boolean | null> {
    if (this.hedgeMode !== undefined) return this.hedgeMode;
    try {
      const res = await this.signed<Record<string, unknown>>("GET", "/fapi/v1/positionSide/dual", {});
      this.hedgeMode = res.dualSidePosition === true;
    } catch {
      this.hedgeMode = null;
    }
    return this.hedgeMode;
  }

  // positionSide untuk SATU arah posisi. Hedge -> LONG/SHORT;
  // One-way atau baca gagal -> undefined (dihilangkan, perilaku lama).
  async positionSideFor(direction: "BUY" | "SELL"): Promise<"LONG" | "SHORT" | undefined> {
    const hedge = await this.getHedgeMode();
    if (hedge !== true) return undefined;
    return positionSideForDirection(direction, true);
  }

  // R103b-fix9: atur leverage + margin type per symbol SEBELUM entry.
  // Keduanya endpoint signed, bobot 1. Respons leverage mengembalikan
  // leverage yang diterapkan (echo); respons marginType {code:200,
  // msg:"success"}.
  setLeverage(symbol: string, leverage: number): Promise<Record<string, unknown>> {
    return this.signed<Record<string, unknown>>("POST", "/fapi/v1/leverage", { symbol, leverage });
  }

  setMarginType(symbol: string, marginType: "ISOLATED" | "CROSSED"): Promise<Record<string, unknown>> {
    return this.signed<Record<string, unknown>>("POST", "/fapi/v1/marginType", { symbol, marginType });
  }
}

// --- Penyiapan akun sebelum entry (R103b-fix9) ---------------------------
// Leverage + margin type adalah state per symbol di Binance, bukan
// bagian order. Keduanya HARUS diterapkan sebelum entry, fail-closed:
// gagal -> kirim gagal dengan kode jelas, tidak pernah lanjut dengan
// pengaturan yang salah.
// - POST /fapi/v1/leverage mengembalikan leverage yang diterapkan
//   (echo); bila echo beda dari yang diminta (silent cap) -> tolak.
// - POST /fapi/v1/marginType sukses {code:200, msg:"success"}; -4046
//   (sudah di mode itu) = sukses; -4047 (order terbuka) / -4048
//   (posisi terbuka) = blocked.
// Pemetaan galat code-agnostic: kode infra dipertahankan, kode lain
// jatuh ke fallback (kode penolakan tier leverage persis belum
// terverifikasi live, jadi rancangan tidak boleh bergantung padanya).
function setupErrorCode(err: BinanceError, fallback: string): string {
  if (err.code === undefined) return "network";
  if ([-2014, -2015, -1021, -1022, -1003].includes(err.code)) return mapBinanceCode(err.code);
  return fallback;
}

export async function ensureLeverage(
  client: BinanceClient,
  symbol: string,
  leverage: number,
): Promise<{ ok: true } | { ok: false; code: string }> {
  try {
    const res = await client.setLeverage(symbol, leverage);
    if (Number(res.leverage) !== leverage) return { ok: false, code: "leverage_rejected" };
    return { ok: true };
  } catch (e) {
    return { ok: false, code: setupErrorCode(e as BinanceError, "leverage_rejected") };
  }
}

// R103b-fix13 (fix12): baca mode margin simbol saat ini dari
// GET /fapi/v2/positionRisk. Dokumen resmi Binance (Position
// Information V2): baris dikembalikan walau tanpa posisi (contoh
// respons: positionAmt "0.000" + marginType), tidak seperti V3 yang
// eksplisit hanya mengembalikan simbol berposisi/order. Gagal baca /
// tanpa baris / marginType tak dikenal -> null (fail-safe: pemanggil
// POST seperti perilaku lama).
export async function getSymbolMarginType(
  client: BinanceClient,
  symbol: string,
): Promise<"cross" | "isolated" | null> {
  try {
    const rows = await client.getPositionRisk(symbol);
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const row = rows.find((r) => String(r.symbol ?? "") === symbol) ?? rows[0];
    const mt = typeof row.marginType === "string" ? row.marginType.toLowerCase() : "";
    if (mt === "cross") return "cross";
    if (mt === "isolated") return "isolated";
    return null;
  } catch {
    return null;
  }
}

export async function ensureCrossedMargin(
  client: BinanceClient,
  symbol: string,
): Promise<{ ok: true; alreadyCrossed?: boolean; skippedPost?: boolean } | { ok: false; code: string }> {
  // R103b-fix13 (fix12, F-07): baca mode dulu; lewati POST bila sudah
  // CROSSED. POST marginType ditolak -4067 bila ada order terbuka
  // padahal mode sudah benar (log live 2026-12-04 17:37:19Z).
  const current = await getSymbolMarginType(client, symbol);
  if (current === "cross") return { ok: true, alreadyCrossed: true, skippedPost: true };
  try {
    await client.setMarginType(symbol, "CROSSED");
    return { ok: true };
  } catch (e) {
    const err = e as BinanceError;
    if (err.code === -4046) return { ok: true, alreadyCrossed: true };
    if (err.code === -4047 || err.code === -4048 || err.code === -4067) return { ok: false, code: "margin_type_blocked" };
    return { ok: false, code: setupErrorCode(err, "margin_type_rejected") };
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

// Bentuk param order algo (R103b-fix3): satu sumber kebenaran untuk
// bentuk POST /fapi/v1/algoOrder. Beda dari order reguler:
// algoType=CONDITIONAL wajib, triggerPrice (bukan stopPrice),
// clientAlgoId (bukan newClientOrderId), workingType MARK_PRICE
// wajib eksplisit (default algo = CONTRACT_PRICE). reduceOnly hanya
// untuk SL/TP (order penutup); entry buka posisi tidak reduceOnly.
// R103b-fix46: di Hedge reduceOnly DILARANG di kedua endpoint
// (-1106, dokumen Binance); positionSide yang ada berarti Hedge,
// jadi reduceOnly dihilangkan bila positionSide terisi.
// R103b-fix45: SATU sumber kebenaran arah posisi -> positionSide.
// Hedge: BUY -> LONG, SELL -> SHORT. One-way (hedge false): undefined
// (dihilangkan, perilaku lama). Dipakai positionSideFor + tes.
export function positionSideForDirection(direction: "BUY" | "SELL", hedge: boolean): "LONG" | "SHORT" | undefined {
  if (!hedge) return undefined;
  return direction === "BUY" ? "LONG" : "SHORT";
}

export function algoParams(base: {
  symbol: string;
  side: "BUY" | "SELL";
  type: string;
  quantity: number;
  triggerPrice: number;
  clientAlgoId: string;
  reduceOnly: boolean;
  positionSide?: "LONG" | "SHORT";
}): Record<string, string | number | boolean> {
  return {
    algoType: "CONDITIONAL",
    symbol: base.symbol,
    side: base.side,
    type: base.type,
    quantity: base.quantity,
    triggerPrice: base.triggerPrice,
    clientAlgoId: base.clientAlgoId,
    timeInForce: "GTC",
    // R103b-fix46: reduceOnly dan positionSide saling meniadakan;
    // positionSide yang terisi berarti Hedge -> reduceOnly
    // dihilangkan (dokumen Binance: "Cannot be sent in Hedge
    // Mode"). One-way (positionSide undefined) -> tetap dikirim.
    ...(base.reduceOnly && !base.positionSide ? { reduceOnly: true } : {}),
    ...(base.positionSide ? { positionSide: base.positionSide } : {}),
    workingType: "MARK_PRICE",
  };
}

export function buildCloseParams(
  symbol: string,
  closeSide: "BUY" | "SELL",
  qty: number,
  stopLoss: number,
  takeProfit: number,
  tickSize: number,
  ids: { sl: string; tp: string },
  positionSide?: "LONG" | "SHORT",
): {
  sl: Record<string, string | number | boolean>;
  tp: Record<string, string | number | boolean>;
} {
  // R103b-fix3: SL/TP selalu kondisional -> bentuk algo (bukan
  // /fapi/v1/order). Pemanggil mengirimnya lewat placeAlgoOrder
  // dan membaca algoId.
  return {
    sl: algoParams({
      symbol,
      side: closeSide,
      type: "STOP_MARKET",
      quantity: qty,
      triggerPrice: roundToTick(stopLoss, tickSize),
      clientAlgoId: ids.sl,
      reduceOnly: true,
      positionSide,
    }),
    tp: algoParams({
      symbol,
      side: closeSide,
      type: "TAKE_PROFIT_MARKET",
      quantity: qty,
      triggerPrice: roundToTick(takeProfit, tickSize),
      clientAlgoId: ids.tp,
      reduceOnly: true,
      positionSide,
    }),
  };
}

// R103b-fix4: bentuk param entry saja (dipakai send-order opsi B;
// kaki dibangun terpisah oleh placeCloseLegsBestEffort).
export function buildEntryParams(spec: CopyOrderSpec, entryId: string, positionSide?: "LONG" | "SHORT"): Record<string, string | number | boolean> {
  const entryPrice = roundToTick(spec.entry, spec.tickSize);
  // R103b-fix3: entry Stop -> bentuk algo (placeAlgoOrder, baca
  // algoId); entry Limit -> bentuk reguler (placeOrder, baca
  // orderId).
  return spec.entryType === "stop"
    ? algoParams({
      symbol: spec.symbol,
      side: spec.side,
      type: "STOP_MARKET",
      quantity: spec.qty,
      triggerPrice: entryPrice,
      clientAlgoId: entryId,
      reduceOnly: false,
      positionSide,
    })
    : {
      symbol: spec.symbol,
      side: spec.side,
      type: "LIMIT",
      quantity: spec.qty,
      price: entryPrice,
      newClientOrderId: entryId,
      timeInForce: "GTC",
      ...(positionSide ? { positionSide } : {}),
    };
}

export function buildOrderParams(spec: CopyOrderSpec, ids: { entry: string; sl: string; tp: string }, positionSide?: "LONG" | "SHORT"): {
  entry: Record<string, string | number | boolean>;
  sl: Record<string, string | number | boolean>;
  tp: Record<string, string | number | boolean>;
} {
  const entry = buildEntryParams(spec, ids.entry, positionSide);
  const closeSide = spec.side === "BUY" ? "SELL" : "BUY";
  const { sl, tp } = buildCloseParams(
    spec.symbol, closeSide, spec.qty, spec.stopLoss, spec.takeProfit, spec.tickSize, ids, positionSide,
  );
  return { entry, sl, tp };
}

// --- Adopsi kaki yang sudah ada (R103b-fix6, D2, A2, aturan R2) --------
// Cari kaki penutup yang SUDAH ADA di Binance sebelum menempatkan yang
// baru. Adopsi bila DAN hanya bila SEMUA benar: order ada di daftar
// open algo symbol itu; clientAlgoId diawali "ole" + 20 hex pertama
// copyId (prefix yang sama dipakai clientOrderIds untuk SEMUA peran
// kaki/entry salinan ini); side sama dengan closeSide; triggerPrice
// sama sesudah dibulatkan ke tick; quantity sama sesudah dibulatkan
// ke step. Peran kaki dibedakan oleh trigger (SL vs TP punya trigger
// berbeda) + pencocokan per kaki. Bila dua order cocok (tidak boleh
// terjadi), ambil algoId terkecil. Bila daftar gagal dibaca,
// kembalikan null (tempatkan baru, JANGAN lempar), supaya kegagalan
// baca tidak memblokir penempatan kaki.
// R103b-fix46: TIDAK lagi menuntut reduceOnly true. Di Hedge kaki
// tidak membawa reduceOnly (dilarang -1106), jadi filter itu
// membutakan adopsi terhadap kaki Hedge yang hidup. Side +
// prefix + trigger + qty sudah cukup: entry punya side==direction
// (lawan closeSide) sehingga tidak pernah cocok.
export async function findExistingLeg(
  client: BinanceClient,
  input: {
    symbol: string;
    copyId: string;
    closeSide: "BUY" | "SELL";
    triggerPrice: number;
    qty: number;
    tickSize: number;
    stepSize: number;
  },
): Promise<number | null> {
  let open: OpenAlgoOrder[];
  try {
    open = await client.listOpenAlgoOrders(input.symbol);
  } catch {
    return null;
  }
  const prefix = "ole" + input.copyId.replace(/-/g, "").slice(0, 20);
  const wantTrigger = roundToTick(input.triggerPrice, input.tickSize);
  const wantQty = roundToStep(input.qty, input.stepSize);
  let best: number | null = null;
  for (const o of open) {
    if (!o.clientAlgoId.startsWith(prefix)) continue;
    if (o.side !== input.closeSide) continue;
    if (roundToTick(o.triggerPrice, input.tickSize) !== wantTrigger) continue;
    if (roundToStep(o.quantity, input.stepSize) !== wantQty) continue;
    if (best === null || o.algoId < best) best = o.algoId;
  }
  return best;
}

// --- Adopsi entry yang sudah ada (R103b-fix34, cermin findExistingLeg)
// Entry run sebelumnya yang ID-nya tidak sempat tercatat (tulis (2b)
// gagal, atau crash antara place dan tulis (13)) masih live di Binance;
// tanpa adopsi, upaya berikut menempatkan entry kedua (D2-7 fix6).
// Satu pemindaian mengembalikan kecocokan + entry basi, supaya daftar
// open dibaca SEKALI dan aturan pencocokan punya satu sumber kebenaran.
export interface EntryScan {
  matched: number | null;
  stale: number[];
}

interface EntryCandidate {
  id: number;
  side: string;
  price: number;
  qty: number;
  reduceOnly: boolean;
}

async function listCopyEntryCandidates(
  client: BinanceClient,
  symbol: string,
  copyId: string,
  entryType: "stop" | "limit",
): Promise<EntryCandidate[]> {
  const prefix = "ole" + copyId.replace(/-/g, "").slice(0, 20);
  if (entryType === "stop") {
    let open: OpenAlgoOrder[];
    try {
      open = await client.listOpenAlgoOrders(symbol);
    } catch {
      return [];
    }
    const out: EntryCandidate[] = [];
    for (const o of open) {
      if (!o.clientAlgoId.startsWith(prefix)) continue;
      out.push({ id: o.algoId, side: o.side, price: o.triggerPrice, qty: o.quantity, reduceOnly: o.reduceOnly });
    }
    return out;
  }
  let open: ParsedOrder[];
  try {
    open = await client.listOpenOrders(symbol);
  } catch {
    return [];
  }
  const out: EntryCandidate[] = [];
  for (const o of open) {
    if (!o.clientOrderId.startsWith(prefix)) continue;
    if (!Number.isFinite(o.orderId)) continue;
    out.push({ id: o.orderId, side: o.side, price: o.price, qty: o.origQty, reduceOnly: o.reduceOnly });
  }
  return out;
}

// Aturan R2-entry (BARU, cermin R2 fix6): cocok bila DAN hanya bila
// SEMUA benar: order ada di daftar open symbol itu; clientAlgoId /
// clientOrderId diawali "ole" + 20 hex pertama copyId; side sama
// dengan direction; harga (triggerPrice Stop, price Limit) sama
// sesudah dibulatkan ke tick; qty (quantity Stop, origQty Limit) sama
// sesudah dibulatkan ke step; reduceOnly false (ini yang membedakan
// entry dari kaki: kaki reduceOnly true + side lawan + trigger SL/TP).
// Duplikat yang cocok ikut masuk stale (hanya ID terkecil yang
// diadopsi). Daftar gagal dibaca -> { matched: null, stale: [] }.
export async function scanCopyEntries(
  client: BinanceClient,
  input: {
    symbol: string;
    copyId: string;
    side: "BUY" | "SELL";
    entry: number;
    qty: number;
    tickSize: number;
    stepSize: number;
    entryType: "stop" | "limit";
  },
): Promise<EntryScan> {
  const cands = await listCopyEntryCandidates(client, input.symbol, input.copyId, input.entryType);
  const wantPrice = roundToTick(input.entry, input.tickSize);
  const wantQty = roundToStep(input.qty, input.stepSize);
  const matching: number[] = [];
  const stale: number[] = [];
  for (const o of cands) {
    if (o.side !== input.side || o.reduceOnly !== false) continue;
    if (roundToTick(o.price, input.tickSize) !== wantPrice
      || roundToStep(o.qty, input.stepSize) !== wantQty) {
      stale.push(o.id);
      continue;
    }
    matching.push(o.id);
  }
  matching.sort((a, b) => a - b);
  for (let i = 1; i < matching.length; i++) stale.push(matching[i]);
  return { matched: matching.length > 0 ? matching[0] : null, stale };
}

export async function findExistingEntry(
  client: BinanceClient,
  input: {
    symbol: string;
    copyId: string;
    side: "BUY" | "SELL";
    entry: number;
    qty: number;
    tickSize: number;
    stepSize: number;
    entryType: "stop" | "limit";
  },
): Promise<number | null> {
  return (await scanCopyEntries(client, input)).matched;
}

// --- Pindai kaki penutup salinan ini (R103b-fix43, cermin scanCopyEntries)
// Dipakai langkah 4 replace: kaki dari upaya replace sebelumnya yang
// tulis (2b)-nya gagal tidak tersimpan di DB, jadi langkah 4 tidak bisa
// membatalkannya lewat ID tersimpan; dan upaya berikut tidak
// mengadopsinya bila qty berubah (findExistingLeg menuntut qty cocok).
// Kembalikan ID kaki live salinan ini: clientAlgoId berawalan "ole" +
// 20 hex pertama copyId, side sama dengan closeSide. Salinan lain
// ditolak awalan. Daftar gagal dibaca menjadi [] (langkah 4 lanjut
// dengan ID tersimpan saja; sapuan dicoba lagi upaya berikut).
// R103b-fix46: TIDAK lagi menuntut reduceOnly true (alasan sama
// seperti findExistingLeg: kaki Hedge tidak membawa reduceOnly;
// side sudah memisahkan kaki dari entry yang side-nya arah).
export async function scanCopyLegs(
  client: BinanceClient,
  input: { symbol: string; copyId: string; closeSide: "BUY" | "SELL" },
): Promise<number[]> {
  let open: OpenAlgoOrder[];
  try {
    open = await client.listOpenAlgoOrders(input.symbol);
  } catch {
    return [];
  }
  const prefix = "ole" + input.copyId.replace(/-/g, "").slice(0, 20);
  const out: number[] = [];
  for (const o of open) {
    if (!o.clientAlgoId.startsWith(prefix)) continue;
    if (o.side !== input.closeSide) continue;
    out.push(o.algoId);
  }
  out.sort((a, b) => a - b);
  return out;
}

// --- Penempatan kaki SL/TP (R103b-fix4, opsi B) ----------------------------
// Best effort untuk send-order: coba SL lalu TP. Kaki yang ditolak
// -2021 (trigger sudah terlewat pasar) DITUNDA (null; sync
// menempatkannya saat entry terisi), bukan kegagalan. Kaki yang
// ditolak kode lain (termasuk -2022) MENGHENTIKAN pengiriman:
// pemanggil membatalkan entry + kaki yang sempat terpasang lalu
// markFailed dengan kode itu.
export interface BestEffortLegs {
  slOrderId: number | null;
  tpOrderId: number | null;
  failedLeg: "sl" | "tp" | null;
  failedErr: BinanceError | null;
  // R103b-fix13 (F-06): kaki yang mendapat ID lalu terverifikasi DITOLAK
  // mesin (ID di-null-kan di sini). Pemanggil mencatat 'leg_rejected'.
  verifiedRejected: Array<"sl" | "tp">;
}

export async function placeCloseLegsBestEffort(
  client: BinanceClient,
  input: {
    symbol: string;
    copyId: string;
    closeSide: "BUY" | "SELL";
    qty: number;
    stopLoss: number;
    takeProfit: number;
    tickSize: number;
    stepSize: number;
    ids: { sl: string; tp: string };
  },
): Promise<BestEffortLegs> {
  // R103b-fix45: kaki reduceOnly menutup posisi lawan closeSide
  // (closeSide SELL menutup LONG, closeSide BUY menutup SHORT).
  // One-way / baca gagal -> undefined (dihilangkan, perilaku lama).
  const positionSide = await client.positionSideFor(input.closeSide === "BUY" ? "SELL" : "BUY");
  const close = buildCloseParams(input.symbol, input.closeSide, input.qty, input.stopLoss, input.takeProfit, input.tickSize, input.ids, positionSide);
  const verifiedRejected: Array<"sl" | "tp"> = [];
  // R103b-fix13 (F-06): kaki yang BARU dipasang diverifikasi ulang.
  // POST algoOrder bisa mengembalikan ID lalu mesin menolaknya
  // (kasus live SL 1000000314813675: reduce-only, belum ada posisi).
  // gone -> ID di-null-kan supaya sync memasang pengganti saat entry
  // terisi; finished -> ID dipertahankan (kaki sudah terpicu, cek fill
  // yang berwenang); unknown -> ID dipertahankan (fail-safe).
  const verifyPlaced = async (id: number, leg: "sl" | "tp"): Promise<number | null> => {
    const v = await verifyAlgoOrderStatus(client, id, input.symbol);
    if (v.outcome === "gone") {
      verifiedRejected.push(leg);
      return null;
    }
    return id;
  };
  let slOrderId: number | null = null;
  // R103b-fix6 (D2, A2): adopsi SL yang sudah ada sebelum menempatkan.
  const adoptedSl = await findExistingLeg(client, {
    symbol: input.symbol, copyId: input.copyId, closeSide: input.closeSide,
    triggerPrice: input.stopLoss, qty: input.qty, tickSize: input.tickSize, stepSize: input.stepSize,
  });
  if (adoptedSl != null) {
    slOrderId = adoptedSl;
  } else {
    try {
      slOrderId = await verifyPlaced(Number((await client.placeAlgoOrder(close.sl)).algoId), "sl");
    } catch (e) {
      const err = e as BinanceError;
      if (err.code === -2021) {
        // ditunda sampai entry terisi; lanjut ke TP
      } else {
        return { slOrderId: null, tpOrderId: null, failedLeg: "sl", failedErr: err, verifiedRejected };
      }
    }
  }
  let tpOrderId: number | null = null;
  // R103b-fix6 (D2, A2): adopsi TP yang sudah ada sebelum menempatkan.
  const adoptedTp = await findExistingLeg(client, {
    symbol: input.symbol, copyId: input.copyId, closeSide: input.closeSide,
    triggerPrice: input.takeProfit, qty: input.qty, tickSize: input.tickSize, stepSize: input.stepSize,
  });
  if (adoptedTp != null) {
    tpOrderId = adoptedTp;
  } else {
    try {
      tpOrderId = await verifyPlaced(Number((await client.placeAlgoOrder(close.tp)).algoId), "tp");
    } catch (e) {
      const err = e as BinanceError;
      if (err.code === -2021) {
        // ditunda sampai entry terisi
      } else {
        return { slOrderId, tpOrderId: null, failedLeg: "tp", failedErr: err, verifiedRejected };
      }
    }
  }
  return { slOrderId, tpOrderId, failedLeg: null, failedErr: null, verifiedRejected };
}

// Penempatan kaki yang masih hilang untuk posisi yang sudah terisi
// (sync + cancel pass). Bila penempatan kaki gagal -2021 (harga sudah
// lewat trigger antara fill dan sync), posisi DITUTUP DI MARKET:
// trigger yang terlewat berarti syarat keluar sudah terpenuhi, dan
// order itu akan langsung terpicu seandainya sudah terpasang.
// Menunggu menit berikut ditolak: selama harga tetap di seberang
// trigger, kaki tidak akan pernah bisa dipasang, dan posisi berjalan
// tanpa perlindungan. Sebelum tutup market, kaki yang sudah terpasang
// dibatalkan supaya tidak ada order reduceOnly yatim. Bila tutup
// market gagal, kembalikan error 'close_failed' tanpa status tutup;
// pemanggil membiarkan kaki tetap NULL supaya dicoba lagi menit
// berikut. Bila penempatan gagal kode lain (termasuk -2022),
// kembalikan error terpetakan tanpa tutup market: -2022 bukan syarat
// keluar yang terpenuhi, melainkan penolakan validitas.
export interface MissingLegsInput {
  symbol: string;
  closeSide: "BUY" | "SELL";
  filledQty: number;
  stopLoss: number;
  takeProfit: number;
  tickSize: number;
  stepSize: number;
  slOrderId: number | null;
  tpOrderId: number | null;
  copyId: string;
  idSuffix: string;
}

export interface MissingLegsResult {
  slOrderId: number | null;
  tpOrderId: number | null;
  closed: "sl" | "tp" | null;
  closeOrderId?: number;
  error?: string;
  // R103b-fix13 (F-06): kaki yang mendapat ID lalu terverifikasi
  // ditolak mesin (ID di-null-kan di sini).
  verifiedRejected?: Array<"sl" | "tp">;
}

// --- Tutup market posisi (R103b-fix13) ------------------------------------
// SATU sumber kebenaran tutup-market posisi. Dipakai placeMissingCloseLegs
// (kaki gagal -2021 lagi) dan gap-close (maybeGapClosePosition).
// Membatalkan dulu kaki yang diketahui TERVERIFIKASI (R103b-fix40, N2:
// cancelCloseLeg, hanya outcome "gone" yang membuktikan kaki hilang;
// DELETE yang berbohong dan -2011 tanpa verifikasi tidak lagi dipercaya),
// lalu POST MARKET reduceOnly HANYA bila semua kaki non-null gone.
// Satu kaki tak terverifikasi -> ok:false + flag per kaki; pemanggil
// men-null-kan hanya yang gone supaya dicoba lagi menit berikut.
// Gagal -> ok:false; pemanggil membiarkan kaki tetap NULL supaya dicoba
// lagi menit berikut.
export interface MarketCloseResult {
  ok: boolean;
  closeOrderId?: number;
  slCancelled: boolean;
  tpCancelled: boolean;
}

export async function marketClosePosition(
  client: BinanceClient,
  input: {
    symbol: string;
    closeSide: "BUY" | "SELL";
    qty: number;
    closeClientOrderId: string;
    slOrderId: number | null;
    tpOrderId: number | null;
  },
): Promise<MarketCloseResult> {
  let slCancelled = false;
  let tpCancelled = false;
  try {
    if (input.slOrderId != null) {
      // R103b-fix40 (N2): batal TERVERIFIKASI, cermin fix32/38/39.
      // DELETE yang berbohong (sukses padahal kaki masih hidup,
      // terbukti V8) dan -2011 tanpa verifikasi tidak lagi dipercaya:
      // hanya outcome "gone" yang membuktikan kaki hilang.
      const slCancel = await cancelCloseLeg(client, input.slOrderId, input.symbol);
      slCancelled = slCancel.outcome === "gone";
    }
    if (input.tpOrderId != null) {
      const tpCancel = await cancelCloseLeg(client, input.tpOrderId, input.symbol);
      tpCancelled = tpCancel.outcome === "gone";
    }
    // R103b-fix40 (N2): market close HANYA bila kedua kaki
    // terverifikasi hilang (D2). Satu kaki tak terverifikasi berarti
    // ok:false + flag per kaki; pemanggil men-null-kan hanya yang
    // gone + retry tick berikut.
    if ((input.slOrderId != null && !slCancelled) || (input.tpOrderId != null && !tpCancelled)) {
      return { ok: false, slCancelled, tpCancelled };
    }
    // R103b-fix45: market close menutup posisi lawan closeSide.
    const positionSide = await client.positionSideFor(input.closeSide === "BUY" ? "SELL" : "BUY");
    const placed = await client.placeOrder({
      symbol: input.symbol,
      side: input.closeSide,
      type: "MARKET",
      quantity: input.qty,
      // R103b-fix46: di Hedge reduceOnly dilarang (-1106, dokumen
      // Binance); positionSide saja yang menentukan penutupan.
      // One-way (positionSide undefined) -> tetap dikirim.
      ...(positionSide ? {} : { reduceOnly: true }),
      ...(positionSide ? { positionSide } : {}),
      newClientOrderId: input.closeClientOrderId,
    });
    return { ok: true, closeOrderId: Number((placed as Record<string, unknown>).orderId), slCancelled, tpCancelled };
  } catch {
    return { ok: false, slCancelled, tpCancelled };
  }
}

export async function placeMissingCloseLegs(
  client: BinanceClient,
  input: MissingLegsInput,
): Promise<MissingLegsResult> {
  const qty = roundToStep(input.filledQty, input.stepSize);
  const ids = clientOrderIds(input.copyId, input.idSuffix);
  // R103b-fix45: kaki reduceOnly menutup posisi lawan closeSide.
  const positionSide = await client.positionSideFor(input.closeSide === "BUY" ? "SELL" : "BUY");
  const close = buildCloseParams(input.symbol, input.closeSide, qty, input.stopLoss, input.takeProfit, input.tickSize, ids, positionSide);
  const verifiedRejected: Array<"sl" | "tp"> = [];
  let sl = input.slOrderId;
  let tp = input.tpOrderId;
  const marketClose = async (closed: "sl" | "tp"): Promise<MissingLegsResult> => {
    const res = await marketClosePosition(client, {
      symbol: input.symbol,
      closeSide: input.closeSide,
      qty,
      closeClientOrderId: ids.close,
      slOrderId: sl,
      tpOrderId: tp,
    });
    if (res.ok) {
      return { slOrderId: null, tpOrderId: null, closed, closeOrderId: res.closeOrderId, verifiedRejected };
    }
    return {
      slOrderId: res.slCancelled ? null : sl,
      tpOrderId: res.tpCancelled ? null : tp,
      closed: null,
      error: "close_failed",
      verifiedRejected,
    };
  };
  if (sl == null) {
    // R103b-fix6 (D2, A2): adopsi SL yang sudah ada di Binance (mis.
    // penempatan sebelumnya yang ID-nya tidak sempat tercatat) sebelum
    // menempatkan yang baru.
    const adoptedSl = await findExistingLeg(client, {
      symbol: input.symbol, copyId: input.copyId, closeSide: input.closeSide,
      triggerPrice: input.stopLoss, qty, tickSize: input.tickSize, stepSize: input.stepSize,
    });
    if (adoptedSl != null) {
      sl = adoptedSl;
    } else {
      try {
        sl = Number((await client.placeAlgoOrder(close.sl)).algoId);
        // R103b-fix13 (F-06): verifikasi kaki yang baru dipasang (lihat
        // placeCloseLegsBestEffort). gone -> null + dicoba lagi tick
        // berikut; finished/unknown -> ID dipertahankan.
        const v = await verifyAlgoOrderStatus(client, sl, input.symbol);
        if (v.outcome === "gone") {
          sl = null;
          verifiedRejected.push("sl");
        }
      } catch (e) {
        const err = e as BinanceError;
        if (err.code === -2021) return await marketClose("sl");
        return { slOrderId: sl, tpOrderId: tp, closed: null, error: err.code !== undefined ? mapBinanceCode(err.code, err.message) : "network", verifiedRejected };
      }
    }
  }
  if (tp == null) {
    // R103b-fix6 (D2, A2): adopsi TP yang sudah ada sebelum menempatkan.
    const adoptedTp = await findExistingLeg(client, {
      symbol: input.symbol, copyId: input.copyId, closeSide: input.closeSide,
      triggerPrice: input.takeProfit, qty, tickSize: input.tickSize, stepSize: input.stepSize,
    });
    if (adoptedTp != null) {
      tp = adoptedTp;
    } else {
      try {
        tp = Number((await client.placeAlgoOrder(close.tp)).algoId);
        const v = await verifyAlgoOrderStatus(client, tp, input.symbol);
        if (v.outcome === "gone") {
          tp = null;
          verifiedRejected.push("tp");
        }
      } catch (e) {
        const err = e as BinanceError;
        if (err.code === -2021) return await marketClose("tp");
        return { slOrderId: sl, tpOrderId: tp, closed: null, error: err.code !== undefined ? mapBinanceCode(err.code, err.message) : "network", verifiedRejected };
      }
    }
  }
  return {
    slOrderId: sl,
    tpOrderId: tp,
    closed: null,
    ...(verifiedRejected.length > 0 ? { error: "leg_rejected", verifiedRejected } : {}),
  };
}

// --- Gap-close backstop (R103b-fix13, usul user) --------------------------
// SATU sumber kebenaran definisi "mark menyentuh SL/TP" (cermin definisi
// legs_crossed diagnosis fix8 §3.2): BUY: SL tersentuh bila mark <= SL,
// TP bila mark >= TP; SELL cermin. Dipakai gap-close; JANGAN tulis ulang
// perbandingan mark/SL/TP di tempat lain.
export function legTouched(
  direction: "BUY" | "SELL",
  mark: number,
  stopLoss: number,
  takeProfit: number,
): "sl" | "tp" | null {
  if (direction === "BUY") {
    if (mark <= stopLoss) return "sl";
    if (mark >= takeProfit) return "tp";
  } else {
    if (mark >= stopLoss) return "sl";
    if (mark <= takeProfit) return "tp";
  }
  return null;
}

export interface GapCloseInput {
  symbol: string;
  direction: "BUY" | "SELL";
  closeSide: "BUY" | "SELL";
  filledQty: number;
  stopLoss: number;
  takeProfit: number;
  stepSize: number;
  slOrderId: number | null;
  tpOrderId: number | null;
  // Mark HARUS sudah diperiksa segar oleh pemanggil (<= 120 detik,
  // sumber binance_prices yang sama dengan settle); helper ini
  // mempercayai nilai yang diberikan.
  mark: number | null;
  copyId: string;
  idSuffix: string;
}

export interface GapCloseResult {
  closed: "sl" | "tp" | null;
  closeOrderId?: number;
  error?: string;
}

// Gap-close: cadangan untuk jeda penempatan kaki, BUKAN pengganti kaki.
// Dipanggil sync cabang (2) FILLED SETELAH penempatan kaki + cek fill
// pada tick yang sama. Menutup market HANYA bila SEMUA benar: mark
// tersedia, mark menyentuh sisi yang kakinya hilang/mati, dan kaki sisi
// itu bukan live. Kaki non-null diverifikasi dulu: live/finished ->
// jangan tutup (kaki/cek fill yang berwenang); gone -> dihitung hilang;
// unknown -> jangan tutup (fail-safe). Tutup gagal -> closed null +
// error 'gap_close_failed' (status tetap FILLED, tick berikut mencoba
// lagi). Kaki Binance tetap utama: helper ini tidak pernah dipanggil
// sebelum penempatan kaki pada tick yang sama.
export async function maybeGapClosePosition(
  client: BinanceClient,
  input: GapCloseInput,
): Promise<GapCloseResult> {
  if (input.mark == null) return { closed: null };
  if (input.filledQty <= 0) return { closed: null };
  const touched = legTouched(input.direction, input.mark, input.stopLoss, input.takeProfit);
  if (touched == null) return { closed: null };
  // Sisi yang tersentuh diperiksa dulu; bila keduanya tersentuh
  // (degenerat, SL == TP), SL didahulukan.
  const sides: Array<"sl" | "tp"> = touched === "sl" ? ["sl", "tp"] : ["tp", "sl"];
  const closeNow = async (side: "sl" | "tp"): Promise<GapCloseResult> => {
    const res = await marketClosePosition(client, {
      symbol: input.symbol,
      closeSide: input.closeSide,
      qty: roundToStep(input.filledQty, input.stepSize),
      closeClientOrderId: clientOrderIds(input.copyId, input.idSuffix).close,
      slOrderId: input.slOrderId,
      tpOrderId: input.tpOrderId,
    });
    if (res.ok) return { closed: side, closeOrderId: res.closeOrderId };
    return { closed: null, error: "gap_close_failed" };
  };
  for (const side of sides) {
    const legId = side === "sl" ? input.slOrderId : input.tpOrderId;
    const level = side === "sl" ? input.stopLoss : input.takeProfit;
    const isTouched = input.direction === "BUY"
      ? (side === "sl" ? input.mark <= level : input.mark >= level)
      : (side === "sl" ? input.mark >= level : input.mark <= level);
    if (!isTouched) continue;
    if (legId == null) return await closeNow(side);
    const v = await verifyAlgoOrderStatus(client, legId, input.symbol);
    if (v.outcome === "gone") return await closeNow(side);
    // live / finished / unknown -> kaki sisi ini masih berwenang;
    // jangan tutup untuk sisi ini. Lanjut periksa sisi lain.
  }
  return { closed: null };
}

// --- Status entry ternormalisasi (R103b-fix3) ------------------------------
// Entry LIMIT hidup di /fapi/v1/order (status reguler). Entry Stop
// hidup di Algo Service (algoStatus). Helper ini memetakan keduanya
// ke kosakata reguler yang sama, supaya logika sync/cancel yang
// sudah ada tidak berubah: NEW = masih menunggu, PARTIALLY_FILLED /
// FILLED dari order biasa (untuk algo: lewat actualOrderId), CANCELED
// = sudah tiada, REJECTED = ditolak matching engine.
export interface EntryState {
  status: BinanceOrderStatus;
  executedQty: number;
  side: string;
  origQty: number;
}

export async function fetchEntryState(
  client: BinanceClient,
  symbol: string,
  orderId: number,
  entryType: "stop" | "limit",
): Promise<EntryState> {
  if (entryType === "limit") {
    const o = await client.getOrder(symbol, orderId);
    return { status: o.status, executedQty: o.executedQty, side: o.side, origQty: o.origQty };
  }
  const a = await client.getAlgoOrder(orderId);
  if (a.algoStatus === "NEW" || a.algoStatus === "TRIGGERING") {
    return { status: "NEW", executedQty: 0, side: a.side, origQty: a.quantity };
  }
  if (a.algoStatus === "REJECTED") {
    return { status: "REJECTED", executedQty: 0, side: a.side, origQty: a.quantity };
  }
  if (a.algoStatus === "CANCELED" || a.algoStatus === "EXPIRED") {
    return { status: "CANCELED", executedQty: a.actualQty ?? 0, side: a.side, origQty: a.quantity };
  }
  // TRIGGERED / FINISHED: order biasa hasil picuan yang menentukan.
  if (a.actualOrderId) {
    const o = await client.getOrder(symbol, a.actualOrderId);
    return { status: o.status, executedQty: o.executedQty, side: o.side, origQty: o.origQty };
  }
  return { status: "CANCELED", executedQty: a.actualQty ?? 0, side: a.side, origQty: a.quantity };
}

// Apakah order algo penutup (SL/TP) sudah terisi penuh: query algo,
// bila sudah terpicu, periksa order biasa hasil picuannya.
export async function fetchAlgoFill(
  client: BinanceClient,
  symbol: string,
  algoId: number,
): Promise<boolean> {
  const a = await client.getAlgoOrder(algoId);
  if (!a.actualOrderId) return false;
  const o = await client.getOrder(symbol, a.actualOrderId);
  return o.status === "FILLED";
}

// --- Verifikasi status algo order (R103b-fix13: F-06 + fix8-A) ----------
// SATU sumber kebenaran "apakah algo order ini masih ada di Binance".
// Dipakai verifikasi-setelah-pasang (F-06: kaki yang mendapat ID lalu
// ditolak mesin), verifikasi-setelah-batal (fix8-A), dan gap-close.
// Klasifikasi 4-arah; FINISHED sengaja dipisah karena AMBIGU antar
// pemakai (lihat pemakaian di cancelCloseLeg / place-verify / gap-close).
//   live: NEW / TRIGGERING / TRIGGERED (masih terbuka / sedang terpicu).
//   gone: CANCELED / EXPIRED / REJECTED, GET -2011 (tidak ditemukan),
//     atau tidak ada di daftar open (fallback).
//   finished: FINISHED (sudah terpicu dan selesai).
//   unknown: status tak dikenal, atau GET + fallback sama-sama gagal.
export type AlgoVerifyOutcome = "live" | "gone" | "finished" | "unknown";

export async function verifyAlgoOrderStatus(
  client: BinanceClient,
  algoId: number,
  symbol?: string,
): Promise<{ outcome: AlgoVerifyOutcome }> {
  let status: string | null = null;
  try {
    const a = await client.getAlgoOrder(algoId);
    status = a.algoStatus;
  } catch (e) {
    if ((e as BinanceError).code === -2011) return { outcome: "gone" };
    // GET gagal kode lain: lanjut ke fallback daftar (bila ada symbol).
  }
  if (status != null) {
    if (status === "NEW" || status === "TRIGGERING" || status === "TRIGGERED") return { outcome: "live" };
    if (status === "FINISHED") return { outcome: "finished" };
    if (status === "CANCELED" || status === "EXPIRED" || status === "REJECTED") return { outcome: "gone" };
    return { outcome: "unknown" };
  }
  if (symbol) {
    try {
      const open = await client.listOpenAlgoOrders(symbol);
      return { outcome: open.some((o) => o.algoId === algoId) ? "live" : "gone" };
    } catch {
      return { outcome: "unknown" };
    }
  }
  return { outcome: "unknown" };
}

// Batalkan SATU order algo penutup (SL/TP) dengan VERIFIKASI (fix8-A1).
// Kontrak lama { cancelled, alreadyGone } BERUBAH dengan sengaja: hanya
// outcome "gone" yang membuktikan kaki hilang; "open"/"unknown" berarti
// pemanggil MEMPERTAHANKAN ID + retry (jangan null, jangan hitung).
// -2011 saat DELETE ditelan sebagai alreadyGone (lanjut verifikasi,
// BUKAN langsung sukses); kode lain dilempar seperti sebelumnya.
// FINISHED dipetakan ke "gone": untuk kaki lawan itu berarti tidak ada
// lagi yang perlu dibatalkan (plan fix8 §3.1).
export async function cancelCloseLeg(
  client: BinanceClient,
  orderId: number,
  symbol?: string,
): Promise<{ outcome: "gone" | "open" | "unknown"; alreadyGone: boolean }> {
  let alreadyGone = false;
  try {
    await client.cancelAlgoOrder(orderId);
  } catch (e) {
    if ((e as BinanceError).code === -2011) {
      alreadyGone = true;
    } else {
      throw e;
    }
  }
  const v = await verifyAlgoOrderStatus(client, orderId, symbol);
  if (v.outcome === "live") return { outcome: "open", alreadyGone };
  if (v.outcome === "finished") return { outcome: "gone", alreadyGone };
  return { outcome: v.outcome, alreadyGone };
}

// Batalkan entry apa pun jalurnya. -2011 (sudah tiada) DITELAN di
// sini; kode lain dilempar ke pemanggil (pola cancelOne yang sama).
// Entry algo NEW dibatalkan lewat endpoint algo; entry algo yang
// sudah terpicu dibatalkan lewat order biasa hasil picuannya.
export async function cancelEntryOrder(
  client: BinanceClient,
  symbol: string,
  orderId: number,
  entryType: "stop" | "limit",
): Promise<void> {
  if (entryType === "limit") {
    try {
      await client.cancelOrder(symbol, orderId);
    } catch (e) {
      if ((e as BinanceError).code !== -2011) throw e;
    }
    return;
  }
  let a: ParsedAlgo;
  try {
    a = await client.getAlgoOrder(orderId);
  } catch (e) {
    if ((e as BinanceError).code !== -2011) throw e;
    return;
  }
  if (a.algoStatus === "NEW") {
    try {
      await client.cancelAlgoOrder(orderId);
    } catch (e) {
      if ((e as BinanceError).code !== -2011) throw e;
    }
    return;
  }
  if (a.actualOrderId) {
    try {
      await client.cancelOrder(symbol, a.actualOrderId);
    } catch (e) {
      if ((e as BinanceError).code !== -2011) throw e;
    }
    return;
  }
  if (a.algoStatus === "TRIGGERING") {
    try {
      await client.cancelAlgoOrder(orderId);
    } catch (e) {
      if ((e as BinanceError).code !== -2011) throw e;
    }
  }
  // CANCELED/EXPIRED/REJECTED/FINISHED tanpa order aktual: sudah tiada.
}

// Batalkan entry + VERIFIKASI hilang (R103b-fix14, D2).
// cancelEntryOrder di atas tidak memverifikasi apa pun, dan pemakai
// lamanya (cabang fall-through cancelOrdersForEndedSignals) langsung
// menandai 'cancelled_signal' sesudahnya: satu -2011 dari kaki mana
// pun menandai seluruh paket selesai tanpa menyentuh order lain.
// Helper ini menutup celah itu: sesudah batal, baca ulang keadaan
// entry lewat fetchEntryState; verifikasi yang berwenang, bukan
// hasil cancel. FILLED dipetakan ke "open": posisi sudah terbuka,
// JANGAN tandai selesai, biarkan tick berikut merutekan baris ke
// jalur filled yang menempatkan kaki.
export type EntryCancelOutcome = "gone" | "open" | "unknown";

export async function cancelEntryOrderVerified(
  client: BinanceClient,
  symbol: string,
  orderId: number,
  entryType: "stop" | "limit",
): Promise<{ outcome: EntryCancelOutcome; detail?: string }> {
  let cancelError: string | null = null;
  try {
    await cancelEntryOrder(client, symbol, orderId, entryType);
  } catch (e) {
    cancelError = (e as Error).message;
  }
  try {
    const st = await fetchEntryState(client, symbol, orderId, entryType);
    if (st.status === "CANCELED" || st.status === "EXPIRED" || st.status === "REJECTED") {
      return { outcome: "gone" };
    }
    if (st.status === "FILLED") {
      return { outcome: "open", detail: "entry filled during cancel" };
    }
    return { outcome: "open", detail: cancelError ?? undefined };
  } catch (e) {
    const err = e as BinanceError;
    if (err.code === -2011) return { outcome: "gone" };
    return { outcome: "unknown", detail: cancelError ?? err.message };
  }
}

// --- Guard replace sebagai fungsi murni (R103b-fix31) ----------------------
// Langkah 2 performReplaceCopyOrders, diekstrak VERBATIM supaya pemulihan
// (preflightReplaceRecovery) memakai rumus yang sama tanpa memanggil
// Binance. Urutan dan rumus tidak berubah: invalid lev (harus integer
// >= 1), risk mentah, guard leverage, maxLeverage registry (null =
// tidak dibatasi), qty/minnotional (calcQty, Q10), risk efektif.
// Kembalikan qty + effNotional bila lolos, supaya helper tidak
// menghitung ulang.
export function checkReplaceGuards(input: {
  leverage: number;
  notional: number;
  refBalance: number;
  entry: number;
  stopLoss: number;
  stepSize: number;
  minNotional: number;
  maxLeverage: number | null;
}): { ok: true; qty: number; effNotional: number } | { ok: false; code: string } {
  const { leverage, notional, refBalance, entry, stopLoss, stepSize, minNotional, maxLeverage } = input;
  if (!Number.isInteger(leverage) || leverage < 1) return { ok: false, code: "invalid" };
  const slFrac = Math.abs(entry - stopLoss) / entry;
  const risk = notional * slFrac;
  if (risk > 0.01 * refBalance) return { ok: false, code: "risk" };
  if (!(leverage < 1 / (slFrac + 0.004))) return { ok: false, code: "leverage" };
  if (maxLeverage != null && leverage > maxLeverage) return { ok: false, code: "maxleverage" };
  const qty = calcQty(notional, entry, stepSize);
  const effNotional = qty * entry;
  if (qty <= 0 || effNotional < minNotional) return { ok: false, code: "minnotional" };
  if (effNotional * slFrac > 0.01 * refBalance) return { ok: false, code: "risk" };
  return { ok: true, qty, effNotional };
}

// r103b-fix31: leverage terbesar yang lolos guard likuidasi ketat (<).
// byGuard = ceil(1/(slFrac+0.004)) - 1 adalah integer terbesar yang
// lolos; benar juga bila 1/(slFrac+0.004) bulat persis (ceil(x)-1 < x
// bila x bulat). Kembali null bila tidak ada leverage >= 1 yang lolos.
// Risiko dolar TIDAK berubah oleh jepit (risiko = notional x jarak SL
// / entry, tanpa leverage); yang berubah hanya margin (naik sedikit)
// dan harga likuidasi (menjauh).
export function clampLeverageForGuard(input: {
  slFrac: number;
  maxLeverage: number | null | undefined;
}): number | null {
  const { slFrac, maxLeverage } = input;
  if (!Number.isFinite(slFrac) || slFrac < 0) return null;
  const byGuard = Math.ceil(1 / (slFrac + 0.004)) - 1;
  const clamped = maxLeverage != null && Number.isFinite(maxLeverage)
    ? Math.min(byGuard, Math.floor(maxLeverage))
    : byGuard;
  return clamped >= 1 ? clamped : null;
}

// --- Replace paket salinan (R103b-fix5, Q2-A lengkap) -----------------------
// Satu implementasi replace yang dipakai binance-send-order (jalur
// action replace, fast path klien) dan binance-sync-orders (cabang
// replace untuk baris 'replacing' yang ditandai update_signal saat
// trader mengedit sinyal, atau update_copy saat follower mengedit
// risiko). Cermin langkah (8)-(13) send-order untuk action replace,
// tanpa auth/klaim/tulis DB: pemanggil yang menulis status.
// Kontrak hasil:
// - pre_cancel: gagal SEBELUM paket lama dibatalkan (pre-flight,
//   validasi, fetchEntryState, leverage (3b), batal gagal). Paket lama
//   masih live: pemanggil MENULIS 'replacing' + order_error, JANGAN
//   'failed' (baris 'failed' keluar dari batch sync dan paket lama
//   jadi orphan; retry-as-send tanpa replace akan double-place).
// - post_cancel: gagal SESUDAH paket lama dibatalkan (marginType (5b),
//   entry baru gagal, atau kaki baru gagal non--2021). Tidak ada yang
//   live: pemanggil boleh markFailed ('failed'), retry-as-send aman.
// - ok: 'sent' (paket penuh baru) atau 'filled'/'partial' (entry
//   sudah terisi: hanya SL/TP diganti untuk executedQty; kaki yang
//   gagal kode apa pun DITUNDA (NULL + orderError), bukan gagal,
//   mengikuti aturan (12a) fix4).
export interface ReplaceCopyInput {
  copy: {
    id: string;
    notional_usdt: number;
    leverage: number;
    ref_balance_usd: number | null;
    binance_order_id: string | null;
    binance_sl_order_id: string | null;
    binance_tp_order_id: string | null;
    binance_filled_qty: number | null;
    filled_at: string | null;
  };
  signal: {
    pair: string;
    direction: "BUY" | "SELL";
    entry: number;
    stop_loss: number;
    take_profit: number;
    entry_type: "stop" | "limit";
  };
  registry: { tickSize: number; stepSize: number; minNotional: number; maxLeverage: number | null };
  idSuffix: string;
  // R103b-fix34 (A1): dipanggil SEGERA sesudah entry ditempatkan
  // (sebelum kaki) dengan ID entry baru, supaya pemanggil menulisnya
  // ke DB sebelum pekerjaan lain. Opsional; helper best-effort
  // (gagal tulis tidak menggagalkan helper, adopsi menutupnya).
  onEntryPlaced?: (orderId: string) => Promise<void>;
}

export interface ReplaceCopyResult {
  ok: boolean;
  code?: string;
  stage?: "pre_cancel" | "post_cancel";
  outcome?: "sent" | "filled" | "partial" | "sl_hit" | "tp_hit";
  orderId?: string;
  slOrderId?: number | null;
  tpOrderId?: number | null;
  filledQty?: number;
  filledAt?: string | null;
  refExceedsBalance?: boolean;
  availableBalance?: number;
  orderError?: string | null;
}

export async function performReplaceCopyOrders(
  client: BinanceClient,
  input: ReplaceCopyInput,
): Promise<ReplaceCopyResult> {
  const c = input.copy;
  const s = input.signal;
  const reg = input.registry;
  const refBalance = c.ref_balance_usd ?? 10000;
  const margin = c.notional_usdt / c.leverage;
  const preFail = (code: string): ReplaceCopyResult => ({ ok: false, code, stage: "pre_cancel" });

  // 1. Pre-flight: canTrade + saldo tersedia >= margin (R-9).
  let availableBalance = 0;
  let refExceedsBalance = false;
  try {
    const account = await client.getAccount() as { canTrade?: boolean; availableBalance?: number };
    if (account.canTrade !== true) return preFail("no_trade");
    availableBalance = Number(account.availableBalance ?? 0);
    refExceedsBalance = refBalance > availableBalance;
    if (availableBalance < margin) return preFail("insufficient_balance");
  } catch (e) {
    const err = e as BinanceError;
    return preFail(err.code !== undefined ? mapBinanceCode(err.code) : "network");
  }

  // 2. Validasi ulang dari nilai tersimpan (cermin langkah (10) send-order).
  // Rumus di checkReplaceGuards (r103b-fix31, ekstraksi verbatim).
  const guard = checkReplaceGuards({
    leverage: c.leverage,
    notional: c.notional_usdt,
    refBalance,
    entry: s.entry,
    stopLoss: s.stop_loss,
    stepSize: reg.stepSize,
    minNotional: reg.minNotional,
    maxLeverage: reg.maxLeverage,
  });
  if (!guard.ok) return preFail(guard.code);
  const qty = guard.qty;

  // 3. Status entry (cermin langkah (11) send-order).
  let entryFilled = false;
  let entryFilledStatus: "FILLED" | "PARTIALLY_FILLED" | null = null;
  let entryExecutedQty = 0;
  if (c.binance_order_id) {
    try {
      const st = await fetchEntryState(client, s.pair, Number(c.binance_order_id), s.entry_type);
      if (st.status === "FILLED" || st.status === "PARTIALLY_FILLED") {
        entryFilled = true;
        entryFilledStatus = st.status;
        entryExecutedQty = st.executedQty;
      } else if ((st.status === "CANCELED" || st.status === "EXPIRED") && st.executedQty > 0) {
        // R103b-fix37: entry dibatalkan sesudah terisi sebagian adalah
        // posisi terisi sebagian, bukan NEW. Rute ke 5a (kaki baru untuk
        // kuantitas terisi), jangan copot kaki lalu tempatkan entry baru.
        entryFilled = true;
        entryFilledStatus = "PARTIALLY_FILLED";
        entryExecutedQty = st.executedQty;
      }
    } catch (e) {
      const err = e as BinanceError;
      if (err.code === -2011) {
        // R103b-fix37 (analog N4-b fix35): entry sudah tiada, tapi DB
        // mencatat posisi terisi: rute ke 5a seperti di atas. Tanpa
        // bukti terisi, tetap NEW seperti sebelumnya.
        if ((c.binance_filled_qty ?? 0) > 0) {
          entryFilled = true;
          entryFilledStatus = "PARTIALLY_FILLED";
          entryExecutedQty = c.binance_filled_qty ?? 0;
        }
        // order sudah tiada: anggap NEW, batal di bawah menelannya juga
      } else {
        return preFail(err.code !== undefined ? mapBinanceCode(err.code) : "network");
      }
    }
  }

  // 3b. R103b-fix9: terapkan leverage SEBELUM batal paket lama
  // (pre_cancel: gagal -> paket lama utuh, 'replacing' + retry).
  // Hanya bila entry belum terisi: posisi terisi tidak disentuh.
  if (!entryFilled) {
    const lv = await ensureLeverage(client, s.pair, c.leverage);
    if (!lv.ok) return preFail(lv.code);
  }

  // R103b-fix39 (N3, 5a): deteksi kaki lama yang sudah terisi SEBELUM
  // langkah 4 membatalkannya. cancelCloseLeg memetakan FINISHED ke
  // "gone", jadi tanpa cek ini 5a menempatkan kaki baru untuk posisi
  // yang sudah tertutup. Pola fix38 (sync PARTIALLY_FILLED): SL dulu,
  // lalu TP; hanya order biasa hasil picuan yang FILLED yang membuktikan
  // tutup. -2011 pada getAlgoOrder berarti kaki tidak dikenal Binance
  // (tidak pernah terpicu): bukan terisi.
  let legClosed: "sl" | "tp" | null = null;
  if (entryFilled) {
    if (c.binance_sl_order_id) {
      try {
        if (await fetchAlgoFill(client, s.pair, Number(c.binance_sl_order_id))) legClosed = "sl";
      } catch (e) {
        if ((e as BinanceError).code !== -2011) return preFail((e as BinanceError).code !== undefined ? mapBinanceCode((e as BinanceError).code) : "network");
      }
    }
    if (!legClosed && c.binance_tp_order_id) {
      try {
        if (await fetchAlgoFill(client, s.pair, Number(c.binance_tp_order_id))) legClosed = "tp";
      } catch (e) {
        if ((e as BinanceError).code !== -2011) return preFail((e as BinanceError).code !== undefined ? mapBinanceCode((e as BinanceError).code) : "network");
      }
    }
  }
  if (legClosed) {
    // R103b-fix39 (N3, 5a): posisi sudah tertutup lewat kaki. Batalkan
    // kaki lawan + sisa entry TERVERIFIKASI sebelum menandai tutup
    // (pola fix38): sisa entry yang masih hidup bisa terisi belakangan
    // dan membuka posisi tanpa perlindungan di bawah baris terminal.
    // Satu batal tak terverifikasi berarti pre_cancel + retry tick
    // berikut (cancel_unverified transient, D3 fix37).
    try {
      const oppositeId = legClosed === "sl" ? c.binance_tp_order_id : c.binance_sl_order_id;
      if (oppositeId) {
        const oppCancel = await cancelCloseLeg(client, Number(oppositeId), s.pair);
        if (oppCancel.outcome !== "gone") return preFail("cancel_unverified");
      }
      if (entryFilledStatus === "PARTIALLY_FILLED" && c.binance_order_id) {
        const entryCancel = await cancelEntryOrderVerified(client, s.pair, Number(c.binance_order_id), s.entry_type);
        if (entryCancel.outcome !== "gone") return preFail("cancel_unverified");
      }
    } catch (e) {
      const err = e as BinanceError;
      return preFail(err.code !== undefined ? mapBinanceCode(err.code) : "network");
    }
    return {
      ok: true,
      outcome: legClosed === "sl" ? "sl_hit" : "tp_hit",
      orderId: c.binance_order_id ?? undefined,
      slOrderId: null,
      tpOrderId: null,
      filledQty: entryExecutedQty,
      filledAt: c.filled_at ?? new Date().toISOString(),
      refExceedsBalance,
      availableBalance,
      orderError: null,
    };
  }

  // 4. Batalkan paket lama (SL/TP dulu, lalu entry bila belum terisi).
  const closeSide = s.direction === "BUY" ? "SELL" : "BUY";
  try {
    // R103b-fix37: kaki lama dibatalkan TERVERIFIKASI (cancelCloseLeg,
    // pola fix32 S3). DELETE mentah yang berbohong membiarkan kaki lama
    // hidup lalu 5a/5b menempatkan kaki baru: kaki ganda. Bila batal tak
    // terverifikasi hilang, gagal pre_cancel supaya paket lama tetap
    // live + retry tick berikut (kode transient, D3).
    for (const legId of [c.binance_sl_order_id, c.binance_tp_order_id]) {
      if (!legId) continue;
      const leg = await cancelCloseLeg(client, Number(legId), s.pair);
      if (leg.outcome !== "gone") return preFail("cancel_unverified");
    }
    // R103b-fix43: kaki yatim replace edit-qty (temuan fix34 §7).
    // Loop di atas hanya membatalkan ID kaki TERSIMPAN; kaki dari
    // upaya replace sebelumnya yang tulis (2b)-nya gagal tidak
    // tersimpan, dan upaya berikut tidak mengadopsinya bila qty
    // berubah (findExistingLeg menuntut qty cocok), jadi ia tetap
    // hidup tanpa baris yang melacaknya. Pindai kaki live salinan
    // ini lalu batalkan sisanya TERVERIFIKASI; satu batal tak
    // terverifikasi berarti pre_cancel + retry tick berikut, cermin
    // loop ID tersimpan di atas.
    const scannedLegs = await scanCopyLegs(client, { symbol: s.pair, copyId: c.id, closeSide });
    const storedLegIds = new Set(
      [c.binance_sl_order_id, c.binance_tp_order_id].filter((x): x is string => x != null).map(Number),
    );
    for (const legId of scannedLegs) {
      if (storedLegIds.has(legId)) continue;
      const leg = await cancelCloseLeg(client, legId, s.pair);
      if (leg.outcome !== "gone") return preFail("cancel_unverified");
    }
    if (!entryFilled && c.binance_order_id) {
      await cancelEntryOrder(client, s.pair, Number(c.binance_order_id), s.entry_type);
    }
  } catch (e) {
    const err = e as BinanceError;
    return preFail(err.code !== undefined ? mapBinanceCode(err.code) : "network");
  }

  const ids = clientOrderIds(c.id, input.idSuffix);

  // 5a. Entry sudah terisi: ganti SL/TP saja untuk kuantitas terisi.
  // Kaki yang gagal (kode apa pun, termasuk -2021) DITUNDA (NULL +
  // orderError), BUKAN gagal: posisi sudah terbuka dan baris 'failed'
  // tidak masuk batch sync (aturan (12a) fix4).
  if (entryFilled) {
    const legs = await placeCloseLegsBestEffort(client, {
      symbol: s.pair,
      copyId: c.id,
      closeSide,
      qty: roundToStep(entryExecutedQty, reg.stepSize),
      stopLoss: s.stop_loss,
      takeProfit: s.take_profit,
      tickSize: reg.tickSize,
      stepSize: reg.stepSize,
      ids,
    });
    const orderError = legs.failedErr
      ? (legs.failedErr.code !== undefined ? mapBinanceCode(legs.failedErr.code, legs.failedErr.message) : "network")
      : (legs.verifiedRejected.length > 0 ? "leg_rejected" : null);
    return {
      ok: true,
      outcome: entryFilledStatus === "FILLED" ? "filled" : "partial",
      orderId: c.binance_order_id ?? undefined,
      slOrderId: legs.slOrderId,
      tpOrderId: legs.tpOrderId,
      filledQty: entryExecutedQty,
      filledAt: c.filled_at ?? new Date().toISOString(),
      refExceedsBalance,
      availableBalance,
      orderError,
    };
  }

  // 5b. Entry NEW: tempatkan entry baru, lalu SL/TP best effort (opsi B).
  // R103b-fix9: marginType CROSSED sesudah paket lama dibatalkan
  // (Binance -4047: margin type TIDAK BISA diubah bila masih ada order
  // terbuka pair ini, jadi TIDAK BISA sebelum langkah (4)).
  // Gagal di sini = post_cancel (paket lama sudah tiada) -> markFailed.
  const mt = await ensureCrossedMargin(client, s.pair);
  if (!mt.ok) {
    return { ok: false, code: mt.code, stage: "post_cancel" };
  }
  // R103b-fix45: entry + kaki memakai mode yang sama (memoize per
  // client); arah posisi entry = sisi order sinyal.
  const positionSide = await client.positionSideFor(s.direction);
  const entryParams = buildEntryParams({
    symbol: s.pair,
    side: s.direction,
    entry: s.entry,
    stopLoss: s.stop_loss,
    takeProfit: s.take_profit,
    qty,
    entryType: s.entry_type,
    tickSize: reg.tickSize,
  }, ids.entry, positionSide);
  // R103b-fix34 (A2): adopsi entry run sebelumnya sebelum menempatkan
  // yang baru (D2-7 fix6: tulis (2b) gagal, upaya berikut menempatkan
  // entry kedua). Pemindaian SEKALI: kecocokan dipakai, entry basi
  // (parameter beda, atau duplikat cocok) dibatalkan TERVERIFIKASI
  // dulu (D1/Q1). Bila batal basi tak terverifikasi hilang, upaya
  // gagal post_cancel supaya pemulihan fix31 retry tick berikut,
  // bukan diam-diam membiarkan entry basi live.
  const entryScan = await scanCopyEntries(client, {
    symbol: s.pair,
    copyId: c.id,
    side: s.direction,
    entry: s.entry,
    qty,
    tickSize: reg.tickSize,
    stepSize: reg.stepSize,
    entryType: s.entry_type,
  });
  for (const staleId of entryScan.stale) {
    const staleRes = await cancelEntryOrderVerified(client, s.pair, staleId, s.entry_type);
    if (staleRes.outcome !== "gone") {
      return { ok: false, code: "stale_entry", stage: "post_cancel" };
    }
  }
  let entryOrderId: number;
  if (entryScan.matched != null) {
    entryOrderId = entryScan.matched;
  } else {
    try {
      if (s.entry_type === "stop") {
        const placed = await client.placeAlgoOrder(entryParams);
        entryOrderId = Number(placed.algoId);
      } else {
        const placed = await client.placeOrder(entryParams);
        entryOrderId = Number((placed as Record<string, unknown>).orderId);
      }
    } catch (e) {
      const err = e as BinanceError;
      return { ok: false, code: err.code !== undefined ? mapBinanceCode(err.code, err.message) : "network", stage: "post_cancel" };
    }
  }
  // R103b-fix34 (A1): tulis ID entry SEGERA sesudah place/adopsi,
  // sebelum kaki. Best-effort: gagal tulis tidak menggagalkan helper.
  if (input.onEntryPlaced) {
    try {
      await input.onEntryPlaced(String(entryOrderId));
    } catch { /* abaikan: lapis A2 menutup pada upaya berikut */ }
  }
  const legs = await placeCloseLegsBestEffort(client, {
    symbol: s.pair,
    copyId: c.id,
    closeSide,
    qty,
    stopLoss: s.stop_loss,
    takeProfit: s.take_profit,
    tickSize: reg.tickSize,
    stepSize: reg.stepSize,
    ids,
  });
  if (legs.failedLeg) {
    // Batalkan entry baru + kaki baru yang sempat terpasang, lalu gagal.
    try {
      if (legs.slOrderId) await client.cancelAlgoOrder(legs.slOrderId);
    } catch { /* abaikan: yang penting entry baru dibatalkan */ }
    try {
      if (legs.tpOrderId) await client.cancelAlgoOrder(legs.tpOrderId);
    } catch { /* abaikan */ }
    try {
      await cancelEntryOrder(client, s.pair, entryOrderId, s.entry_type);
    } catch { /* entry mungkin sudah terisi sebagian; sync yang urus */ }
    const err = legs.failedErr as BinanceError;
    return { ok: false, code: err.code !== undefined ? mapBinanceCode(err.code, err.message) : "network", stage: "post_cancel" };
  }
  return {
    ok: true,
    outcome: "sent",
    orderId: String(entryOrderId),
    slOrderId: legs.slOrderId,
    tpOrderId: legs.tpOrderId,
    refExceedsBalance,
    availableBalance,
    orderError: legs.verifiedRejected.length > 0 ? "leg_rejected" : null,
  };
}

// --- Penanganan otomatis kegagalan replace, varian A (r103b-fix31) --------
// Desain disetujui user 2026-12-07 13:25 WIB: jepit leverage otomatis,
// fail-fast untuk gagal deterministik (batal terverifikasi + 'failed'),
// pemulihan otomatis tiap tick sync saat blocker hilang.
// Tiga fungsi di sini murni/di-inject supaya bisa diuji di Node:
// preflightReplaceRecovery (murni), handleReplaceAttempt (orkestrasi
// satu upaya replace; tulis + notifikasi di-inject lewat deps),
// attemptReplaceRecovery (orkestrasi pemulihan; saldo/dedup/upaya
// di-inject). binance-send-order TIDAK memakai fungsi ini (jalur kirim
// awal byte-identik).

// Preflight lokal pemulihan replace. Tanpa panggilan Binance.
// Kembali { ok: true, leverage } bila siap dicoba (leverage = nilai
// jepit bila guard awal gagal leverage lalu jepit lolos),
// { ok: false, code } bila blocker deterministik masih ada,
// { ok: false, code: null } bila tick ini harus dilewati diam-diam
// (mark basi/tidak ada: fail-closed, tanpa tulis).
export function preflightReplaceRecovery(input: {
  notional: number;
  leverage: number;
  refBalance: number;
  entry: number;
  stopLoss: number;
  entryType: "stop" | "limit";
  direction: "BUY" | "SELL";
  stepSize: number;
  minNotional: number;
  maxLeverage: number | null;
  mark: number | null | undefined;
  availableBalance: number | null | undefined;
  canTrade: boolean | null | undefined;
}): { ok: true; leverage: number } | { ok: false; code: string | null } {
  const { entryType, direction, entry, mark } = input;
  // 1. Trigger (hanya entry Stop; Limit tidak punya trigger, jadi
  // tidak kena -2021). Mark null/basi -> lewati tick ini.
  if (entryType === "stop") {
    if (mark == null || !Number.isFinite(mark)) return { ok: false, code: null };
    const crossed = direction === "BUY" ? mark >= entry : mark <= entry;
    if (crossed) return { ok: false, code: "trigger_passed" };
  }
  // 2. Guard, dengan jepit bila kode leverage/maxleverage.
  let leverage = input.leverage;
  const guardInput = {
    notional: input.notional, refBalance: input.refBalance,
    entry: input.entry, stopLoss: input.stopLoss, stepSize: input.stepSize,
    minNotional: input.minNotional, maxLeverage: input.maxLeverage,
  };
  const guard = checkReplaceGuards({ ...guardInput, leverage });
  if (!guard.ok) {
    if (guard.code === "leverage" || guard.code === "maxleverage") {
      const slFrac = Math.abs(input.entry - input.stopLoss) / input.entry;
      const clamped = clampLeverageForGuard({ slFrac, maxLeverage: input.maxLeverage });
      if (clamped != null && clamped < leverage) {
        const retry = checkReplaceGuards({ ...guardInput, leverage: clamped });
        if (retry.ok) leverage = clamped;
        else return { ok: false, code: retry.code };
      } else {
        return { ok: false, code: guard.code };
      }
    } else {
      return { ok: false, code: guard.code };
    }
  }
  // 3. Saldo (hanya bila diketahui; null = tidak diperiksa di sini).
  if (input.availableBalance != null && Number.isFinite(input.availableBalance)) {
    if (input.availableBalance < input.notional / leverage) return { ok: false, code: "insufficient_balance" };
  }
  // 4. canTrade (hanya bila diketahui; null = tidak diperiksa di sini).
  if (input.canTrade === false) return { ok: false, code: "no_trade" };
  return { ok: true, leverage };
}

export type ReplaceAttemptMode = "replacing" | "failed";
export type ReplaceAttemptOutcome = "replaced" | "failed" | "still_replacing";
export interface ReplaceAttemptResult {
  outcome: ReplaceAttemptOutcome;
  status: "sent" | "partial" | "filled" | "sl_hit" | "tp_hit" | "failed" | "replacing";
  code: string | null;
  // True bila paket lama dibatalkan terverifikasi di fail-fast.
  cancelledOld: boolean;
  // Leverage jepit yang benar-benar diterapkan Binance pada upaya
  // sukses ('sent'); null bila tidak ada jepit di upaya ini.
  appliedLeverage: number | null;
  // True bila ada notifikasi yang benar-benar ditulis.
  notified: boolean;
}
export interface ReplaceAttemptDeps {
  update: (patch: Record<string, unknown>) => Promise<void> | void;
  notify: (event: "sent" | "failed" | "filled" | "sl" | "tp" | "replace_stuck", code?: string) => Promise<boolean> | boolean;
}

// Satu upaya replace (dipakai cabang (2b) sync + pemulihan).
// mode 'replacing': salinan macet yang sedang diganti (fail-fast aktif).
// mode 'failed': salinan gagal yang dipulihkan (paket lama sudah tiada;
// tidak ada fail-fast, dan kode transient TIDAK PERNAH menimpa
// order_error supaya salinan tidak keluar dari seleksi pemulihan).
// Urutan: upaya -> jepit-dulu bila guard leverage -> sukses /
// post_cancel / transient / deterministik (fail-fast bila mode
// 'replacing'). Galat tak terduga dari helper dilempar ke pemanggil
// (pemanggil mengembalikan status asal + synced_at asal).
export async function handleReplaceAttempt(
  client: BinanceClient,
  input: ReplaceCopyInput,
  mode: ReplaceAttemptMode,
  deps: ReplaceAttemptDeps,
): Promise<ReplaceAttemptResult> {
  const failResult = (code: string | null, cancelledOld: boolean, notified: boolean): ReplaceAttemptResult =>
    ({ outcome: "failed", status: "failed", code, cancelledOld, appliedLeverage: null, notified });
  const stillResult = (code: string | null, notified: boolean): ReplaceAttemptResult =>
    ({ outcome: "still_replacing", status: "replacing", code, cancelledOld: false, appliedLeverage: null, notified });

  let res = await performReplaceCopyOrders(client, input);
  // Leverage yang benar-benar dipakai upaya sukses; patch 'sent'
  // selalu menulisnya supaya baris cocok dengan keadaan Binance
  // (no-op bila sama dengan nilai tersimpan; update bila jepit).
  let usedLeverage = input.copy.leverage;
  let appliedLeverage: number | null = null;

  // Jepit-dulu (clamp-first): gagal guard leverage dicoba lagi sekali
  // dengan leverage dijepit, SEBELUM notifikasi apa pun. Jepit yang
  // berhasil diam (tidak ada alarm palsu); yang gagal diklasifikasi
  // dari kode HASIL jepit, bukan kode asli.
  if (!res.ok && res.stage === "pre_cancel" && res.code != null
    && CLAMPABLE_REPLACE_CODES.has(res.code)) {
    const slFrac = Math.abs(input.signal.entry - input.signal.stop_loss) / input.signal.entry;
    const clamped = clampLeverageForGuard({ slFrac, maxLeverage: input.registry.maxLeverage });
    if (clamped != null && clamped < input.copy.leverage) {
      const retry = await performReplaceCopyOrders(client, {
        ...input,
        copy: { ...input.copy, leverage: clamped },
        idSuffix: (input.idSuffix + "2").slice(0, 8),
      });
      if (retry.ok) {
        usedLeverage = clamped;
        if (retry.outcome === "sent") appliedLeverage = clamped;
      }
      res = retry;
    }
  }

  if (res.ok) {
    if (res.outcome === "sent") {
      await deps.update({
        binance_order_id: res.orderId,
        binance_sl_order_id: res.slOrderId == null ? null : String(res.slOrderId),
        binance_tp_order_id: res.tpOrderId == null ? null : String(res.tpOrderId),
        order_status: "sent",
        order_error: res.orderError ?? null,
        leverage: usedLeverage,
      });
      const notified = await deps.notify("sent");
      return { outcome: "replaced", status: "sent", code: res.orderError ?? null, cancelledOld: false, appliedLeverage, notified };
    }
    if (res.outcome === "sl_hit" || res.outcome === "tp_hit") {
      // R103b-fix39 (N3, 5a): posisi sudah tertutup lewat kaki lama.
      // Hanya notifikasi penutup (R103c Q17), tanpa 'filled'. Leverage
      // baris TIDAK diupdate (posisi tertutup; cermin cabang
      // filled/partial fix31 Q-C).
      await deps.update({
        binance_sl_order_id: null,
        binance_tp_order_id: null,
        order_status: res.outcome,
        binance_filled_qty: res.filledQty,
        filled_at: res.filledAt,
        order_error: null,
      });
      const notified = await deps.notify(res.outcome === "sl_hit" ? "sl" : "tp");
      return { outcome: "replaced", status: res.outcome, code: null, cancelledOld: false, appliedLeverage: null, notified };
    }
    // 'filled'/'partial': entry sudah terisi, leverage Binance TIDAK
    // berubah (langkah 3b helper dilewati); baris TIDAK diupdate.
    await deps.update({
      binance_sl_order_id: res.slOrderId == null ? null : String(res.slOrderId),
      binance_tp_order_id: res.tpOrderId == null ? null : String(res.tpOrderId),
      order_status: res.outcome,
      binance_filled_qty: res.filledQty,
      filled_at: res.filledAt,
      order_error: res.orderError ?? null,
    });
    const notified = await deps.notify("filled");
    return { outcome: "replaced", status: res.outcome ?? "filled", code: res.orderError ?? null, cancelledOld: false, appliedLeverage: null, notified };
  }

  const code = res.code ?? "unknown";
  if (res.stage === "post_cancel") {
    // Paket lama sudah tiada. Kode transient TIDAK PERNAH boleh
    // mendarat di baris 'failed' (salinan 'failed' berkode transient
    // tidak masuk seleksi pemulihan dan tidak masuk (2b): macet
    // selamanya). Mode 'failed': tanpa tulis, tanpa notifikasi, kode
    // deterministik lama dipertahankan supaya retry tick berikut
    // jalan. Mode 'replacing': tetap 'replacing' supaya retry tick
    // berikut jalan (ID lama yang basi tidak masalah: helper
    // menelan -2011 saat batal paket lama).
    if (isTransientReplaceCode(code)) {
      if (mode === "failed") {
        return { outcome: "failed", status: "failed", code, cancelledOld: false, appliedLeverage: null, notified: false };
      }
      await deps.update({ order_status: "replacing", order_error: code });
      const notified = await deps.notify("replace_stuck", code);
      return stillResult(code, notified);
    }
    await deps.update({ order_status: "failed", order_error: code });
    const notified = await deps.notify("failed", code);
    return failResult(code, false, notified);
  }

  // pre_cancel dari sini.
  if (isTransientReplaceCode(code)) {
    if (mode === "failed") {
      // Kode transient TIDAK PERNAH menimpa order_error (bila tidak,
      // salinan keluar dari seleksi pemulihan). Tanpa tulis DB dan
      // tanpa notifikasi baru.
      return { outcome: "failed", status: "failed", code, cancelledOld: false, appliedLeverage: null, notified: false };
    }
    await deps.update({ order_status: "replacing", order_error: code });
    const notified = await deps.notify("replace_stuck", code);
    return stillResult(code, notified);
  }

  // pre_cancel deterministik.
  if (mode === "failed") {
    // Paket lama sudah tiada. Tetap 'failed'; order_error diupdate
    // pemanggil bila kode baru berbeda. Beri tahu (dedup episode
    // menahan duplikat; edit baru mereset episode).
    const notified = await deps.notify("replace_stuck", code);
    return failResult(code, false, notified);
  }

  // Fail-fast (mode 'replacing'): batalkan paket lama terverifikasi
  // lewat cancel pass (dipakai ulang, bukan ditulis baru). Baris
  // sintetis orderStatus 'sent' supaya helper mengambil cabang batal
  // entry + kaki; onUpdate HANYA merekam patch (tidak menulis DB),
  // karena patch helper ('cancelled_signal'/'filled'/'partial')
  // salah untuk konteks ini. SATU pengecualian: progres parsial
  // (aksi 'failed') menerapkan null kaki yang terverifikasi hilang.
  const endedRow: EndedCopyRow = {
    copyId: input.copy.id,
    symbol: input.signal.pair,
    closeSide: input.signal.direction === "BUY" ? "SELL" : "BUY",
    entryOrderId: input.copy.binance_order_id ? Number(input.copy.binance_order_id) : null,
    slOrderId: input.copy.binance_sl_order_id ? Number(input.copy.binance_sl_order_id) : null,
    tpOrderId: input.copy.binance_tp_order_id ? Number(input.copy.binance_tp_order_id) : null,
    orderStatus: "sent",
    filledQty: input.copy.binance_filled_qty ?? null,
    stopLoss: input.signal.stop_loss,
    takeProfit: input.signal.take_profit,
    tickSize: input.registry.tickSize,
    stepSize: input.registry.stepSize,
    entryType: input.signal.entry_type,
  };
  const captured: Array<{ orderStatus: string; slOrderId?: number | null; tpOrderId?: number | null }> = [];
  const outs = await cancelOrdersForEndedSignals(client, [endedRow], async (_copyId, patch) => {
    captured.push(patch);
  });
  const out = outs[0] ?? { copyId: input.copy.id, action: "failed" as const, detail: "cancel pass kosong" };
  const lastPatch = captured[captured.length - 1];
  if (out.action === "cancelled") {
    // Semua terverifikasi hilang: tandai 'failed', ID di-null-kan.
    await deps.update({
      order_status: "failed",
      order_error: code,
      binance_order_id: null,
      binance_sl_order_id: null,
      binance_tp_order_id: null,
    });
    const notified = await deps.notify("replace_stuck", code);
    return failResult(code, true, notified);
  }
  if (out.action === "left_running" && (lastPatch?.orderStatus === "filled" || lastPatch?.orderStatus === "partial")) {
    // Entry terisi saat batal: posisi butuh kaki lama; batalkan
    // fail-fast. Tetap 'replacing'; tick berikut replace mengambil
    // jalur terisi (langkah 5a helper).
    await deps.update({ order_status: "replacing", order_error: code });
    const notified = await deps.notify("replace_stuck", code);
    return stillResult(code, notified);
  }
  // Batal tak terverifikasi (aksi 'failed', 'left_running' tanpa ID
  // entry, atau aksi tak terduga): tetap 'replacing', retry batal
  // tick berikut. Fail-closed: jangan klaim gagal sementara order
  // mungkin masih hidup.
  const legPatch: Record<string, unknown> = { order_status: "replacing", order_error: code };
  if (lastPatch?.slOrderId === null) legPatch.binance_sl_order_id = null;
  if (lastPatch?.tpOrderId === null) legPatch.binance_tp_order_id = null;
  await deps.update(legPatch);
  const notified = await deps.notify("replace_stuck", code);
  return stillResult(code, notified);
}

// Kode tersimpan yang pemulihannya butuh cek saldo/kunci LIVE
// (preflight lokal tidak bisa membuktikannya). Kode lain tidak
// butuh cek live: helper sendiri yang memeriksa saat upaya jalan.
const RECOVERY_LIVE_CODES = new Set([
  "insufficient_balance", "margin_insufficient", "no_trade",
  "invalid_key", "invalid_permissions",
]);

export interface ReplaceRecoveryInput {
  row: {
    id: string;
    follower_id: string;
    signal_id: string;
    notional_usdt: number;
    leverage: number;
    ref_balance_usd: number | null;
    order_error: string | null;
  };
  signal: {
    pair: string;
    direction: "BUY" | "SELL";
    entry: number;
    stop_loss: number;
    take_profit: number;
    entry_type: "stop" | "limit";
    status: string;
  };
  registry: { tickSize: number; stepSize: number; minNotional: number; maxLeverage: number | null };
  mark: number | null | undefined;
  // Cek saldo/kunci live. Dipanggil PALING BANYAK sekali per tick,
  // dan hanya bila kode tersimpan butuh saldo/kunci. Kembalikan null
  // bila tidak tersedia (tick ini dilewati, tanpa tulis).
  getBalance: () => Promise<{ available: number; canTrade: boolean } | null>;
  // True bila follower sudah punya salinan HIDUP sinyal yang sama.
  hasLiveCopy: () => Promise<boolean>;
  // Upaya replace. Kembalikan null bila upaya tidak jalan (klaim kalah
  // / klien tidak ada); pemanggil menghitung skipped_disconnected.
  attempt: (leverage: number) => Promise<ReplaceAttemptResult | null>;
}
export type ReplaceRecoveryResult =
  | { outcome: "attempted"; result: ReplaceAttemptResult }
  | { outcome: "skipped"; reason: "not_pending" | "preflight" | "mark_stale" | "has_live_copy" | "no_balance" | "no_attempt"; code?: string | null };

// Orkestrasi pemulihan satu salinan gagal. Urutan disengaja: cek murah
// dulu (status sinyal, preflight lokal), lalu dedup (query DB), lalu
// cek live (panggilan Binance, hanya bila perlu), upaya paling akhir.
// Tiap langkah mahal hanya jalan bila langkah sebelumnya lolos.
export async function attemptReplaceRecovery(
  input: ReplaceRecoveryInput,
): Promise<ReplaceRecoveryResult> {
  const { row, signal } = input;
  if (signal.status !== "PENDING") return { outcome: "skipped", reason: "not_pending" };
  const base = {
    notional: row.notional_usdt, leverage: row.leverage, refBalance: row.ref_balance_usd ?? 10000,
    entry: signal.entry, stopLoss: signal.stop_loss, entryType: signal.entry_type,
    direction: signal.direction, stepSize: input.registry.stepSize,
    minNotional: input.registry.minNotional, maxLeverage: input.registry.maxLeverage,
    mark: input.mark, availableBalance: null as number | null, canTrade: null as boolean | null,
  };
  let pre = preflightReplaceRecovery(base);
  if (!pre.ok) {
    if (pre.code == null) return { outcome: "skipped", reason: "mark_stale" };
    return { outcome: "skipped", reason: "preflight", code: pre.code };
  }
  if (await input.hasLiveCopy()) return { outcome: "skipped", reason: "has_live_copy" };
  let leverage = pre.leverage;
  if (row.order_error != null && RECOVERY_LIVE_CODES.has(row.order_error)) {
    const live = await input.getBalance();
    if (live == null) return { outcome: "skipped", reason: "no_balance" };
    pre = preflightReplaceRecovery({ ...base, availableBalance: live.available, canTrade: live.canTrade });
    if (!pre.ok) {
      if (pre.code == null) return { outcome: "skipped", reason: "mark_stale" };
      return { outcome: "skipped", reason: "preflight", code: pre.code };
    }
    leverage = pre.leverage;
  }
  const result = await input.attempt(leverage);
  if (result == null) return { outcome: "skipped", reason: "no_attempt" };
  return { outcome: "attempted", result };
}

// --- Ringkasan log putaran sync (R103b-fix6, D4) --------------------------
// R103c (Q17): pemanggil notifikasi order. Satu implementasi bersama
// untuk binance-send-order dan binance-sync-orders: panggil RPC
// notify_order_event lewat serviceClient. Kembalikan true hanya bila
// helper SQL benar-benar menulis baris baru (code 'inserted').
// Best-effort: RPC gagal / skipped / ignored -> false, alur utama
// lanjut. Tipe klien minimal (hanya butuh .rpc) supaya _shared tetap
// tanpa import supabase-js.
export interface NotifyOrderClient {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
}

export async function notifyOrderEvent(
  client: NotifyOrderClient,
  copyId: string,
  event: "sent" | "failed" | "filled" | "tp" | "sl" | "replace_stuck",
  reasonCode?: string,
): Promise<boolean> {
  try {
    const { data, error } = await client.rpc("notify_order_event", {
      p_copy_id: copyId,
      p_event: event,
      p_reason_code: reasonCode ?? null,
    });
    if (error) {
      console.error("notify_order_event rpc error", error);
      return false;
    }
    const code = (data as { code?: string } | null)?.code;
    return code === "inserted";
  } catch (e) {
    console.error("notify_order_event failed", e);
    return false;
  }
}

// Bentuk murni (tanpa console.*) supaya bisa diuji di Node;
// binance-sync-orders memanggilnya TEPAT SEKALI sebelum return.
// Aturan R4: MAKSIMAL 1 baris log per putaran, entri errors MAKSIMAL
// 5 pertama, tanpa key/secret/token (hanya counter + ID salinan di
// errors). Kembalikan SATU baris JSON (tanpa "sync " di depan;
// pemanggil yang menambahkan prefix).
// R103b-fix13: legs_cleaned kini berarti "TERVERIFIKASI hilang"
// (bukan "batal diterima"); cancel_attempts mencatat tiap upaya batal
// kaki (maks 5); gap_closed menghitung penutupan gap-close.
export function formatSyncSummary(result: {
  processed: number;
  updated: number;
  cancelled: number;
  closed: number;
  legs_cleaned: number;
  gap_closed?: number;
  notified?: number;
  cancel_attempts?: Array<{ copy: string; leg: "sl" | "tp"; algoId: number; result: string }>;
  revoked_cancelled: number;
  replaced: number;
  replace_blocked: number;
  stale_reset: number;
  skipped_disconnected: number;
  errors: string[];
}): string {
  return JSON.stringify({
    processed: result.processed,
    updated: result.updated,
    cancelled: result.cancelled,
    closed: result.closed,
    legs_cleaned: result.legs_cleaned,
    gap_closed: result.gap_closed ?? 0,
    notified: result.notified ?? 0,
    cancel_attempts: (result.cancel_attempts ?? []).slice(0, 5),
    revoked_cancelled: result.revoked_cancelled,
    replaced: result.replaced,
    replace_blocked: result.replace_blocked,
    stale_reset: result.stale_reset,
    skipped_disconnected: result.skipped_disconnected,
    errors: result.errors.slice(0, 5),
  });
}

// --- Cancel pass Q6 (dipakai settle-signals + binance-sync-orders) ---------
// Untuk setiap salinan yang sinyalnya sudah berakhir (WIN/LOSS/CANCELLED/
// EXPIRED): entry NEW -> batalkan entry + kaki yang sudah terpasang
// (kaki tertunda tidak pernah ada); entry PARTIALLY_FILLED -> batalkan
// sisa entry + sesuaikan SL/TP ke kuantitas terisi (Q7); entry FILLED
// -> tempatkan dulu kaki yang masih tertunda (Q9.2 berpelindung),
// lalu biarkan posisi jalan.
// R103b-fix3: entryType menentukan jalur entry (limit = order biasa,
// stop = algo); SL/TP SELALU algo (cancelAlgoOrder + placeAlgoOrder).
// R103b-fix4 (opsi B): penempatan kaki lewat placeMissingCloseLegs;
// bila kaki gagal -2021 lagi, posisi ditutup di market (aksi
// "closed", status sl_hit/tp_hit), bukan dibiarkan tanpa perlindungan.
export interface EndedCopyRow {
  copyId: string;
  symbol: string;
  closeSide: "BUY" | "SELL";
  entryOrderId: number | null;
  slOrderId: number | null;
  tpOrderId: number | null;
  orderStatus: string | null;
  filledQty: number | null;
  stopLoss: number;
  takeProfit: number;
  tickSize: number;
  stepSize: number;
  entryType: "stop" | "limit";
}

export interface CancelPassResult {
  copyId: string;
  action: "cancelled" | "adjusted" | "left_running" | "closed" | "cleaned" | "failed";
  detail?: string;
  // R103b-fix13 (fix8-A4): info verifikasi untuk cancel_attempts di summary.
  leg?: "sl" | "tp";
  algoId?: number;
  verified?: "gone" | "open" | "unknown" | "failed";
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
      if (row.orderStatus === "tp_hit" || row.orderStatus === "sl_hit") {
        // R103b-fix7 (D6): posisi SUDAH tertutup lewat satu kaki;
        // batalkan kaki LAWAN saja. JANGAN PERNAH menempatkan kaki
        // di cabang ini (posisi tidak ada lagi). ID kaki yang terisi
        // dipertahankan sebagai riwayat; ID lawan di-null-kan hanya
        // bila batal TERVERIFIKASI hilang (fix8-A); gagal verifikasi
        // -> ID dipertahankan, aksi "failed", retry lewat sync (2c)
        // atau backstop berikut.
        const oppositeLeg = row.orderStatus === "sl_hit" ? "tp" : "sl";
        const oppositeId = row.orderStatus === "sl_hit" ? row.tpOrderId : row.slOrderId;
        const oppositeLevel = row.orderStatus === "sl_hit" ? row.takeProfit : row.stopLoss;
        if (!oppositeId) {
          // R103b-fix13 (fix8-A3): sapuan yatim. ID lawan sudah null
          // tapi kaki yatim mungkin masih hidup di Binance (kasus
          // V4-2 bila terulang). Cari lewat prefix + sisi + trigger
          // + kuantitas (findExistingLeg); bila ketemu, batalkan
          // terverifikasi. Tanpa filledQty, sapuan dilewati (kaki
          // tidak bisa diidentifikasi dengan aman).
          if (row.filledQty != null && row.filledQty > 0) {
            try {
              const orphan = await findExistingLeg(client, {
                symbol: row.symbol,
                copyId: row.copyId,
                closeSide: row.closeSide,
                triggerPrice: oppositeLevel,
                qty: row.filledQty,
                tickSize: row.tickSize,
                stepSize: row.stepSize,
              });
              if (orphan != null) {
                const res = await cancelCloseLeg(client, orphan, row.symbol);
                if (res.outcome === "gone") {
                  out.push({ copyId: row.copyId, action: "cleaned", detail: "orphan leg cancelled", leg: oppositeLeg, algoId: orphan, verified: "gone" });
                } else {
                  out.push({ copyId: row.copyId, action: "failed", detail: "orphan cancel unverified", leg: oppositeLeg, algoId: orphan, verified: res.outcome });
                }
                continue;
              }
            } catch (e) {
              const err = e as BinanceError;
              out.push({ copyId: row.copyId, action: "failed", detail: err.message, leg: oppositeLeg });
              continue;
            }
          }
          out.push({ copyId: row.copyId, action: "left_running", detail: "no opposite leg" });
          continue;
        }
        try {
          const res = await cancelCloseLeg(client, oppositeId, row.symbol);
          if (res.outcome === "gone") {
            if (row.orderStatus === "sl_hit") {
              await onUpdate(row.copyId, { orderStatus: "sl_hit", tpOrderId: null });
            } else {
              await onUpdate(row.copyId, { orderStatus: "tp_hit", slOrderId: null });
            }
            out.push({ copyId: row.copyId, action: "cleaned", detail: "opposite leg cancelled", leg: oppositeLeg, algoId: oppositeId, verified: "gone" });
          } else {
            out.push({ copyId: row.copyId, action: "failed", detail: "opposite cancel unverified", leg: oppositeLeg, algoId: oppositeId, verified: res.outcome });
          }
        } catch (e) {
          const err = e as BinanceError;
          out.push({ copyId: row.copyId, action: "failed", detail: err.message, leg: oppositeLeg, algoId: oppositeId, verified: "failed" });
        }
        continue;
      }
      if (row.orderStatus === "filled") {
        // Posisi berjalan (Q9.2): bila ada kaki tertunda, tempatkan
        // dulu supaya berpelindung. Sisi penutup + kuantitas terisi
        // dibaca dari entry (status entry juga memastikan posisi
        // masih ada).
        if (!row.slOrderId || !row.tpOrderId) {
          const entry = await fetchEntryState(client, row.symbol, row.entryOrderId, row.entryType);
          const filled = row.filledQty ?? entry.executedQty;
          if (filled > 0 && entry.status === "FILLED") {
            const legs = await placeMissingCloseLegs(client, {
              symbol: row.symbol,
              closeSide: entry.side === "BUY" ? "SELL" : "BUY",
              filledQty: filled,
              stopLoss: row.stopLoss,
              takeProfit: row.takeProfit,
              tickSize: row.tickSize,
              stepSize: row.stepSize,
              slOrderId: row.slOrderId,
              tpOrderId: row.tpOrderId,
              copyId: row.copyId,
              idSuffix: "fil" + String(Date.now()).slice(-4),
            });
            if (legs.closed) {
              await onUpdate(row.copyId, { orderStatus: legs.closed === "sl" ? "sl_hit" : "tp_hit", slOrderId: null, tpOrderId: null });
              out.push({ copyId: row.copyId, action: "closed", detail: "market close (" + legs.closed + ")" });
              continue;
            }
            await onUpdate(row.copyId, { orderStatus: "filled", slOrderId: legs.slOrderId, tpOrderId: legs.tpOrderId });
            out.push({ copyId: row.copyId, action: "left_running", detail: "legs placed" });
            continue;
          }
        }
        out.push({ copyId: row.copyId, action: "left_running", detail: "position open" });
        continue;
      }
      if (row.orderStatus === "partial") {
        // R103b-fix30: batal TERVERIFIKASI (pola fix14 untuk cabang
        // 'sent'). Cabang lama membatalkan sisa entry + kaki lama
        // mentah lalu menandai 'cancelled_signal': DELETE yang
        // berbohong (sukses padahal order masih hidup, V8) dan -2011
        // dari fetchEntryState yang lolos ke catch luar sama-sama
        // menandai paket selesai selagi order masih hidup (kelas D2).
        // Kini entry lewat cancelEntryOrderVerified, kaki lama lewat
        // cancelCloseLeg; kaki baru hanya ditempatkan bila entry +
        // kaki lama terverifikasi hilang; bila ada yang terbuka atau
        // tak diketahui, aksi "failed", ID dipertahankan, retry tick
        // berikut. Posisi terisi TIDAK ditutup (Q9.2): kaki baru
        // disesuaikan ke kuantitas terisi.
        let filled: number;
        let closeSide: "BUY" | "SELL";
        let entryLive = false;
        try {
          const entry = await fetchEntryState(client, row.symbol, row.entryOrderId, row.entryType);
          filled = entry.executedQty;
          closeSide = entry.side === "BUY" ? "SELL" : "BUY";
          entryLive = entry.status === "NEW" || entry.status === "PARTIALLY_FILLED";
        } catch (e) {
          if ((e as BinanceError).code !== -2011) throw e;
          // -2011: entry sudah tiada di Binance, sisa entry tidak
          // bisa terisi lagi. Kuantitas terisi diambil dari baris DB
          // (terakhir disinkronkan). Bila kuantitas tidak diketahui,
          // gagal tertutup saja: kaki lama JANGAN dibatalkan (posisi
          // mungkin masih butuh pelindung), retry tick berikut.
          if (row.filledQty == null) {
            out.push({ copyId: row.copyId, action: "failed", detail: "entry unknown (-2011), filledQty unknown" });
            continue;
          }
          filled = row.filledQty;
          closeSide = row.closeSide;
          entryLive = false;
        }
        const outcomes: string[] = [];
        if (entryLive) {
          const entryRes = await cancelEntryOrderVerified(client, row.symbol, row.entryOrderId, row.entryType);
          outcomes.push("entry:" + entryRes.outcome + (entryRes.detail ? "(" + entryRes.detail + ")" : ""));
          if (entryRes.outcome !== "gone") {
            out.push({ copyId: row.copyId, action: "failed", detail: outcomes.join(", ") });
            continue;
          }
        }
        let allGone = true;
        let firstOpenLeg: { leg: "sl" | "tp"; algoId: number; verified: "open" | "unknown" } | null = null;
        const gonePatch: { slOrderId?: number | null; tpOrderId?: number | null } = {};
        if (row.slOrderId) {
          const res = await cancelCloseLeg(client, row.slOrderId, row.symbol);
          outcomes.push("sl:" + res.outcome);
          if (res.outcome === "gone") gonePatch.slOrderId = null;
          else {
            allGone = false;
            if (!firstOpenLeg) firstOpenLeg = { leg: "sl", algoId: row.slOrderId, verified: res.outcome };
          }
        }
        if (row.tpOrderId) {
          const res = await cancelCloseLeg(client, row.tpOrderId, row.symbol);
          outcomes.push("tp:" + res.outcome);
          if (res.outcome === "gone") gonePatch.tpOrderId = null;
          else {
            allGone = false;
            if (!firstOpenLeg) firstOpenLeg = { leg: "tp", algoId: row.tpOrderId, verified: res.outcome };
          }
        }
        if (!allGone) {
          // Progres parsial: null-kan hanya kaki yang terverifikasi
          // gone; status dipertahankan supaya baris tetap masuk
          // seleksi dan retry tick berikut. Kaki baru TIDAK
          // ditempatkan (akan duplikat dengan kaki lama yang masih
          // hidup).
          await onUpdate(row.copyId, { orderStatus: "partial", ...gonePatch });
          out.push({
            copyId: row.copyId, action: "failed", detail: outcomes.join(", "),
            ...(firstOpenLeg ? { leg: firstOpenLeg.leg, algoId: firstOpenLeg.algoId, verified: firstOpenLeg.verified } : {}),
          });
          continue;
        }
        if (filled > 0) {
          const legs = await placeMissingCloseLegs(client, {
            symbol: row.symbol,
            closeSide,
            filledQty: filled,
            stopLoss: row.stopLoss,
            takeProfit: row.takeProfit,
            tickSize: row.tickSize,
            stepSize: row.stepSize,
            slOrderId: null,
            tpOrderId: null,
            copyId: row.copyId,
            idSuffix: "adj" + String(Date.now()).slice(-4),
          });
          if (legs.closed) {
            await onUpdate(row.copyId, { orderStatus: legs.closed === "sl" ? "sl_hit" : "tp_hit", slOrderId: null, tpOrderId: null });
            out.push({ copyId: row.copyId, action: "closed", detail: "market close (" + legs.closed + "), filled=" + filled });
            continue;
          }
          if (legs.error) {
            await onUpdate(row.copyId, { orderStatus: "partial", slOrderId: legs.slOrderId, tpOrderId: legs.tpOrderId });
            out.push({ copyId: row.copyId, action: "failed", detail: legs.error });
            continue;
          }
          await onUpdate(row.copyId, { orderStatus: "cancelled_signal", slOrderId: legs.slOrderId, tpOrderId: legs.tpOrderId });
          out.push({ copyId: row.copyId, action: "adjusted", detail: "filled=" + filled });
          continue;
        }
        await onUpdate(row.copyId, { orderStatus: "cancelled_signal", slOrderId: null, tpOrderId: null });
        out.push({ copyId: row.copyId, action: "adjusted", detail: "filled=0" });
        continue;
      }
      // R103b-fix14 (D2): batal TERVERIFIKASI. Cabang lama membatalkan
      // SL/TP/entry tanpa verifikasi lalu menandai 'cancelled_signal':
      // satu -2011 dari kaki mana pun menandai SELURUH paket selesai
      // tanpa menyentuh order lain (V8: order yatim). Kini tiap order
      // diverifikasi hilang; hanya bila SEMUA hilang baris ditandai
      // selesai; bila ada yang masih terbuka/tak diketahui, aksi
      // "failed", ID dipertahankan, retry menit berikut. -2011
      // ditangani DI DALAM cancelCloseLeg / cancelEntryOrderVerified
      // (alreadyGone lalu verifikasi), tidak pernah menandai paket
      // selesai sendirian.
      // SEBELUM membatalkan apa pun, baca keadaan entry: bila sudah
      // terisi (penuh/sebagian), kaki JANGAN dibatalkan (posisi butuh
      // pelindung, Q9.2); tulis status filled/partial supaya tick
      // berikut merutekan baris ke jalur yang menempatkan kaki
      // (cabang 'filled'/'partial' helper ini, atau cabang (2) sync).
      try {
        const pre = await fetchEntryState(client, row.symbol, row.entryOrderId, row.entryType);
        if (pre.status === "FILLED") {
          await onUpdate(row.copyId, { orderStatus: "filled" });
          out.push({ copyId: row.copyId, action: "left_running", detail: "entry filled, routed to filled" });
          continue;
        }
        if (pre.status === "PARTIALLY_FILLED") {
          await onUpdate(row.copyId, { orderStatus: "partial" });
          out.push({ copyId: row.copyId, action: "left_running", detail: "entry partially filled, routed to partial" });
          continue;
        }
        // R103b-fix35 (N4): entry CANCELED/EXPIRED dengan executedQty
        // > 0 berarti posisi terisi sebagian (sisa entry batal sesudah
        // terisi sebagian: market-order terisi sebagian lalu sisanya
        // batal otomatis, atau limit dibatalkan sesudah terisi
        // sebagian). Kaki JANGAN dicopot: rute ke 'partial' seperti
        // PARTIALLY_FILLED di atas; tick berikut cabang 'partial'
        // (fix30) membatalkan kaki lama terverifikasi + menempatkan
        // kaki baru untuk kuantitas terisi. Tanpa ini, posisi jalan
        // tanpa pelindung dan baris terminal 'cancelled_signal'.
        if ((pre.status === "CANCELED" || pre.status === "EXPIRED") && pre.executedQty > 0) {
          await onUpdate(row.copyId, { orderStatus: "partial" });
          out.push({ copyId: row.copyId, action: "left_running", detail: "entry cancelled with fill " + pre.executedQty + ", routed to partial" });
          continue;
        }
      } catch (e) {
        if ((e as BinanceError).code !== -2011) throw e;
        // R103b-fix35 (N4): -2011 berarti entry sudah tiada, tapi
        // bila baris DB mencatat kuantitas terisi, posisi mungkin
        // masih hidup (cermin fallback cabang 'partial' fix30).
        // Rute ke 'partial'; tick berikut cabang itu memakai
        // row.filledQty. Bila kuantitas tidak diketahui, lanjut
        // batal kaki di bawah seperti sebelumnya.
        if (row.filledQty != null && row.filledQty > 0) {
          await onUpdate(row.copyId, { orderStatus: "partial" });
          out.push({ copyId: row.copyId, action: "left_running", detail: "entry unknown (-2011), filledQty " + row.filledQty + ", routed to partial" });
          continue;
        }
        // -2011: entry sudah tiada, lanjut batal kaki di bawah.
      }
      const outcomes: string[] = [];
      let allGone = true;
      let firstOpenLeg: { leg: "sl" | "tp"; algoId: number; verified: "open" | "unknown" } | null = null;
      const gonePatch: { slOrderId?: number | null; tpOrderId?: number | null } = {};
      if (row.slOrderId) {
        const res = await cancelCloseLeg(client, row.slOrderId, row.symbol);
        outcomes.push("sl:" + res.outcome);
        if (res.outcome === "gone") gonePatch.slOrderId = null;
        else {
          allGone = false;
          if (!firstOpenLeg) firstOpenLeg = { leg: "sl", algoId: row.slOrderId, verified: res.outcome };
        }
      }
      if (row.tpOrderId) {
        const res = await cancelCloseLeg(client, row.tpOrderId, row.symbol);
        outcomes.push("tp:" + res.outcome);
        if (res.outcome === "gone") gonePatch.tpOrderId = null;
        else {
          allGone = false;
          if (!firstOpenLeg) firstOpenLeg = { leg: "tp", algoId: row.tpOrderId, verified: res.outcome };
        }
      }
      const entryRes = await cancelEntryOrderVerified(client, row.symbol, row.entryOrderId, row.entryType);
      outcomes.push("entry:" + entryRes.outcome + (entryRes.detail ? "(" + entryRes.detail + ")" : ""));
      if (entryRes.outcome !== "gone") allGone = false;
      if (allGone) {
        await onUpdate(row.copyId, { orderStatus: "cancelled_signal", slOrderId: null, tpOrderId: null });
        out.push({ copyId: row.copyId, action: "cancelled", detail: outcomes.join(", ") });
      } else {
        // Progres parsial: null-kan hanya kaki yang terverifikasi
        // gone; order_status dipertahankan supaya baris tetap masuk
        // seleksi dan retry menit berikut.
        await onUpdate(row.copyId, { orderStatus: row.orderStatus ?? "sent", ...gonePatch });
        out.push({
          copyId: row.copyId,
          action: "failed",
          detail: outcomes.join(", "),
          ...(firstOpenLeg ? { leg: firstOpenLeg.leg, algoId: firstOpenLeg.algoId, verified: firstOpenLeg.verified } : {}),
        });
      }
    } catch (e) {
      // R103b-fix30: lengan -2011 DIHAPUS. Dulu satu -2011 dari mana
      // pun di fungsi ini menandai SELURUH paket 'cancelled_signal'
      // ("already gone"), tanpa memeriksa order lain masih hidup
      // atau tidak (kelas D2, sama dengan yang fix14 hapus dari
      // cabang 'sent'). -2011 kini ditangani per order DI DALAM
      // helper (cancelCloseLeg / cancelEntryOrderVerified) atau
      // secara lokal di cabang 'partial' (langkah 1); -2011 yang
      // lolos sampai ke sini berarti jalur tak terduga, jadi gagal
      // tertutup saja: tanpa onUpdate, ID dipertahankan, retry tick
      // berikut.
      const err = e as BinanceError;
      out.push({ copyId: row.copyId, action: "failed", detail: err.message });
    }
  }
  return out;
}

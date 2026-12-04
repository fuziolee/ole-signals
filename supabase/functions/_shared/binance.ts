// OLE Signals - logika murni Binance Futures (tanpa import Deno/Supabase).
// Dipakai fetch-binance-prices; bisa dites langsung dengan Node
// (type stripping - hanya sintaks yang bisa dihapus).
//
// SUMBER DATA (terverifikasi live 2026-11-30, testnet):
//  * GET https://testnet.binancefuture.com/fapi/v1/premiumIndex
//    (tanpa symbol) -> array [{symbol, markPrice, indexPrice, ...}],
//    744 baris saat verifikasi; ke-10 pair ada.
//  * GET https://testnet.binancefuture.com/fapi/v1/ticker/24hr
//    (tanpa symbol) -> array [{symbol, lastPrice, ...}], 633 baris
//    saat verifikasi; ke-10 pair ada. Jadi feed cukup 2 request
//    per menit (bukan 20 request per pair).
//  * GET https://testnet.binancefuture.com/fapi/v1/exchangeInfo ->
//    {symbols: [{symbol, status, pricePrecision, quantityPrecision,
//    filters: [...]}]}. CATATAN: exchangeInfo TIDAK memuat leverage
//    maks - leverageBracket butuh API key + signature (tanpa key:
//    -2014 "API-key format invalid"). Karena itu max_leverage di
//    registry di-seed NULL, bukan ditebak (lihat sql/42).
//
// Mainnet (fapi.binance.com / api.binance.com) mengembalikan HTTP 451
// "restricted location" dari lokasi ini (terverifikasi 2026-11-30).
// Karena itu R98 memakai TESTNET. Jangan ganti base URL ke mainnet
// tanpa keputusan + verifikasi terpisah.

import { isFinitePositive } from "./prices.ts";

export const BINANCE_TESTNET_BASE_URL =
  "https://testnet.binancefuture.com";

/** Peta harga per symbol. */
export type PriceMap = Record<string, number>;

/** Hasil parse satu endpoint bulk: harga valid + symbol yang rusak. */
export type ParsedPrices =
  | { ok: true; prices: PriceMap; invalid: string[] }
  | { ok: false; error: string };

/**
 * Parse respons premiumIndex (array). Baris yang markPrice-nya tidak
 * valid dilewati dan dicatat di `invalid` (bukan gagal total) - satu
 * baris rusak tidak boleh menggagalkan 9 pair lain.
 */
export function parsePremiumIndex(data: unknown): ParsedPrices {
  if (!Array.isArray(data)) {
    return { ok: false, error: "respons premiumIndex bukan array" };
  }
  const prices: PriceMap = {};
  const invalid: string[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.symbol !== "string") continue;
    const mark = typeof r.markPrice === "string"
      ? Number(r.markPrice)
      : r.markPrice;
    if (!isFinitePositive(mark)) {
      invalid.push(r.symbol);
      continue;
    }
    prices[r.symbol] = mark;
  }
  return { ok: true, prices, invalid };
}

/**
 * Parse respons ticker/24hr (array). Sama seperti parsePremiumIndex,
 * memakai `lastPrice`.
 */
export function parseTicker24h(data: unknown): ParsedPrices {
  if (!Array.isArray(data)) {
    return { ok: false, error: "respons ticker/24hr bukan array" };
  }
  const prices: PriceMap = {};
  const invalid: string[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.symbol !== "string") continue;
    const last = typeof r.lastPrice === "string"
      ? Number(r.lastPrice)
      : r.lastPrice;
    if (!isFinitePositive(last)) {
      invalid.push(r.symbol);
      continue;
    }
    prices[r.symbol] = last;
  }
  return { ok: true, prices, invalid };
}

/**
 * Cek satu harga terhadap pita registry pair itu. Pita TIDAK ADA
 * (pair tidak dikenal / tidak aktif) juga ditolak - fail-closed.
 */
export function checkBand(
  symbol: string,
  price: number,
  band: [number, number] | undefined,
): { ok: true } | { ok: false; reason: string } {
  if (!band) {
    return { ok: false, reason: `tidak ada pita registry untuk ${symbol}` };
  }
  if (price < band[0] || price > band[1]) {
    return { ok: false, reason: `di luar pita kewajaran (${price})` };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// R102 - endpoint SIGNED (butuh API key + secret). Dipakai Edge Function
// binance-connect (verifikasi akun + leverageBracket). Fungsi murni:
// WebCrypto saja (jalan di Deno dan di Node >= 19), tanpa import
// Deno/Supabase - bisa dites langsung dengan Node (type stripping).
// ---------------------------------------------------------------------------

/**
 * Tanda tangani query string Binance (HMAC-SHA256, hex lowercase).
 * queryString = "timestamp=...&recvWindow=..." TANPA parameter
 * signature (signature dihitung dari string itu, lalu ditempel).
 */
export async function signBinance(
  secret: string,
  queryString: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(queryString),
  );
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Satu bracket leverageBracket: {bracket, initialLeverage, ...}. */
export type LeverageBracket = {
  bracket: number;
  initialLeverage: number;
  notionalCap: number;
};

/** Hasil parse leverageBracket: maks per symbol + symbol yang rusak. */
export type ParsedLeverage =
  | { ok: true; bySymbol: Record<string, number>; invalid: string[] }
  | { ok: false; error: string };

/**
 * Bracket pertama (notionalCap terkecil) per symbol: initialLeverage
 * tertinggi, berlaku untuk notional kecil. Notional kita kecil
 * (min $5-50, posisi follower wajar di bawah batas tier pertama),
 * jadi ini maks yang benar untuk form. Bila suatu hari notional
 * besar melewati tier pertama, cap ini terlalu longgar - dicatat
 * sebagai batasan R102, bukan disembunyikan.
 */
export function topTierMaxLeverage(
  brackets: unknown,
): number | null {
  if (!Array.isArray(brackets) || brackets.length === 0) return null;
  const first = brackets[0] as Record<string, unknown>;
  if (!first || typeof first !== "object") return null;
  const lev = Number(first.initialLeverage);
  return Number.isInteger(lev) && lev >= 1 && lev <= 1000 ? lev : null;
}

/**
 * Parse respons GET /fapi/v1/leverageBracket (array per symbol).
 * Bentuk: [{symbol, brackets: [{bracket, initialLeverage,
 * notionalCap, ...}, ...]}, ...]. Symbol yang bracket-nya tidak
 * valid dilewati dan dicatat di `invalid` (bukan gagal total).
 */
export function parseLeverageBracket(data: unknown): ParsedLeverage {
  if (!Array.isArray(data)) {
    return { ok: false, error: "respons leverageBracket bukan array" };
  }
  const bySymbol: Record<string, number> = {};
  const invalid: string[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.symbol !== "string") continue;
    const max = topTierMaxLeverage(r.brackets);
    if (max === null) {
      invalid.push(r.symbol);
      continue;
    }
    bySymbol[r.symbol] = max;
  }
  return { ok: true, bySymbol, invalid };
}

// ---------------------------------------------------------------------------
// R103b-fix10 - tabel bracket LENGKAP per symbol (bukan hanya maks tier
// pertama). Arti field diverifikasi dari dok resmi Binance
// (developers.binance.info, "Notional and Leverage Brackets"):
//   bracket = nomor tier (1, 2, 3, ...);
//   initialLeverage = "Max initial leverage for this bracket";
//   notionalFloor = "Notional threshold of this bracket" (batas bawah,
//     inklusif); notionalCap = "Cap notional of this bracket" (batas
//     atas, eksklusif). Bracket berlaku bila floor <= notional < cap.
//   maintMarginRatio / cum tidak dipakai ronde ini.
// ---------------------------------------------------------------------------

/** Satu baris bracket yang disimpan ke crypto_pairs.leverage_brackets. */
export type LeverageBracketRow = {
  bracket: number;
  initialLeverage: number;
  notionalFloor: number;
  notionalCap: number;
};

/** Hasil parse penuh leverageBracket: tabel tier per symbol. */
export type ParsedLeverageBracketsFull =
  | { ok: true; bySymbol: Record<string, LeverageBracketRow[]>; invalid: string[] }
  | { ok: false; error: string };

function parseBracketRow(row: unknown): LeverageBracketRow | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const bracket = Number(r.bracket);
  const lev = Number(r.initialLeverage);
  const floor = Number(r.notionalFloor);
  const cap = Number(r.notionalCap);
  if (!Number.isInteger(bracket) || bracket < 1) return null;
  if (!Number.isInteger(lev) || lev < 1 || lev > 1000) return null;
  if (!Number.isFinite(floor) || floor < 0) return null;
  if (!Number.isFinite(cap) || cap <= floor) return null;
  return { bracket, initialLeverage: lev, notionalFloor: floor, notionalCap: cap };
}

/**
 * Parse PENUH respons GET /fapi/v1/leverageBracket: seluruh tabel tier
 * per symbol. Aturan per symbol: `brackets` array tak kosong; tiap
 * baris valid (lihat parseBracketRow); urut naik menurut floor; floor
 * pertama == 0; tiap floor == cap sebelumnya (kontigu); initialLeverage
 * tak naik seiring bracket. Symbol yang gagal dilewati dan dicatat di
 * `invalid` (bukan gagal total) - satu symbol rusak tidak boleh
 * menggagalkan 9 pair lain.
 */
export function parseLeverageBracketsFull(data: unknown): ParsedLeverageBracketsFull {
  if (!Array.isArray(data)) {
    return { ok: false, error: "respons leverageBracket bukan array" };
  }
  const bySymbol: Record<string, LeverageBracketRow[]> = {};
  const invalid: string[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    if (typeof r.symbol !== "string") continue;
    const raw = r.brackets;
    if (!Array.isArray(raw) || raw.length === 0) {
      invalid.push(r.symbol);
      continue;
    }
    const rows: LeverageBracketRow[] = [];
    let ok = true;
    for (const b of raw) {
      const parsed = parseBracketRow(b);
      if (!parsed) {
        ok = false;
        break;
      }
      rows.push(parsed);
    }
    if (!ok) {
      invalid.push(r.symbol);
      continue;
    }
    rows.sort((a, b) => a.notionalFloor - b.notionalFloor);
    if (rows[0].notionalFloor !== 0) {
      invalid.push(r.symbol);
      continue;
    }
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].notionalFloor !== rows[i - 1].notionalCap
        || rows[i].initialLeverage > rows[i - 1].initialLeverage) {
        ok = false;
        break;
      }
    }
    if (!ok) {
      invalid.push(r.symbol);
      continue;
    }
    bySymbol[r.symbol] = rows;
  }
  return { ok: true, bySymbol, invalid };
}

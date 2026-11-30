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

// OLE Signals - Edge Function fetch-binance-prices (Ronde 98, diubah R99).
// Dipanggil pg_cron tiap 1 menit, gerbang secret cron (R158). Mengambil mark price +
// last price 10 pair crypto dari Binance Futures TESTNET (endpoint
// publik, tanpa API key), menulis ke tabel binance_prices, lalu memanggil
// settle-signals (R99: settlement crypto memakai mark price yang baru
// ditulis; gagal = dicatat, bukan digagalkan, cermin fetch-prices).
//
// SUMBER (terverifikasi live 2026-11-30): testnet.binancefuture.com.
// Mainnet (fapi.binance.com) mengembalikan HTTP 451 "restricted
// location" dari lokasi ini - JANGAN ganti base URL ke mainnet tanpa
// keputusan + verifikasi terpisah (butuh relay, lihat laporan R98).
//
// Aturan tulis (cermin fetch-prices / fetch-gold):
//  * Registry (public.crypto_pairs) adalah SATU sumber kebenaran:
//    daftar pair aktif + pita kewajaran dibaca dari DB tiap putaran.
//    Bila registry tidak bisa dibaca, TIDAK ADA fetch (tanpa pita,
//    tidak ada validasi).
//  * R99 (Q12): pair yang didelisting (active = false) TETAP di-fetch
//    selama masih ada sinyal PENDING/AKTIF di pair itu, supaya sinyal
//    itu bisa mencapai TP/SL. Posting baru di pair itu tetap ditolak
//    server (is_allowed_pair). Bila baca sinyal terbuka gagal, feed
//    jalan dengan pair aktif saja + galat dicatat di source_errors.
//  * Satu pair gagal TIDAK menggagalkan pair lain; satu sumber gagal
//    TIDAK menggagalkan sumber lain. Mark tanpa last tetap ditulis
//    (last NULL); last tanpa mark TIDAK ditulis (mark itu wajib).
//  * Harga di luar pita kewajaran DITOLAK (baris lama dibiarkan;
//    fetched_at-nya menua dan settlement R99 akan melewati pair itu).
//  * TIDAK ADA secret di fungsi ini (endpoint publik). TIDAK ADA
//    panggilan UniRateAPI / XAUS. Tabel prices forex TIDAK disentuh.

import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import { cronSecretOk } from "../_shared/cron-auth.ts";
import {
  BINANCE_TESTNET_BASE_URL,
  checkBand,
  parsePremiumIndex,
  parseTicker24h,
} from "../_shared/binance.ts";
import { ALLOWED_ORIGIN, foreignOriginResponse, supabaseFetch, timedFetch } from "../_shared/http.ts";

const PREMIUM_INDEX_URL = `${BINANCE_TESTNET_BASE_URL}/fapi/v1/premiumIndex`;
const TICKER_24H_URL = `${BINANCE_TESTNET_BASE_URL}/fapi/v1/ticker/24hr`;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await timedFetch(url, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} dari ${url}`);
  }
  return await res.json();
}

type RegistryRow = {
  symbol: string;
  sanity_min: number | string;
  sanity_max: number | string;
  active: boolean;
};

Deno.serve(async (req) => {
  const foreign = foreignOriginResponse(req);
  if (foreign) return foreign;
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, content-type, x-cron-secret",
      },
    });
  }
  if (req.method !== "POST") {
    return json({ ok: false, error: "method harus POST" }, 405);
  }
  if (!(await cronSecretOk(req))) {
    return json({ ok: false, code: "unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ ok: false, error: "secret Supabase belum tersedia" }, 500);
  }
  const supabase = createClient(supabaseUrl, serviceRoleKey, { global: { fetch: supabaseFetch } });

  // (1) Registry: pair aktif + pita kewajaran (satu sumber kebenaran).
  const { data: registry, error: regError } = await supabase
    .from("crypto_pairs")
    .select("symbol, sanity_min, sanity_max, active");
  if (regError || !registry) {
    return json(
      {
        ok: false,
        error: `gagal membaca registry crypto_pairs: ${
          regError?.message ?? "tidak ada data"
        }`,
      },
      500,
    );
  }
  const written: Record<string, { mark: number; last: number | null }> = {};
  const skipped: Array<{ pair: string; reason: string }> = [];
  const sourceErrors: string[] = [];

  // (1b) R99 (Q12): pair nonaktif tetap di-feed selama ada sinyal
  // terbuka di pair itu. Bila baca ini gagal, feed jalan dengan pair
  // aktif saja + galat dicatat (settlement fail-closed akan melewati
  // pair yang harganya basi).
  const openPairs = new Set<string>();
  const { data: openSigs, error: openError } = await supabase
    .from("signals")
    .select("pair")
    .in("status", ["PENDING", "AKTIF"]);
  if (openError) {
    sourceErrors.push(`sinyal terbuka: ${openError.message}`);
  } else {
    for (const r of (openSigs ?? []) as Array<{ pair: string }>) {
      if (typeof r.pair === "string") openPairs.add(r.pair);
    }
  }
  const bands = new Map<string, [number, number]>(
    ((registry as RegistryRow[]) ?? [])
      .filter((r) => r.active || openPairs.has(r.symbol))
      .map((r) => [
        r.symbol,
        [Number(r.sanity_min), Number(r.sanity_max)],
      ]),
  );
  const activePairs = [...bands.keys()].sort();
  const delistedWithOpen = ((registry as RegistryRow[]) ?? [])
    .filter((r) => !r.active && openPairs.has(r.symbol))
    .map((r) => r.symbol)
    .sort();

  // (2) Fetch kedua sumber bulk secara paralel (2 request per menit).
  let marks: Record<string, number> = {};
  let lasts: Record<string, number> = {};
  const [prem, tick] = await Promise.allSettled([
    fetchJson(PREMIUM_INDEX_URL).then(parsePremiumIndex),
    fetchJson(TICKER_24H_URL).then(parseTicker24h),
  ]);
  if (prem.status === "fulfilled") {
    if (prem.value.ok === false) {
      sourceErrors.push(`premiumIndex: ${prem.value.error}`);
    } else {
      marks = prem.value.prices;
      for (const s of prem.value.invalid) {
        skipped.push({ pair: s, reason: "markPrice tidak valid" });
      }
    }
  } else {
    sourceErrors.push(
      `premiumIndex: ${prem.reason instanceof Error ? prem.reason.message : String(prem.reason)}`,
    );
  }
  if (tick.status === "fulfilled") {
    if (tick.value.ok === false) {
      sourceErrors.push(`ticker/24hr: ${tick.value.error}`);
    } else {
      lasts = tick.value.prices;
      for (const s of tick.value.invalid) {
        skipped.push({ pair: s, reason: "lastPrice tidak valid" });
      }
    }
  } else {
    sourceErrors.push(
      `ticker/24hr: ${tick.reason instanceof Error ? tick.reason.message : String(tick.reason)}`,
    );
  }

  // (3) Validasi per pair + siapkan baris tulis.
  const nowIso = new Date().toISOString();
  for (const pair of activePairs) {
    const mark = marks[pair];
    if (mark === undefined) {
      skipped.push({ pair, reason: "markPrice tidak ada di respons" });
      continue;
    }
    const band = bands.get(pair);
    const markCheck = checkBand(pair, mark, band);
    if (markCheck.ok === false) {
      skipped.push({ pair, reason: markCheck.reason });
      continue;
    }
    const last = lasts[pair];
    let lastOrNull: number | null = null;
    if (last !== undefined) {
      const lastCheck = checkBand(pair, last, band);
      if (lastCheck.ok === false) {
        skipped.push({ pair, reason: `lastPrice ${lastCheck.reason}` });
        continue;
      }
      lastOrNull = last;
    }
    written[pair] = { mark, last: lastOrNull };
  }

  // (4) Tulis yang lolos validasi ke binance_prices (upsert per pair).
  if (Object.keys(written).length > 0) {
    const rows = Object.entries(written).map(([pair, v]) => ({
      pair,
      mark_price: v.mark,
      last_price: v.last,
      fetched_at: nowIso,
    }));
    const { error } = await supabase.from("binance_prices").upsert(rows, {
      onConflict: "pair",
    });
    if (error) {
      return json(
        { ok: false, error: `gagal menulis binance_prices: ${error.message}` },
        500,
      );
    }
  }

  // (5) R99: panggil settle-signals (awaited; gagal = dicatat, bukan
  // digagalkan; cermin fetch-prices). Settlement memakai mark price
  // yang baru ditulis.
  let settle: Record<string, unknown> = { invoked: false };
  try {
    const res = await timedFetch(`${supabaseUrl}/functions/v1/settle-signals`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
        "x-cron-secret": Deno.env.get("CRON_SECRET") ?? "",
      },
      body: "{}",
    });
    const body = await res.json().catch(() => ({}));
    settle = { invoked: true, http_status: res.status, result: body };
  } catch (e) {
    settle = {
      invoked: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }

  return json({
    ok: true,
    source: "binance-futures-testnet",
    fetched_at: nowIso,
    written,
    skipped,
    missing_pairs: activePairs.filter((p) => !(p in written)),
    delisted_with_open_signals: delistedWithOpen,
    source_errors: sourceErrors,
    settle,
  });
});

// OLE Signals - Edge Function binance-connect (Ronde 102, fix6; R163 batas laju).
// Dipanggil client dari sub-tab Binance (Office Follower) saat user
// menekan "Tes Koneksi" dengan API Key + Secret Key testnet-nya.
// Alur: verifikasi dulu ke Binance Futures TESTNET (GET
// /fapi/v2/account, signed) - bila lolos, simpan key ke Supabase
// Vault via RPC save_binance_key (sql/45), lalu panggil
// leverageBracket dan isi crypto_pairs.max_leverage per pair
// (tier pertama = notional terkecil; lihat _shared/binance.ts).
// Gagal verifikasi = TIDAK ADA yang disimpan (fail-closed).
//
// KEAMANAN (Q5): key + secret TIDAK PERNAH ditulis ke log, TIDAK
// PERNAH dikembalikan ke client, TIDAK PERNAH disimpan di tabel
// biasa - hanya ID secret Vault di binance_connections.
// canTrade=false DITOLAK (akun tidak bisa trading).
// canWithdraw TIDAK DICEK (fix6): itu flag level AKUN ("if can
// transfer out asset", dok Binance), BUKAN izin key - di testnet /
// demo selalu true, jadi cek itu menolak SEMUA key testnet. Cek izin
// withdraw key yang benar adalah GET /sapi/v1/account/apiRestrictions
// (field enableWithdrawals), tapi endpoint itu TIDAK ADA di testnet
// (HTTP 301) dan dana testnet virtual - withdraw baru relevan di
// mainnet nanti, dan harus memakai apiRestrictions, BUKAN canWithdraw.
// JANGAN mengembalikan cek canWithdraw di sini.
// Environment dikunci 'testnet' - TIDAK ADA jalur akun asli di
// ronde ini (Q6/Q19). Mainnet (fapi.binance.com) mengembalikan
// HTTP 451 dari lokasi ini - JANGAN ganti base URL ke mainnet
// tanpa keputusan + verifikasi terpisah.
//
// Galat Binance yang dipetakan: -2014 key tidak valid,
// -2015 IP/izin tidak valid, -1021 timestamp. Lainnya -> 'unknown'
// (kode Binance ikut dikembalikan, pesan mentahnya tidak).

import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import {
  BINANCE_TESTNET_BASE_URL,
  parseLeverageBracket,
  parseLeverageBracketsFull,
  signBinance,
} from "../_shared/binance.ts";
import { ALLOWED_ORIGIN, foreignOriginResponse, supabaseFetch, timedFetch } from "../_shared/http.ts";

const ACCOUNT_URL = `${BINANCE_TESTNET_BASE_URL}/fapi/v2/account`;
const LEVERAGE_BRACKET_URL =
  `${BINANCE_TESTNET_BASE_URL}/fapi/v1/leverageBracket`;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    },
  });
}

function mapBinanceCode(code: unknown): string {
  if (code === -2014) return "invalid_key";
  if (code === -2015) return "invalid_permissions";
  if (code === -1021) return "timestamp";
  return "unknown";
}

Deno.serve(async (req) => {
  const foreign = foreignOriginResponse(req);
  if (foreign) return foreign;
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      },
    });
  }
  if (req.method !== "POST") {
    return json({ ok: false, code: "method", error: "method harus POST" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ ok: false, code: "config", error: "secret Supabase belum tersedia" }, 500);
  }

  // (0) Auth: token user dari header; RPC simpan key jalan sebagai
  // user itu (auth.uid() di dalam SECURITY DEFINER).
  const authHeader = req.headers.get("Authorization") ?? "";
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { fetch: supabaseFetch, headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) {
    return json({ ok: false, code: "notloggedin", error: "Harus login." }, 401);
  }

  // (1) Body: api_key + api_secret. Validasi bentuk saja di sini;
  // kebenaran key dibuktikan panggilan signed ke Binance.
  let body: { api_key?: unknown; api_secret?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, code: "invalid", error: "Body bukan JSON." }, 400);
  }
  const apiKey = typeof body.api_key === "string" ? body.api_key : "";
  const apiSecret = typeof body.api_secret === "string" ? body.api_secret : "";
  const shapeOk = apiKey.length >= 10 && apiKey.length <= 200
    && apiSecret.length >= 10 && apiSecret.length <= 200
    && !apiKey.includes(" ") && !apiSecret.includes(" ");
  if (!shapeOk) {
    return json({ ok: false, code: "invalid", error: "API key atau secret tidak valid." }, 400);
  }

  // R163: maks 5 percobaan hubungkan per jam per akun, dihitung
  // sebelum panggilan Binance supaya endpoint ini tidak jadi
  // oracle key dan IP egress tidak kena ban. Gagal hitung =
  // gagal tertutup.
  const serviceClient = createClient(supabaseUrl, serviceRoleKey, { global: { fetch: supabaseFetch } });
  const { data: rate, error: rateError } = await serviceClient.rpc(
    "consume_rate_attempt",
    { p_user_id: user.id, p_action: "binance_connect" },
  );
  if (rateError || !rate) {
    return json({ ok: false, code: "network", error: "Server tidak bisa memproses. Coba lagi nanti." }, 502);
  }
  if (!rate.ok) {
    return json({ ok: false, code: "rate_limited",
      error: "Terlalu banyak percobaan. Coba lagi nanti.",
      retry_after: rate.retry_after ?? null }, 429);
  }

  const signedGet = async (url: string): Promise<unknown> => {
    const qs = `timestamp=${Date.now()}&recvWindow=5000`;
    const sig = await signBinance(apiSecret, qs);
    const res = await timedFetch(`${url}?${qs}&signature=${sig}`, {
      headers: { "X-MBX-APIKEY": apiKey, Accept: "application/json" },
    });
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = (data as Record<string, unknown>)?.code;
      const err = new Error("binance") as Error & { binanceCode?: unknown };
      err.binanceCode = code;
      throw err;
    }
    return data;
  };

  // (2) Verifikasi ke testnet: GET /fapi/v2/account (signed).
  // Hanya canTrade yang dicek. canWithdraw SENGAJA tidak dicek:
  // flag level akun, selalu true di testnet (lihat komentar header).
  let account: { canTrade?: unknown };
  try {
    account = (await signedGet(ACCOUNT_URL)) as typeof account;
  } catch (e) {
    if (e instanceof Error && "binanceCode" in e) {
      const code = (e as { binanceCode?: unknown }).binanceCode;
      return json({ ok: false, code: mapBinanceCode(code), binance_code: code ?? null }, 400);
    }
    return json({ ok: false, code: "network", error: "Tidak bisa menghubungi Binance testnet." }, 502);
  }
  if (account.canTrade !== true) {
    return json({ ok: false, code: "no_trade", error: "Key ini tidak punya izin trading." }, 400);
  }

  // (3) Simpan ke Vault via RPC (sebagai user; baru sesudah lolos).
  const { data: saved, error: saveError } = await userClient.rpc(
    "save_binance_key",
    { p_api_key: apiKey, p_api_secret: apiSecret },
  );
  if (saveError || !saved || (saved as Record<string, unknown>).ok !== true) {
    return json(
      { ok: false, code: "save_failed", error: saveError?.message ?? "Gagal menyimpan key." },
      500,
    );
  }

  // (4) leverageBracket -> isi crypto_pairs.max_leverage (tier
  // pertama) + leverage_brackets (tabel tier LENGKAP, fix10) +
  // brackets_updated_at. Gagal di langkah ini TIDAK membatalkan
  // koneksi yang sudah tersimpan - client tetap mendapat status
  // tersambung, dengan leverage yang tidak terisi (fail-open di form).
  // fix9: langkah ini me-log ringkasan + tiap kegagalan ke console
  // (tag "[binance-connect leverage]") supaya penyebab gagal
  // diam-diam bisa dibaca di Logs. Logging TIDAK mengubah respons
  // atau logika apa pun; key/secret TIDAK PERNAH dilog.
  // fix10: parse PENUH (parseLeverageBracketsFull) jalan dari respons
  // yang SAMA, berdampingan dengan parse lama. Bila parse penuh gagal
  // (bukan array), max_leverage tetap diisi dari parse lama;
  // brackets dibiarkan apa adanya + brackets_error dicatat.
  let leverage: Record<string, number> = {};
  let leverageUpdated: string[] = [];
  let leverageError: string | null = null;
  let bracketsUpdated: string[] = [];
  let bracketsError: string | null = null;
  let levStage = "signedGet";
  let levRawCount = 0;
  let levParsedCount = 0;
  let levInvalid: string[] = [];
  let levFullInvalid: string[] = [];
  let levWantedCount = 0;
  let levFailed: Array<{ symbol: string; message: string }> = [];
  try {
    const raw = await signedGet(LEVERAGE_BRACKET_URL);
    levRawCount = Array.isArray(raw) ? raw.length : 0;
    levStage = "parse";
    const parsed = parseLeverageBracket(raw);
    if (!parsed.ok) {
      console.error(
        "[binance-connect leverage] parse gagal",
        JSON.stringify({
          error: parsed.error,
          rawType: typeof raw,
          rawLength: Array.isArray(raw) ? raw.length : null,
          rawKeys: Array.isArray(raw)
            ? null
            : Object.keys((raw ?? {}) as Record<string, unknown>),
        }),
      );
      leverageError = parsed.error;
    } else {
      levParsedCount = Object.keys(parsed.bySymbol).length;
      levInvalid = parsed.invalid;
      levStage = "registry";
      // fix10: parse penuh dari respons yang sama (tabel tier lengkap).
      const full = parseLeverageBracketsFull(raw);
      if (!full.ok) {
        bracketsError = full.error;
        console.error(
          "[binance-connect leverage] parse penuh gagal",
          JSON.stringify({ error: full.error }),
        );
      } else {
        levFullInvalid = full.invalid;
      }
      const fullBySymbol = full.ok ? full.bySymbol : {};
      const { data: registry, error: regError } = await serviceClient
        .from("crypto_pairs")
        .select("symbol")
        .eq("active", true);
      if (regError || !registry) {
        console.error(
          "[binance-connect leverage] registry gagal",
          JSON.stringify({
            message: regError?.message ?? "registry null",
          }),
        );
        leverageError = "gagal membaca registry crypto_pairs";
      } else {
        const wanted = new Set(
          (registry as Array<{ symbol: string }>).map((r) => r.symbol),
        );
        leverage = Object.fromEntries(
          Object.entries(parsed.bySymbol).filter(([s]) => wanted.has(s)),
        );
        levWantedCount = Object.keys(leverage).length;
        levStage = "update";
        for (const [symbol, max] of Object.entries(leverage)) {
          // fix10: simpan tabel tier lengkap + stempel refresh bersama
          // max_leverage, dalam satu UPDATE per symbol. Bila parse
          // penuh tidak punya symbol ini, hanya max_leverage yang
          // ditulis (brackets lama dibiarkan).
          const patch: Record<string, unknown> = { max_leverage: max };
          if (fullBySymbol[symbol]) {
            patch.leverage_brackets = fullBySymbol[symbol];
            patch.brackets_updated_at = new Date().toISOString();
          }
          const { error } = await serviceClient
            .from("crypto_pairs")
            .update(patch)
            .eq("symbol", symbol);
          if (!error) {
            leverageUpdated.push(symbol);
            if (fullBySymbol[symbol]) bracketsUpdated.push(symbol);
          } else {
            levFailed.push({ symbol, message: error.message ?? "?" });
          }
        }
      }
    }
  } catch (e) {
    const hasBinanceCode = e instanceof Error && "binanceCode" in e;
    const binanceCode = hasBinanceCode
      ? (e as { binanceCode?: unknown }).binanceCode ?? "?"
      : null;
    const kind = hasBinanceCode
      ? "binance"
      : e instanceof Error && e.name === "TimeoutError"
      ? "timeout"
      : e instanceof Error
      ? "network"
      : "unknown";
    console.error(
      "[binance-connect leverage] langkah 4 gagal",
      JSON.stringify({
        stage: levStage,
        kind,
        binanceCode,
        name: e instanceof Error ? e.name : "-",
      }),
    );
    if (hasBinanceCode) {
      leverageError = `binance ${String(binanceCode)}`;
    } else {
      leverageError = "network";
    }
  }
  console.log(
    "[binance-connect leverage] ringkasan",
    JSON.stringify({
      raw: levRawCount,
      parsed: levParsedCount,
      invalid: levInvalid,
      fullInvalid: levFullInvalid,
      wanted: levWantedCount,
      updated: leverageUpdated.length,
      bracketsUpdated: bracketsUpdated.length,
      failed: levFailed,
      error: leverageError,
      bracketsError,
    }),
  );

  return json({
    ok: true,
    connected: true,
    environment: "testnet",
    can_trade: true,
    leverage,
    leverage_updated: leverageUpdated.sort(),
    leverage_error: leverageError,
    brackets_updated: bracketsUpdated.sort(),
    brackets_error: bracketsError,
  });
});

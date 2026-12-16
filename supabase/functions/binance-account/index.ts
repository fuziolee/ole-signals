// OLE Signals - Edge Function binance-account (Ronde 103b-fix11).
// Kembalikan saldo akun Binance Futures TESTNET MILIK pemanggil
// (totalWalletBalance + availableBalance) untuk estimasi likuidasi
// CROSS di form posting + dialog Salin. Tanpa saldo, rumus cross
// tidak bisa dihitung (client menampilkan "\u2014" + hint).
//
// KEAMANAN: identitas SELALU dari JWT (auth.getUser), TIDAK ADA
// parameter target di body - tidak ada cara meminta saldo orang
// lain. Key dibaca server via RPC read_binance_key (service_role
// saja). Key/secret TIDAK PERNAH ditulis ke log, TIDAK PERNAH
// dikembalikan ke client. Hanya dua angka saldo yang dikembalikan.
// Verify JWT: ON (default dashboard) - fungsi menolak tanpa token.

import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import {
  BINANCE_TESTNET_BASE_URL,
  signBinance,
} from "../_shared/binance.ts";
import { ALLOWED_ORIGIN, foreignOriginResponse, supabaseFetch, timedFetch } from "../_shared/http.ts";
import { consumeRate } from "../_shared/rate-limit.ts";

const ACCOUNT_URL = `${BINANCE_TESTNET_BASE_URL}/fapi/v2/account`;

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
  if (code === -1022) return "signature";
  if (code === -1003) return "rate_limit";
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

  // (0) Auth: identitas pemanggil dari JWT, bukan dari body.
  const authHeader = req.headers.get("Authorization") ?? "";
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { fetch: supabaseFetch, headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) {
    return json({ ok: false, code: "notloggedin", error: "Harus login." }, 401);
  }

  // R181: maks 30 cek saldo per menit per akun, dihitung sebelum
  // key dibaca dan Binance dipanggil. Gagal hitung = gagal tertutup.
  const serviceClient = createClient(supabaseUrl, serviceRoleKey, { global: { fetch: supabaseFetch } });
  const rate = await consumeRate(serviceClient, user.id, "binance_account");
  if (!rate.ok) {
    return json({ ok: false,
      code: rate.status === 429 ? "rate_limited" : "network",
      error: rate.status === 429
        ? "Terlalu banyak percobaan. Coba lagi nanti."
        : "Server tidak bisa memproses. Coba lagi nanti.",
      retry_after: rate.retryAfter }, rate.status);
  }

  // (1) Key MILIK pemanggil sendiri via Vault (service_role saja).
  const { data: keyRows, error: keyError } = await serviceClient
    .rpc("read_binance_key", { p_follower_id: user.id });
  if (keyError || !keyRows || (keyRows as unknown[]).length === 0) {
    return json({ ok: false, code: "no_key", error: "Akun Binance belum terhubung." }, 400);
  }
  const keyRow = (keyRows as { api_key: string; api_secret: string }[])[0];

  // (2) GET /fapi/v2/account (signed) dengan key pemanggil.
  let account: Record<string, unknown>;
  try {
    const qs = `timestamp=${Date.now()}&recvWindow=5000`;
    const sig = await signBinance(keyRow.api_secret, qs);
    const res = await timedFetch(`${ACCOUNT_URL}?${qs}&signature=${sig}`, {
      headers: { "X-MBX-APIKEY": keyRow.api_key, Accept: "application/json" },
    });
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = (data as Record<string, unknown>)?.code;
      return json({ ok: false, code: mapBinanceCode(code), binance_code: code ?? null }, 400);
    }
    account = data as Record<string, unknown>;
  } catch {
    return json({ ok: false, code: "network", error: "Tidak bisa menghubungi Binance testnet." }, 502);
  }

  // (3) Hanya dua saldo yang dikembalikan (angka). canTrade tidak
  // dicek di sini: endpoint ini hanya membaca saldo, bukan trading.
  const wb = Number(account.totalWalletBalance);
  const av = Number(account.availableBalance);
  if (!Number.isFinite(wb) || wb < 0) {
    return json({ ok: false, code: "unknown", error: "Respons akun Binance tidak dikenali." }, 502);
  }
  return json({
    ok: true,
    totalWalletBalance: wb,
    availableBalance: Number.isFinite(av) && av >= 0 ? av : null,
  });
});

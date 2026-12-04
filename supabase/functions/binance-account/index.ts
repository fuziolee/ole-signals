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

import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  BINANCE_TESTNET_BASE_URL,
  signBinance,
} from "../_shared/binance.ts";

const ACCOUNT_URL = `${BINANCE_TESTNET_BASE_URL}/fapi/v2/account`;
const FETCH_TIMEOUT_MS = 10_000;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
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
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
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
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) {
    return json({ ok: false, code: "notloggedin", error: "Harus login." }, 401);
  }

  // (1) Key MILIK pemanggil sendiri via Vault (service_role saja).
  const serviceClient = createClient(supabaseUrl, serviceRoleKey);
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
    const res = await fetch(`${ACCOUNT_URL}?${qs}&signature=${sig}`, {
      headers: { "X-MBX-APIKEY": keyRow.api_key, Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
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

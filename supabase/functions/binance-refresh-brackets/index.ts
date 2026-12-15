// OLE Signals - Edge Function binance-refresh-brackets (Ronde 103b-fix10).
// Refresh tabel bracket leverage (crypto_pairs.leverage_brackets +
// brackets_updated_at + max_leverage) untuk semua pair aktif, memakai
// key salah satu follower terhubung (3 terbaru). Dipanggil pg_cron tiap
// 1 jam (job 'binance-brackets-1h', sql/58) + manual pasca-deploy.
//
// Key/secret TIDAK PERNAH ditulis ke log, TIDAK PERNAH dikembalikan -
// hanya follower_id peminjam key + jumlah symbol yang dicatat.
// Bila tidak ada follower terhubung / semua key gagal: kembalikan
// {ok:false} (bukan error keras); cron berikutnya mencoba lagi.
// Gagal refresh TIDAK mengubah apa pun di DB (brackets lama dibiarkan).

import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import { cronSecretOk } from "../_shared/cron-auth.ts";
import {
  BINANCE_TESTNET_BASE_URL,
  parseLeverageBracket,
  parseLeverageBracketsFull,
  signBinance,
} from "../_shared/binance.ts";
import { ALLOWED_ORIGIN, foreignOriginResponse, supabaseFetch, timedFetch } from "../_shared/http.ts";

const LEVERAGE_BRACKET_URL =
  `${BINANCE_TESTNET_BASE_URL}/fapi/v1/leverageBracket`;
const MAX_KEY_TRIES = 3;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    },
  });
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
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
      },
    });
  }
  if (req.method !== "POST") {
    return json({ ok: false, code: "method", error: "method harus POST" }, 405);
  }
  if (!(await cronSecretOk(req))) {
    return json({ ok: false, code: "unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ ok: false, code: "config", error: "secret Supabase belum tersedia" }, 500);
  }
  const serviceClient = createClient(supabaseUrl, serviceRoleKey, { global: { fetch: supabaseFetch } });

  // (1) 3 follower terbaru yang terhubung (kunci pinjaman untuk dibaca).
  const { data: conns, error: connError } = await serviceClient
    .from("binance_connections")
    .select("follower_id, connected_at")
    .eq("environment", "testnet")
    .order("connected_at", { ascending: false })
    .limit(MAX_KEY_TRIES);
  if (connError || !conns || conns.length === 0) {
    console.log(
      "[binance-refresh-brackets] tidak ada follower terhubung",
      JSON.stringify({ error: connError?.message ?? null }),
    );
    return json({ ok: false, code: "no_key", error: "Tidak ada follower Binance yang terhubung." });
  }

  // (2) Coba tiap key sampai satu berhasil membaca leverageBracket.
  let raw: unknown = null;
  let viaFollower: string | null = null;
  let lastError: string | null = null;
  for (const conn of conns as Array<{ follower_id: string }>) {
    const followerId = conn.follower_id;
    const { data: keyRows, error: keyError } = await serviceClient
      .rpc("read_binance_key", { p_follower_id: followerId });
    if (keyError || !keyRows || (keyRows as unknown[]).length === 0) {
      lastError = "read_binance_key gagal";
      continue;
    }
    const keyRow = (keyRows as { api_key: string; api_secret: string }[])[0];
    try {
      const qs = `timestamp=${Date.now()}&recvWindow=5000`;
      const sig = await signBinance(keyRow.api_secret, qs);
      const res = await timedFetch(`${LEVERAGE_BRACKET_URL}?${qs}&signature=${sig}`, {
        headers: { "X-MBX-APIKEY": keyRow.api_key, Accept: "application/json" },
      });
      const data: unknown = await res.json().catch(() => ({}));
      if (!res.ok) {
        lastError = `binance ${String((data as Record<string, unknown>)?.code ?? "?")}`;
        continue;
      }
      raw = data;
      viaFollower = followerId;
      break;
    } catch (e) {
      lastError = e instanceof Error && e.name === "TimeoutError" ? "timeout" : "network";
    }
  }
  if (raw === null) {
    console.error(
      "[binance-refresh-brackets] semua key gagal",
      JSON.stringify({ tried: (conns as unknown[]).length, lastError }),
    );
    return json({ ok: false, code: "bracket_failed", error: lastError ?? "Gagal membaca leverageBracket." });
  }

  // (3) Parse (penuh + maks tier pertama) lalu UPDATE semua pair aktif.
  const parsed = parseLeverageBracket(raw);
  const full = parseLeverageBracketsFull(raw);
  if (!parsed.ok) {
    console.error(
      "[binance-refresh-brackets] parse gagal",
      JSON.stringify({ error: parsed.error }),
    );
    return json({ ok: false, code: "parse_failed", error: parsed.error });
  }
  const fullBySymbol = full.ok ? full.bySymbol : {};
  const { data: registry, error: regError } = await serviceClient
    .from("crypto_pairs")
    .select("symbol")
    .eq("active", true);
  if (regError || !registry) {
    console.error(
      "[binance-refresh-brackets] registry gagal",
      JSON.stringify({ message: regError?.message ?? "registry null" }),
    );
    return json({ ok: false, code: "registry_failed", error: "Gagal membaca registry crypto_pairs." });
  }
  const wanted = new Set(
    (registry as Array<{ symbol: string }>).map((r) => r.symbol),
  );
  const now = new Date().toISOString();
  const refreshed: string[] = [];
  const bracketsRefreshed: string[] = [];
  const failed: Array<{ symbol: string; message: string }> = [];
  for (const [symbol, max] of Object.entries(parsed.bySymbol)) {
    if (!wanted.has(symbol)) continue;
    const patch: Record<string, unknown> = { max_leverage: max };
    if (fullBySymbol[symbol]) {
      patch.leverage_brackets = fullBySymbol[symbol];
      patch.brackets_updated_at = now;
    }
    const { error } = await serviceClient
      .from("crypto_pairs")
      .update(patch)
      .eq("symbol", symbol);
    if (!error) {
      refreshed.push(symbol);
      if (fullBySymbol[symbol]) bracketsRefreshed.push(symbol);
    } else {
      failed.push({ symbol, message: error.message ?? "?" });
    }
  }
  console.log(
    "[binance-refresh-brackets] ringkasan",
    JSON.stringify({
      via_follower: viaFollower,
      refreshed: refreshed.length,
      bracketsRefreshed: bracketsRefreshed.length,
      invalid: full.ok ? full.invalid : parsed.invalid,
      failed,
      bracketsError: full.ok ? null : full.error,
    }),
  );
  return json({
    ok: true,
    refreshed: refreshed.sort(),
    brackets_refreshed: bracketsRefreshed.sort(),
    brackets_error: full.ok ? null : full.error,
    failed,
  });
});

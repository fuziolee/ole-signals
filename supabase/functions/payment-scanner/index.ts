// OLE Signals - Edge Function payment-scanner (R129).
// Dipanggil pg_cron tiap 1 menit (sql/71). Memindai Transfer token
// pembayaran ke alamat platform dan menyerahkannya ke
// settle_verified_payment. Hanya membaca chain: tidak ada kunci
// privat di fungsi ini dan tidak ada transaksi yang dikirim.
// URL RPC dari secret BSC_RPC_URL bila diatur, WAJIB minimal
// dua URL berbeda dipisah koma untuk verifikasi silang R182; bawaan PublicNode + OnFinality
// BSC testnet karena RPC resmi BNB Chain menolak eth_getLogs
// (dibuktikan R129). Mode mainnet WAJIB mengatur BSC_RPC_URL ke RPC
// mainnet yang mendukung eth_getLogs sebelum alamat diisi.
// Gerbang secret cron x-cron-secret (R158, _shared/cron-auth.ts).
// Kembalian hanya ringkasan hitungan.
import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import { cronSecretOk } from "../_shared/cron-auth.ts";
import { runScanner } from "./scanner.ts";
import { ALLOWED_ORIGIN, foreignOriginResponse, supabaseFetch, timedFetch } from "../_shared/http.ts";

const DEFAULT_RPC_URL =
  "https://bsc-testnet-rpc.publicnode.com,https://bnb-testnet.api.onfinality.io/public";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    },
  });
}

Deno.serve(async (req: Request) => {
  const foreign = foreignOriginResponse(req);
  if (foreign) return foreign;
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { "Access-Control-Allow-Origin": ALLOWED_ORIGIN },
    });
  }
  if (req.method !== "POST") {
    return json({ ok: false, code: "method", error: "method harus POST" }, 405);
  }
  if (!(await cronSecretOk(req))) {
    return json({ ok: false, code: "unauthorized" }, 401);
  }
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    { global: { fetch: supabaseFetch } },
  );
  const summary = await runScanner({
    rpcUrl: Deno.env.get("BSC_RPC_URL") ?? DEFAULT_RPC_URL,
    fetchFn: timedFetch,
    rpc: async (fn, args) => {
      const { data, error } = await supabase.rpc(fn, args);
      return { data, error: error ? { message: error.message } : null };
    },
  });
  return json(summary, summary.ok ? 200 : 502);
});

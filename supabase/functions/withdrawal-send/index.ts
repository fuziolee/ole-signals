// OLE Signals - Edge Function withdrawal-send (R150).
// Mengirim penarikan yang sudah disetujui admin sebagai ERC20
// transfer USDT BEP20 testnet (chain 97) dari hot wallet platform.
// Gas BNB ditanggung platform, penerima menerima persis jumlah
// pengajuan. Action check hanya membaca saldo hot wallet dan
// memicu notifikasi sweep admin bila di atas $1.000.
//
// KEAMANAN: Verify JWT ON. Hanya admin (profiles.is_admin dicek
// server dari JWT) atau service role internal yang boleh memanggil.
// Kunci hot wallet hanya dari secret PLATFORM_WALLET_PRIVATE_KEY
// yang diisi user sendiri di dashboard Supabase; tanpa secret itu
// fungsi menjawab secret_missing dan pengajuan tetap approved.
// Alamat turunan kunci wajib cocok payment_config. Logika kirim,
// tanda tangan, dan anti-dobel ada di sender.ts.
//
// Deploy dashboard: buat fungsi withdrawal-send dengan index.ts ini
// dan sender.ts sejajar di folder yang sama, Verify JWT ON, lalu
// isi secret PLATFORM_WALLET_PRIVATE_KEY (kunci wallet platform
// testnet yang alamatnya ada di payment_config) dan bila perlu
// BSC_RPC_URL (wajib dua URL berbeda, verifikasi silang R182).
// Bawaan RPC sama dengan payment-scanner testnet.
import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import { runHotWalletCheck, runWithdrawalSend } from "./sender.ts";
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
      headers: {
        "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers":
          "authorization, x-client-info, apikey, content-type",
      },
    });
  }
  if (req.method !== "POST") {
    return json({ ok: false, code: "method", message: "method harus POST" }, 405);
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json(
      { ok: false, code: "config", message: "secret Supabase belum tersedia" },
      500,
    );
  }
  const serviceClient = createClient(supabaseUrl, serviceRoleKey, { global: { fetch: supabaseFetch } });
  const authHeader = req.headers.get("Authorization") ?? "";
  const bearer = authHeader.replace(/^Bearer\s+/i, "");

  // Service role internal (cron/operator) atau admin JWT. Identitas
  // pengguna selalu dari JWT, tidak pernah dari body.
  if (bearer !== serviceRoleKey) {
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { fetch: supabaseFetch, headers: { Authorization: authHeader } },
    });
    const { data: { user }, error: authError } =
      await userClient.auth.getUser();
    if (authError || !user) {
      return json(
        { ok: false, code: "notloggedin", message: "Anda harus masuk terlebih dahulu." },
        401,
      );
    }
    const { data: profile, error: profileError } = await serviceClient
      .from("profiles")
      .select("admin_role")
      .eq("id", user.id)
      .maybeSingle();
    if (profileError) {
      // Galat baca profil (mis. grant service_role belum ada) bukan
      // bukti bukan admin; jangan samarkan jadi 403.
      return json(
        { ok: false, code: "network", message: "Server tidak bisa memeriksa admin. Coba lagi nanti." },
        502,
      );
    }
    if (profile?.admin_role !== "head" && profile?.admin_role !== "finance") {
      return json(
        { ok: false, code: "forbidden", message: "Hanya Admin Keuangan yang bisa mengirim penarikan." },
        403,
      );
    }
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, code: "invalid", message: "Body tidak valid." }, 400);
  }
  const deps = {
    privateKey: Deno.env.get("PLATFORM_WALLET_PRIVATE_KEY") ?? null,
    rpcUrl: Deno.env.get("BSC_RPC_URL") ?? DEFAULT_RPC_URL,
    fetchFn: timedFetch,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      const { data, error } = await serviceClient.rpc(fn, args);
      return { data, error: error ? { message: error.message } : null };
    },
  };
  try {
    if (body.action === "check") {
      const result = await runHotWalletCheck(deps);
      return json(result, result.ok ? 200 : 502);
    }
    if (body.action === "send") {
      const withdrawalId = typeof body.withdrawal_id === "string"
        ? body.withdrawal_id
        : "";
      if (!/^[0-9a-f-]{36}$/i.test(withdrawalId)) {
        return json(
          { ok: false, code: "invalid", message: "ID penarikan tidak valid." },
          400,
        );
      }
      const result = await runWithdrawalSend(deps, withdrawalId);
      return json(result, result.ok ? 200 : 502);
    }
    return json({ ok: false, code: "invalid", message: "Aksi tidak dikenal." }, 400);
  } catch {
    // Detail galat internal tidak dibocorkan; keadaan pengajuan di
    // database adalah sumber kebenaran untuk langkah berikutnya.
    return json(
      { ok: false, code: "network", message: "Server tidak bisa memproses kirim. Periksa status pengajuan." },
      502,
    );
  }
});

// OLE Signals - Edge Function auto-copy-fanout (Ronde R104b).
// Pekerja auto salin: dipanggil pg_cron tiap 1 menit, memproses antrean
// auto_copy_queue (maks 50 per tick), menjalankan 9 gerbang plan R104
// §4 per (sinyal, follower), lalu mengirim salinan yang lolos ke
// Binance Futures TESTNET.
//
// DUA KEPUTUSAN BESAR (plan r104b-plan.md §0, dibuktikan dari kode):
// (1) Fungsi ini TIDAK memanggil binance-send-order. Handler itu
// menuntut JWT pengguna (401 tanpa user) dan memeriksa follower_id
// sama dengan user.id (403 bila bukan), jadi service_role tanpa JWT
// tidak bisa memanggilnya; tugas ronde ini melarang mengubah
// send-order. Sebagai gantinya fungsi ini mengirim sendiri memakai
// primitif _shared YANG SAMA (BinanceClient, buildEntryParams,
// placeCloseLegsBestEffort, findExistingEntry, ensureCrossedMargin,
// ensureLeverage, calcQty, mapBinanceCode, notifyOrderEvent).
// Orkestrasi kirim (langkah 7-13 send-order) dicerminkan langkah
// demi langkah dengan penomoran komentar yang sama, dan harness
// membuktikan PARITAS perilaku melawan send-order asli (matriks M4).
// (2) Notifikasi langganan berakhir lewat RPC baru
// notify_auto_copy_ended (sql/64), bukan notify_order_event (itu
// copy-centric, butuh p_copy_id) dan bukan insert langsung (sql/61
// melarang grant INSERT notifications ke service_role).
//
// Gerbang secret cron x-cron-secret (R158, _shared/cron-auth.ts). Kembalian hanya hitungan, tanpa data follower. Key/secret
// TIDAK PERNAH ditulis ke log / dikembalikan ke klien.
import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import { cronSecretOk } from "../_shared/cron-auth.ts";
import {
  BinanceClient,
  buildEntryParams,
  calcQty,
  cancelEntryOrder,
  clientOrderIds,
  ensureCrossedMargin,
  ensureLeverage,
  findExistingEntry,
  mapBinanceCode,
  notifyOrderEvent,
  placeCloseLegsBestEffort,
  type BinanceError,
} from "../_shared/binance-orders.ts";
import { ALLOWED_ORIGIN, foreignOriginResponse, supabaseFetch, timedFetch } from "../_shared/http.ts";

const BATCH_LIMIT = 50;
const MAX_SEND_ATTEMPTS = 3;
const STALE_SENDING_MINUTES = 5;
const SWEEP_DAYS = 3;
// Cermin js/risk.js BRACKETS_STALE_MS (7 hari): brackets segar bila
// brackets_updated_at di dalam 7 hari terakhir.
const BRACKETS_STALE_MS = 7 * 24 * 3600 * 1000;
// Transient untuk kirim (cermin TRANSIENT_REPLACE_CODES di _shared,
// minus 'cancel_unverified' yang khusus jalur replace).
const TRANSIENT_SEND_CODES = new Set(["network", "rate_limit", "timestamp", "signature"]);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    },
  });
}

interface QueueRow {
  id: string;
  signal_id: string;
  follower_id: string;
  trader_id: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  claimed_at: string | null;
}

interface SignalRow {
  id: string;
  trader_id: string;
  pair: string;
  direction: "BUY" | "SELL";
  entry: number;
  stop_loss: number;
  take_profit: number;
  leverage: number;
  status: string;
  entry_type: "stop" | "limit";
  duplicate_flagged: boolean;
}

interface SettingsRow {
  follower_id: string;
  trader_id: string;
  enabled: boolean;
  ref_balance_usd: number;
  risk_pct: number;
  ended_notified_at: string | null;
}

interface CopyRow {
  id: string;
  signal_id: string;
  follower_id: string;
  notional_usdt: number;
  leverage: number;
  ref_balance_usd: number | null;
  status: string;
  binance_order_id: string | null;
  binance_sl_order_id: string | null;
  binance_tp_order_id: string | null;
  binance_filled_qty: number | null;
  filled_at: string | null;
  order_status: string | null;
  order_error: string | null;
  synced_at: string | null;
  origin: string | null;
}

interface RegistryRow {
  tick_size: number;
  step_size: number;
  min_notional: number;
  max_leverage: number | null;
  leverage_brackets: unknown;
  brackets_updated_at: string | null;
}

// --- Rumus murni (cermin js/risk.js; komentar menunjuk baris js) ----------

// maxLeverageForNotional (js/risk.js baris 362): tier untuk satu
// notional, atau null bila brackets bukan array tak kosong / bentuk
// rusak / notional di luar semua bracket.
export function maxLeverageForNotional(brackets: unknown, notional: number): number | null {
  if (!Array.isArray(brackets) || brackets.length === 0) return null;
  if (typeof notional !== "number" || !Number.isFinite(notional) || notional < 0) return null;
  const rows: Array<{ lev: number; floor: number; cap: number }> = [];
  for (const b of brackets) {
    if (!b || typeof b !== "object") return null;
    const lev = Number((b as Record<string, unknown>).initialLeverage);
    const floor = Number((b as Record<string, unknown>).notionalFloor);
    const cap = Number((b as Record<string, unknown>).notionalCap);
    if (!Number.isInteger(lev) || lev < 1 || lev > 1000) return null;
    if (!Number.isFinite(floor) || floor < 0) return null;
    if (!Number.isFinite(cap) || cap <= floor) return null;
    rows.push({ lev, floor, cap });
  }
  rows.sort((a, b) => a.floor - b.floor);
  if (rows[0].floor !== 0) return null;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].floor !== rows[i - 1].cap || rows[i].lev > rows[i - 1].lev) return null;
  }
  for (const r of rows) {
    if (notional >= r.floor && notional < r.cap) return r.lev;
  }
  return null;
}

// isBracketsFresh (js/risk.js baris 349): segar bila updated di dalam
// BRACKETS_STALE_MS.
export function isBracketsFresh(updatedAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (updatedAt === null || updatedAt === undefined) return false;
  const t = Date.parse(updatedAt);
  if (!Number.isFinite(t)) return false;
  return nowMs - t <= BRACKETS_STALE_MS;
}

// Bilangan bulat terbesar yang memenuhi guard likuidasi
// lev < 1 / (slFrac + 0.004) (cermin sql/46 langkah 7c, ketat '<').
export function leverageGuardMax(slFrac: number): number {
  const bound = 1 / (slFrac + 0.004);
  const floored = Math.floor(bound);
  // Bila bound bilangan bulat persis, guard menolaknya (ketat '<'),
  // jadi maks yang diizinkan adalah bound - 1.
  return floored === bound ? floored - 1 : floored;
}

// Kode galat copy_signal_internal -> reason_code skip (plan §4 gerbang 8).
// 'locked' (langganan lolos gerbang 4 tapi kedaluwarsa sebelum internal)
// dipetakan ke 'no_subscription'; pemanggil juga memicu RPC notifikasi.
export function mapInternalCode(code: string | null | undefined): string {
  switch (code) {
    case "notpending": return "not_pending";
    case "duplicate": return "duplicate";
    case "locked": return "no_subscription";
    case "risk": return "risk";
    case "minnotional": return "minnotional";
    case "leverage": return "leverage";
    case "maxleverage": return "maxleverage";
    default: return "invalid";
  }
}

export function isTransientSendCode(code: string | null | undefined): boolean {
  return !!code && TRANSIENT_SEND_CODES.has(code);
}

function binanceCodeOf(e: unknown): string {
  const err = e as BinanceError;
  if (err && typeof err.code === "number") return mapBinanceCode(err.code, err.message);
  return "network";
}

type SupabaseServiceClient = ReturnType<typeof createClient<any>>;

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
  const binanceBaseUrl = Deno.env.get("BINANCE_BASE_URL") ?? "https://testnet.binancefuture.com";

  const serviceClient = createClient<any>(supabaseUrl, serviceRoleKey, { global: { fetch: supabaseFetch } });
  const counts = { processed: 0, sent: 0, skipped: 0, dead: 0, retried: 0, deferred: 0, swept: { recovered: 0, inserted: 0 } };

  const markDone = async (queueId: string) => {
    await serviceClient.from("auto_copy_queue").update({ status: "done", claimed_at: null }).eq("id", queueId);
  };
  const markDead = async (queueId: string, lastError: string | null) => {
    await serviceClient.from("auto_copy_queue").update({ status: "dead", claimed_at: null, last_error: lastError }).eq("id", queueId);
    counts.dead++;
  };
  const requeue = async (queueId: string, lastError: string | null) => {
    await serviceClient.from("auto_copy_queue").update({ status: "queued", claimed_at: null, last_error: lastError }).eq("id", queueId);
    counts.retried++;
  };
  const skip = async (row: QueueRow, reason: string) => {
    await serviceClient.from("auto_copy_skips").insert({
      follower_id: row.follower_id,
      trader_id: row.trader_id,
      signal_id: row.signal_id,
      reason_code: reason,
    });
    await markDone(row.id);
    counts.skipped++;
  };
  // Skip yang sekaligus mengakhiri antrean sebagai 'dead' (kirim gagal
  // deterministik): log tetap ditulis, status akhir 'dead' dengan
  // last_error = kode Binance terpetakan.
  const skipDead = async (row: QueueRow, reason: string, code: string) => {
    await serviceClient.from("auto_copy_skips").insert({
      follower_id: row.follower_id,
      trader_id: row.trader_id,
      signal_id: row.signal_id,
      reason_code: reason,
    });
    counts.skipped++;
    await markDead(row.id, code);
  };

  // (0) Sapuan: pulihkan processing basi + tulis antrean yang hilang.
  try {
    const { data } = await serviceClient.rpc("sweep_auto_copy_queue");
    const s = data as { recovered?: number; inserted?: number } | null;
    counts.swept.recovered = s?.recovered ?? 0;
    counts.swept.inserted = s?.inserted ?? 0;
  } catch (e) {
    console.error("fanout sweep failed", e);
  }

  // (1) Klaim batch (maks 50, tertua dulu; atomik, lihat sql/64 §5).
  const { data: claimed, error: claimError } = await serviceClient.rpc("claim_auto_copy_queue", { p_limit: BATCH_LIMIT });
  if (claimError || !claimed) {
    console.error("fanout claim failed", claimError);
    return json({ ok: false, code: "claim_failed", error: "Gagal mengambil antrean." }, 500);
  }
  const rows = claimed as QueueRow[];

  for (const row of rows) {
    counts.processed++;
    try {
      const outcome = await processRow(serviceClient, binanceBaseUrl, row, { markDone, markDead, requeue, skip, skipDead });
      if (outcome === "sent") counts.sent++;
      if (outcome === "deferred") counts.deferred++;
    } catch (e) {
      // Jaring pengaman terakhir: satu baris gagal tak terduga tidak
      // boleh mematikan seluruh tick. Kembalikan ke antrean supaya
      // tick berikut mencoba lagi (attempts sudah bertambah saat klaim).
      console.error("fanout row failed", row.id, e);
      await requeue(row.id, "unknown");
    }
  }

  return json({ ok: true, ...counts });
});

type Outcome = "sent" | "skipped" | "dead" | "deferred" | "retried";

async function processRow(
  serviceClient: SupabaseServiceClient,
  binanceBaseUrl: string,
  row: QueueRow,
  ops: {
    markDone: (queueId: string) => Promise<unknown>;
    markDead: (queueId: string, lastError: string | null) => Promise<unknown>;
    requeue: (queueId: string, lastError: string | null) => Promise<unknown>;
    skip: (row: QueueRow, reason: string) => Promise<unknown>;
    skipDead: (row: QueueRow, reason: string, code: string) => Promise<unknown>;
  },
): Promise<Outcome> {
  const { markDone, markDead, requeue, skip, skipDead } = ops;

  // Sinyal.
  const { data: signalData } = await serviceClient
    .from("signals").select("*").eq("id", row.signal_id).maybeSingle();
  if (!signalData) {
    // Sinyal sudah dihapus (FK cascade seharusnya menghapus antrean
    // juga); tandai selesai supaya tidak menggantung.
    await markDone(row.id);
    return "skipped";
  }
  const signal = signalData as unknown as SignalRow;

  // (1) Sinyal masih PENDING.
  if (signal.status !== "PENDING") {
    await skip(row, "not_pending");
    return "skipped";
  }
  // (2) Bukan duplikat.
  if (signal.duplicate_flagged) {
    await skip(row, "duplicate");
    return "skipped";
  }

  // Pengaturan per trader.
  const { data: settingsData } = await serviceClient
    .from("auto_copy_settings").select("*")
    .eq("follower_id", row.follower_id).eq("trader_id", row.trader_id).maybeSingle();
  const settings = settingsData as unknown as SettingsRow | null;

  // (3) Auto salin aktif.
  if (!settings || !settings.enabled) {
    await skip(row, "auto_off");
    return "skipped";
  }

  // (4) Langganan aktif atau sinyal sendiri.
  const isSelf = row.trader_id === row.follower_id;
  if (!isSelf) {
    const { data: hasSub } = await serviceClient
      .rpc("has_active_subscription", { p_follower_id: row.follower_id, p_trader_id: row.trader_id });
    if (hasSub !== true) {
      // RPC notifikasi memutuskan sendiri: belum pernah berlangganan
      // -> never_subscribed (tanpa notifikasi); pernah -> notifikasi
      // sekali + matikan toggle. Fan-out tidak membedakan keduanya.
      await serviceClient.rpc("notify_auto_copy_ended", {
        p_follower_id: row.follower_id,
        p_trader_id: row.trader_id,
        p_signal_id: row.signal_id,
      });
      await skip(row, "no_subscription");
      return "skipped";
    }
  }

  // (5) Binance terhubung (kunci dibaca sekali, dipakai ulang di kirim).
  const { data: keyRows } = await serviceClient
    .rpc("read_binance_key", { p_follower_id: row.follower_id });
  const keys = (keyRows as Array<{ api_key: string; api_secret: string }> | null) ?? [];
  if (keys.length === 0) {
    await skip(row, "not_connected");
    return "skipped";
  }
  const keyRow = keys[0];

  // (6) Kuota pair: salinan terbuka follower ini untuk (trader, pair) < 2.
  const { data: openSignals } = await serviceClient
    .from("signals").select("id")
    .eq("trader_id", row.trader_id).eq("pair", signal.pair).in("status", ["PENDING", "AKTIF"]);
  const openIds = ((openSignals as Array<{ id: string }> | null) ?? []).map((s) => s.id);
  if (openIds.length > 0) {
    const { data: openCopies } = await serviceClient
      .from("copies").select("id")
      .eq("follower_id", row.follower_id).in("signal_id", openIds);
    const nOpen = ((openCopies as Array<{ id: string }> | null) ?? []).length;
    if (nOpen >= 2) {
      await skip(row, "pair_quota");
      return "skipped";
    }
  }

  // (7) Belum ada salinan (dengan semantik kirim ulang, lihat plan §5.4).
  const { data: existingData } = await serviceClient
    .from("copies").select("*")
    .eq("follower_id", row.follower_id).eq("signal_id", row.signal_id).maybeSingle();
  const existing = existingData as unknown as CopyRow | null;
  let reclaimStaleSending = false;
  if (existing) {
    if (existing.order_status === "sent" && existing.binance_order_id) {
      await markDone(row.id);
      return "skipped";
    }
    if (existing.order_status === "sending") {
      if (existing.binance_order_id) {
        // Entry sudah terpasang; sync mempromosikan ke 'sent'.
        await markDone(row.id);
        return "skipped";
      }
      const syncedAt = existing.synced_at ? Date.parse(existing.synced_at) : 0;
      if (Date.now() - syncedAt > STALE_SENDING_MINUTES * 60 * 1000) {
        reclaimStaleSending = true;
      } else {
        // Tick lain mungkin sedang memprosesnya; biarkan queued.
        await requeue(row.id, null);
        return "deferred";
      }
    }
    // order_status null/failed/rejected: lanjut ke gerbang 8; internal
    // mengembalikan duplicate idempoten dengan salinan yang sama.
  }

  // (8) Ukuran valid: hitung dari risiko + jarak SL, lalu internal.
  const slFrac = Math.abs(signal.entry - signal.stop_loss) / signal.entry;
  if (!(slFrac > 0) || !Number.isFinite(slFrac)) {
    await skip(row, "invalid");
    return "skipped";
  }
  const riskUsd = Number(settings.ref_balance_usd) * Number(settings.risk_pct);
  const notionalRaw = riskUsd * signal.entry / Math.abs(signal.entry - signal.stop_loss);
  if (!(notionalRaw > 0) || !Number.isFinite(notionalRaw)) {
    await skip(row, "invalid");
    return "skipped";
  }

  const { data: registryData } = await serviceClient
    .from("crypto_pairs").select("tick_size,step_size,min_notional,max_leverage,leverage_brackets,brackets_updated_at")
    .eq("symbol", signal.pair).maybeSingle();
  const reg = registryData as unknown as RegistryRow | null;
  const stepSize = reg?.step_size ?? 0;
  const qty = stepSize > 0 ? calcQty(notionalRaw, signal.entry, stepSize) : notionalRaw / signal.entry;
  const effNotional = stepSize > 0 ? Math.round(qty * signal.entry * 100) / 100 : Math.round(notionalRaw * 100) / 100;

  const tierMax = isBracketsFresh(reg?.brackets_updated_at)
    ? maxLeverageForNotional(reg?.leverage_brackets, effNotional)
    : null;
  if (tierMax === null) {
    await skip(row, "brackets");
    return "skipped";
  }
  const guardMax = leverageGuardMax(slFrac);
  let leverage = Math.min(signal.leverage, tierMax, guardMax);
  if (reg?.max_leverage != null) leverage = Math.min(leverage, reg.max_leverage);
  if (leverage < 1) {
    await skip(row, "leverage");
    return "skipped";
  }

  const { data: internalData, error: internalError } = await serviceClient.rpc("copy_signal_internal", {
    p_follower_id: row.follower_id,
    p_signal_id: row.signal_id,
    p_notional_usdt: notionalRaw,
    p_leverage: leverage,
    p_ref_balance_usd: Number(settings.ref_balance_usd),
    p_origin: "auto",
    p_save_ref_balance: false,
  });
  const internal = internalData as { ok?: boolean; code?: string; copy?: { id: string } } | null;
  if (internalError || !internal || internal.ok !== true || !internal.copy?.id) {
    const code = (internal as { code?: string } | null)?.code ?? "invalid";
    const reason = mapInternalCode(code);
    if (reason === "no_subscription") {
      // Langganan kedaluwarsa di antara gerbang 4 dan internal.
      await serviceClient.rpc("notify_auto_copy_ended", {
        p_follower_id: row.follower_id,
        p_trader_id: row.trader_id,
        p_signal_id: row.signal_id,
      });
    }
    await skip(row, reason);
    return "skipped";
  }
  const copyId = internal.copy.id;

  // (9) Kirim (cermin send-order langkah 7-13; penomoran sama).
  const sendResult = await sendCopy(serviceClient, binanceBaseUrl, copyId, signal, keyRow, reclaimStaleSending);
  if (sendResult.ok) {
    await markDone(row.id);
    return "sent";
  }
  if (sendResult.code === "sending") {
    // Kirim manual sedang berjalan atas salinan yang sama; coba lagi
    // tick berikut tanpa menghabiskan jatah retry.
    await requeue(row.id, null);
    return "deferred";
  }
  if (isTransientSendCode(sendResult.code) && row.attempts < MAX_SEND_ATTEMPTS) {
    await requeue(row.id, sendResult.code ?? "unknown");
    return "retried";
  }
  await skipDead(row, "send_failed", sendResult.code ?? "unknown");
  return "dead";
}

// --- Kirim (cermin binance-send-order langkah 7-13) -------------------------
// Nilai dibaca ulang dari baris copies tersimpan (bukan dari hitungan
// fan-out), sama seperti send-order: salinan bisa jadi baris lama hasil
// duplicate idempoten dengan angka yang berbeda dari hitungan tick ini.
async function sendCopy(
  serviceClient: SupabaseServiceClient,
  binanceBaseUrl: string,
  copyId: string,
  signal: SignalRow,
  keyRow: { api_key: string; api_secret: string },
  reclaimStaleSending: boolean,
): Promise<{ ok: boolean; code?: string; alreadySent?: boolean }> {
  const markFailed = async (code: string) => {
    await serviceClient.from("copies").update({
      order_status: "failed",
      order_error: code,
      synced_at: new Date().toISOString(),
    }).eq("id", copyId);
    await notifyOrderEvent(serviceClient, copyId, "failed", code);
    return { ok: false, code };
  };

  // (1) Salinan ada (dibaca ulang; internal mungkin mengembalikan
  // salinan lama hasil duplicate idempoten).
  const { data: copyData } = await serviceClient
    .from("copies").select("*").eq("id", copyId).maybeSingle();
  if (!copyData) return { ok: false, code: "notfound" };
  const c = copyData as unknown as CopyRow;

  // (7) Klaim idempotensi: rebut order_status -> 'sending'.
  // RPC claim_copy_for_send (BUKAN update PostgREST): PostgREST 12.2.3
  // mengevaluasi filter `.or()` pada kolom yang dimutasi terhadap nilai
  // PASCA-update, sehingga klaim via PostgREST selalu tampak gagal
  // (baris TER-update tapi kembalian `[]`; salinan macet di 'sending').
  // Terbukti harness S3 (plan §0.10). RPC memakai UPDATE ... RETURNING
  // di SQL: WHERE dievaluasi pra-update, tidak bergantung versi PostgREST.
  let claimed: CopyRow | null = null;
  {
    const { data: claimData } = await serviceClient.rpc("claim_copy_for_send", {
      p_copy_id: copyId,
      p_reclaim: reclaimStaleSending,
    });
    const rows = (claimData as unknown as CopyRow[] | null) ?? [];
    if (rows.length > 0) claimed = rows[0];
  }
  if (!claimed) {
    const { data: cur } = await serviceClient.from("copies")
      .select("binance_order_id,order_status").eq("id", copyId).maybeSingle();
    const curRow = cur as { binance_order_id: string | null; order_status: string | null } | null;
    if (curRow && curRow.binance_order_id && curRow.order_status === "sent") {
      return { ok: true, alreadySent: true };
    }
    if (curRow && curRow.order_status === "sending") {
      return { ok: false, code: "sending" };
    }
    return { ok: false, code: "invalid_state" };
  }

  // (8) Kunci sudah dibaca di gerbang 5 (dipakai ulang).
  const bclient = new BinanceClient({ apiKey: keyRow.api_key, apiSecret: keyRow.api_secret }, timedFetch, binanceBaseUrl);

  // (9) Pre-flight: canTrade + saldo tersedia >= margin.
  let account: { canTrade?: boolean; availableBalance?: number };
  try {
    account = await bclient.getAccount() as typeof account;
  } catch (e) {
    return await markFailed(binanceCodeOf(e));
  }
  if (account.canTrade !== true) {
    return await markFailed("no_trade");
  }
  const refBalance = c.ref_balance_usd ?? 10000;
  const margin = c.notional_usdt / c.leverage;
  const availableBalance = Number(account.availableBalance ?? 0);
  const refExceedsBalance = refBalance > availableBalance;
  if (availableBalance < margin) {
    return await markFailed("insufficient_balance");
  }

  // (10) Validasi ulang dari nilai tersimpan + registry.
  const { data: registryData } = await serviceClient
    .from("crypto_pairs").select("tick_size,step_size,min_notional,max_leverage")
    .eq("symbol", signal.pair).maybeSingle();
  const reg = registryData as { tick_size: number; step_size: number; min_notional: number; max_leverage: number | null } | null;
  const tickSize = reg?.tick_size ?? 0.01;
  const stepSize = reg?.step_size ?? 0.001;
  const minNotional = reg?.min_notional ?? 5;
  if (!Number.isInteger(c.leverage) || c.leverage < 1) {
    return await markFailed("invalid");
  }
  const slFrac = Math.abs(signal.entry - signal.stop_loss) / signal.entry;
  const risk = c.notional_usdt * slFrac;
  if (risk > 0.01 * refBalance) {
    return await markFailed("risk");
  }
  if (!(c.leverage < 1 / (slFrac + 0.004))) {
    return await markFailed("leverage");
  }
  if (reg?.max_leverage != null && c.leverage > reg.max_leverage) {
    return await markFailed("maxleverage");
  }
  const qty = calcQty(c.notional_usdt, signal.entry, stepSize);
  const effNotional = qty * signal.entry;
  if (qty <= 0 || effNotional < minNotional) {
    return await markFailed("minnotional");
  }
  if (effNotional * slFrac > 0.01 * refBalance) {
    return await markFailed("risk");
  }

  // (11) Terapkan pengaturan akun SEBELUM entry: marginType CROSSED
  // dulu, lalu leverage dari copies. Keduanya fail-closed.
  const mt = await ensureCrossedMargin(bclient, signal.pair);
  if (!mt.ok) return await markFailed(mt.code);
  const lv = await ensureLeverage(bclient, signal.pair, c.leverage);
  if (!lv.ok) return await markFailed(lv.code);

  // (12) Kirim entry; SL/TP best effort (opsi B).
  const ids = clientOrderIds(copyId);
  const closeSide = signal.direction === "BUY" ? "SELL" : "BUY";
  const entryPositionSide = await bclient.positionSideFor(signal.direction);
  const entryParams = buildEntryParams({
    symbol: signal.pair,
    side: signal.direction,
    entry: signal.entry,
    stopLoss: signal.stop_loss,
    takeProfit: signal.take_profit,
    qty,
    entryType: signal.entry_type,
    tickSize,
  }, ids.entry, entryPositionSide);

  let entryOrderId: number;
  const adoptedEntry = await findExistingEntry(bclient, {
    symbol: signal.pair,
    copyId,
    side: signal.direction,
    entry: signal.entry,
    qty,
    tickSize,
    stepSize,
    entryType: signal.entry_type,
  });
  if (adoptedEntry != null) {
    entryOrderId = adoptedEntry;
  } else {
    try {
      if (signal.entry_type === "stop") {
        const placed = await bclient.placeAlgoOrder(entryParams);
        entryOrderId = Number(placed.algoId);
      } else {
        const placed = await bclient.placeOrder(entryParams);
        entryOrderId = Number((placed as Record<string, unknown>).orderId);
      }
    } catch (e) {
      return await markFailed(binanceCodeOf(e));
    }
  }

  // Tulis ID entry SEGERA sesudah place/adopsi, sebelum kaki.
  try {
    await serviceClient.from("copies").update({ binance_order_id: String(entryOrderId) }).eq("id", copyId);
  } catch { /* abaikan */ }

  const legs = await placeCloseLegsBestEffort(bclient, {
    symbol: signal.pair,
    copyId,
    closeSide,
    qty,
    stopLoss: signal.stop_loss,
    takeProfit: signal.take_profit,
    tickSize,
    stepSize,
    ids,
  });
  if (legs.failedLeg) {
    try {
      if (legs.slOrderId) await bclient.cancelAlgoOrder(legs.slOrderId);
    } catch { /* abaikan: yang penting entry dibatalkan */ }
    try {
      await cancelEntryOrder(bclient, signal.pair, entryOrderId, signal.entry_type);
    } catch { /* entry mungkin sudah terisi sebagian; sync yang urus */ }
    const code = legs.failedErr ? binanceCodeOf(legs.failedErr) : "network";
    return await markFailed(code);
  }

  // (13) Simpan id order + status.
  await serviceClient.from("copies").update({
    binance_order_id: String(entryOrderId),
    binance_sl_order_id: legs.slOrderId == null ? null : String(legs.slOrderId),
    binance_tp_order_id: legs.tpOrderId == null ? null : String(legs.tpOrderId),
    order_status: "sent",
    synced_at: new Date().toISOString(),
    order_error: legs.verifiedRejected.length > 0 ? "leg_rejected" : null,
  }).eq("id", copyId);
  await notifyOrderEvent(serviceClient, copyId, "sent");

  // refExceedsBalance / availableBalance tidak dipakai kembalian fan-out
  // (tidak ada klien yang menunggu), tapi dihitung di (9) cermin
  // send-order supaya pre-flight tetap satu bentuk.
  void refExceedsBalance;
  void availableBalance;
  return { ok: true };
}

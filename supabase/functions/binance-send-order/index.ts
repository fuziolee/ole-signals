// OLE Signals - Edge Function binance-send-order (Ronde 103b).
// Mengirim paket order salinan ke Binance Futures TESTNET:
// entry (LIMIT GTC untuk sinyal Limit, STOP_MARKET untuk sinyal Stop,
// keputusan Q5) + SL + TP reduceOnly workingType MARK_PRICE (Q7).
// R103b-fix3: order kondisional (entry Stop, SL, TP) lewat Algo Order
// API (POST /fapi/v1/algoOrder, ID yang disimpan = algoId); entry
// LIMIT tetap /fapi/v1/order (ID = orderId). Endpoint reguler menolak
// tipe kondisional dengan -4120 sejak migrasi Binance 2025-12-09.
//
// Body HANYA { copy_id } (send) / { copy_id, action: 'cancel' } /
// { copy_id, action: 'replace' }. Semua angka dibaca ulang dari DB
// (copies + signals + crypto_pairs) - klien TIDAK PERNAH mengirim
// harga/kuantitas/leverage.
//
// Urutan cek (fail-closed):
//   JWT -> salinan ada + milik follower -> sinyal PENDING ->
//   tidak terkunci (signal_locked_for) -> tidak duplicate_flagged ->
//   klaim idempotensi (order_status -> 'sending'; yang kalah klaim
//   mendapat order yang sudah ada / 'sending') -> baca key lewat
//   read_binance_key (service_role) -> pre-flight canTrade +
//   availableBalance >= margin (R-9; ref > saldo = PERINGATAN saja,
//   Q9, tidak memblokir) -> validasi ulang dari nilai tersimpan
//   (min notional, leverage, risiko <= 1% ref, guard likuidasi,
//   maks registry) -> qty = floor(notional/entry/step)*step (Q10)
//   -> kirim entry dulu; SL/TP setelah entry NEW; bila SL/TP
//   ditolak sesudah entry terkirim, entry dibatalkan (tidak pernah
//   ada entry tanpa perlindungan).
//
// Q1 reduceOnly: SL/TP reduceOnly DIKIRIM bersama entry. Bila testnet
// menolak (-2022), entry dibatalkan dan fungsi mengembalikan
// 'reduce_only_rejected' + salinan tetap manual. Keputusan opsi
// A/B/C BUKAN di sini - temuan itu untuk parent.
// Error Binance terakhir disimpan di copies.order_error.
// Key/secret TIDAK PERNAH ditulis ke log / dikembalikan ke klien.
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  BinanceClient,
  buildOrderParams,
  calcQty,
  cancelEntryOrder,
  clientOrderIds,
  mapBinanceCode,
  type BinanceError,
} from "../_shared/binance-orders.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

function randomSuffix(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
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
  order_status: string | null;
}

interface SignalRow {
  id: string;
  trader_id: string;
  pair: string;
  direction: "BUY" | "SELL";
  entry: number;
  stop_loss: number;
  take_profit: number;
  status: string;
  entry_type: "stop" | "limit";
  duplicate_flagged: boolean;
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

  const authHeader = req.headers.get("Authorization") ?? "";
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authError } = await userClient.auth.getUser();
  if (authError || !user) {
    return json({ ok: false, code: "notloggedin", error: "Harus login." }, 401);
  }

  let body: { copy_id?: unknown; action?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, code: "invalid", error: "Body bukan JSON." }, 400);
  }
  const copyId = typeof body.copy_id === "string" ? body.copy_id : "";
  const action = typeof body.action === "string" ? body.action : "send";
  if (!/^[0-9a-f-]{36}$/i.test(copyId)) {
    return json({ ok: false, code: "invalid", error: "copy_id tidak valid." }, 400);
  }
  if (action !== "send" && action !== "cancel" && action !== "replace") {
    return json({ ok: false, code: "invalid", error: "action tidak dikenal." }, 400);
  }

  const serviceClient = createClient(supabaseUrl, serviceRoleKey);

  const markFailed = async (code: string, httpStatus = 400) => {
    // R103b-fix2: jejak kegagalan di log fungsi (kode akhir + copyId;
    // detail Binance sudah dicatat di BinanceClient.signed).
    console.error("send-order failed copy=" + copyId + " code=" + code);
    await serviceClient.from("copies").update({
      order_status: "failed",
      order_error: code,
      synced_at: new Date().toISOString(),
    }).eq("id", copyId);
    return json({ ok: false, code }, httpStatus);
  };

  // (1) Salinan ada + milik follower.
  const { data: copy, error: copyError } = await serviceClient
    .from("copies").select("*").eq("id", copyId).maybeSingle();
  if (copyError || !copy) {
    return json({ ok: false, code: "notfound", error: "Salinan tidak ditemukan." }, 404);
  }
  const c = copy as unknown as CopyRow;
  if (c.follower_id !== user.id) {
    return json({ ok: false, code: "forbidden", error: "Bukan salinan Anda." }, 403);
  }

  // (2) Sinyal.
  const { data: signal, error: sigError } = await serviceClient
    .from("signals").select("*").eq("id", c.signal_id).maybeSingle();
  if (sigError || !signal) {
    return json({ ok: false, code: "notfound", error: "Sinyal tidak ditemukan." }, 404);
  }
  const s = signal as unknown as SignalRow;

  // (3) Jalur cancel: batalkan order di Binance lalu hapus baris.
  // Q9.1: salinan AKTIF tidak boleh dibatalkan.
  if (action === "cancel") {
    if (s.status === "AKTIF") {
      return json({ ok: false, code: "signal_active", error: "Sinyal sudah aktif; tutup posisi di Binance." }, 400);
    }
    if (!c.binance_order_id) {
      await serviceClient.from("copies").delete().eq("id", copyId);
      return json({ ok: true, cancelled: true, manual: true });
    }
    const { data: keyRows, error: keyError } = await serviceClient
      .rpc("read_binance_key", { p_follower_id: user.id });
    if (keyError || !keyRows || (keyRows as unknown[]).length === 0) {
      return json({ ok: false, code: "not_connected", error: "Akun Binance belum terhubung; batalkan order di Binance." }, 400);
    }
    const keyRow = (keyRows as { api_key: string; api_secret: string }[])[0];
    const bclient = new BinanceClient({ apiKey: keyRow.api_key, apiSecret: keyRow.api_secret });
    // R103b-fix3: SL/TP selalu order algo; entry ikut entry_type.
    const cancelOne = async (orderId: string | null) => {
      if (!orderId) return;
      try {
        await bclient.cancelAlgoOrder(Number(orderId));
      } catch (e) {
        if ((e as BinanceError).code !== -2011) throw e;
      }
    };
    try {
      await cancelOne(c.binance_sl_order_id);
      await cancelOne(c.binance_tp_order_id);
      await cancelEntryOrder(bclient, s.pair, Number(c.binance_order_id), s.entry_type);
    } catch (e) {
      const code = (e as BinanceError).code !== undefined
        ? mapBinanceCode((e as BinanceError).code as number)
        : "network";
      return json({ ok: false, code, error: "Gagal membatalkan order di Binance." }, code === "network" ? 502 : 400);
    }
    await serviceClient.from("copies").delete().eq("id", copyId);
    return json({ ok: true, cancelled: true });
  }

  // (4) Send/replace: sinyal harus PENDING.
  if (s.status !== "PENDING") {
    return json({ ok: false, code: "signal_not_pending", error: "Sinyal sudah tidak PENDING." }, 400);
  }
  // (5) Tidak terkunci (paywall L5): mirror signal_locked_for.
  const { data: locked, error: lockError } = await userClient
    .rpc("signal_locked_for", { p_trader_id: s.trader_id, p_status: s.status });
  if (lockError || locked === true) {
    return json({ ok: false, code: "locked", error: "Sinyal terkunci (langganan)." }, 403);
  }
  // (6) Tidak duplicate_flagged.
  if (s.duplicate_flagged) {
    return json({ ok: false, code: "duplicate_flagged", error: "Sinyal ditandai duplikat." }, 400);
  }

  // (7) Klaim idempotensi: rebut order_status -> 'sending'.
  const claimable = action === "replace" ? ["replacing"] : [null, "failed", "rejected"];
  let claimed: CopyRow | null = null;
  {
    let q = serviceClient.from("copies").update({
      order_status: "sending",
      synced_at: new Date().toISOString(),
    }).eq("id", copyId);
    if (claimable.includes(null)) {
      q = q.or("order_status.is.null,order_status.in.(failed,rejected)");
    } else {
      q = q.eq("order_status", "replacing");
    }
    const { data, error } = await q.select("*").maybeSingle();
    if (!error && data) claimed = data as unknown as CopyRow;
  }
  if (!claimed) {
    const { data: cur } = await serviceClient.from("copies")
      .select("binance_order_id,order_status").eq("id", copyId).maybeSingle();
    const curRow = cur as { binance_order_id: string | null; order_status: string | null } | null;
    if (curRow && curRow.binance_order_id && curRow.order_status === "sent") {
      return json({ ok: true, order_id: curRow.binance_order_id, status: "NEW", already_sent: true });
    }
    if (curRow && curRow.order_status === "sending") {
      return json({ ok: false, code: "sending", error: "Order sedang dikirim." }, 409);
    }
    if (action === "replace") {
      return json({ ok: false, code: "not_replacing", error: "Salinan tidak dalam status penggantian." }, 400);
    }
    return json({ ok: false, code: "invalid_state", error: "Status salinan tidak bisa dikirim." }, 400);
  }

  // (8) Baca key (service_role saja, lewat RPC).
  const { data: keyRows, error: keyError } = await serviceClient
    .rpc("read_binance_key", { p_follower_id: user.id });
  if (keyError || !keyRows || (keyRows as unknown[]).length === 0) {
    return await markFailed("not_connected", 400);
  }
  const keyRow = (keyRows as { api_key: string; api_secret: string }[])[0];
  const bclient = new BinanceClient({ apiKey: keyRow.api_key, apiSecret: keyRow.api_secret });

  // (9) Pre-flight: canTrade + saldo tersedia >= margin (R-9).
  let account: { canTrade?: boolean; availableBalance?: number };
  try {
    account = await bclient.getAccount() as typeof account;
  } catch (e) {
    const err = e as BinanceError;
    const code = err.code !== undefined ? mapBinanceCode(err.code) : "network";
    return await markFailed(code, code === "network" ? 502 : 400);
  }
  if (account.canTrade !== true) {
    return await markFailed("no_trade", 400);
  }
  const refBalance = c.ref_balance_usd ?? 10000;
  const margin = c.notional_usdt / c.leverage;
  const availableBalance = Number(account.availableBalance ?? 0);
  const refExceedsBalance = refBalance > availableBalance;
  if (availableBalance < margin) {
    return await markFailed("insufficient_balance", 400);
  }

  // (10) Validasi ulang dari nilai tersimpan + registry.
  const { data: registry } = await serviceClient
    .from("crypto_pairs").select("tick_size,step_size,min_notional,max_leverage")
    .eq("symbol", s.pair).maybeSingle();
  const reg = registry as { tick_size: number; step_size: number; min_notional: number; max_leverage: number | null } | null;
  const tickSize = reg?.tick_size ?? 0.01;
  const stepSize = reg?.step_size ?? 0.001;
  const minNotional = reg?.min_notional ?? 5;
  if (!Number.isInteger(c.leverage) || c.leverage < 1) {
    return await markFailed("invalid", 400);
  }
  const slFrac = Math.abs(s.entry - s.stop_loss) / s.entry;
  const risk = c.notional_usdt * slFrac;
  if (risk > 0.01 * refBalance) {
    return await markFailed("risk", 400);
  }
  if (!(c.leverage < 1 / (slFrac + 0.004))) {
    return await markFailed("leverage", 400);
  }
  if (reg?.max_leverage != null && c.leverage > reg.max_leverage) {
    return await markFailed("maxleverage", 400);
  }
  const qty = calcQty(c.notional_usdt, s.entry, stepSize);
  const effNotional = qty * s.entry;
  if (qty <= 0 || effNotional < minNotional) {
    return await markFailed("minnotional", 400);
  }
  if (effNotional * slFrac > 0.01 * refBalance) {
    return await markFailed("risk", 400);
  }

  // (11) Replace: batalkan paket lama dulu (abaikan -2011 = sudah tiada).
  if (action === "replace") {
    // R103b-fix3: SL/TP selalu order algo; entry ikut entry_type.
    const cancelOne = async (orderId: string | null) => {
      if (!orderId) return;
      try {
        await bclient.cancelAlgoOrder(Number(orderId));
      } catch (e) {
        if ((e as BinanceError).code !== -2011) throw e;
      }
    };
    try {
      await cancelOne(c.binance_sl_order_id);
      await cancelOne(c.binance_tp_order_id);
      await cancelEntryOrder(bclient, s.pair, Number(c.binance_order_id), s.entry_type);
    } catch (e) {
      const err = e as BinanceError;
      const code = err.code !== undefined ? mapBinanceCode(err.code) : "network";
      return await markFailed(code, code === "network" ? 502 : 400);
    }
  }

  // (12) Kirim paket: entry dulu, SL/TP sesudah entry NEW.
  // R103b-fix3: entry Stop + SL + TP lewat Algo Order API (baca
  // algoId); entry Limit lewat /fapi/v1/order (baca orderId).
  const ids = clientOrderIds(copyId, action === "replace" ? randomSuffix() : undefined);
  const params = buildOrderParams({
    symbol: s.pair,
    side: s.direction,
    entry: s.entry,
    stopLoss: s.stop_loss,
    takeProfit: s.take_profit,
    qty,
    entryType: s.entry_type,
    tickSize,
  }, ids);

  let entryOrderId: number;
  try {
    if (s.entry_type === "stop") {
      const placed = await bclient.placeAlgoOrder(params.entry);
      entryOrderId = Number(placed.algoId);
    } else {
      const placed = await bclient.placeOrder(params.entry);
      entryOrderId = Number((placed as Record<string, unknown>).orderId);
    }
  } catch (e) {
    const err = e as BinanceError;
    const code = err.code !== undefined ? mapBinanceCode(err.code) : "network";
    return await markFailed(code, code === "network" ? 502 : 400);
  }

  const cancelEntryAndSl = async (slOrderId: number | null) => {
    try {
      if (slOrderId) await bclient.cancelAlgoOrder(slOrderId);
    } catch { /* abaikan: yang penting entry dibatalkan */ }
    try {
      await cancelEntryOrder(bclient, s.pair, entryOrderId, s.entry_type);
    } catch { /* entry mungkin sudah terisi sebagian; sync yang urus */ }
  };

  let slOrderId: number;
  try {
    const placed = await bclient.placeAlgoOrder(params.sl);
    slOrderId = Number(placed.algoId);
  } catch (e) {
    const err = e as BinanceError;
    const code = err.code !== undefined ? mapBinanceCode(err.code) : "network";
    await cancelEntryAndSl(null);
    return await markFailed(code, code === "network" ? 502 : 400);
  }

  let tpOrderId: number;
  try {
    const placed = await bclient.placeAlgoOrder(params.tp);
    tpOrderId = Number(placed.algoId);
  } catch (e) {
    const err = e as BinanceError;
    const code = err.code !== undefined ? mapBinanceCode(err.code) : "network";
    await cancelEntryAndSl(slOrderId);
    return await markFailed(code, code === "network" ? 502 : 400);
  }

  // (13) Simpan id order + status.
  await serviceClient.from("copies").update({
    binance_order_id: String(entryOrderId),
    binance_sl_order_id: String(slOrderId),
    binance_tp_order_id: String(tpOrderId),
    order_status: "sent",
    synced_at: new Date().toISOString(),
    order_error: null,
  }).eq("id", copyId);

  return json({
    ok: true,
    order_id: String(entryOrderId),
    status: "NEW",
    refExceedsBalance,
    availableBalance,
  });
});

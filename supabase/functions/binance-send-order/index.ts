// OLE Signals - Edge Function binance-send-order (Ronde 103b).
// Mengirim order salinan ke Binance Futures TESTNET: entry (LIMIT GTC
// untuk sinyal Limit, STOP_MARKET untuk sinyal Stop, keputusan Q5).
// R103b-fix3: order kondisional (entry Stop) lewat Algo Order API
// (POST /fapi/v1/algoOrder, ID yang disimpan = algoId); entry LIMIT
// tetap /fapi/v1/order (ID = orderId). Endpoint reguler menolak
// tipe kondisional dengan -4120 sejak migrasi Binance 2025-12-09.
// R103b-fix5 (Q2-A lengkap): jalur action replace memakai helper
// bersama performReplaceCopyOrders (satu implementasi dengan
// binance-sync-orders). Kegagalan SEBELUM paket lama dibatalkan
// (pre_cancel) TIDAK menulis 'failed' (paket lama masih live);
// kegagalan sesudah batal (post_cancel) markFailed seperti biasa.
// R103b-fix4 (opsi B, Q1 diputuskan user 2026-12-03): SL/TP
// reduceOnly workingType MARK_PRICE (Q7) dipasang BEST EFFORT:
// kaki yang ditolak -2021 (trigger sudah terlewat pasar) DITUNDA,
// ID-nya tetap NULL, dan binance-sync-orders menempatkannya saat
// entry terisi. Kaki yang ditolak kode lain (termasuk -2022)
// menggagalkan kirim seperti biasa. Harga/kuantitas diformat ke
// desimal tick/step persis (roundToTick/calcQty) supaya tidak ada
// ekor float (-1111).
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
//   -> (11) R103b-fix9: marginType CROSSED (fix11 membalikkan Q2),
//   lalu leverage dari copies (keduanya fail-closed: ditolak ->
//   markFailed) -> kirim entry; SL/TP best effort sesudah entry NEW.
//
// Q1 (opsi B): kaki SL/TP yang -2021 DITUNDA (NULL), bukan gagal.
// -2022 tetap kegagalan 'reduce_only_rejected'.
// Error Binance terakhir disimpan di copies.order_error.
// Key/secret TIDAK PERNAH ditulis ke log / dikembalikan ke klien.
import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import {
  BinanceClient,
  buildEntryParams,
  calcQty,
  cancelEntryOrder,
  cancelEntryOrderVerified,
  clientOrderIds,
  ensureCrossedMargin,
  ensureLeverage,
  fetchEntryState,
  findExistingEntry,
  mapBinanceCode,
  notifyOrderEvent,
  performReplaceCopyOrders,
  placeCloseLegsBestEffort,
  type BinanceError,
} from "../_shared/binance-orders.ts";
import { ALLOWED_ORIGIN, foreignOriginResponse, supabaseFetch } from "../_shared/http.ts";
import { consumeRate } from "../_shared/rate-limit.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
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
  binance_filled_qty: number | null;
  filled_at: string | null;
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

  const authHeader = req.headers.get("Authorization") ?? "";
  const userClient = createClient(supabaseUrl, anonKey, {
    global: { fetch: supabaseFetch, headers: { Authorization: authHeader } },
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

  const serviceClient = createClient<any>(supabaseUrl, serviceRoleKey, { global: { fetch: supabaseFetch } });

  // R181: maks 60 panggilan per menit per akun (send/cancel/
  // replace), dihitung sesudah bentuk body sah dan sebelum
  // salinan dibaca atau Binance dipanggil. Ditolak di sini
  // tidak menyentuh status salinan. Gagal hitung = gagal tertutup.
  const rate = await consumeRate(serviceClient, user.id, "binance_send_order");
  if (!rate.ok) {
    return json({ ok: false,
      code: rate.status === 429 ? "rate_limited" : "network",
      error: rate.status === 429
        ? "Terlalu banyak percobaan. Coba lagi nanti."
        : "Server tidak bisa memproses. Coba lagi nanti.",
      retry_after: rate.retryAfter }, rate.status);
  }

  const markFailed = async (code: string, httpStatus = 400) => {
    // R103b-fix2: jejak kegagalan di log fungsi (kode akhir + copyId;
    // detail Binance sudah dicatat di BinanceClient.signed).
    console.error("send-order failed copy=" + copyId + " code=" + code);
    await serviceClient.from("copies").update({
      order_status: "failed",
      order_error: code,
      synced_at: new Date().toISOString(),
    }).eq("id", copyId);
    // R103c (Q17): beri tahu follower pemilik salinan bahwa order
    // gagal terkirim. Best-effort: kegagalan notifikasi tidak boleh
    // mengubah hasil markFailed (status salinan tetap 'failed').
    await notifyOrderEvent(serviceClient, copyId, "failed", code);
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
      // R104f: cek hasil delete, gagal hapus jangan dilaporkan sukses.
      const { error: delError } = await serviceClient.from("copies").delete().eq("id", copyId);
      if (delError) {
        return json({ ok: false, code: "cancel_failed", error: "Gagal menghapus salinan." }, 400);
      }
      return json({ ok: true, cancelled: true, manual: true });
    }
    const { data: keyRows, error: keyError } = await serviceClient
      .rpc("read_binance_key", { p_follower_id: user.id });
    if (keyError || !keyRows || (keyRows as unknown[]).length === 0) {
      return json({ ok: false, code: "not_connected", error: "Akun Binance belum terhubung; batalkan order di Binance." }, 400);
    }
    const keyRow = (keyRows as { api_key: string; api_secret: string }[])[0];
    const bclient = new BinanceClient({ apiKey: keyRow.api_key, apiSecret: keyRow.api_secret });
    // R103b-fix17 (lubang batal PENDING): entry yang sudah terisi
    // TIDAK BOLEH dihapus barisnya, posisinya akan yatim tanpa
    // SL/TP dan tanpa yang mengelola. Cek status entry LIVE dulu:
    // DB bisa tertinggal sampai 1 menit dari fill di Binance.
    let entryStatus: string;
    try {
      entryStatus = (await fetchEntryState(bclient, s.pair, Number(c.binance_order_id), s.entry_type)).status;
    } catch (e) {
      if ((e as BinanceError).code === -2011) {
        entryStatus = "CANCELED";
      } else {
        const code = (e as BinanceError).code !== undefined
          ? mapBinanceCode((e as BinanceError).code as number)
          : "network";
        return json({ ok: false, code, error: "Tidak bisa memeriksa status entry di Binance." }, code === "network" ? 502 : 400);
      }
    }
    if (entryStatus === "FILLED" || entryStatus === "PARTIALLY_FILLED") {
      return json({ ok: false, code: "entry_filled", error: "Entry sudah terisi; tutup posisi di Binance." }, 400);
    }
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
      // R103b-fix17: entry dibatalkan DULU dan terverifikasi hilang
      // SEBELUM kaki disentuh. Bila entry terisi di tengah jalan,
      // kaki tetap live melindungi posisi dan baris dipertahankan.
      const verified = await cancelEntryOrderVerified(bclient, s.pair, Number(c.binance_order_id), s.entry_type);
      if (verified.outcome === "open") {
        let postStatus: string | null = null;
        try {
          postStatus = (await fetchEntryState(bclient, s.pair, Number(c.binance_order_id), s.entry_type)).status;
        } catch {
          postStatus = null;
        }
        if (postStatus === "FILLED" || postStatus === "PARTIALLY_FILLED" || verified.detail === "entry filled during cancel") {
          return json({ ok: false, code: "entry_filled", error: "Entry sudah terisi; tutup posisi di Binance." }, 400);
        }
        return json({ ok: false, code: "cancel_failed", error: "Entry belum batal di Binance, coba lagi." }, 400);
      }
      if (verified.outcome === "unknown") {
        return json({ ok: false, code: "network", error: "Tidak bisa memastikan entry sudah batal di Binance." }, 502);
      }
      await cancelOne(c.binance_sl_order_id);
      await cancelOne(c.binance_tp_order_id);
    } catch (e) {
      const code = (e as BinanceError).code !== undefined
        ? mapBinanceCode((e as BinanceError).code as number)
        : "network";
      return json({ ok: false, code, error: "Gagal membatalkan order di Binance." }, code === "network" ? 502 : 400);
    }
    // R104f: cek hasil delete, gagal hapus jangan dilaporkan sukses.
    const { error: delError } = await serviceClient.from("copies").delete().eq("id", copyId);
    if (delError) {
      return json({ ok: false, code: "cancel_failed", error: "Gagal menghapus salinan." }, 400);
    }
    return json({ ok: true, cancelled: true });
  }

  // (4) Send/replace: sinyal harus PENDING.
  if (s.status !== "PENDING") {
    return json({ ok: false, code: "signal_not_pending", error: "Sinyal sudah tidak PENDING." }, 400);
  }
  // (5) Tidak terkunci (paywall L5): mirror signal_locked_for.
  // R104f: kirim p_reader_id eksplisit (3 argumen). sql/62 menambah
  // overload 3-arg di samping versi 2-arg sql/30; panggilan 2-arg
  // lewat PostgREST ambigu (300 PGRST203) dan mematikan SEMUA kirim
  // manual sejak R104d. p_reader_id = follower pemilik salinan
  // (cermin guard_copy_locked yang memakai new.follower_id).
  const { data: locked, error: lockError } = await userClient
    .rpc("signal_locked_for", { p_trader_id: s.trader_id, p_status: s.status, p_reader_id: c.follower_id });
  if (lockError) {
    // R104f: galat RPC BUKAN terkunci, jangan samarkan sebagai
    // paywall (itulah yang menyembunyikan PGRST203). Fail-closed
    // dengan kode network supaya klien ber-toast jaringan.
    return json({ ok: false, code: "network", error: "Tidak bisa memeriksa status langganan." }, 502);
  }
  if (locked === true) {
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
    // R103b-fix5: di jalur replace paket lama masih live, jadi
    // JANGAN markFailed ('failed' mengorphankannya, lihat §1.4
    // plan fix5); kembalikan ke 'replacing' + order_error.
    if (action === "replace") {
      await serviceClient.from("copies").update({
        order_status: "replacing",
        order_error: "not_connected",
        synced_at: new Date().toISOString(),
      }).eq("id", copyId);
      return json({ ok: false, code: "not_connected" }, 400);
    }
    return await markFailed("not_connected", 400);
  }
  const keyRow = (keyRows as { api_key: string; api_secret: string }[])[0];
  const bclient = new BinanceClient({ apiKey: keyRow.api_key, apiSecret: keyRow.api_secret });

  // (8b) Jalur replace (R103b-fix5): satu implementasi bersama sync
  // (performReplaceCopyOrders). Pre-flight, validasi, cek entry,
  // batal paket lama, dan penempatan paket baru semuanya di helper;
  // di sini hanya tulis hasil sesuai kontrak: pre_cancel -> tetap
  // 'replacing' (paket lama masih live), post_cancel -> markFailed,
  // ok -> patch sesuai outcome ('sent' atau 'filled'/'partial').
  if (action === "replace") {
    const { data: registry } = await serviceClient
      .from("crypto_pairs").select("tick_size,step_size,min_notional,max_leverage")
      .eq("symbol", s.pair).maybeSingle();
    const reg = registry as { tick_size: number; step_size: number; min_notional: number; max_leverage: number | null } | null;
    const res = await performReplaceCopyOrders(bclient, {
      copy: {
        id: c.id,
        notional_usdt: c.notional_usdt,
        leverage: c.leverage,
        ref_balance_usd: c.ref_balance_usd,
        binance_order_id: c.binance_order_id,
        binance_sl_order_id: c.binance_sl_order_id,
        binance_tp_order_id: c.binance_tp_order_id,
        binance_filled_qty: c.binance_filled_qty,
        filled_at: c.filled_at,
      },
      signal: {
        pair: s.pair,
        direction: s.direction,
        entry: s.entry,
        stop_loss: s.stop_loss,
        take_profit: s.take_profit,
        entry_type: s.entry_type,
      },
      registry: {
        tickSize: reg?.tick_size ?? 0.01,
        stepSize: reg?.step_size ?? 0.001,
        minNotional: reg?.min_notional ?? 5,
        maxLeverage: reg?.max_leverage ?? null,
      },
      idSuffix: randomSuffix(),
      // R103b-fix34 (A1): tulis ID entry baru SEGERA sesudah place di
      // helper, sebelum kaki; best-effort di dalam helper.
      onEntryPlaced: async (orderId: string) => {
        await serviceClient.from("copies").update({ binance_order_id: orderId }).eq("id", copyId);
      },
    });
    if (!res.ok) {
      if (res.stage === "pre_cancel") {
        await serviceClient.from("copies").update({
          order_status: "replacing",
          order_error: res.code ?? "unknown",
          synced_at: new Date().toISOString(),
        }).eq("id", copyId);
        return json({ ok: false, code: res.code ?? "unknown" }, res.code === "network" ? 502 : 400);
      }
      return await markFailed(res.code ?? "unknown", res.code === "network" ? 502 : 400);
    }
    if (res.outcome === "sent") {
      await serviceClient.from("copies").update({
        binance_order_id: res.orderId,
        binance_sl_order_id: res.slOrderId == null ? null : String(res.slOrderId),
        binance_tp_order_id: res.tpOrderId == null ? null : String(res.tpOrderId),
        order_status: "sent",
        synced_at: new Date().toISOString(),
        order_error: res.orderError ?? null,
      }).eq("id", copyId);
      // R103c (Q17): replace berhasil, paket baru terkirim.
      // Idempotensi helper menekan 'sent' kedua (sudah ada dari
      // kirim pertama), jadi aman dipanggil ulang.
      await notifyOrderEvent(serviceClient, copyId, "sent");
      return json({
        ok: true,
        order_id: res.orderId,
        status: "NEW",
        refExceedsBalance: res.refExceedsBalance,
        availableBalance: res.availableBalance,
      });
    }
    if (res.outcome === "sl_hit" || res.outcome === "tp_hit") {
      // R103b-fix39 (N3, 5a): replace mendapati posisi sudah tertutup
      // lewat kaki lama. Hanya notifikasi penutup (R103c Q17), tanpa
      // 'filled'. Klien pada jalur retry hanya membaca r2.ok lalu
      // memuat ulang salinan, jadi nilai status ini tidak dikonsumsi.
      await serviceClient.from("copies").update({
        binance_sl_order_id: null,
        binance_tp_order_id: null,
        order_status: res.outcome,
        binance_filled_qty: res.filledQty,
        filled_at: res.filledAt,
        synced_at: new Date().toISOString(),
        order_error: null,
      }).eq("id", copyId);
      await notifyOrderEvent(serviceClient, copyId, res.outcome === "sl_hit" ? "sl" : "tp");
      return json({
        ok: true,
        order_id: res.orderId,
        status: res.outcome === "sl_hit" ? "SL_HIT" : "TP_HIT",
        refExceedsBalance: res.refExceedsBalance,
        availableBalance: res.availableBalance,
      });
    }
    await serviceClient.from("copies").update({
      binance_sl_order_id: res.slOrderId == null ? null : String(res.slOrderId),
      binance_tp_order_id: res.tpOrderId == null ? null : String(res.tpOrderId),
      order_status: res.outcome,
      binance_filled_qty: res.filledQty,
      filled_at: res.filledAt,
      synced_at: new Date().toISOString(),
      order_error: res.orderError ?? null,
    }).eq("id", copyId);
    // R103c (Q17): replace berhasil dan entry langsung terisi
    // (penuh atau sebagian).
    await notifyOrderEvent(serviceClient, copyId, "filled");
    return json({
      ok: true,
      order_id: res.orderId,
      status: res.outcome === "filled" ? "FILLED" : "PARTIALLY_FILLED",
      refExceedsBalance: res.refExceedsBalance,
      availableBalance: res.availableBalance,
    });
  }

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

  // (11) R103b-fix9: terapkan pengaturan akun SEBELUM entry, urutan:
  // marginType dulu (CROSSED, fix11 membalikkan Q2), lalu leverage
  // dari copies. Keduanya fail-closed: gagal -> markFailed, TIDAK
  // PERNAH lanjut dengan pengaturan yang salah. Baris sudah diklaim
  // 'sending' dan belum ada paket live, jadi markFailed benar di sini.
  // Bila (11a) sukses lalu (11b) gagal, margin type TETAP CROSSED
  // (persisten, sesuai aturan baru; tidak ada rollback).
  const mt = await ensureCrossedMargin(bclient, s.pair);
  if (!mt.ok) return await markFailed(mt.code, mt.code === "network" ? 502 : 400);
  const lv = await ensureLeverage(bclient, s.pair, c.leverage);
  if (!lv.ok) return await markFailed(lv.code, lv.code === "network" ? 502 : 400);

  // (12) Kirim entry; SL/TP best effort (opsi B).
  // R103b-fix4: entry Stop lewat Algo Order API (baca algoId);
  // entry Limit lewat /fapi/v1/order (baca orderId). Kaki yang
  // -2021 ditunda (NULL); kaki yang gagal kode lain membatalkan
  // kirim. Jalur replace (R103b-fix5) tidak lewat sini lagi:
  // ia memakai performReplaceCopyOrders di langkah (8b).
  const ids = clientOrderIds(copyId);
  const closeSide = s.direction === "BUY" ? "SELL" : "BUY";

  // R103b-fix45: entry Hedge membawa positionSide arah posisi
  // (BUY -> LONG, SELL -> SHORT); One-way / baca gagal -> dihilangkan.
  // Kaki di bawah resolve sendiri lewat placeCloseLegsBestEffort
  // (client yang sama, mode ter-memoize).
  const entryPositionSide = await bclient.positionSideFor(s.direction);
  const entryParams = buildEntryParams({
    symbol: s.pair,
    side: s.direction,
    entry: s.entry,
    stopLoss: s.stop_loss,
    takeProfit: s.take_profit,
    qty,
    entryType: s.entry_type,
    tickSize,
  }, ids.entry, entryPositionSide);

  // R103b-fix34 (A2): adopsi entry run sebelumnya yang ID-nya tidak
  // sempat tercatat (crash antara place dan tulis (13)) sebelum
  // menempatkan yang baru; tanpa ini kirim ulang menempatkan entry
  // kedua. Daftar gagal dibaca -> null -> tempatkan baru.
  let entryOrderId: number;
  const adoptedEntry = await findExistingEntry(bclient, {
    symbol: s.pair,
    copyId,
    side: s.direction,
    entry: s.entry,
    qty,
    tickSize,
    stepSize,
    entryType: s.entry_type,
  });
  if (adoptedEntry != null) {
    entryOrderId = adoptedEntry;
  } else {
    try {
      if (s.entry_type === "stop") {
        const placed = await bclient.placeAlgoOrder(entryParams);
        entryOrderId = Number(placed.algoId);
      } else {
        const placed = await bclient.placeOrder(entryParams);
        entryOrderId = Number((placed as Record<string, unknown>).orderId);
      }
    } catch (e) {
      const err = e as BinanceError;
      const code = err.code !== undefined ? mapBinanceCode(err.code) : "network";
      return await markFailed(code, code === "network" ? 502 : 400);
    }
  }

  // R103b-fix34 (A1): tulis ID entry SEGERA sesudah place/adopsi,
  // sebelum kaki. Best-effort: gagal tulis tidak menghentikan kirim
  // (tulis (13) di bawah tetap mencoba; sync cabang (2) mempromosikan
  // 'sending' + id menjadi 'sent').
  try {
    await serviceClient.from("copies").update({ binance_order_id: String(entryOrderId) }).eq("id", copyId);
  } catch { /* abaikan */ }

  const legs = await placeCloseLegsBestEffort(bclient, {
    symbol: s.pair,
    copyId,
    closeSide,
    qty,
    stopLoss: s.stop_loss,
    takeProfit: s.take_profit,
    tickSize,
    stepSize,
    ids,
  });
  if (legs.failedLeg) {
    // Batalkan entry + kaki yang sempat terpasang, lalu gagal.
    try {
      if (legs.slOrderId) await bclient.cancelAlgoOrder(legs.slOrderId);
    } catch { /* abaikan: yang penting entry dibatalkan */ }
    try {
      await cancelEntryOrder(bclient, s.pair, entryOrderId, s.entry_type);
    } catch { /* entry mungkin sudah terisi sebagian; sync yang urus */ }
    const err = legs.failedErr as BinanceError;
    const code = err.code !== undefined ? mapBinanceCode(err.code, err.message) : "network";
    return await markFailed(code, code === "network" ? 502 : 400);
  }

  // (13) Simpan id order + status. Kaki yang tertunda (-2021)
  // disimpan NULL supaya sync menempatkannya saat entry terisi.
  // R103b-fix13 (F-06): kaki yang terverifikasi ditolak mesin juga
  // NULL; catat 'leg_rejected' supaya terlihat di baris + sync tahu.
  await serviceClient.from("copies").update({
    binance_order_id: String(entryOrderId),
    binance_sl_order_id: legs.slOrderId == null ? null : String(legs.slOrderId),
    binance_tp_order_id: legs.tpOrderId == null ? null : String(legs.tpOrderId),
    order_status: "sent",
    synced_at: new Date().toISOString(),
    order_error: legs.verifiedRejected.length > 0 ? "leg_rejected" : null,
  }).eq("id", copyId);
  // R103c (Q17): entry berhasil dikirim ke Binance. Best-effort.
  await notifyOrderEvent(serviceClient, copyId, "sent");

  return json({
    ok: true,
    order_id: String(entryOrderId),
    status: "NEW",
    refExceedsBalance,
    availableBalance,
  });
});

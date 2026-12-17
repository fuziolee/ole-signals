// OLE Signals - Edge Function binance-sync-orders (Ronde 103b).
// Dipanggil pg_cron tiap 1 menit (job 'binance-sync-1min', sql/52).
// TIDAK ADA notifikasi di ronde ini (Q17 = R103c).
//
// Per putaran (maks 50 salinan, synced_at tertua dulu):
//   1. Klaim 'sending' basi (> 5 menit, tanpa id order) -> 'failed'
//      supaya retry bisa jalan.
//   2b. Replace paket (R103b-fix5, Q2-A lengkap): salinan yang
//      ditandai 'replacing' (update_signal saat trader mengedit
//      sinyal, update_copy saat follower mengedit risiko) diganti
//      lewat helper bersama performReplaceCopyOrders: batalkan
//      paket lama + tempatkan ulang di level baru. Gerbang umur
//      90 detik sejak penandaan (edit beruntun collapse jadi satu
//      replace). Sinyal yang sudah berakhir TIDAK diganti: paket
//      lamanya dipetakan ke cancel pass dari keadaan entry live.
//      Gagal sebelum batal -> tetap 'replacing' (paket lama masih
//      live); gagal sesudah batal -> 'failed' (tidak ada yang
//      live); blokir risiko ('risk') -> tetap 'replacing' dan
//      dihitung replace_blocked.
//      R103b-fix31 (varian A): gagal guard leverage dijepit otomatis
//      ke maks yang lolos (diam bila berhasil, tanpa notifikasi);
//      gagal deterministik lain -> fail-fast (paket lama dibatalkan
//      terverifikasi, salinan 'failed', notifikasi replace_stuck
//      kode final); transient tetap 'replacing'. Salinan gagal
//      dipulihkan otomatis cabang (2d) bila blocker hilang dan
//      sinyal masih PENDING.
//   2d. Pemulihan salinan gagal (R103b-fix31): seleksi D ('failed' +
//      kode deterministik + ID entry null) di-preflight ulang tiap
//      tick dengan setelan follower terbaru; lolos + sinyal PENDING
//      -> salin otomatis (jepit bila perlu). Bukan PENDING /
//      preflight gagal / sudah ada salinan hidup -> tetap 'failed'.
//      'partial' + kuantitas terisi + SL/TP disesuaikan ke kuantitas
//      terisi (Q7); FILLED -> 'filled' + filled_at + kuantitas terisi
//      + harga likuidasi dari positionRisk; CANCELED/EXPIRED + terisi
//      -> 'partial' (jalur PARTIALLY_FILLED, R103b-fix36);
//      CANCELED/EXPIRED qty 0 -> 'cancelled'; REJECTED -> 'rejected';
//      SL terisi -> 'sl_hit'; TP terisi -> 'tp_hit'.
//      R103b-fix4 (opsi B): kaki SL/TP yang ID-nya NULL (tertunda
//      karena -2021 saat kirim) DITEMPATKAN di sini saat entry
//      terisi/terisi sebagian, dari executedQty. Bila penempatan
//      gagal -2021 lagi (harga lewat trigger antara fill dan sync),
//      posisi DITUTUP DI MARKET (lihat placeMissingCloseLegs) dan
//      status jadi 'sl_hit'/'tp_hit'.
//   3. Cancel pass Q6 (backstop; yang utama langsung dari
//      settle-signals): salinan yang sinyalnya sudah berakhir dan
//      order entry masih NEW -> batalkan entry + SL + TP.
//   4. Salinan 'revoked' (Q3) dengan order NEW -> batalkan entry +
//      SL + TP, order_status 'cancelled'. Entry sudah FILLED ->
//      tempatkan dulu kaki yang tertunda (bila ada), posisi
//      dibiarkan jalan (order_status tetap 'filled').
//   5. Follower terputus (read_binance_key kosong) -> lewati putaran
//      ini, status dibiarkan (UI menampilkan "Koneksi terputus").
//
// Key/secret TIDAK PERNAH ditulis ke log / dikembalikan.
import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import { cronSecretOk } from "../_shared/cron-auth.ts";
import {
  BinanceClient,
  attemptReplaceRecovery,
  cancelCloseLeg,
  cancelEntryOrderVerified,
  cancelOrdersForEndedSignals,
  DETERMINISTIC_REPLACE_CODES,
  fetchAlgoFill,
  fetchEntryState,
  formatSyncSummary,
  handleReplaceAttempt,
  isDeterministicReplaceCode,
  mapBinanceCode,
  maybeGapClosePosition,
  notifyOrderEvent,
  placeMissingCloseLegs,
  roundToStep,
  scanCopyLegs,
  verifyAlgoOrderStatus,
  type BinanceError,
  type EndedCopyRow,
  type EntryState,
  type ReplaceAttemptResult,
  type ReplaceCopyInput,
} from "../_shared/binance-orders.ts";
import { ALLOWED_ORIGIN, foreignOriginResponse, supabaseFetch } from "../_shared/http.ts";

const BATCH_LIMIT = 50;
const STALE_SENDING_MINUTES = 5;
const STALE_REPLACING_SECONDS = 90;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface CopyRow {
  id: string;
  signal_id: string;
  follower_id: string;
  status: string;
  notional_usdt: number;
  leverage: number;
  ref_balance_usd: number | null;
  binance_order_id: string | null;
  binance_sl_order_id: string | null;
  binance_tp_order_id: string | null;
  order_status: string | null;
  order_error: string | null;
  binance_filled_qty: number | null;
  filled_at: string | null;
  synced_at: string | null;
}

interface SignalRow {
  id: string;
  pair: string;
  direction: "BUY" | "SELL";
  entry: number;
  stop_loss: number;
  take_profit: number;
  status: string;
  entry_type: "stop" | "limit";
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
  const serviceClient = createClient<any>(supabaseUrl, serviceRoleKey, { global: { fetch: supabaseFetch } });

  const result = {
    ok: true,
    processed: 0,
    updated: 0,
    cancelled: 0,
    closed: 0,
    legs_cleaned: 0,
    gap_closed: 0,
    phantom_closed: 0,
    notified: 0,
    cancel_attempts: [] as Array<{ copy: string; leg: "sl" | "tp"; algoId: number; result: string }>,
    revoked_cancelled: 0,
    replaced: 0,
    replace_blocked: 0,
    stale_reset: 0,
    skipped_disconnected: 0,
    errors: [] as string[],
  };

  const updateCopy = async (id: string, patch: Record<string, unknown>) => {
    const { error } = await serviceClient.from("copies").update({
      ...patch,
      synced_at: new Date().toISOString(),
    }).eq("id", id);
    if (!error) result.updated++;
    else result.errors.push(id + ": " + error.message);
  };

  // (0) Muat batch: salinan dengan order yang perlu disinkronkan.
  // R103b-fix13 (fix8-A2): tp_hit/sl_hit ikut masuk batch supaya kaki
  // lawan yang ID-nya masih ada bisa di-retry batalkannya di cabang
  // (2c); cabang (2)/(2b) tidak menyentuh baris itu.
  // R103b-fix14 (D1): batch TIGA SELEKSI. Dulu satu query limit 50
  // order synced_at ASC: baris tp_hit/sl_hit yang ID kaki lawannya
  // sudah null tidak melakukan apa pun di cabang (2c) dan synced_at-nya
  // beku, sehingga jongkok di depan batch selamanya dan baris segar
  // (synced_at = now) tidak pernah masuk. Kini seleksi A mengambil
  // kerja live, B1/B2 hanya baris tertutup yang kaki lawannya MASIH
  // ADA (satu-satunya yang cabang (2c) kerjakan).
  const { data: selA, error: errA } = await serviceClient
    .from("copies")
    .select("*")
    .in("order_status", ["sending", "sent", "partial", "filled", "replacing"])
    .order("synced_at", { ascending: true, nullsFirst: true })
    .limit(BATCH_LIMIT);
  const { data: selB1, error: errB1 } = await serviceClient
    .from("copies")
    .select("*")
    .eq("order_status", "tp_hit")
    .not("binance_sl_order_id", "is", null)
    .order("synced_at", { ascending: true, nullsFirst: true })
    .limit(BATCH_LIMIT);
  const { data: selB2, error: errB2 } = await serviceClient
    .from("copies")
    .select("*")
    .eq("order_status", "sl_hit")
    .not("binance_tp_order_id", "is", null)
    .order("synced_at", { ascending: true, nullsFirst: true })
    .limit(BATCH_LIMIT);
  // R103b-fix31 (seleksi D): salinan gagal replace yang bisa
  // dipulihkan (cabang (2d)). Filter ganda: kode deterministik +
  // ID entry NULL. Salinan gagal-fix31 di-null-kan ID-nya saat
  // ditandai gagal; salinan 'failed' DENGAN ID order tidak dipilih
  // supaya paket yang mungkin masih hidup tidak disentuh.
  const { data: selD, error: errD } = await serviceClient
    .from("copies")
    .select("*")
    .eq("order_status", "failed")
    .in("order_error", [...DETERMINISTIC_REPLACE_CODES])
    .is("binance_order_id", null)
    .order("synced_at", { ascending: true, nullsFirst: true })
    .limit(BATCH_LIMIT);
  if (errA || errB1 || errB2 || errD || !selA || !selB1 || !selB2 || !selD) {
    return json({ ok: false, code: "db", error: "Gagal membaca salinan." }, 500);
  }
  const rows = [...(selA as unknown as CopyRow[]), ...(selB1 as unknown as CopyRow[]), ...(selB2 as unknown as CopyRow[]), ...(selD as unknown as CopyRow[])];
  result.processed = rows.length;

  // Sinyal + registry untuk batch ini.
  const signalIds = [...new Set(rows.map((r) => r.signal_id))];
  const { data: signals } = await serviceClient
    .from("signals").select("id,pair,direction,entry,stop_loss,take_profit,status,entry_type")
    .in("id", signalIds);
  const signalById = new Map<string, SignalRow>(
    ((signals ?? []) as unknown as SignalRow[]).map((s) => [s.id, s]),
  );
  const { data: pairs } = await serviceClient
    .from("crypto_pairs").select("symbol,tick_size,step_size,min_notional,max_leverage");
  const tickBySymbol = new Map<string, number>(
    ((pairs ?? []) as { symbol: string; tick_size: number }[]).map((p) => [p.symbol, p.tick_size]),
  );
  const stepBySymbol = new Map<string, number>(
    ((pairs ?? []) as { symbol: string; step_size: number }[]).map((p) => [p.symbol, p.step_size]),
  );
  const minNotionalBySymbol = new Map<string, number>(
    ((pairs ?? []) as { symbol: string; min_notional: number }[]).map((p) => [p.symbol, p.min_notional]),
  );
  const maxLeverageBySymbol = new Map<string, number | null>(
    ((pairs ?? []) as { symbol: string; max_leverage: number | null }[]).map((p) => [p.symbol, p.max_leverage]),
  );

  // R103b-fix13 (gap-close): mark tersimpan per pair untuk batch ini
  // (sumber yang sama dengan settle: binance_prices). Dibaca sekali;
  // gagal baca -> peta kosong -> gap-close dilewati (fail-safe).
  const batchPairs = [...new Set(rows.map((r) => signalById.get(r.signal_id)?.pair).filter((p): p is string => !!p))];
  let priceRows: { pair: string; mark_price: number; fetched_at: string }[] = [];
  if (batchPairs.length > 0) {
    const { data: pr } = await serviceClient
      .from("binance_prices").select("pair,mark_price,fetched_at").in("pair", batchPairs);
    priceRows = (pr ?? []) as typeof priceRows;
  }
  const markByPair = new Map<string, { mark: number; fetchedAt: number }>(
    priceRows.map((p) => [p.pair, { mark: Number(p.mark_price), fetchedAt: Date.parse(p.fetched_at) }]),
  );
  const freshMark = (pair: string): number | null => {
    const m = markByPair.get(pair);
    if (!m || !Number.isFinite(m.mark)) return null;
    if (Date.now() - m.fetchedAt > 120_000) return null;
    return m.mark;
  };

  // R103b-fix48: sapu kaki yatim tak tercatat di jalur sync
  // (cermin sapu langkah 4 fix43). Kaki dari tick sync sebelumnya
  // yang tulisnya gagal tidak tersimpan di DB; tick berikut tidak
  // mengadopsinya bila qty berubah (findExistingLeg menuntut
  // trigger DAN qty cocok). Pindai kaki live salinan ini,
  // batalkan TERVERIFIKASI semua yang bukan ID yang
  // dipertahankan; satu hasil bukan "gone" berarti gagal
  // (pemanggil abort + retry tick berikut, cermin fix32).
  // Daftar gagal dibaca menjadi [] (fail-safe, cermin fix43 P5).
  // Tidak menulis cancel_attempts per kaki (scan hanya
  // mengembalikan ID; label sl/tp butuh trigger) - legs_cleaned
  // yang menghitung sapuan.
  const sweepUnrecordedLegs = async (
    client: BinanceClient,
    row: CopyRow,
    sig: SignalRow,
    keepIds: Array<number | null>,
  ): Promise<boolean> => {
    const keep = new Set(keepIds.filter((x): x is number => x != null));
    const scanned = await scanCopyLegs(client, {
      symbol: sig.pair,
      copyId: row.id,
      closeSide: sig.direction === "BUY" ? "SELL" : "BUY",
    });
    let ok = true;
    for (const legId of scanned) {
      if (keep.has(legId)) continue;
      const res = await cancelCloseLeg(client, legId, sig.pair);
      if (res.outcome === "gone") {
        result.legs_cleaned++;
      } else {
        ok = false;
      }
    }
    return ok;
  };

  // R103b-fix4 (opsi B): tempatkan kaki SL/TP yang masih hilang untuk
  // posisi yang sudah terisi. Mengembalikan null bila tidak ada kaki
  // yang hilang. Dipakai cabang FILLED (utama + revoked).
  const placeLegsForFilled = async (
    client: BinanceClient,
    row: CopyRow,
    sig: SignalRow,
    entry: { executedQty: number },
  ) => {
    // R103b-fix47: kaki yang tercatat bisa mati sesudah dipasang
    // (mis. SL ditolak Binance saat trigger tersentuh sebelum
    // entry terisi) dan gerbang di bawah tidak pernah memeriksanya.
    // Verifikasi tiap ID tercatat lewat verifyAlgoOrderStatus
    // (satu sumber kebenaran "masih ada di Binance"); yang "gone"
    // dianggap null supaya placeMissingCloseLegs menggantinya;
    // yang live/finished/unknown dipertahankan (unknown = fail-safe,
    // jangan duplikasi kaki yang mungkin masih hidup).
    let slId = row.binance_sl_order_id ? Number(row.binance_sl_order_id) : null;
    let tpId = row.binance_tp_order_id ? Number(row.binance_tp_order_id) : null;
    if (slId != null) {
      const v = await verifyAlgoOrderStatus(client, slId, sig.pair);
      if (v.outcome === "gone") slId = null;
    }
    if (tpId != null) {
      const v = await verifyAlgoOrderStatus(client, tpId, sig.pair);
      if (v.outcome === "gone") tpId = null;
    }
    // R103b-fix48: sapu kaki yatim tak tercatat SEBELUM gerbang
    // di bawah. Gerbang (kedua ID hidup -> null) tidak pernah
    // menyapu: yatim dari tick partial yang tulisnya gagal +
    // fill melompat ke penuh akan lolos gerbang selamanya
    // sesudah kaki baru tercatat. Gagal sapu berarti tidak ada
    // penempatan tick ini (error cancel_unverified ditulis
    // pemanggil, retry tick berikut).
    if (!(await sweepUnrecordedLegs(client, row, sig, [slId, tpId]))) {
      return { slOrderId: slId, tpOrderId: tpId, closed: null, error: "cancel_unverified" };
    }
    // R103b-fix49: resize kaki yang kekecilan saat fill penuh.
    // Gerbang di bawah hanya memeriksa ID tercatat, bukan qty:
    // kaki 0,08 yang dipasang saat partial tetap 0,08 sesudah
    // posisi penuh 0,25 bila tidak di-resize di sini. Baca qty
    // kaki tercatat dari satu daftar open algo; yang qty-nya
    // (dibulatkan ke step) lebih kecil dari qty terisi dibatalkan
    // TERVERIFIKASI lalu dianggap null supaya
    // placeMissingCloseLegs memasang kaki baru untuk qty penuh.
    // Qty tak dikenal (daftar gagal dibaca, atau kaki tidak ada
    // di daftar) berarti pertahankan (fail-safe, perilaku lama).
    // Qty sama atau lebih besar tidak pernah di-resize turun.
    // Hanya kaki kekecilan yang dibatalkan; kaki yang qty-nya
    // sudah cukup dipertahankan ID-nya.
    if (slId != null || tpId != null) {
      const step = stepBySymbol.get(sig.pair) ?? 0.001;
      const wantQty = roundToStep(entry.executedQty, step);
      let qtyById = new Map<number, number>();
      try {
        const open = await client.listOpenAlgoOrders(sig.pair);
        for (const o of open) qtyById.set(o.algoId, o.quantity);
      } catch {
        qtyById = new Map();
      }
      let resizeOk = true;
      for (const [which, id] of [["sl", slId], ["tp", tpId]] as const) {
        if (id == null) continue;
        const legQty = qtyById.get(id);
        if (legQty == null) continue;
        if (roundToStep(legQty, step) >= wantQty) continue;
        const res = await cancelCloseLeg(client, id, sig.pair);
        result.cancel_attempts.push({ copy: row.id, leg: which, algoId: id, result: res.outcome });
        if (res.outcome === "gone") {
          if (which === "sl") slId = null; else tpId = null;
        } else {
          resizeOk = false;
        }
      }
      if (!resizeOk) {
        return { slOrderId: slId, tpOrderId: tpId, closed: null, error: "cancel_unverified" };
      }
    }
    if (slId != null && tpId != null) return null;
    return await placeMissingCloseLegs(client, {
      symbol: sig.pair,
      closeSide: sig.direction === "BUY" ? "SELL" : "BUY",
      filledQty: entry.executedQty,
      stopLoss: sig.stop_loss,
      takeProfit: sig.take_profit,
      tickSize: tickBySymbol.get(sig.pair) ?? 0.01,
      stepSize: stepBySymbol.get(sig.pair) ?? 0.001,
      slOrderId: slId,
      tpOrderId: tpId,
      copyId: row.id,
      idSuffix: "fil" + String(Date.now()).slice(-4),
    });
  };

  // Klien Binance per follower (cache; key dibaca lewat RPC).
  const clientByFollower = new Map<string, BinanceClient | null>();
  const getClient = async (followerId: string): Promise<BinanceClient | null> => {
    if (clientByFollower.has(followerId)) return clientByFollower.get(followerId) ?? null;
    const { data: keyRows, error } = await serviceClient
      .rpc("read_binance_key", { p_follower_id: followerId });
    if (error || !keyRows || (keyRows as unknown[]).length === 0) {
      clientByFollower.set(followerId, null);
      return null;
    }
    const keyRow = (keyRows as { api_key: string; api_secret: string }[])[0];
    const client = new BinanceClient({ apiKey: keyRow.api_key, apiSecret: keyRow.api_secret });
    clientByFollower.set(followerId, client);
    return client;
  };

  // R103b-fix31: saldo/kunci live per follower (cache per putaran).
  // Hanya dipakai pemulihan (cabang (2d)), paling banyak 1 getAccount
  // per follower per putaran, dan hanya bila ada kandidat pemulihan
  // berkode saldo/kunci. null yang di-cache = tidak tersedia tick ini.
  const balanceByFollower = new Map<string, { available: number; canTrade: boolean } | null>();
  const getBalanceForRecovery = async (followerId: string): Promise<{ available: number; canTrade: boolean } | null> => {
    if (balanceByFollower.has(followerId)) return balanceByFollower.get(followerId) ?? null;
    const client = await getClient(followerId);
    if (!client) {
      balanceByFollower.set(followerId, null);
      return null;
    }
    try {
      const account = await client.getAccount() as { canTrade?: boolean; availableBalance?: number };
      const v = { available: Number(account.availableBalance ?? 0), canTrade: account.canTrade === true };
      balanceByFollower.set(followerId, v);
      return v;
    } catch {
      balanceByFollower.set(followerId, null);
      return null;
    }
  };

  const endedRows: EndedCopyRow[] = [];
  const revokedEndedRows: EndedCopyRow[] = [];

  // R103b-fix31: bangun input helper replace dari baris + sinyal batch.
  // Dipakai cabang (2b) dan pemulihan (2d); leverage bisa ditimpa
  // (nilai jepit dari preflight pemulihan).
  const buildReplaceInput = (row: CopyRow, sig: SignalRow, idSuffix: string, leverage?: number): ReplaceCopyInput => ({
    copy: {
      id: row.id,
      notional_usdt: row.notional_usdt,
      leverage: leverage ?? row.leverage,
      ref_balance_usd: row.ref_balance_usd,
      binance_order_id: row.binance_order_id,
      binance_sl_order_id: row.binance_sl_order_id,
      binance_tp_order_id: row.binance_tp_order_id,
      binance_filled_qty: row.binance_filled_qty,
      filled_at: row.filled_at,
    },
    signal: {
      pair: sig.pair,
      direction: sig.direction,
      entry: sig.entry,
      stop_loss: sig.stop_loss,
      take_profit: sig.take_profit,
      entry_type: sig.entry_type,
    },
    registry: {
      tickSize: tickBySymbol.get(sig.pair) ?? 0.01,
      stepSize: stepBySymbol.get(sig.pair) ?? 0.001,
      minNotional: minNotionalBySymbol.get(sig.pair) ?? 5,
      maxLeverage: maxLeverageBySymbol.get(sig.pair) ?? null,
    },
    idSuffix,
    // R103b-fix34 (A1): tulis ID entry baru SEGERA sesudah place di
    // helper, sebelum kaki; best-effort di dalam helper.
    onEntryPlaced: async (orderId: string) => {
      await updateCopy(row.id, { binance_order_id: orderId });
    },
  });

  // R103b-fix31: hasil upaya replace -> counter ringkasan. Mempertahankan
  // semantik lama cabang (2b): 'risk' yang terblokir dihitung terpisah;
  // gagal pre_cancel non-'risk' yang masih 'replacing' masuk errors;
  // gagal sesudah batal / fail-fast (outcome 'failed') TIDAK masuk
  // errors (resolusi terminal, jejaknya di status baris + notifikasi).
  const mapAttemptToCounters = (attempt: ReplaceAttemptResult, rowId: string) => {
    if (attempt.outcome === "replaced") result.replaced++;
    if (attempt.cancelledOld) result.cancelled++;
    if (attempt.code === "risk" && attempt.outcome !== "replaced") result.replace_blocked++;
    else if (attempt.outcome === "still_replacing") result.errors.push(rowId + ": replace " + (attempt.code ?? "unknown"));
    if (attempt.notified) result.notified++;
  };

  for (const row of rows) {
    const sig = signalById.get(row.signal_id);
    if (!sig) {
      result.errors.push(row.id + ": sinyal tidak ditemukan");
      continue;
    }
    const tickSize = tickBySymbol.get(sig.pair) ?? 0.01;

    // (1) Klaim 'sending' basi tanpa id order -> 'failed'.
    if (row.order_status === "sending" && !row.binance_order_id) {
      const syncedAt = row.synced_at ? Date.parse(row.synced_at) : 0;
      if (Date.now() - syncedAt > STALE_SENDING_MINUTES * 60_000) {
        await updateCopy(row.id, { order_status: "failed", order_error: "stale_sending" });
        result.stale_reset++;
        // R103c (Q17): klaim 'sending' basi = pengiriman order
        // tidak selesai. Best-effort.
        if (await notifyOrderEvent(serviceClient, row.id, "failed", "stale_sending")) result.notified++;
        continue;
      }
      continue;
    }

    // (4) Salinan 'revoked' (Q3): batalkan paket bila entry masih NEW.
    if (row.status === "revoked") {
      if (!row.binance_order_id) continue;
      // R103b-fix7 (D6): getClient dipanggil SEBELUM cek lewati,
      // supaya klien tersedia untuk penanganan tp_hit/sl_hit di bawah.
      const client = await getClient(row.follower_id);
      if (row.order_status === "tp_hit" || row.order_status === "sl_hit") {
        // Posisi sudah tertutup; batalkan kaki lawan dari ID tersimpan
        // (tanpa fetch baru; status tersimpan menyatakan kaki mana
        // yang terisi). ID lawan di-null-kan hanya bila batal sukses
        // atau -2011; gagal kode lain dicatat, ID dipertahankan.
        if (!client) {
          result.skipped_disconnected++;
          continue;
        }
        try {
          const oppositeId = row.order_status === "sl_hit"
            ? row.binance_tp_order_id
            : row.binance_sl_order_id;
          if (oppositeId) {
            // R103b-fix13 (fix8-A2): null + hitung HANYA bila batal
            // TERVERIFIKASI hilang; bila tidak, ID dipertahankan +
            // order_error, retry menit berikut.
            const leg = row.order_status === "sl_hit" ? "tp" : "sl";
            const res = await cancelCloseLeg(client, Number(oppositeId), sig.pair);
            result.cancel_attempts.push({ copy: row.id, leg, algoId: Number(oppositeId), result: res.outcome });
            if (res.outcome === "gone") {
              result.legs_cleaned++;
              await updateCopy(row.id, {
                order_status: row.order_status,
                ...(row.order_status === "sl_hit"
                  ? { binance_tp_order_id: null }
                  : { binance_sl_order_id: null }),
                // R103c (V7-F2): 'cancel_unverified' basi dari
                // retry gagal sebelumnya dibersihkan saat batal
                // akhirnya terverifikasi hilang. Nilai lain
                // dipertahankan.
                ...(row.order_error === "cancel_unverified" ? { order_error: null } : {}),
              });
            } else {
              await updateCopy(row.id, {
                order_status: row.order_status,
                // R103b-fix16 (V7-F2): 'cancel_unverified' hanya
                // ditulis bila baris tidak punya nilai lama yang
                // informatif; nilai lama dipertahankan, retry
                // menit berikut tetap jalan.
                ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
              });
              result.errors.push(row.id + ": cancel_unverified (" + leg + ")");
            }
          }
        } catch (e) {
          result.errors.push(row.id + ": " + (e as Error).message);
        }
        continue;
      }
      if (row.order_status === "filled") {
        continue;
      }
      if (!client) {
        result.skipped_disconnected++;
        continue;
      }
      try {
        // R103b-fix3: entry ikut entry_type (stop = algo, limit =
        // reguler); SL/TP selalu algo.
        const entry = await fetchEntryState(client, sig.pair, Number(row.binance_order_id), sig.entry_type);
        if (entry.status === "FILLED") {
          // R103b-fix4: posisi berjalan, tapi kaki yang tertunda
          // harus dipasang dulu (invarian: jangan biarkan posisi
          // terisi tanpa SL/TP). Bila helper menutup posisi di
          // market, statusnya sl_hit/tp_hit.
          const legs = await placeLegsForFilled(client, row, sig, entry);
          if (legs && legs.closed) {
            await updateCopy(row.id, {
              order_status: legs.closed === "sl" ? "sl_hit" : "tp_hit",
              binance_filled_qty: entry.executedQty,
              filled_at: row.filled_at ?? new Date().toISOString(),
              binance_sl_order_id: null,
              binance_tp_order_id: null,
            });
            result.closed++;
            // R103c (Q17): posisi revoked tertutup saat kaki
            // ditempatkan (market close).
            if (await notifyOrderEvent(serviceClient, row.id, legs.closed === "sl" ? "sl" : "tp")) result.notified++;
          } else {
            // R103b-fix23 (F7, sisa fix16/fix21/fix22): updateCopy
            // revoked-FILLED tidak boleh menghapus jejak failure lama
            // dengan null. legs.error tetap ditulis segera; bila legs
            // bersih, null hanya membersihkan 'cancel_unverified'
            // sementara (R103c), nilai lama lain dipertahankan.
            // legs?.error karena legs bisa null (kedua kaki sudah ada).
            const revokedLegsOrderError: string | null | undefined = legs?.error
              ?? (row.order_error === "cancel_unverified" ? null : undefined);
            await updateCopy(row.id, {
              order_status: "filled",
              binance_filled_qty: entry.executedQty,
              filled_at: row.filled_at ?? new Date().toISOString(),
              ...(legs ? {
                binance_sl_order_id: legs.slOrderId == null ? null : String(legs.slOrderId),
                binance_tp_order_id: legs.tpOrderId == null ? null : String(legs.tpOrderId),
                ...(revokedLegsOrderError !== undefined ? { order_error: revokedLegsOrderError } : {}),
              } : {}),
            });
          }
          continue;
        }
        if (entry.status === "PARTIALLY_FILLED") {
          revokedEndedRows.push({
            copyId: row.id,
            symbol: sig.pair,
            closeSide: sig.direction === "BUY" ? "SELL" : "BUY",
            entryOrderId: Number(row.binance_order_id),
            slOrderId: row.binance_sl_order_id ? Number(row.binance_sl_order_id) : null,
            tpOrderId: row.binance_tp_order_id ? Number(row.binance_tp_order_id) : null,
            orderStatus: "partial",
            filledQty: entry.executedQty,
            stopLoss: sig.stop_loss,
            takeProfit: sig.take_profit,
            tickSize,
            stepSize: stepBySymbol.get(sig.pair) ?? 0.001,
            entryType: sig.entry_type,
          });
          continue;
        }
        // R103b-fix33 (N1): batalkan paket TERVERIFIKASI sebelum
        // menandai 'cancelled'. cancelOne mentah + cancelEntryOrder
        // mentah percaya DELETE begitu saja: DELETE berbohong lalu
        // baris ditandai batal padahal order masih hidup di Binance
        // (kelas D2, sama dengan S3/S4 fix32). cancelCloseLeg /
        // cancelEntryOrderVerified memverifikasi lewat GET; "open" /
        // "unknown" berarti JANGAN tandai batal: baris tetap
        // 'revoked' + order_error, retry menit berikut. Ketiga batal
        // tetap dicoba (kemajuan parsial); keputusan abort dari
        // gabungan ketiganya. ID dipertahankan (patch abort tidak
        // menyentuhnya). Throw non--2011 dari cancelCloseLeg tetap
        // diteruskan ke catch luar.
        const failedParts: string[] = [];
        if (row.binance_sl_order_id) {
          const slCancel = await cancelCloseLeg(client, Number(row.binance_sl_order_id), sig.pair);
          result.cancel_attempts.push({ copy: row.id, leg: "sl", algoId: Number(row.binance_sl_order_id), result: slCancel.outcome });
          if (slCancel.outcome !== "gone") failedParts.push("sl");
        }
        if (row.binance_tp_order_id) {
          const tpCancel = await cancelCloseLeg(client, Number(row.binance_tp_order_id), sig.pair);
          result.cancel_attempts.push({ copy: row.id, leg: "tp", algoId: Number(row.binance_tp_order_id), result: tpCancel.outcome });
          if (tpCancel.outcome !== "gone") failedParts.push("tp");
        }
        const entryCancel = await cancelEntryOrderVerified(client, sig.pair, Number(row.binance_order_id), sig.entry_type);
        if (entryCancel.outcome !== "gone") failedParts.push("entry");
        if (failedParts.length > 0) {
          await updateCopy(row.id, {
            ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
          });
          result.errors.push(row.id + ": cancel_unverified (" + failedParts.join(",") + ")");
          continue;
        }
        await updateCopy(row.id, { order_status: "cancelled" });
        result.revoked_cancelled++;
      } catch (e) {
        result.errors.push(row.id + ": " + (e as Error).message);
      }
      continue;
    }

    // (2c) Retry batal kaki lawan (R103b-fix13, fix8-A2): baris tp_hit/
    // sl_hit yang ID lawannya MASIH ADA. Sempit: hanya coba batal +
    // verifikasi sekali. "gone" -> null ID + legs_cleaned++. Gagal ->
    // ID dipertahankan + order_error, tanpa tulis status. TIDAK ada
    // logika fill, TIDAK ada penempatan kaki, TIDAK ada perubahan
    // status. Baris revoked ditangani cabang (4) di atas, bukan di sini.
    if (row.order_status === "tp_hit" || row.order_status === "sl_hit") {
      const oppositeId = row.order_status === "sl_hit"
        ? row.binance_tp_order_id
        : row.binance_sl_order_id;
      if (oppositeId) {
        const client = await getClient(row.follower_id);
        if (!client) {
          result.skipped_disconnected++;
          continue;
        }
        const leg = row.order_status === "sl_hit" ? "tp" : "sl";
        try {
          const res = await cancelCloseLeg(client, Number(oppositeId), sig.pair);
          result.cancel_attempts.push({ copy: row.id, leg, algoId: Number(oppositeId), result: res.outcome });
          if (res.outcome === "gone") {
            result.legs_cleaned++;
            await updateCopy(row.id, {
              order_status: row.order_status,
              ...(row.order_status === "sl_hit"
                ? { binance_tp_order_id: null }
                : { binance_sl_order_id: null }),
              // R103c (V7-F2): 'cancel_unverified' basi dari retry
              // gagal sebelumnya dibersihkan saat batal akhirnya
              // terverifikasi hilang. Nilai lain dipertahankan.
              ...(row.order_error === "cancel_unverified" ? { order_error: null } : {}),
            });
          } else {
            await updateCopy(row.id, {
              order_status: row.order_status,
              // R103b-fix16 (V7-F2): 'cancel_unverified' hanya
              // ditulis bila baris tidak punya nilai lama yang
              // informatif; nilai lama dipertahankan, retry
              // menit berikut tetap jalan.
              ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
            });
            result.errors.push(row.id + ": cancel_unverified (" + leg + ")");
          }
        } catch (e) {
          result.cancel_attempts.push({ copy: row.id, leg, algoId: Number(oppositeId), result: "failed" });
          result.errors.push(row.id + ": " + (e as Error).message);
        }
      }
      continue;
    }

    // (3) Cancel pass Q6 (backstop): sinyal berakhir + order masih NEW.
    if (["WIN", "LOSS", "CANCELLED", "EXPIRED"].includes(sig.status)
      && (row.order_status === "sent" || row.order_status === "partial")) {
      endedRows.push({
        copyId: row.id,
        symbol: sig.pair,
        closeSide: sig.direction === "BUY" ? "SELL" : "BUY",
        entryOrderId: row.binance_order_id ? Number(row.binance_order_id) : null,
        slOrderId: row.binance_sl_order_id ? Number(row.binance_sl_order_id) : null,
        tpOrderId: row.binance_tp_order_id ? Number(row.binance_tp_order_id) : null,
        orderStatus: row.order_status,
        filledQty: row.binance_filled_qty,
        stopLoss: sig.stop_loss,
        takeProfit: sig.take_profit,
        tickSize,
        stepSize: stepBySymbol.get(sig.pair) ?? 0.001,
        entryType: sig.entry_type,
      });
      continue;
    }

    // (2b) Replace paket (R103b-fix5, Q2-A lengkap): salinan yang
    // ditandai 'replacing' (update_signal saat trader mengedit
    // sinyal, update_copy saat follower mengedit risiko) diganti
    // lewat helper bersama performReplaceCopyOrders: batalkan paket
    // lama + tempatkan ulang di level baru. Komentar parent race
    // fix yang dulu di cabang NEW (2) pindah ke sini: cabang NEW
    // tidak lagi menyentuh 'replacing' karena baris itu ditangani
    // di cabang ini, bukan di sana. Alasan race fix R103b tetap
    // berlaku: klaim idempotensi replace di binance-send-order
    // hanya menerima 'replacing'; bila sync menimpa di jendela
    // antara penandaan dan panggilan replace, klaim gagal
    // 'not_replacing' dan edit gagal padahal order lama masih
    // jalan. Dengan cabang ini, balapan itu mustahil secara
    // struktural (semua 'replacing' dicegat di sini).
    if (row.order_status === "replacing") {
      if (!row.binance_order_id) {
        // Tidak ada paket live yang bisa diganti (seharusnya tidak
        // terjadi: penandaan mensyaratkan order id); tandai gagal
        // supaya tidak macet di batch. Invarian 'failed' = tidak
        // ada paket live tetap terjaga.
        await updateCopy(row.id, { order_status: "failed", order_error: "no_order" });
        continue;
      }

      // R103b-fix5 §2.7: sinyal berakhir dulu, SEBELUM gerbang
      // umur: jangan ganti paket sinyal yang sudah WIN/LOSS/
      // CANCELLED/EXPIRED. Petakan dari keadaan entry LIVE ke
      // endedRows supaya cancel pass membatalkan paket lama (atau
      // menyesuaikannya bila entry terisi sebagian); JANGAN
      // teruskan 'replacing' mentah (helper cancel akan batalkan
      // kaki posisi yang sudah terisi). Gerbang umur tidak berlaku
      // di jalur ini.
      if (["WIN", "LOSS", "CANCELLED", "EXPIRED"].includes(sig.status)) {
        const client = await getClient(row.follower_id);
        if (!client) {
          result.skipped_disconnected++;
          continue;
        }
        const baseEnded: EndedCopyRow = {
          copyId: row.id,
          symbol: sig.pair,
          closeSide: sig.direction === "BUY" ? "SELL" : "BUY",
          entryOrderId: Number(row.binance_order_id),
          slOrderId: row.binance_sl_order_id ? Number(row.binance_sl_order_id) : null,
          tpOrderId: row.binance_tp_order_id ? Number(row.binance_tp_order_id) : null,
          orderStatus: "sent",
          filledQty: row.binance_filled_qty,
          stopLoss: sig.stop_loss,
          takeProfit: sig.take_profit,
          tickSize,
          stepSize: stepBySymbol.get(sig.pair) ?? 0.001,
          entryType: sig.entry_type,
        };
        try {
          const st = await fetchEntryState(client, sig.pair, Number(row.binance_order_id), sig.entry_type);
          if (st.status === "FILLED" || st.status === "PARTIALLY_FILLED") {
            baseEnded.orderStatus = st.status === "FILLED" ? "filled" : "partial";
            baseEnded.filledQty = st.executedQty;
          }
          endedRows.push(baseEnded);
        } catch (e) {
          const err = e as BinanceError;
          if (err.code === -2011) {
            // Entry sudah tiada (batal manual / kadaluarsa): paket
            // dianggap berakhir; cancel pass membersihkan sisanya.
            endedRows.push(baseEnded);
          } else {
            result.errors.push(row.id + ": " + (e as Error).message);
          }
        }
        continue;
      }

      // Gerbang umur 90 detik: edit yang ditandai < 90 detik lalu
      // dilewati TANPA TULISAN apa pun (fast path tidak tersentuh).
      // synced_at NULL = langsung proses.
      if (row.synced_at) {
        const ageMs = Date.now() - Date.parse(row.synced_at);
        if (ageMs < STALE_REPLACING_SECONDS * 1000) continue;
      }

      // Klaim atomik 'replacing' -> 'sending': 0 baris = pemenang
      // lain (klien replace atau putaran lain), lewati diam-diam.
      const { data: claimedRows, error: claimError } = await serviceClient
        .from("copies").update({
          order_status: "sending",
          synced_at: new Date().toISOString(),
        })
        .eq("id", row.id)
        .eq("order_status", "replacing")
        .select("id");
      if (claimError || !claimedRows || (claimedRows as unknown[]).length === 0) continue;

      const client = await getClient(row.follower_id);
      if (!client) {
        // KOREKSI PARENT (2026-12-03, menyimpang dari plan §2.2):
        // kembalikan synced_at ke nilai SEBELUM klaim (dari objek
        // baris loop, yang memegang synced_at asli), supaya gerbang
        // 90 detik tetap dihitung dari penandaan awal, bukan dari
        // klaim; tanpa ini retry saat terputus melambat jadi
        // ~2 menit. Lepas klaim -> 'replacing' lagi.
        await serviceClient.from("copies").update({
          order_status: "replacing",
          synced_at: row.synced_at,
        }).eq("id", row.id);
        result.skipped_disconnected++;
        continue;
      }

      try {
        // R103b-fix31: satu upaya replace lewat handleReplaceAttempt
        // (jepit leverage dulu, klasifikasi transient/deterministik,
        // fail-fast untuk deterministik). Tulis + notifikasi di dalam
        // helper lewat deps; counter dipetakan di bawah. Komentar lama
        // tentang 'replacing' selamanya sudah tidak berlaku: gagal
        // deterministik kini dibereskan (fail-fast), bukan di-retry
        // selamanya.
        const attempt = await handleReplaceAttempt(
          client,
          buildReplaceInput(row, sig, "rpl" + String(Date.now()).slice(-4)),
          "replacing",
          {
            update: (patch) => updateCopy(row.id, patch),
            notify: (event, code) => notifyOrderEvent(serviceClient, row.id, event, code),
          },
        );
        mapAttemptToCounters(attempt, row.id);
      } catch (e) {
        // Galat tak terduga: kembalikan synced_at ke nilai SEBELUM
        // klaim (koreksi parent, lihat di atas) supaya gerbang umur
        // dihitung dari penandaan awal.
        await serviceClient.from("copies").update({
          order_status: "replacing",
          synced_at: row.synced_at,
        }).eq("id", row.id);
        result.errors.push(row.id + ": " + (e as Error).message);
      }
      continue;
    }

    // (2d) Pemulihan salinan gagal (R103b-fix31): salinan 'failed'
    // karena replace deterministik dicoba lagi tiap tick dengan
    // setelan follower TERBARU (nilai Ubah risiko sudah tersimpan di
    // baris). Sinyal harus PENDING; blocker harus lolos preflight
    // lokal; dedup cegah salinan ganda; cek saldo/kunci live hanya
    // bila kode tersimpan membutuhkannya (cache per follower per
    // putaran). Gagal preflight/upaya -> tetap 'failed' (order_error
    // diupdate bila kode deterministik berubah; kode transient tidak
    // pernah menimpa). Sinyal berakhir -> tidak ada yang terjadi.
    if (row.order_status === "failed") {
      // Pertahanan: seleksi D sudah memfilter kode deterministik +
      // ID entry null; baris 'failed' lain (gagal kirim dengan ID
      // hidup, 'stale_sending', 'no_order') dilewati diam-diam.
      if (!isDeterministicReplaceCode(row.order_error) || row.binance_order_id) continue;
      if (sig.status !== "PENDING") continue;
      const rec = await attemptReplaceRecovery({
        row: {
          id: row.id,
          follower_id: row.follower_id,
          signal_id: row.signal_id,
          notional_usdt: row.notional_usdt,
          leverage: row.leverage,
          ref_balance_usd: row.ref_balance_usd,
          order_error: row.order_error,
        },
        signal: {
          pair: sig.pair,
          direction: sig.direction,
          entry: sig.entry,
          stop_loss: sig.stop_loss,
          take_profit: sig.take_profit,
          entry_type: sig.entry_type,
          status: sig.status,
        },
        registry: {
          tickSize,
          stepSize: stepBySymbol.get(sig.pair) ?? 0.001,
          minNotional: minNotionalBySymbol.get(sig.pair) ?? 5,
          maxLeverage: maxLeverageBySymbol.get(sig.pair) ?? null,
        },
        mark: freshMark(sig.pair),
        getBalance: () => getBalanceForRecovery(row.follower_id),
        hasLiveCopy: async () => {
          const { data: live } = await serviceClient.from("copies").select("id")
            .eq("follower_id", row.follower_id).eq("signal_id", row.signal_id)
            .eq("status", "copied")
            .in("order_status", ["sending", "sent", "partial", "filled", "replacing"])
            .limit(1);
          return ((live as unknown[] | null) ?? []).length > 0;
        },
        attempt: async (leverage) => {
          const { data: claimedRows, error: claimError } = await serviceClient
            .from("copies").update({
              order_status: "sending",
              synced_at: new Date().toISOString(),
            })
            .eq("id", row.id)
            .eq("order_status", "failed")
            .select("id");
          if (claimError || !claimedRows || (claimedRows as unknown[]).length === 0) return null;
          const client = await getClient(row.follower_id);
          if (!client) {
            await serviceClient.from("copies").update({
              order_status: "failed",
              synced_at: row.synced_at,
            }).eq("id", row.id);
            result.skipped_disconnected++;
            return null;
          }
          try {
            return await handleReplaceAttempt(
              client,
              buildReplaceInput(row, sig, "rcv" + String(Date.now()).slice(-4), leverage),
              "failed",
              {
                update: (patch) => updateCopy(row.id, patch),
                notify: (event, code) => notifyOrderEvent(serviceClient, row.id, event, code),
              },
            );
          } catch (e) {
            await serviceClient.from("copies").update({
              order_status: "failed",
              synced_at: row.synced_at,
            }).eq("id", row.id);
            result.errors.push(row.id + ": " + (e as Error).message);
            return null;
          }
        },
      });
      if (rec.outcome === "attempted") {
        const attempt = rec.result;
        if (attempt.outcome === "failed") {
          // Upaya gagal tanpa tulis (pre_cancel): sentuh synced_at
          // supaya antrean seleksi D berputar; order_error diupdate
          // bila kode deterministik berubah (transient tidak pernah
          // menimpa). Upaya sukses / post_cancel sudah menulis
          // lewat deps.update (sentuh di sini redundan tapi aman).
          await updateCopy(row.id, {
            ...(attempt.code != null && attempt.code !== row.order_error && isDeterministicReplaceCode(attempt.code)
              ? { order_error: attempt.code } : {}),
          });
        }
        mapAttemptToCounters(attempt, row.id);
      } else if (rec.outcome === "skipped" && rec.reason === "preflight" && rec.code != null
        && rec.code !== row.order_error && isDeterministicReplaceCode(rec.code)) {
        // Preflight gagal berkode: update order_error bila berubah.
        // Tanpa tulis bila sama; mark basi / dedup / bukan PENDING
        // tidak menulis apa pun.
        await updateCopy(row.id, { order_error: rec.code });
      }
      continue;
    }

    // (2) Sinkron status order.
    if (!row.binance_order_id) continue;
    if (row.order_status === "cancelled" || row.order_status === "failed" || row.order_status === "rejected") continue;
    const client = await getClient(row.follower_id);
    if (!client) {
      result.skipped_disconnected++;
      continue;
    }
    try {
      // R103b-fix3: status entry ternormalisasi (entry Stop lewat
      // algo, entry Limit lewat order biasa); cabang di bawah
      // tidak berubah.
      // R103b-fix42 (-2011 cabang (2)): entry yang sudah tiada
      // di Binance melempar -2011 dari fetchEntryState; tanpa
      // tangkap di sini lemparan lolos ke catch luar (1 error
      // per tick, baris macet selamanya). Petakan ke CANCELED
      // dengan kuantitas terisi dari DB (cermin fix37 langkah 3
      // + fix35): > 0 rute PARTIALLY_FILLED, 0 rute blok qty-0
      // fix41. Pemetaan di call site, bukan di dalam
      // fetchEntryState: helper itu tidak punya akses ke qty DB,
      // dan qty 0 di dalam akan merusak replace langkah 3 +
      // helper 2396/2506. Kode lain dilempar ulang.
      let entry: EntryState;
      try {
        entry = await fetchEntryState(client, sig.pair, Number(row.binance_order_id), sig.entry_type);
      } catch (e) {
        if ((e as BinanceError).code !== -2011) throw e;
        entry = { status: "CANCELED", executedQty: row.binance_filled_qty ?? 0, side: sig.direction, origQty: 0 };
      }
      if (entry.status === "NEW") {
        // Pertahanan (parent review fix5): baris 'replacing'
        // seharusnya tidak sampai ke sini (ditangani cabang (2b)
        // di atas, yang selalu continue); bila sampai karena
        // perubahan alur di masa depan, JANGAN timpa statusnya
        // menjadi 'sent' (klaim replace klien/sync akan gagal
        // 'not_replacing'); sentuh synced_at saja.
        if (row.order_status === "replacing") {
          await updateCopy(row.id, {});
        } else if (row.order_status !== "sent") {
          await updateCopy(row.id, { order_status: "sent" });
        } else {
          await updateCopy(row.id, {});
        }
        continue;
      }
      // R103b-fix36: CANCELED/EXPIRED + executedQty > 0 adalah posisi
      // terisi sebagian yang entry-nya sudah tiada; perlakukan sama
      // seperti PARTIALLY_FILLED (batal kaki lama terverifikasi +
      // tempatkan kaki baru untuk kuantitas terisi), bukan 'cancelled'
      // yang membiarkan kaki yatim hidup tak terlacak. Sinyal masih
      // PENDING di sini (sinyal berakhir dicegat cabang (3)).
      if (entry.status === "PARTIALLY_FILLED"
        || ((entry.status === "CANCELED" || entry.status === "EXPIRED") && entry.executedQty > 0)) {
        const filled = entry.executedQty;
        // R103b-fix38 (N3): deteksi kaki lama yang sudah terisi
        // SEBELUM membatalkan + menempatkan kaki baru. Kaki SL/TP
        // lama yang terpicu menutup posisi sementara entry masih
        // sebagian; cancelCloseLeg memetakan FINISHED ke "gone",
        // jadi tanpa cek ini cabang menempatkan kaki baru untuk
        // posisi yang sudah tertutup dan menandai 'partial' +
        // notifikasi 'filled' yang salah. fetchAlgoFill adalah
        // sumber kebenaran yang sama dengan cabang FILLED (fix3):
        // order biasa hasil picuan FILLED berarti kaki itu yang
        // menutup posisi. FINISHED saja bukan bukti.
        let legClosed: "sl" | "tp" | null = null;
        if (row.binance_sl_order_id) {
          if (await fetchAlgoFill(client, sig.pair, Number(row.binance_sl_order_id))) legClosed = "sl";
        }
        if (!legClosed && row.binance_tp_order_id) {
          if (await fetchAlgoFill(client, sig.pair, Number(row.binance_tp_order_id))) legClosed = "tp";
        }
        if (legClosed) {
          // R103b-fix38 (N3): posisi sudah tertutup lewat kaki.
          // Batalkan kaki lawan + sisa entry TERVERIFIKASI sebelum
          // menandai tutup (pola S3/S4 fix32): sisa entry yang masih
          // hidup bisa terisi belakangan dan membuka posisi tanpa
          // perlindungan di bawah baris terminal. Satu batal tak
          // terverifikasi berarti abort + retry tick berikut.
          const oppositeId = legClosed === "sl" ? row.binance_tp_order_id : row.binance_sl_order_id;
          const oppositeLeg = legClosed === "sl" ? "tp" : "sl";
          let oppositeGone = true;
          if (oppositeId) {
            const oppCancel = await cancelCloseLeg(client, Number(oppositeId), sig.pair);
            result.cancel_attempts.push({ copy: row.id, leg: oppositeLeg, algoId: Number(oppositeId), result: oppCancel.outcome });
            if (oppCancel.outcome === "gone") {
              result.legs_cleaned++;
            } else {
              oppositeGone = false;
            }
          }
          if (!oppositeGone) {
            await updateCopy(row.id, {
              order_status: "partial",
              binance_filled_qty: filled,
              ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
            });
            result.errors.push(row.id + ": cancel_unverified (" + oppositeLeg + ")");
            continue;
          }
          const entryCancel = await cancelEntryOrderVerified(client, sig.pair, Number(row.binance_order_id), sig.entry_type);
          if (entryCancel.outcome !== "gone") {
            await updateCopy(row.id, {
              order_status: "partial",
              binance_filled_qty: filled,
              filled_at: row.filled_at ?? new Date().toISOString(),
              ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
            });
            result.errors.push(row.id + ": cancel_unverified (entry)");
            continue;
          }
          await updateCopy(row.id, {
            order_status: legClosed === "sl" ? "sl_hit" : "tp_hit",
            binance_filled_qty: filled,
            filled_at: row.filled_at ?? new Date().toISOString(),
            binance_sl_order_id: null,
            binance_tp_order_id: null,
            ...(row.order_error === "cancel_unverified" ? { order_error: null } : {}),
          });
          result.closed++;
          // R103c (Q17): tick yang sama terisi + tutup -> HANYA
          // notifikasi penutup (bukan order_filled).
          if (await notifyOrderEvent(serviceClient, row.id, legClosed === "sl" ? "sl" : "tp")) result.notified++;
          continue;
        }
        // R103b-fix4: batalkan kaki lama (bila ada), lalu tempatkan
        // kaki untuk kuantitas terisi lewat helper (kaki yang
        // tertunda ikut ditempatkan). Bila helper menutup posisi di
        // market (kaki gagal -2021 lagi), batalkan juga sisa entry
        // supaya tidak terisi lagi tanpa perlindungan.
        // R103b-fix32 (S3): batalkan kaki lama TERVERIFIKASI sebelum
        // ganti dengan kaki qty baru. cancelAlgoOrder mentah + telan
        // -2011 percaya DELETE begitu saja: DELETE berbohong (kaki
        // masih hidup) lalu placeMissingCloseLegs menempatkan kaki
        // baru -> kaki SL/TP ganda + ID kaki lama yatim. cancelCloseLeg
        // memverifikasi lewat GET; "open"/"unknown" berarti JANGAN
        // tempatkan kaki baru, pertahankan ID kaki lama + order_error,
        // retry menit berikut. Kedua kaki tetap dicoba (kemajuan
        // parsial); keputusan abort dari gabungan keduanya.
        let legsGone = true;
        if (row.binance_sl_order_id) {
          const slCancel = await cancelCloseLeg(client, Number(row.binance_sl_order_id), sig.pair);
          result.cancel_attempts.push({ copy: row.id, leg: "sl", algoId: Number(row.binance_sl_order_id), result: slCancel.outcome });
          if (slCancel.outcome !== "gone") legsGone = false;
        }
        if (row.binance_tp_order_id) {
          const tpCancel = await cancelCloseLeg(client, Number(row.binance_tp_order_id), sig.pair);
          result.cancel_attempts.push({ copy: row.id, leg: "tp", algoId: Number(row.binance_tp_order_id), result: tpCancel.outcome });
          if (tpCancel.outcome !== "gone") legsGone = false;
        }
        if (!legsGone) {
          await updateCopy(row.id, {
            order_status: "partial",
            binance_filled_qty: filled,
            ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
          });
          result.errors.push(row.id + ": cancel_unverified (leg)");
          // R103b-fix32: fill pertama tetap dinotifikasi meski kaki
          // belum diganti; tanpa ini notifikasi hilang selamanya
          // (tick berikut snapshot sudah 'partial').
          if (row.order_status === "sent") {
            if (await notifyOrderEvent(serviceClient, row.id, "filled")) result.notified++;
          }
          continue;
        }
        // R103b-fix48: sapu kaki yatim tak tercatat sesudah kaki
        // tercatat dibatalkan (kaki tercatat sudah "gone", jadi
        // yang terpindai hidup pasti yatim). Gagal sapu berarti
        // abort seperti !legsGone di atas: JANGAN tempatkan kaki
        // baru tick ini (cermin fix32), retry menit berikut.
        if (!(await sweepUnrecordedLegs(client, row, sig, []))) {
          await updateCopy(row.id, {
            order_status: "partial",
            binance_filled_qty: filled,
            ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
          });
          result.errors.push(row.id + ": cancel_unverified (sweep)");
          if (row.order_status === "sent") {
            if (await notifyOrderEvent(serviceClient, row.id, "filled")) result.notified++;
          }
          continue;
        }
        const legs = await placeMissingCloseLegs(client, {
          symbol: sig.pair,
          closeSide: sig.direction === "BUY" ? "SELL" : "BUY",
          filledQty: filled,
          stopLoss: sig.stop_loss,
          takeProfit: sig.take_profit,
          tickSize,
          stepSize: stepBySymbol.get(sig.pair) ?? 0.001,
          slOrderId: null,
          tpOrderId: null,
          copyId: row.id,
          idSuffix: "adj" + String(Date.now()).slice(-4),
        });
        // R103b-fix6 (D2, A1 tulis-dulu): catat ID kaki + qty terisi
        // SEGERA sesudah helper kembali, SEBELUM cancelEntryOrder /
        // patch status akhir: exception di antaranya tidak boleh
        // menghilangkan ID kaki yang sudah terpasang. Patch akhir di
        // bawah menulis nilai yang sama (idempotent), kecuali jalur
        // legs.closed yang mengubah status + mengosongkan ID kaki.
        // R103b-fix23 (F7, sisa fix16/fix21/fix22): write-first dan
        // patch akhir PARTIAL berbagi SATU keputusan order_error.
        // legs.error tetap ditulis segera; bila legs bersih, null
        // hanya membersihkan 'cancel_unverified' sementara (R103c),
        // nilai lama lain dipertahankan.
        const partialLegsOrderError: string | null | undefined = legs?.error
          ?? (row.order_error === "cancel_unverified" ? null : undefined);
        await updateCopy(row.id, {
          order_status: "partial",
          binance_filled_qty: filled,
          binance_sl_order_id: legs.slOrderId == null ? null : String(legs.slOrderId),
          binance_tp_order_id: legs.tpOrderId == null ? null : String(legs.tpOrderId),
          ...(partialLegsOrderError !== undefined ? { order_error: partialLegsOrderError } : {}),
        });
        if (legs.closed) {
          // R103b-fix32 (S4): batalkan sisa entry TERVERIFIKASI
          // sebelum menandai sl_hit/tp_hit. cancelEntryOrder mentah
          // percaya DELETE: entry masih hidup (atau terisi saat
          // batal) -> baris ditandai tutup padahal posisi bisa
          // terbuka lagi tanpa kaki. Bukan "gone" berarti JANGAN
          // tandai tutup: baris tetap 'partial' + order_error,
          // retry menit berikut (FILLED -> jalur filled; PARTIAL ->
          // ganti kaki lagi; market close reduceOnly membuat
          // penutupan ulang atas posisi 0 ditolak, bukan membuka
          // posisi berlawanan).
          const entryCancel = await cancelEntryOrderVerified(client, sig.pair, Number(row.binance_order_id), sig.entry_type);
          if (entryCancel.outcome !== "gone") {
            await updateCopy(row.id, {
              order_status: "partial",
              binance_filled_qty: filled,
              filled_at: row.filled_at ?? new Date().toISOString(),
              ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
            });
            result.errors.push(row.id + ": cancel_unverified (entry)");
            continue;
          }
          await updateCopy(row.id, {
            order_status: legs.closed === "sl" ? "sl_hit" : "tp_hit",
            binance_filled_qty: filled,
            filled_at: row.filled_at ?? new Date().toISOString(),
            binance_sl_order_id: null,
            binance_tp_order_id: null,
          });
          result.closed++;
          // R103c (Q17): tick yang sama terisi + tutup -> HANYA
          // notifikasi penutup (bukan order_filled).
          if (await notifyOrderEvent(serviceClient, row.id, legs.closed === "sl" ? "sl" : "tp")) result.notified++;
          continue;
        }
        await updateCopy(row.id, {
          order_status: "partial",
          binance_filled_qty: filled,
          binance_sl_order_id: legs.slOrderId == null ? null : String(legs.slOrderId),
          binance_tp_order_id: legs.tpOrderId == null ? null : String(legs.tpOrderId),
          ...(partialLegsOrderError !== undefined ? { order_error: partialLegsOrderError } : {}),
        });
        // R103c (Q17): fill pertama (dari 'sent') -> 'filled'.
        // Bila baris sudah 'partial', fill sudah dinotifikasi di
        // tick lama; gerbang ini menghemat satu RPC.
        if (row.order_status === "sent") {
          if (await notifyOrderEvent(serviceClient, row.id, "filled")) result.notified++;
        }
        continue;
      }
      if (entry.status === "FILLED") {
        // R103b-fix4: tempatkan dulu kaki yang masih tertunda
        // (opsi B), baru cek kena SL/TP. Bila helper menutup posisi
        // di market, status langsung sl_hit/tp_hit.
        const legs = await placeLegsForFilled(client, row, sig, entry);
        if (legs && legs.closed) {
          await updateCopy(row.id, {
            order_status: legs.closed === "sl" ? "sl_hit" : "tp_hit",
            binance_filled_qty: entry.executedQty,
            filled_at: row.filled_at ?? new Date().toISOString(),
            binance_sl_order_id: null,
            binance_tp_order_id: null,
          });
          result.closed++;
          // R103c (Q17): tick yang sama terisi + tutup -> HANYA
          // notifikasi penutup (bukan order_filled).
          if (await notifyOrderEvent(serviceClient, row.id, legs.closed === "sl" ? "sl" : "tp")) result.notified++;
          continue;
        }
        // R103b-fix6 (D2, A1 tulis-dulu): catat ID kaki + qty terisi
        // SEGERA sesudah helper kembali, SEBELUM fetchAlgoFill /
        // getPositionRisk: exception di cek fill tidak boleh lagi
        // menghilangkan ID kaki yang sudah terpasang (varian V1).
        // Bila cek sesudahnya menemukan sl_hit/tp_hit, patch kedua
        // di bawah mengubah statusnya (penulisan ini idempotent).
        if (legs) {
          // R103b-fix21 (F7, sisa fix16): tulis-dulu tidak boleh
          // menghapus jejak failure lama dengan null. legs.error
          // tetap ditulis segera; bila legs bersih, null hanya
          // membersihkan 'cancel_unverified' sementara (R103c),
          // nilai lama lain dipertahankan.
          const writeFirstOrderError: string | null | undefined = legs.error
            ?? (row.order_error === "cancel_unverified" ? null : undefined);
          await updateCopy(row.id, {
            order_status: "filled",
            binance_filled_qty: entry.executedQty,
            filled_at: row.filled_at ?? new Date().toISOString(),
            binance_sl_order_id: legs.slOrderId == null ? null : String(legs.slOrderId),
            binance_tp_order_id: legs.tpOrderId == null ? null : String(legs.tpOrderId),
            ...(writeFirstOrderError !== undefined ? { order_error: writeFirstOrderError } : {}),
          });
        }
        const slId = legs ? legs.slOrderId : (row.binance_sl_order_id ? Number(row.binance_sl_order_id) : null);
        const tpId = legs ? legs.tpOrderId : (row.binance_tp_order_id ? Number(row.binance_tp_order_id) : null);
        let slHit = false;
        let tpHit = false;
        // R103b-fix3: SL/TP selalu order algo; terisi penuh =
        // order biasa hasil picuannya FILLED.
        if (slId) {
          slHit = await fetchAlgoFill(client, sig.pair, slId);
        }
        if (tpId) {
          tpHit = await fetchAlgoFill(client, sig.pair, tpId);
        }
        // R103b-fix7 (D6): posisi tertutup lewat satu kaki (state
        // live dari fetchAlgoFill); batalkan kaki lawan SEBELUM patch
        // akhir, supaya tidak yatim. ID lawan di-null-kan hanya bila
        // batal TERVERIFIKASI hilang (fix8-A); gagal verifikasi ->
        // ID dipertahankan + order_error, retry lewat cabang (2c).
        let oppositeCancelled = false;
        let oppositeError: string | null = null;
        if (slHit && tpId) {
          try {
            const res = await cancelCloseLeg(client, tpId, sig.pair);
            result.cancel_attempts.push({ copy: row.id, leg: "tp", algoId: tpId, result: res.outcome });
            if (res.outcome === "gone") {
              oppositeCancelled = true;
              result.legs_cleaned++;
            } else {
              oppositeError = "cancel_unverified";
              result.errors.push(row.id + ": cancel_unverified (tp)");
            }
          } catch (e) {
            const err = e as BinanceError;
            oppositeError = err.code !== undefined ? mapBinanceCode(err.code, err.message) : "network";
            result.cancel_attempts.push({ copy: row.id, leg: "tp", algoId: tpId, result: "failed" });
            result.errors.push(row.id + ": " + oppositeError);
          }
        } else if (tpHit && slId) {
          try {
            const res = await cancelCloseLeg(client, slId, sig.pair);
            result.cancel_attempts.push({ copy: row.id, leg: "sl", algoId: slId, result: res.outcome });
            if (res.outcome === "gone") {
              oppositeCancelled = true;
              result.legs_cleaned++;
            } else {
              oppositeError = "cancel_unverified";
              result.errors.push(row.id + ": cancel_unverified (sl)");
            }
          } catch (e) {
            const err = e as BinanceError;
            oppositeError = err.code !== undefined ? mapBinanceCode(err.code, err.message) : "network";
            result.cancel_attempts.push({ copy: row.id, leg: "sl", algoId: slId, result: "failed" });
            result.errors.push(row.id + ": " + oppositeError);
          }
        }
        // R103b-fix16 (V7-F2): order_error patch dihitung sekali,
        // bukan tiga spread yang saling menimpa. Preseden:
        // legs.error (kaki gagal dipasang) > oppositeError (kaki
        // lawan gagal batal) > null (legs bersih = sukses, hanya
        // bila nilai lama null atau 'cancel_unverified').
        // Tulisan gagal tidak boleh menghancurkan nilai lama baris
        // yang informatif: oppositeError hanya ditulis bila baris
        // tidak punya nilai lama (null atau 'cancel_unverified').
        // Bila legs null dan tidak ada oppositeError, patch tidak
        // menyentuh order_error (clear 'cancel_unverified' basi
        // tetap ditangani spread R103c di bawah).
        const patchOrderError: string | null | undefined = legs?.error
          ?? (oppositeError && (!row.order_error || row.order_error === "cancel_unverified") ? oppositeError : undefined)
          ?? (legs && !oppositeError && (!row.order_error || row.order_error === "cancel_unverified") ? null : undefined);
        const patch: Record<string, unknown> = {
          order_status: slHit ? "sl_hit" : tpHit ? "tp_hit" : "filled",
          binance_filled_qty: entry.executedQty,
          filled_at: row.filled_at ?? new Date().toISOString(),
          ...(legs ? {
            binance_sl_order_id: legs.slOrderId == null ? null : String(legs.slOrderId),
            binance_tp_order_id: legs.tpOrderId == null ? null : String(legs.tpOrderId),
          } : {}),
          ...(slHit && oppositeCancelled ? { binance_tp_order_id: null } : {}),
          ...(tpHit && oppositeCancelled ? { binance_sl_order_id: null } : {}),
          ...(patchOrderError !== undefined ? { order_error: patchOrderError } : {}),
          // R103c (V7-F2): kaki lawan batal terverifikasi, tapi patch
          // ini tidak menulis order_error (legs null, tanpa
          // oppositeError) -> string 'cancel_unverified' basi dari
          // tick gagal sebelumnya bertahan. Bersihkan HANYA nilai
          // itu, HANYA bila legs null (bila legs ada, order_error
          // sudah ditulis dari patchOrderError di atas).
          ...(oppositeCancelled && !legs && row.order_error === "cancel_unverified" ? { order_error: null } : {}),
        };
        // R103b-fix44 (gerbang posisi hantu): tangkap dari panggilan
        // getPositionRisk yang SUDAH ADA (tidak ada panggilan Binance
        // baru) apakah masih ada posisi di arah salinan ini. One-way:
        // satu baris positionSide "BOTH", amt bertanda. Hedge: baris
        // LONG/SHORT, amt magnitudo. Tanpa positionSide, pakai tanda
        // amt (semantik BOTH). Gagal baca berarti positionKnown false
        // dan gerbang di bawah dilewati (fail-safe).
        let positionKnown = false;
        let hasPositionInDirection = false;
        try {
          const risks = await client.getPositionRisk(sig.pair);
          if (Array.isArray(risks)) {
            positionKnown = true;
            hasPositionInDirection = risks.some((r) => {
              const amt = Number(r.positionAmt ?? 0);
              if (!Number.isFinite(amt) || amt === 0) return false;
              const side = String(r.positionSide ?? "");
              if (side === "LONG") return sig.direction === "BUY";
              if (side === "SHORT") return sig.direction === "SELL";
              return sig.direction === "BUY" ? amt > 0 : amt < 0;
            });
          }
          const pos = risks.find((p) => Number(p.positionAmt ?? 0) !== 0);
          if (pos && pos.liquidationPrice) {
            patch.binance_liquidation_price = Number(pos.liquidationPrice);
          }
        } catch {
          // harga likuidasi + gerbang posisi opsional; jangan gagalkan sinkronisasi
        }
        // R103b-fix13 (gap-close): posisi masih jalan, kaki hilang/mati,
        // mark sudah menyentuh SL/TP -> tutup market. Dipanggil
        // SETELAH penempatan kaki + cek fill pada tick ini, supaya tidak
        // balapan dengan penempatan kaki. Mark dari binance_prices
        // (segar <= 120 detik, sumber yang sama dengan settle).
        if (!slHit && !tpHit) {
          // R103b-fix44 (salinan hantu): sinyal SUDAH berakhir
          // (WIN/LOSS/CANCELLED/EXPIRED) tapi baris masih 'filled'
          // dan TIDAK ADA posisi di arah salinan -> posisi sudah
          // tiada (ditutup market/manual, atau kaki terisi tapi
          // fetchAlgoFill luput). Baris hantu ini JANGAN di-gap-close
          // (tutup market atas posisi yang tidak ada bisa memakan
          // posisi salinan lain di mode One-way, kasus H3 2026-12-08
          // 12:02). Batalkan dulu kaki yang masih tercatat
          // TERVERIFIKASI (cermin fix41); satu kaki tak terverifikasi
          // berarti abort + retry tick berikut, TANPA gap-close tick
          // ini. Bila kedua kaki gone, tandai terminal ikut hasil
          // sinyal (WIN -> tp_hit, LOSS -> sl_hit, CANCELLED/EXPIRED
          // -> cancelled_signal) + order_error 'position_gone'.
          // Notifikasi penutup hanya sl/tp (inline di bawah, cermin
          // jalur legs.closed); cancelled_signal tidak memicu
          // notifikasi sl/tp.
          if (["WIN", "LOSS", "CANCELLED", "EXPIRED"].includes(sig.status) && positionKnown && !hasPositionInDirection) {
            let unverified = false;
            for (const [leg, legId] of [["sl", slId], ["tp", tpId]] as const) {
              if (legId == null) continue;
              try {
                const res = await cancelCloseLeg(client, legId, sig.pair);
                result.cancel_attempts.push({ copy: row.id, leg, algoId: legId, result: res.outcome });
                if (res.outcome === "gone") result.legs_cleaned++;
                else unverified = true;
              } catch (e) {
                const err = e as BinanceError;
                result.errors.push(row.id + ": " + (err.code !== undefined ? mapBinanceCode(err.code, err.message) : "network") + " (" + leg + ")");
                unverified = true;
              }
            }
            if (unverified) {
              await updateCopy(row.id, {
                ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
              });
              result.errors.push(row.id + ": cancel_unverified (phantom)");
              continue;
            }
            const terminalStatus = sig.status === "WIN" ? "tp_hit" : sig.status === "LOSS" ? "sl_hit" : "cancelled_signal";
            await updateCopy(row.id, {
              order_status: terminalStatus,
              binance_filled_qty: entry.executedQty,
              filled_at: row.filled_at ?? new Date().toISOString(),
              binance_sl_order_id: null,
              binance_tp_order_id: null,
              order_error: "position_gone",
            });
            result.closed++;
            result.phantom_closed++;
            if (terminalStatus === "sl_hit") {
              if (await notifyOrderEvent(serviceClient, row.id, "sl")) result.notified++;
            } else if (terminalStatus === "tp_hit") {
              if (await notifyOrderEvent(serviceClient, row.id, "tp")) result.notified++;
            }
            continue;
          }
          const mark = freshMark(sig.pair);
          if (mark != null) {
            const gap = await maybeGapClosePosition(client, {
              symbol: sig.pair,
              direction: sig.direction,
              closeSide: sig.direction === "BUY" ? "SELL" : "BUY",
              filledQty: entry.executedQty,
              stopLoss: sig.stop_loss,
              takeProfit: sig.take_profit,
              stepSize: stepBySymbol.get(sig.pair) ?? 0.001,
              slOrderId: slId,
              tpOrderId: tpId,
              mark,
              copyId: row.id,
              idSuffix: "gap" + String(Date.now()).slice(-4),
            });
            if (gap.closed) {
              patch.order_status = gap.closed === "sl" ? "sl_hit" : "tp_hit";
              patch.binance_sl_order_id = null;
              patch.binance_tp_order_id = null;
              patch.order_error = gap.closed === "sl" ? "gap_close_sl" : "gap_close_tp";
              result.closed++;
              result.gap_closed++;
            } else if (gap.error) {
              patch.order_error = gap.error;
            }
          }
        }
        await updateCopy(row.id, patch);
        // R103c (Q17): notifikasi transisi status akhir. Hanya saat
        // status BERUBAH dari baris sebelumnya (helper juga
        // mendedup): fill pertama dari 'sent' -> 'filled'; penutup
        // sl_hit/tp_hit dari fill/leg/gap-close pada tick ini.
        // 'filled' yang sudah 'filled' tidak dinotifikasi lagi.
        {
          const finalStatus = patch.order_status as string;
          if (finalStatus === "sl_hit" && row.order_status !== "sl_hit") {
            if (await notifyOrderEvent(serviceClient, row.id, "sl")) result.notified++;
          } else if (finalStatus === "tp_hit" && row.order_status !== "tp_hit") {
            if (await notifyOrderEvent(serviceClient, row.id, "tp")) result.notified++;
          } else if (finalStatus === "filled" && row.order_status === "sent") {
            if (await notifyOrderEvent(serviceClient, row.id, "filled")) result.notified++;
          }
        }
        continue;
      }
      // R103b-fix36: hanya sampai di sini bila executedQty 0 (tidak
      // ada posisi); CANCELED/EXPIRED + terisi sebagian sudah
      // dirutekan ke jalur PARTIALLY_FILLED di atas.
      // R103b-fix41 (qty-0): batalkan kaki lama TERVERIFIKASI
      // SEBELUM menandai 'cancelled' / 'rejected'. Kontrol langsung
      // menandai batal tanpa satu pun DELETE: kaki reduce-only
      // tetap hidup di Binance dan bisa menutup posisi manual
      // yang sama pair dan sisi nantinya, dan tidak ada pass yang
      // menyentuh baris 'cancelled' lagi (cabang (2) melewatinya,
      // Q6 settle tidak mengambilnya). Cermin fix33 jalur revoked
      // + fix32 S3: kedua kaki tetap dicoba, keputusan abort dari
      // gabungan keduanya; ID dipertahankan saat abort + retry
      // menit berikut. Lemparan non-2011 dari cancelCloseLeg
      // diteruskan ke catch luar cabang (2), cermin fix33.
      const cancelLegsQty0 = async (): Promise<string[]> => {
        const failedParts: string[] = [];
        if (row.binance_sl_order_id) {
          const slCancel = await cancelCloseLeg(client, Number(row.binance_sl_order_id), sig.pair);
          result.cancel_attempts.push({ copy: row.id, leg: "sl", algoId: Number(row.binance_sl_order_id), result: slCancel.outcome });
          if (slCancel.outcome !== "gone") failedParts.push("sl");
        }
        if (row.binance_tp_order_id) {
          const tpCancel = await cancelCloseLeg(client, Number(row.binance_tp_order_id), sig.pair);
          result.cancel_attempts.push({ copy: row.id, leg: "tp", algoId: Number(row.binance_tp_order_id), result: tpCancel.outcome });
          if (tpCancel.outcome !== "gone") failedParts.push("tp");
        }
        return failedParts;
      };
      if (entry.status === "CANCELED" || entry.status === "EXPIRED") {
        const failedParts = await cancelLegsQty0();
        if (failedParts.length > 0) {
          await updateCopy(row.id, {
            ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
          });
          result.errors.push(row.id + ": cancel_unverified (" + failedParts.join(",") + ")");
          continue;
        }
        await updateCopy(row.id, { order_status: "cancelled" });
        continue;
      }
      if (entry.status === "REJECTED") {
        const failedParts = await cancelLegsQty0();
        if (failedParts.length > 0) {
          await updateCopy(row.id, {
            ...(!row.order_error || row.order_error === "cancel_unverified" ? { order_error: "cancel_unverified" } : {}),
          });
          result.errors.push(row.id + ": cancel_unverified (" + failedParts.join(",") + ")");
          continue;
        }
        await updateCopy(row.id, { order_status: "rejected" });
        continue;
      }
    } catch (e) {
      result.errors.push(row.id + ": " + (e as Error).message);
    }
  }

  // (3) Jalankan cancel pass Q6 (backstop) untuk baris yang terkumpul.
  // Pemetaan patch helper (camelCase) -> kolom DB (snake_case).
  const mapPatch = (patch: { orderStatus: string; slOrderId?: number | null; tpOrderId?: number | null }) => ({
    order_status: patch.orderStatus,
    ...(patch.slOrderId !== undefined
      ? { binance_sl_order_id: patch.slOrderId == null ? null : String(patch.slOrderId) }
      : {}),
    ...(patch.tpOrderId !== undefined
      ? { binance_tp_order_id: patch.tpOrderId == null ? null : String(patch.tpOrderId) }
      : {}),
  });
  const runCancelPass = async (
    list: EndedCopyRow[],
    rewriteStatus?: string,
  ) => {
    const byFollower = new Map<string, EndedCopyRow[]>();
    for (const r of list) {
      const row = rows.find((x) => x.id === r.copyId);
      if (!row) continue;
      const group = byFollower.get(row.follower_id) ?? [];
      group.push(r);
      byFollower.set(row.follower_id, group);
    }
    for (const [followerId, group] of byFollower) {
      const client = await getClient(followerId);
      if (!client) {
        result.skipped_disconnected += group.length;
        continue;
      }
      const outs = await cancelOrdersForEndedSignals(client, group, async (copyId, patch) => {
        // R103b-fix4: rewrite 'cancelled' untuk baris revoked hanya
        // berlaku untuk hasil batal biasa ('cancelled_signal');
        // status tutup market ('sl_hit'/'tp_hit') dipertahankan
        // supaya kebenaran keluarnya tidak hilang.
        const status = rewriteStatus && patch.orderStatus === "cancelled_signal" ? rewriteStatus : patch.orderStatus;
        await updateCopy(copyId, mapPatch({ ...patch, orderStatus: status }));
        // R103c (Q17): transisi lewat cancel pass. Status sebelumnya
        // dibaca dari baris batch (belum ditulis ulang di sini):
        // tutup market -> 'tp'/'sl'; fill pertama dari 'sent' ->
        // 'filled'. 'cancelled'/'cancelled_signal'/'left_running'/
        // 'adjusted'/'cleaned' TIDAK memicu notifikasi.
        const prevStatus = rows.find((x) => x.id === copyId)?.order_status;
        if (patch.orderStatus === "sl_hit" && prevStatus !== "sl_hit") {
          if (await notifyOrderEvent(serviceClient, copyId, "sl")) result.notified++;
        } else if (patch.orderStatus === "tp_hit" && prevStatus !== "tp_hit") {
          if (await notifyOrderEvent(serviceClient, copyId, "tp")) result.notified++;
        } else if ((patch.orderStatus === "filled" || patch.orderStatus === "partial") && prevStatus === "sent") {
          if (await notifyOrderEvent(serviceClient, copyId, "filled")) result.notified++;
        }
      });
      result.cancelled += outs.filter((o) => o.action === "cancelled" || o.action === "adjusted").length;
      result.closed += outs.filter((o) => o.action === "closed").length;
      result.legs_cleaned += outs.filter((o) => o.action === "cleaned").length;
      for (const o of outs) {
        if (o.leg && o.algoId != null && o.verified) {
          result.cancel_attempts.push({ copy: o.copyId, leg: o.leg, algoId: o.algoId, result: o.verified });
        }
        if (o.action === "failed") result.errors.push(o.copyId + ": " + (o.detail ?? "cancel gagal"));
      }
    }
  };
  if (endedRows.length > 0) await runCancelPass(endedRows);
  if (revokedEndedRows.length > 0) {
    const before = result.cancelled;
    await runCancelPass(revokedEndedRows, "cancelled");
    result.revoked_cancelled += result.cancelled - before;
    result.cancelled = before;
  }

  // R103b-fix6 (D4, aturan R4): SATU baris log per putaran, tepat
  // sebelum return. Tanpa log per baris salinan, tanpa secret.
  console.log("sync " + formatSyncSummary(result));
  return json(result);
});

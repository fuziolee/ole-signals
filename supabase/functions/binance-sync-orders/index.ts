// OLE Signals - Edge Function binance-sync-orders (Ronde 103b).
// Dipanggil pg_cron tiap 1 menit (job 'binance-sync-1min', sql/52).
// TIDAK ADA notifikasi di ronde ini (Q17 = R103c).
//
// Per putaran (maks 50 salinan, synced_at tertua dulu):
//   1. Klaim 'sending' basi (> 5 menit, tanpa id order) -> 'failed'
//      supaya retry bisa jalan.
//   2. Sinkron status order: entry NEW -> tetap; PARTIALLY_FILLED ->
//      'partial' + kuantitas terisi + SL/TP disesuaikan ke kuantitas
//      terisi (Q7); FILLED -> 'filled' + filled_at + kuantitas terisi
//      + harga likuidasi dari positionRisk; CANCELED/EXPIRED ->
//      'cancelled'; REJECTED -> 'rejected'; SL terisi -> 'sl_hit';
//      TP terisi -> 'tp_hit'.
//   3. Cancel pass Q6 (backstop; yang utama langsung dari
//      settle-signals): salinan yang sinyalnya sudah berakhir dan
//      order entry masih NEW -> batalkan entry + SL + TP.
//   4. Salinan 'revoked' (Q3) dengan order NEW -> batalkan entry +
//      SL + TP, order_status 'cancelled'. Entry sudah FILLED ->
//      posisi dibiarkan jalan (order_status tetap 'filled').
//   5. Follower terputus (read_binance_key kosong) -> lewati putaran
//      ini, status dibiarkan (UI menampilkan "Koneksi terputus").
//
// Key/secret TIDAK PERNAH ditulis ke log / dikembalikan.
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  BinanceClient,
  buildCloseParams,
  cancelEntryOrder,
  cancelOrdersForEndedSignals,
  clientOrderIds,
  fetchAlgoFill,
  fetchEntryState,
  type BinanceError,
  type EndedCopyRow,
} from "../_shared/binance-orders.ts";

const BATCH_LIMIT = 50;
const STALE_SENDING_MINUTES = 5;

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
  binance_order_id: string | null;
  binance_sl_order_id: string | null;
  binance_tp_order_id: string | null;
  order_status: string | null;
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
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ ok: false, code: "config", error: "secret Supabase belum tersedia" }, 500);
  }
  const serviceClient = createClient(supabaseUrl, serviceRoleKey);

  const result = {
    ok: true,
    processed: 0,
    updated: 0,
    cancelled: 0,
    revoked_cancelled: 0,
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
  const { data: copies, error: copiesError } = await serviceClient
    .from("copies")
    .select("*")
    .in("order_status", ["sending", "sent", "partial", "filled", "replacing"])
    .order("synced_at", { ascending: true, nullsFirst: true })
    .limit(BATCH_LIMIT);
  if (copiesError || !copies) {
    return json({ ok: false, code: "db", error: "Gagal membaca salinan." }, 500);
  }
  const rows = copies as unknown as CopyRow[];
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
    .from("crypto_pairs").select("symbol,tick_size,step_size");
  const tickBySymbol = new Map<string, number>(
    ((pairs ?? []) as { symbol: string; tick_size: number }[]).map((p) => [p.symbol, p.tick_size]),
  );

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

  const endedRows: EndedCopyRow[] = [];
  const revokedEndedRows: EndedCopyRow[] = [];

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
        continue;
      }
      continue;
    }

    // (4) Salinan 'revoked' (Q3): batalkan paket bila entry masih NEW.
    if (row.status === "revoked") {
      if (!row.binance_order_id) continue;
      if (row.order_status === "filled" || row.order_status === "tp_hit" || row.order_status === "sl_hit") {
        continue;
      }
      const client = await getClient(row.follower_id);
      if (!client) {
        result.skipped_disconnected++;
        continue;
      }
      try {
        // R103b-fix3: entry ikut entry_type (stop = algo, limit =
        // reguler); SL/TP selalu algo.
        const entry = await fetchEntryState(client, sig.pair, Number(row.binance_order_id), sig.entry_type);
        if (entry.status === "FILLED") {
          await updateCopy(row.id, { order_status: "filled", binance_filled_qty: entry.executedQty });
          continue;
        }
        if (entry.status === "PARTIALLY_FILLED") {
          revokedEndedRows.push({
            copyId: row.id,
            symbol: sig.pair,
            entryOrderId: Number(row.binance_order_id),
            slOrderId: row.binance_sl_order_id ? Number(row.binance_sl_order_id) : null,
            tpOrderId: row.binance_tp_order_id ? Number(row.binance_tp_order_id) : null,
            orderStatus: "partial",
            filledQty: entry.executedQty,
            stopLoss: sig.stop_loss,
            takeProfit: sig.take_profit,
            tickSize,
            entryType: sig.entry_type,
          });
          continue;
        }
        const cancelOne = async (orderId: string | null) => {
          if (!orderId) return;
          try {
            await client.cancelAlgoOrder(Number(orderId));
          } catch (e) {
            if ((e as BinanceError).code !== -2011) throw e;
          }
        };
        await cancelOne(row.binance_sl_order_id);
        await cancelOne(row.binance_tp_order_id);
        await cancelEntryOrder(client, sig.pair, Number(row.binance_order_id), sig.entry_type);
        await updateCopy(row.id, { order_status: "cancelled" });
        result.revoked_cancelled++;
      } catch (e) {
        result.errors.push(row.id + ": " + (e as Error).message);
      }
      continue;
    }

    // (3) Cancel pass Q6 (backstop): sinyal berakhir + order masih NEW.
    if (["WIN", "LOSS", "CANCELLED", "EXPIRED"].includes(sig.status)
      && (row.order_status === "sent" || row.order_status === "partial")) {
      endedRows.push({
        copyId: row.id,
        symbol: sig.pair,
        entryOrderId: row.binance_order_id ? Number(row.binance_order_id) : null,
        slOrderId: row.binance_sl_order_id ? Number(row.binance_sl_order_id) : null,
        tpOrderId: row.binance_tp_order_id ? Number(row.binance_tp_order_id) : null,
        orderStatus: row.order_status,
        filledQty: row.binance_filled_qty,
        stopLoss: sig.stop_loss,
        takeProfit: sig.take_profit,
        tickSize,
        entryType: sig.entry_type,
      });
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
      const entry = await fetchEntryState(client, sig.pair, Number(row.binance_order_id), sig.entry_type);
      if (entry.status === "NEW") {
        // R103b parent fix: baris 'replacing' JANGAN ditimpa jadi
        // 'sent', karena klaim idempotensi replace di binance-send-order
        // hanya menerima 'replacing'; bila sync menimpa
        // di jendela antara update_copy dan panggilan replace, klaim
        // gagal 'not_replacing' dan edit gagal padahal order lama
        // masih jalan. Sentuh synced_at saja; pemulihan bila klien
        // mati di tengah replace tetap ada lewat tombol "Coba kirim
        // lagi" di ringkasan (canRetry mencakup 'replacing').
        if (row.order_status === "replacing") {
          await updateCopy(row.id, {});
        } else if (row.order_status !== "sent") {
          await updateCopy(row.id, { order_status: "sent" });
        } else {
          await updateCopy(row.id, {});
        }
        continue;
      }
      if (entry.status === "PARTIALLY_FILLED") {
        const filled = entry.executedQty;
        const closeSide = sig.direction === "BUY" ? "SELL" : "BUY";
        const ids = clientOrderIds(row.id, "adj" + String(Date.now()).slice(-4));
        let newSl: number | null = null;
        let newTp: number | null = null;
        // R103b-fix3: SL/TP selalu order algo.
        if (row.binance_sl_order_id) {
          try { await client.cancelAlgoOrder(Number(row.binance_sl_order_id)); } catch (e) {
            if ((e as BinanceError).code !== -2011) throw e;
          }
        }
        if (row.binance_tp_order_id) {
          try { await client.cancelAlgoOrder(Number(row.binance_tp_order_id)); } catch (e) {
            if ((e as BinanceError).code !== -2011) throw e;
          }
        }
        const close = buildCloseParams(sig.pair, closeSide, filled, sig.stop_loss, sig.take_profit, tickSize, ids);
        const sl = await client.placeAlgoOrder(close.sl);
        newSl = Number(sl.algoId);
        const tp = await client.placeAlgoOrder(close.tp);
        newTp = Number(tp.algoId);
        await updateCopy(row.id, {
          order_status: "partial",
          binance_filled_qty: filled,
          binance_sl_order_id: String(newSl),
          binance_tp_order_id: String(newTp),
        });
        continue;
      }
      if (entry.status === "FILLED") {
        let slHit = false;
        let tpHit = false;
        // R103b-fix3: SL/TP selalu order algo; terisi penuh =
        // order biasa hasil picuannya FILLED.
        if (row.binance_sl_order_id) {
          slHit = await fetchAlgoFill(client, sig.pair, Number(row.binance_sl_order_id));
        }
        if (row.binance_tp_order_id) {
          tpHit = await fetchAlgoFill(client, sig.pair, Number(row.binance_tp_order_id));
        }
        const patch: Record<string, unknown> = {
          order_status: slHit ? "sl_hit" : tpHit ? "tp_hit" : "filled",
          binance_filled_qty: entry.executedQty,
          filled_at: row.filled_at ?? new Date().toISOString(),
        };
        try {
          const risks = await client.getPositionRisk(sig.pair);
          const pos = risks.find((p) => Number(p.positionAmt ?? 0) !== 0);
          if (pos && pos.liquidationPrice) {
            patch.binance_liquidation_price = Number(pos.liquidationPrice);
          }
        } catch {
          // harga likuidasi opsional; jangan gagalkan sinkronisasi
        }
        await updateCopy(row.id, patch);
        continue;
      }
      if (entry.status === "CANCELED" || entry.status === "EXPIRED") {
        await updateCopy(row.id, { order_status: "cancelled" });
        continue;
      }
      if (entry.status === "REJECTED") {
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
        await updateCopy(copyId, mapPatch({ ...patch, orderStatus: rewriteStatus ?? patch.orderStatus }));
      });
      result.cancelled += outs.filter((o) => o.action === "cancelled" || o.action === "adjusted").length;
      for (const o of outs) {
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

  return json(result);
});

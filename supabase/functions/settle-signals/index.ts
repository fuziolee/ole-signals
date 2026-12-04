// OLE Signals - Edge Function settle-signals (Fase 3, diubah R103b).
// Dipanggil fetch-binance-prices tiap harga baru masuk (anon key), dan bisa
// dipanggil manual untuk pengujian. Seluruh logika ada di fungsi database
// settle_signals() (SECURITY DEFINER, hanya service_role): kedaluwarsa,
// aktivasi, penutupan, notifikasi, audit, recalc level.
//
// R103b (Q6): LANGSUNG setelah settle RPC, jalankan cancel pass untuk
// salinan yang sinyalnya baru berakhir (WIN/LOSS/CANCELLED/EXPIRED)
// dan order entry-nya masih NEW: batalkan entry + SL + TP di Binance.
// Entry PARTIALLY_FILLED: batalkan sisa entry + sesuaikan SL/TP ke
// kuantitas terisi (Q7). Entry FILLED: tempatkan dulu kaki SL/TP
// yang masih tertunda (R103b-fix4, opsi B), lalu JANGAN batalkan
// apa pun (Q9.2, posisi dibiarkan jalan berpelindung). Bila kaki
// tertunda gagal -2021 lagi, posisi ditutup di market (aksi
// "closed", status sl_hit/tp_hit).
// Query ini membersihkan diri sendiri: sesudah dibatalkan,
// order_status jadi 'cancelled_signal' sehingga putaran berikut tidak
// mengambilnya lagi; yang gagal batal tetap 'sent'/'partial' dan
// dicoba lagi putaran berikut (juga oleh binance-sync-orders sebagai
// backstop). Kegagalan cancel TIDAK menggagalkan hasil settle.
//
// Key/secret TIDAK PERNAH ditulis ke log / dikembalikan.
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  BinanceClient,
  cancelOrdersForEndedSignals,
  type EndedCopyRow,
} from "../_shared/binance-orders.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, content-type",
      },
    });
  }
  if (req.method !== "POST") {
    return json({ ok: false, error: "method harus POST" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ ok: false, error: "secret Supabase belum tersedia" }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);
  const { data, error } = await supabase.rpc("settle_signals");
  if (error) {
    return json({ ok: false, error: `settle_signals gagal: ${error.message}` }, 500);
  }

  // --- R103b Q6: cancel pass langsung (bukan pg_net, bukan sync loop) ---
  const cancelSummary = { checked: 0, cancelled: 0, closed: 0, cleaned: 0, left_running: 0, errors: [] as string[] };
  try {
    const { data: ended, error: endedError } = await supabase
      .from("copies")
      .select("id,signal_id,follower_id,order_status,binance_filled_qty,binance_order_id,binance_sl_order_id,binance_tp_order_id,signals!inner(pair,direction,stop_loss,take_profit,status,entry_type)")
      // R103b-fix7 (D6, backstop; SATU PAKET ATOMIK dengan split
      // helper tp_hit/sl_hit di cancelOrdersForEndedSignals): baris
      // yang sudah tertutup ikut dipilih supaya kaki lawannya
      // dibatalkan, bukan dibiarkan yatim.
      .in("order_status", ["sent", "partial", "filled", "replacing", "tp_hit", "sl_hit"])
      .not("binance_order_id", "is", null)
      .in("signals.status", ["WIN", "LOSS", "CANCELLED", "EXPIRED"])
      .limit(50);
    if (endedError) {
      cancelSummary.errors.push("baca salinan berakhir: " + endedError.message);
    } else if (ended && ended.length > 0) {
      cancelSummary.checked = ended.length;
      const { data: pairs } = await supabase
        .from("crypto_pairs").select("symbol,tick_size,step_size");
      const tickBySymbol = new Map<string, number>(
        ((pairs ?? []) as { symbol: string; tick_size: number }[]).map((p) => [p.symbol, p.tick_size]),
      );
      const stepBySymbol = new Map<string, number>(
        ((pairs ?? []) as { symbol: string; step_size: number }[]).map((p) => [p.symbol, p.step_size]),
      );
      const rows: EndedCopyRow[] = (ended as unknown as {
        id: string; follower_id: string; order_status: string; binance_filled_qty: number | null;
        binance_order_id: string; binance_sl_order_id: string | null; binance_tp_order_id: string | null;
        signals: { pair: string; direction: "BUY" | "SELL"; stop_loss: number; take_profit: number; status: string; entry_type: "stop" | "limit" };
      }[]).map((c) => ({
        copyId: c.id,
        symbol: c.signals.pair,
        closeSide: c.signals.direction === "BUY" ? "SELL" : "BUY",
        entryOrderId: Number(c.binance_order_id),
        slOrderId: c.binance_sl_order_id ? Number(c.binance_sl_order_id) : null,
        tpOrderId: c.binance_tp_order_id ? Number(c.binance_tp_order_id) : null,
        orderStatus: c.order_status,
        filledQty: c.binance_filled_qty,
        stopLoss: c.signals.stop_loss,
        takeProfit: c.signals.take_profit,
        tickSize: tickBySymbol.get(c.signals.pair) ?? 0.01,
        stepSize: stepBySymbol.get(c.signals.pair) ?? 0.001,
        entryType: c.signals.entry_type,
      }));
      const byFollower = new Map<string, EndedCopyRow[]>();
      const followerOf = new Map<string, string>();
      for (const c of ended as unknown as { id: string; follower_id: string }[]) {
        followerOf.set(c.id, c.follower_id);
      }
      for (const r of rows) {
        const fid = followerOf.get(r.copyId) ?? "";
        const group = byFollower.get(fid) ?? [];
        group.push(r);
        byFollower.set(fid, group);
      }
      for (const [followerId, group] of byFollower) {
        const { data: keyRows, error: keyError } = await supabase
          .rpc("read_binance_key", { p_follower_id: followerId });
        if (keyError || !keyRows || (keyRows as unknown[]).length === 0) {
          cancelSummary.errors.push(followerId + ": akun Binance tidak terhubung, cancel ditunda");
          continue;
        }
        const keyRow = (keyRows as { api_key: string; api_secret: string }[])[0];
        const client = new BinanceClient({ apiKey: keyRow.api_key, apiSecret: keyRow.api_secret });
        const outs = await cancelOrdersForEndedSignals(client, group, async (copyId, patch) => {
          await supabase.from("copies").update({
            order_status: patch.orderStatus,
            ...(patch.slOrderId !== undefined
              ? { binance_sl_order_id: patch.slOrderId == null ? null : String(patch.slOrderId) }
              : {}),
            ...(patch.tpOrderId !== undefined
              ? { binance_tp_order_id: patch.tpOrderId == null ? null : String(patch.tpOrderId) }
              : {}),
            synced_at: new Date().toISOString(),
          }).eq("id", copyId);
        });
        for (const o of outs) {
          if (o.action === "cancelled" || o.action === "adjusted") cancelSummary.cancelled++;
          else if (o.action === "closed") cancelSummary.closed++;
          else if (o.action === "cleaned") cancelSummary.cleaned++;
          else if (o.action === "left_running") cancelSummary.left_running++;
          else cancelSummary.errors.push(o.copyId + ": " + (o.detail ?? "cancel gagal"));
        }
      }
    }
  } catch (e) {
    cancelSummary.errors.push("cancel pass: " + (e as Error).message);
  }

  // R103b-fix13 (fix8-A4): satu baris log per pass yang melakukan
  // sesuatu (atau gagal), supaya aksi batal bisa diatribusikan.
  // Settle jalan tiap harga baru masuk, jadi pass kosong tidak di-log.
  if (cancelSummary.checked > 0 || cancelSummary.errors.length > 0) {
    console.log("settle cancel " + JSON.stringify({ ...cancelSummary, errors: cancelSummary.errors.slice(0, 5) }));
  }

  const base = (data ?? {}) as Record<string, unknown>;
  return json({ ...base, cancel: cancelSummary });
});

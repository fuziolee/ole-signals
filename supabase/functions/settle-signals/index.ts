// OLE Signals - Edge Function settle-signals (Fase 3, diubah R103b).
// Dipanggil fetch-binance-prices tiap harga baru masuk dengan header
// secret cron (R158); panggilan manual wajib header yang sama. Seluruh logika ada di fungsi database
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
import { createClient } from "jsr:@supabase/supabase-js@2.120.0";
import { cronSecretOk } from "../_shared/cron-auth.ts";
import {
  BinanceClient,
  cancelOrdersForEndedSignals,
  type EndedCopyRow,
} from "../_shared/binance-orders.ts";
import { ALLOWED_ORIGIN, foreignOriginResponse, supabaseFetch } from "../_shared/http.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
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
        "Access-Control-Allow-Headers": "authorization, content-type, x-cron-secret",
      },
    });
  }
  if (req.method !== "POST") {
    return json({ ok: false, error: "method harus POST" }, 405);
  }
  if (!(await cronSecretOk(req))) {
    return json({ ok: false, code: "unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return json({ ok: false, error: "secret Supabase belum tersedia" }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, { global: { fetch: supabaseFetch } });
  const { data, error } = await supabase.rpc("settle_signals");
  // R103b-fix14 (D3): cancel pass di bawah adalah jalur primer Q6 dan
  // TIDAK BOLEH bergantung pada suksesnya RPC settle. Dulu satu error
  // RPC melewatkan seluruh pass pada tick itu (return 500 di sini).
  // Kini error dicatat dan pass tetap jalan; base kosong bila RPC gagal.
  const settleError = error ? `settle_signals gagal: ${error.message}` : null;

  // --- R103b Q6: cancel pass langsung (bukan pg_net, bukan sync loop) ---
  const cancelSummary = { checked: 0, cancelled: 0, closed: 0, cleaned: 0, left_running: 0, rotated: 0, errors: [] as string[] };
  if (settleError) cancelSummary.errors.push(settleError);
  // R103b-fix14 (D1): seleksi DUA FASE. Dulu satu query limit 50 tanpa
  // order: baris tp_hit/sl_hit yang sudah bersih TIDAK PERNAH keluar
  // dari himpunan, sehingga baris 'sent' yang baru berakhir (order
  // live yang bisa terisi, kasus V8) bisa terpotong selamanya. Kini
  // fase 1 mengambil baris yang ordernya masih live dulu, fase 2
  // mengambil baris tertutup (fix7 D6: supaya kaki lawannya dibatalkan,
  // bukan dibiarkan yatim). Order synced_at ASC + onUpdate yang
  // menyentuh synced_at membuat baris berotasi.
  // R103b-fix54: klaim rotasi di atas SALAH untuk baris bersih fase 2.
  // onUpdate hanya dipanggil bila ada yang berubah, jadi baris tp_hit/
  // sl_hit yang sudah bersih (kaki lawan null, qty 0 atau null) dan
  // baris filled yang kedua kakinya tercatat TIDAK PERNAH memanggil
  // onUpdate, synced_at-nya beku, dan mereka menduduki 50 slot depan
  // fase 2 selamanya sehingga baris kotor segar tidak pernah masuk
  // batch. Maka fase 2 dipecah: 2A hanya baris kerja, 2B jalur yatim
  // dengan kuota sendiri, baris bersih tidak masuk seleksi mana pun.
  const ENDED_SELECT = "id,signal_id,follower_id,order_status,binance_filled_qty,binance_order_id,binance_sl_order_id,binance_tp_order_id,synced_at,signals!inner(pair,direction,stop_loss,take_profit,status,entry_type)";
  const fetchEndedPhase = async (statuses: string[]) => {
    const { data: phase, error: phaseError } = await supabase
      .from("copies")
      .select(ENDED_SELECT)
      .in("order_status", statuses)
      .not("binance_order_id", "is", null)
      .in("signals.status", ["WIN", "LOSS", "CANCELLED", "EXPIRED"])
      .order("synced_at", { ascending: true, nullsFirst: true })
      .limit(50);
    if (phaseError) throw new Error("baca salinan berakhir: " + phaseError.message);
    return (phase ?? []) as unknown[];
  };
  // R103b-fix54: fase 2 dipecah 2A/2B. 2A: empat seleksi sederhana
  // (tanpa or() bersarang) yang hanya mengambil baris dengan kerja
  // nyata; digabung di JS lalu diambil 50 tertua (synced_at ikut
  // di-select supaya gabungan bisa diurutkan). 2B: kandidat sapu
  // yatim (kaki lawan null + qty terisi) dengan kuota 10 per status
  // supaya tidak mendesak 2A. Kelas bersih (a) kaki lawan null + qty
  // null/0 dan kelas (c) filled kedua kaki tercatat tidak masuk
  // seleksi mana pun.
  const fetchEndedRows = async () => {
    const endedStatuses = ["WIN", "LOSS", "CANCELLED", "EXPIRED"];
    const run = async (q: PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
      const { data, error } = await q;
      if (error) throw new Error("baca salinan berakhir: " + error.message);
      return (data ?? []) as unknown[];
    };
    const base2A = () => supabase.from("copies").select(ENDED_SELECT)
      .not("binance_order_id", "is", null)
      .in("signals.status", endedStatuses);
    const laneByCopy = new Map<string, "2A" | "2B">();
    const [aTp, aSl, aFilA, aFilB] = await Promise.all([
      run(base2A().eq("order_status", "tp_hit").not("binance_sl_order_id", "is", null).order("synced_at", { ascending: true, nullsFirst: true }).limit(50)),
      run(base2A().eq("order_status", "sl_hit").not("binance_tp_order_id", "is", null).order("synced_at", { ascending: true, nullsFirst: true }).limit(50)),
      run(base2A().eq("order_status", "filled").is("binance_sl_order_id", null).order("synced_at", { ascending: true, nullsFirst: true }).limit(50)),
      run(base2A().eq("order_status", "filled").is("binance_tp_order_id", null).not("binance_sl_order_id", "is", null).order("synced_at", { ascending: true, nullsFirst: true }).limit(50)),
    ]);
    const merged2A = [...aTp, ...aSl, ...aFilA, ...aFilB]
      .sort((x, y) => {
        const sx = (x as { synced_at?: string | null }).synced_at;
        const sy = (y as { synced_at?: string | null }).synced_at;
        if (!sx && !sy) return 0;
        if (!sx) return -1;
        if (!sy) return 1;
        return sx < sy ? -1 : sx > sy ? 1 : 0;
      })
      .slice(0, 50);
    for (const c of merged2A) laneByCopy.set((c as { id: string }).id, "2A");
    const base2B = () => supabase.from("copies").select(ENDED_SELECT)
      .not("binance_order_id", "is", null)
      .not("binance_filled_qty", "is", null)
      .in("signals.status", endedStatuses);
    const [bTp, bSl] = await Promise.all([
      run(base2B().eq("order_status", "tp_hit").is("binance_sl_order_id", null).order("synced_at", { ascending: true, nullsFirst: true }).limit(10)),
      run(base2B().eq("order_status", "sl_hit").is("binance_tp_order_id", null).order("synced_at", { ascending: true, nullsFirst: true }).limit(10)),
    ]);
    // .gt() belum pernah dipakai di repo ini, jadi filter qty > 0
    // dilakukan di JS (baris qty 0 persis tetap bisa menghabiskan
    // slot 2B bila ada; tepi kecil yang didokumentasikan di plan).
    const rows2B = [...bTp, ...bSl].filter((c) => {
      const q = (c as { binance_filled_qty?: number | null }).binance_filled_qty;
      return q != null && q > 0;
    });
    for (const c of rows2B) laneByCopy.set((c as { id: string }).id, "2B");
    return { rows: [...merged2A, ...rows2B], laneByCopy };
  };
  try {
    let ended: unknown[] = [];
    let laneByCopy = new Map<string, "2A" | "2B">();
    let endedError: { message: string } | null = null;
    try {
      const phase1 = await fetchEndedPhase(["sent", "partial", "replacing"]);
      const phase2 = await fetchEndedRows();
      ended = [...phase1, ...phase2.rows];
      laneByCopy = phase2.laneByCopy;
    } catch (e) {
      endedError = { message: (e as Error).message };
    }
    if (endedError) {
      cancelSummary.errors.push("baca salinan berakhir: " + endedError.message);
    } else if (ended && ended.length > 0) {
      cancelSummary.checked = ended.length;
      const touchedIds: string[] = [];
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
          // R103b-fix54: kandidat 2B yang selesai bersih disentuh supaya
          // berotasi; failed TIDAK disentuh (tetap di depan, dicoba
          // lagi tick berikut).
          if (laneByCopy.get(o.copyId) === "2B" && (o.action === "cleaned" || o.action === "left_running")) touchedIds.push(o.copyId);
        }
      }
      // R103b-fix54: satu update massal, hanya synced_at. Bila gagal,
      // baris tetap di depan antrean dan dicoba lagi tick berikut.
      if (touchedIds.length > 0) {
        const { error: touchError } = await supabase.from("copies")
          .update({ synced_at: new Date().toISOString() })
          .in("id", touchedIds);
        if (touchError) {
          cancelSummary.errors.push("sentuh 2B gagal: " + touchError.message);
        } else {
          cancelSummary.rotated += touchedIds.length;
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
  return json({ ...base, ...(settleError ? { ok: false, settle_error: settleError } : {}), cancel: cancelSummary });
});

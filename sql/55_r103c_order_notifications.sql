-- ============================================================================
-- OLE Signals - sql/55_r103c_order_notifications.sql
-- Ronde R103c (notifikasi order Q17, SAJA):
--   1. Helper notify_order_event(p_copy_id, p_event, p_reason_code):
--      satu-satunya penulis notifikasi order (order_sent,
--      order_failed, order_filled, order_tp, order_sl). Dipanggil
--      Edge Function binance-send-order (terkirim/gagal) dan
--      binance-sync-orders (terisi/TP/SL kena) lewat RPC service_role.
--      Teks GENERIK (pair + arah saja, tanpa entry/SL/TP/notional/
--      leverage/orderId/angka profit); alasan gagal memakai allowlist
--      tetap, tidak pernah menggemakan pesan Binance. Idempotensi
--      satu notifikasi per jenis per (follower, sinyal); Rule Y:
--      order_tp/order_sl dilewati bila tp_sl sudah ada.
--   2. settle_signals() diganti: badan disalin dari sql/59
--      SELURUHNYA, kecuali SATU predikat Rule S bertanda "R103c"
--      pada insert tp_sl penyalin (lewati bila order_tp/order_sl
--      sudah ada untuk follower + sinyal). Selain itu IDENTIK.
--
-- TIDAK DIBANGUN di sini: statistik NET (ditolak user 2026-12-06),
-- perkiraan unrealized Q4 (dibatalkan user 2026-12-06), TP maker.
-- TIDAK ADA perubahan tabel notifications, TIDAK ADA kolom baru di
-- copies. Grant: helper HANYA service_role (lewat RPC SECURITY
-- DEFINER, tanpa grant INSERT tabel ke service_role); grant
-- settle_signals ditegaskan ulang seperti sql/59.
--
-- TIDAK ADA data seed, TIDAK ADA kunci/password di file ini.
-- ============================================================================

create or replace function public.settle_signals()
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_now timestamptz := now();
  v_fresh interval := interval '120 seconds';
  v_activated integer := 0;
  v_wins integer := 0;
  v_losses integer := 0;
  v_expired integer := 0;
  v_failures jsonb := '[]'::jsonb;
  v_stale_pairs text[] := '{}';
  v_sig record;
  v_is_win boolean;
  v_close_price numeric;
  v_profit numeric;
  v_points numeric;
  v_r numeric;
  v_hold integer;
  v_recalc jsonb;
  v_ok boolean;
  v_username text;
  v_title text;
  v_msg_trader text;
  v_msg_copy text;
  v_new public.signals%rowtype;
  v_fill_status text;
begin
  -- -------------------------------------------------------------------------
  -- 0. PENDING kedaluwarsa -> EXPIRED (tanpa notifikasi - itu Fase 5).
  --    Audit dicatat; kuota pair pulih otomatis (EXPIRED bukan terbuka).
  -- -------------------------------------------------------------------------
  with expired as (
    update public.signals
    set status = 'EXPIRED',
        closed_at = v_now,
        version = version + 1,
        updated_at = v_now
    where status = 'PENDING'
      and expires_at <= v_now
    returning *
  )
  insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
  select
    trader_id,
    'signal_expire',
    id,
    jsonb_build_object('id', id, 'status', 'PENDING'),
    to_jsonb(expired)
  from expired;
  get diagnostics v_expired = row_count;

  -- -------------------------------------------------------------------------
  -- 1. Aktivasi PENDING -> AKTIF (hanya mark SEGAR <= 120 detik; PENDING
  --    kedaluwarsa sudah diubah di langkah 0 sehingga tidak bisa aktif
  --    lagi). Cabang mengikuti entry_type (Ronde 35): LIMIT - BUY aktif
  --    bila mark <= entry, SELL bila mark >= entry; STOP - BUY aktif
  --    bila mark >= entry, SELL bila mark <= entry.
  -- -------------------------------------------------------------------------
  for v_sig in
    select s.*
    from public.signals s
    join public.binance_prices pr
      on pr.pair = s.pair
     and pr.fetched_at >= v_now - v_fresh
    where s.status = 'PENDING'
      and s.expires_at > v_now
      and (((s.entry_type = 'limit')
            and ((s.direction = 'BUY' and pr.mark_price <= s.entry)
              or (s.direction = 'SELL' and pr.mark_price >= s.entry)))
        or ((s.entry_type = 'stop')
            and ((s.direction = 'BUY' and pr.mark_price >= s.entry)
              or (s.direction = 'SELL' and pr.mark_price <= s.entry))))
    order by s.created_at
    for update of s skip locked
  loop
    v_ok := false;
    begin
      update public.signals
      set status = 'AKTIF',
          activated_at = v_now,
          version = version + 1,
          updated_at = v_now
      where id = v_sig.id
        and status = 'PENDING'
      returning * into v_new;
      if found then
        insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
        values (v_sig.trader_id, 'signal_activate', v_sig.id, to_jsonb(v_sig), to_jsonb(v_new));
        v_ok := true;
      end if;
    exception when others then
      v_failures := v_failures || jsonb_build_object(
        'signal_id', v_sig.id, 'stage', 'activate', 'error', sqlerrm);
    end;
    if v_ok then
      v_activated := v_activated + 1;
    end if;
  end loop;

  -- -------------------------------------------------------------------------
  -- 2. Penutupan AKTIF -> WIN / LOSS (termasuk yang baru diaktifkan di
  --    langkah 1 - putaran ini membaca ulang tabel, jadi sinyal yang baru
  --    AKTIF ikut dievaluasi dengan harga yang sama). Mark price yang
  --    sama tidak bisa menyentuh TP dan SL sekaligus (SL < entry < TP
  --    untuk BUY, TP < entry < SL untuk SELL).
  -- -------------------------------------------------------------------------
  for v_sig in
    select s.*, pr.mark_price as live_price
    from public.signals s
    join public.binance_prices pr
      on pr.pair = s.pair
     and pr.fetched_at >= v_now - v_fresh
    where s.status = 'AKTIF'
      and ((s.direction = 'BUY' and (pr.mark_price >= s.take_profit or pr.mark_price <= s.stop_loss))
        or (s.direction = 'SELL' and (pr.mark_price <= s.take_profit or pr.mark_price >= s.stop_loss)))
    order by s.created_at
    for update of s skip locked
  loop
    v_ok := false;
    begin
      -- Menang bila mark menyentuh TP ke arah trade; kalah bila SL.
      v_is_win := (v_sig.direction = 'BUY' and v_sig.live_price >= v_sig.take_profit)
        or (v_sig.direction = 'SELL' and v_sig.live_price <= v_sig.take_profit);
      -- R103b-fix13 (fix8-B): fill salinan paling awal mengalahkan
      -- sampel harga. Bila ada salinan yang order Binance-nya sudah
      -- terisi di TP/SL, putusan sinyal mengikuti fill itu, bukan
      -- sampel mark (kasus V4-1: sampel SL tapi salinan tp_hit
      -- tetap settle LOSS). Guard hanya menimpa ARAH putusan, bukan
      -- memicu tutup: sinyal tetap ditutup karena sampel menyentuh
      -- TP/SL (B5). filled_at NULL diurutkan terakhir; seri dipecah
      -- created_at salinan.
      select c.order_status into v_fill_status
      from public.copies c
      where c.signal_id = v_sig.id
        and c.order_status in ('tp_hit', 'sl_hit')
      order by c.filled_at asc nulls last, c.created_at asc
      limit 1;
      if v_fill_status is not null then
        v_is_win := (v_fill_status = 'tp_hit');
      end if;
      v_close_price := case when v_is_win then v_sig.take_profit else v_sig.stop_loss end;

      -- Fail-closed: sinyal crypto tanpa notional tidak bisa dinilai
      -- (profit akan $0 palsu). Sinyal tetap AKTIF + tercatat gagal.
      if v_sig.notional_usdt is null then
        raise exception 'notional_usdt kosong pada sinyal %', v_sig.id;
      end if;

      -- Profit crypto (rencana pasal 3.2 langkah 4): LONG WIN = notional
      -- x (TP - entry) / entry; LONG LOSS = -notional x (entry - SL) /
      -- entry; SHORT cermin. Ditulis sebagai |close - entry| / entry x
      -- notional dengan tanda WIN/LOSS (sama hasilnya karena close =
      -- TP/SL). r_value = profit / risiko (WIN = RR, LOSS = -1).
      -- profit_pips berisi POIN: (close - entry) / ukuran poin entry.
      v_profit := round(
        abs(v_close_price - v_sig.entry)
        / v_sig.entry
        * v_sig.notional_usdt, 2);
      if not v_is_win then
        v_profit := -v_profit;
      end if;
      v_points := round(
        (case when v_sig.direction = 'SELL' then -1 else 1 end)
        * (v_close_price - v_sig.entry)
        / public.crypto_point_size(v_sig.entry), 2);
      v_r := case when v_is_win then
          round(
            abs(v_sig.take_profit - v_sig.entry)
            / nullif(abs(v_sig.entry - v_sig.stop_loss), 0), 4)
        else -1 end;
      v_hold := greatest(0,
        floor(extract(epoch from (v_now - coalesce(v_sig.activated_at, v_sig.created_at))) / 60)
      )::integer;

      update public.signals
      set status = case when v_is_win then 'WIN' else 'LOSS' end,
          close_price = v_close_price,
          profit_usd = v_profit,
          profit_pips = v_points,
          r_value = v_r,
          holding_minutes = v_hold,
          closed_at = v_now,
          version = version + 1,
          updated_at = v_now
      where id = v_sig.id
        and status = 'AKTIF'
      returning * into v_new;

      if found then
        -- R103b-fix13 (fix8-B + V6): salinan TANPA order Binance
        -- (binance_order_id NULL: tidak pernah terkirim / kirim
        -- gagal) TIDAK PERNAH berdagang, jadi tidak boleh settle
        -- sebagai WIN/LOSS hasil trading (kasus V6: WIN +$50/+1R
        -- tanpa aktivitas Binance). Tandai closed + failed +
        -- never_sent; order_error lama yang nyata dipertahankan
        -- (jangan timpa). Sinyal itu sendiri tetap settle dari
        -- harga (panggilan trader; WIN V6 dibiarkan berdiri).
        -- R103b-phantom (V8): guard diperluas ke salinan
        -- R103b-phantom: order_status 'failed' APA PUN
        -- R103b-phantom: binance_order_id-nya. Kirim yang gagal bisa
        -- R103b-phantom: meninggalkan ID yang sudah ditulis sebelum
        -- R103b-phantom: penempatan (pola tulis-dulu fix6 D2; kasus
        -- R103b-phantom: V8: binance_order_id 1000000315821286,
        -- R103b-phantom: order_error 'unknown', Binance tidak
        -- R103b-phantom: mencatat trade). ID non-null BUKAN bukti
        -- R103b-phantom: pernah berdagang; penentunya order_status.
        -- Dijalankan SEBELUM update tutup umum di bawah, dengan
        -- filter status='copied' supaya hanya baris sinyal ini
        -- yang disentuh.
        update public.copies
        set status = 'closed',
            order_status = 'failed',
            order_error = coalesce(nullif(order_error, ''), 'never_sent')
        where signal_id = v_sig.id
          and status = 'copied'
          and (binance_order_id is null or order_status = 'failed');
        -- Salinan ikut tertutup (frontend membagi dari status sinyal).
        update public.copies
        set status = 'closed'
        where signal_id = v_sig.id and status = 'copied';

        insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
        values (v_sig.trader_id, 'signal_close', v_sig.id, to_jsonb(v_sig), to_jsonb(v_new));

        -- Notifikasi hasil ke trader + penyalin (tipe 'tp_sl' sudah
        -- dipetakan frontend). Pesan memakai @username, bukan nama.
        -- Hasil WIN/LOSS tetap publik (keputusan user).
        select username into v_username
        from public.traders where profile_id = v_sig.trader_id;
        v_username := coalesce(v_username, 'trader');
        v_title := case when v_is_win
          then 'Sinyal mencapai Take Profit'
          else 'Sinyal mencapai Stop Loss' end;
        v_msg_trader := '@' || v_username || ' ' || v_sig.pair || ' ' || v_sig.direction
          || case when v_is_win then ' mencapai Take Profit: +$' else ' mencapai Stop Loss: -$' end
          || to_char(abs(v_profit), 'FM999999990.00')
          || ' (' || case when v_is_win then '+' else '' end
          || to_char(v_r, 'FM999990.00') || 'R).';
        v_msg_copy := '@' || v_username || ' ' || v_sig.pair || ' ' || v_sig.direction
          || ' yang Anda salin'
          || case when v_is_win then ' mencapai Take Profit: +$' else ' mencapai Stop Loss: -$' end
          || to_char(abs(v_profit), 'FM999999990.00')
          || ' (' || case when v_is_win then '+' else '' end
          || to_char(v_r, 'FM999990.00') || 'R).';

        insert into public.notifications (user_id, type, title, message, signal_id)
        values (v_sig.trader_id, 'tp_sl', v_title, v_msg_trader, v_sig.id);

        insert into public.notifications (user_id, type, title, message, signal_id)
        select c.follower_id, 'tp_sl', v_title, v_msg_copy, v_sig.id
        from public.copies c
        where c.signal_id = v_sig.id
          and c.follower_id <> v_sig.trader_id
          -- R103b-phantom (V8): salinan yang tidak pernah berdagang
          -- R103b-phantom: tidak mendapat notifikasi hasil trading.
          -- R103b-phantom: Guard di atas sudah menandai semuanya
          -- R103b-phantom: sebagai 'failed' sebelum titik ini
          -- R103b-phantom: (never_sent lama + failed ber-ID baru),
          -- R103b-phantom: jadi satu predikat ini menutup keduanya.
          -- R103b-phantom: Notifikasi trader di atas TIDAK berubah
          -- R103b-phantom: (hasil WIN/LOSS tetap publik).
          and c.order_status <> 'failed'
          -- R103c (Rule S): satu notifikasi hasil per (follower,
          -- sinyal). Bila salinan ini sudah mendapat order_tp /
          -- order_sl dari sync (hasil order Binance milik follower),
          -- tp_sl sinyal dilewati: pesannya tentang "salinan Anda"
          -- akan menyesatkan bila hasil salinan dan hasil sinyal
          -- berbeda (whipsaw). Insert tp_sl trader di atas TIDAK
          -- berubah.
          and not exists (
            select 1 from public.notifications n
            where n.user_id = c.follower_id
              and n.signal_id = v_sig.id
              and n.type in ('order_tp', 'order_sl')
          );

        -- Terapkan ke saldo/level trader (gagal -> sinyal tetap AKTIF,
        -- blok exception di bawah mengembalikan subtransaksi ini).
        v_recalc := public.recalc_trader_progress(v_sig.trader_id, v_sig.id);
        if (v_recalc ->> 'ok') <> 'true' then
          raise exception 'recalc gagal: %', (v_recalc ->> 'code');
        end if;

        if v_is_win then
          v_wins := v_wins + 1;
        else
          v_losses := v_losses + 1;
        end if;
        v_ok := true;
      end if;
    exception when others then
      v_failures := v_failures || jsonb_build_object(
        'signal_id', v_sig.id, 'stage', 'close', 'error', sqlerrm);
    end;
  end loop;

  -- -------------------------------------------------------------------------
  -- 3. Pair terbuka yang mark-nya hilang/basi (info, bukan galat).
  -- -------------------------------------------------------------------------
  select coalesce(array_agg(distinct s.pair), '{}'::text[])
  into v_stale_pairs
  from public.signals s
  left join public.binance_prices pr
    on pr.pair = s.pair
   and pr.fetched_at >= v_now - v_fresh
  where s.status in ('PENDING', 'AKTIF')
    and pr.pair is null;

  insert into public.settlement_runs (summary)
  values (jsonb_build_object(
    'ok', true,
    'market', 'crypto',
    'run_at', v_now,
    'activated', v_activated,
    'wins', v_wins,
    'losses', v_losses,
    'expired', v_expired,
    'stale_pairs', to_jsonb(v_stale_pairs),
    'failures', v_failures
  ));

  return jsonb_build_object(
    'ok', true,
    'market', 'crypto',
    'run_at', v_now,
    'activated', v_activated,
    'wins', v_wins,
    'losses', v_losses,
    'expired', v_expired,
    'stale_pairs', to_jsonb(v_stale_pairs),
    'failures', v_failures
  );
end;
$func$;

-- Hak eksekusi: HANYA service_role (Edge Function). JANGAN beri grant ke
-- anon/authenticated - fungsi ini menulis saldo/level semua trader.
-- (CREATE OR REPLACE mempertahankan grant sql/43; ditegaskan ulang di
-- sini supaya file ini berdiri sendiri.)
revoke execute on function public.settle_signals() from public;
grant execute on function public.settle_signals() to service_role;

-- ============================================================================
-- R103c: notify_order_event, satu-satunya penulis notifikasi order.
-- Dipanggil Edge Function binance-send-order (terkirim/gagal) dan
-- binance-sync-orders (terisi/TP/SL kena) lewat RPC service_role.
-- Teks GENERIK (pair + arah saja); alasan gagal dari allowlist tetap.
-- TIDAK PERNAH raise: notifikasi bersifat best-effort, pemanggil
-- tidak boleh gagal karena notifikasi. Grant HANYA service_role.
-- ============================================================================
create or replace function public.notify_order_event(
  p_copy_id uuid,
  p_event text,
  p_reason_code text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_copy public.copies%rowtype;
  v_sig public.signals%rowtype;
  v_type text;
  v_title text;
  v_msg text;
  v_reason text;
begin
  -- Event -> type. Tidak dikenal: abaikan tanpa insert, tanpa raise.
  v_type := case p_event
    when 'sent' then 'order_sent'
    when 'failed' then 'order_failed'
    when 'filled' then 'order_filled'
    when 'tp' then 'order_tp'
    when 'sl' then 'order_sl'
    else null end;
  if v_type is null then
    return jsonb_build_object('ok', false, 'code', 'ignored');
  end if;

  select * into v_copy from public.copies where id = p_copy_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'notfound');
  end if;
  select * into v_sig from public.signals where id = v_copy.signal_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'notfound');
  end if;

  -- Idempotensi: satu notifikasi per jenis per (follower, sinyal).
  -- Aman karena satu salinan per (follower, sinyal) (unique
  -- constraint di copies, sql/50).
  if exists (
    select 1 from public.notifications n
    where n.user_id = v_copy.follower_id
      and n.signal_id = v_copy.signal_id
      and n.type = v_type
  ) then
    return jsonb_build_object('ok', true, 'code', 'skipped');
  end if;

  -- Rule Y: order_tp/order_sl dilewati bila tp_sl sudah ada untuk
  -- (follower, sinyal). Hasil sudah diberitakan lewat tp_sl.
  if v_type in ('order_tp', 'order_sl') and exists (
    select 1 from public.notifications n
    where n.user_id = v_copy.follower_id
      and n.signal_id = v_copy.signal_id
      and n.type = 'tp_sl'
  ) then
    return jsonb_build_object('ok', true, 'code', 'skipped');
  end if;

  -- Teks generik: pair + arah saja. Tanpa entry/SL/TP/notional/
  -- leverage/orderId/angka profit. Alasan gagal dari allowlist
  -- tetap, tidak pernah menggemakan pesan mentah Binance.
  if v_type = 'order_failed' then
    v_reason := case coalesce(p_reason_code, '')
      when 'insufficient_balance' then 'Saldo Binance tidak cukup untuk margin order ini.'
      when 'margin_insufficient' then 'Saldo margin Binance tidak cukup.'
      when 'not_connected' then 'Akun Binance belum terhubung.'
      when 'no_trade' then 'API key tidak mengizinkan trading.'
      when 'invalid_key' then 'API key Binance tidak valid.'
      when 'invalid_permissions' then 'API key tidak punya izin yang dibutuhkan.'
      when 'network' then 'Tidak bisa menghubungi Binance, coba lagi.'
      when 'rate_limit' then 'Binance membatasi permintaan, coba lagi sebentar.'
      when 'timestamp' then 'Gagal verifikasi permintaan ke Binance, coba lagi.'
      when 'signature' then 'Gagal verifikasi permintaan ke Binance, coba lagi.'
      when 'margin_type_blocked' then 'Pengaturan margin ditolak Binance.'
      when 'margin_type_rejected' then 'Pengaturan margin ditolak Binance.'
      when 'leverage_rejected' then 'Pengaturan leverage ditolak Binance.'
      when 'trigger_passed' then 'Harga sudah melewati trigger saat order dikirim.'
      when 'reduce_only_rejected' then 'Order pelindung ditolak Binance.'
      when 'risk' then 'Risiko salinan melebihi batas 1% saldo acuan.'
      when 'leverage' then 'Leverage melanggar batas keamanan.'
      when 'maxleverage' then 'Leverage melebihi batas pair ini.'
      when 'minnotional' then 'Ukuran salinan di bawah minimum pair ini.'
      when 'invalid' then 'Data salinan tidak valid.'
      when 'invalid_order' then 'Order ditolak Binance.'
      when 'order_rejected' then 'Order ditolak Binance.'
      when 'precision' then 'Order ditolak Binance.'
      when 'params_not_read' then 'Order ditolak Binance.'
      when 'algo_order_required' then 'Order ditolak Binance.'
      when 'order_not_found' then 'Order ditolak Binance.'
      when 'stale_sending' then 'Pengiriman order tidak selesai, coba kirim ulang.'
      else 'Order gagal terkirim, coba lagi.'
    end;
  end if;

  v_title := case v_type
    when 'order_sent' then 'Order terkirim ke Binance'
    when 'order_failed' then 'Order gagal terkirim'
    when 'order_filled' then 'Order terisi di Binance'
    when 'order_tp' then 'Take Profit kena di Binance'
    when 'order_sl' then 'Stop Loss kena di Binance'
  end;
  v_msg := v_sig.pair || ' ' || v_sig.direction || ': ' || case v_type
    when 'order_sent' then 'Salinan kamu terkirim ke Binance. Buka detail untuk melihat statusnya.'
    when 'order_failed' then 'Salinan kamu gagal terkirim ke Binance. ' || v_reason
    when 'order_filled' then 'Order salinan kamu terisi di Binance.'
    when 'order_tp' then 'Take Profit salinan kamu kena di Binance. Buka detail untuk melihat hasilnya.'
    when 'order_sl' then 'Stop Loss salinan kamu kena di Binance. Buka detail untuk melihat hasilnya.'
  end;

  insert into public.notifications (user_id, type, title, message, signal_id)
  values (v_copy.follower_id, v_type, v_title, v_msg, v_copy.signal_id);

  return jsonb_build_object('ok', true, 'code', 'inserted');
exception when others then
  return jsonb_build_object('ok', false, 'code', 'error', 'error', sqlerrm);
end;
$func$;

-- Hak eksekusi: HANYA service_role (Edge Function). JANGAN beri grant
-- ke anon/authenticated. TIDAK ADA grant INSERT langsung atas tabel
-- notifications ke service_role; penulisan lewat RPC ini.
revoke execute on function public.notify_order_event(uuid, text, text) from public;
grant execute on function public.notify_order_event(uuid, text, text) to service_role;

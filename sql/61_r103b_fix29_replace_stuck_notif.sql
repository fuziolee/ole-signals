-- OLE Signals: 61_r103b_fix29_replace_stuck_notif.sql
-- Ronde r103b-fix29 (notifikasi salinan macet, perintah user 2026-12-07).
-- Recreate notify_order_event = badan sql/55 + event baru 'replace_stuck'
-- (type 'order_replace_stuck'): notifikasi ke penyalin saat replace
-- salinannya gagal (salinan macet, berbeda dari sinyal yang sudah
-- diubah). Teks GENERIK (pair + arah saja, tanpa angka) + kalimat
-- tindakan yang dipetakan per kode failure (pola allowlist R103c).
-- Dedup per episode sinyal (updated_at), BUKAN selamanya seperti type
-- lain: edit baru memberi notifikasi lagi; salinan yang sudah macet
-- sebelum deploy tetap diberitahu di tick pertama. signal_edited
-- TIDAK diubah; settle_signals TIDAK disentuh; grant HANYA service_role.
-- JALANKAN SEKALI di SQL Editor (idempotent: create or replace).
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
  v_action text;
begin
  -- Event -> type. Tidak dikenal: abaikan tanpa insert, tanpa raise.
  v_type := case p_event
    when 'sent' then 'order_sent'
    when 'failed' then 'order_failed'
    when 'filled' then 'order_filled'
    when 'tp' then 'order_tp'
    when 'sl' then 'order_sl'
    when 'replace_stuck' then 'order_replace_stuck'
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
  -- constraint di copies, sql/50). KECUALI order_replace_stuck:
  -- type itu didedup per episode (lihat blok berikut), supaya edit
  -- baru memberi notifikasi lagi.
  if v_type <> 'order_replace_stuck' and exists (
    select 1 from public.notifications n
    where n.user_id = v_copy.follower_id
      and n.signal_id = v_copy.signal_id
      and n.type = v_type
  ) then
    return jsonb_build_object('ok', true, 'code', 'skipped');
  end if;

  -- R103b-fix29 (episode): order_replace_stuck didedup per episode
  -- sinyal, bukan selamanya. Episode = versi sinyal saat ini, diproksi
  -- updated_at: notifikasi episode lama dibuat sebelum edit terakhir
  -- (created_at < updated_at), notifikasi episode ini dibuat
  -- sesudahnya. Gerbang umur 90 detik di sync menjamin upaya replace
  -- pertama terjadi >= 90 detik sesudah edit, jadi batas ini aman.
  -- Salinan yang sudah macet sebelum deploy (belum ada notifikasi type
  -- ini) lolos di tick pertama sesudah deploy.
  if v_type = 'order_replace_stuck' and exists (
    select 1 from public.notifications n
    where n.user_id = v_copy.follower_id
      and n.signal_id = v_copy.signal_id
      and n.type = 'order_replace_stuck'
      and (v_sig.updated_at is null or n.created_at >= v_sig.updated_at)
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

  -- R103b-fix29: kalimat tindakan untuk order_replace_stuck, dipetakan
  -- per kode failure (pola allowlist yang sama dengan v_reason di atas).
  -- Satu teks untuk semua kode TIDAK MUNGKIN benar: arah perbaikan
  -- 'leverage' (turunkan leverage) salah untuk 'risk' (kecilkan ukuran)
  -- dan salah arah untuk 'insufficient_balance' (turunkan leverage
  -- justru menaikkan margin). Kode tanpa tindakan jelas jatuh ke
  -- default, yaitu arahan aman ke detail, bukan resep yang salah.
  -- Tanpa angka, tanpa kode mentah.
  if v_type = 'order_replace_stuck' then
    v_action := case coalesce(p_reason_code, '')
      when 'leverage' then 'Turunkan leverage salinan lewat "Ubah risiko", atau batalkan salinan lalu salin ulang dengan leverage yang lolos.'
      when 'maxleverage' then 'Turunkan leverage salinan lewat "Ubah risiko", atau batalkan salinan lalu salin ulang dengan leverage yang lolos.'
      when 'leverage_rejected' then 'Pengaturan leverage ditolak Binance. Turunkan leverage salinan lewat "Ubah risiko", atau batalkan salinan lalu salin ulang.'
      when 'risk' then 'Risiko salinan melebihi batas 1% saldo acuan. Kecilkan ukuran salinan lewat "Ubah risiko", atau batalkan salinan lalu salin ulang dengan ukuran yang lebih kecil.'
      when 'minnotional' then 'Ukuran salinan di bawah minimum pair ini. Besarkan ukuran salinan lewat "Ubah risiko", atau batalkan salinan lalu salin ulang dengan ukuran yang lebih besar.'
      when 'invalid' then 'Data salinan tidak valid. Periksa leverage salinan lewat "Ubah risiko", atau batalkan salinan lalu salin ulang.'
      when 'insufficient_balance' then 'Saldo Binance tidak cukup untuk margin. Tambah saldo Binance, atau kecilkan ukuran salinan lewat "Ubah risiko".'
      when 'margin_insufficient' then 'Saldo margin Binance tidak cukup. Tambah saldo Binance, atau kecilkan ukuran salinan lewat "Ubah risiko".'
      when 'no_trade' then 'API key tidak mengizinkan trading. Periksa izin API key Binance kamu.'
      when 'invalid_key' then 'API key Binance tidak valid. Periksa dan sambungkan ulang akun Binance kamu.'
      when 'invalid_permissions' then 'API key tidak punya izin yang dibutuhkan. Periksa dan sambungkan ulang akun Binance kamu.'
      when 'network' then 'Tidak bisa menghubungi Binance. Salinan akan dicoba lagi otomatis.'
      when 'margin_type_blocked' then 'Pengaturan margin ditolak Binance. Periksa posisi dan order terbuka di Binance, lalu coba lagi.'
      when 'margin_type_rejected' then 'Pengaturan margin ditolak Binance. Periksa posisi dan order terbuka di Binance, lalu coba lagi.'
      else 'Buka detail salinan untuk memeriksa statusnya.'
    end;
  end if;

  v_title := case v_type
    when 'order_sent' then 'Order terkirim ke Binance'
    when 'order_failed' then 'Order gagal terkirim'
    when 'order_filled' then 'Order terisi di Binance'
    when 'order_tp' then 'Take Profit kena di Binance'
    when 'order_sl' then 'Stop Loss kena di Binance'
    when 'order_replace_stuck' then 'Salinan belum mengikuti perubahan'
  end;
  v_msg := v_sig.pair || ' ' || v_sig.direction || ': ' || case v_type
    when 'order_sent' then 'Salinan kamu terkirim ke Binance. Buka detail untuk melihat statusnya.'
    when 'order_failed' then 'Salinan kamu gagal terkirim ke Binance. ' || v_reason
    when 'order_filled' then 'Order salinan kamu terisi di Binance.'
    when 'order_tp' then 'Take Profit salinan kamu kena di Binance. Buka detail untuk melihat hasilnya.'
    when 'order_sl' then 'Stop Loss salinan kamu kena di Binance. Buka detail untuk melihat hasilnya.'
    when 'order_replace_stuck' then 'Salinan kamu belum mengikuti perubahan terakhir. ' || v_action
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

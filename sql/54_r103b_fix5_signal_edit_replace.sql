-- ============================================================================
-- OLE Signals - sql/54_r103b_fix5_signal_edit_replace.sql
-- Ronde 103b-fix5 (Q2-A lengkap, perintah user 2026-12-02 23:24 WIB
-- diputuskan; cacat ditemukan uji live V2 2026-12-03 16:41 WIB).
--
-- ISI (salinan LENGKAP dua fungsi dari sql/52 + delta fix5; TIDAK ADA
-- perubahan lain -- parent/review WAJIB diff badan file ini terhadap
-- sql/52 dan membuktikan hanya delta di bawah yang berbeda):
--   (1) update_copy: langkah 16 menulis synced_at = now() saat
--       menandai 'replacing' (gerbang umur 90 detik sync).
--   (2) update_signal: (a) menolak perubahan pair/entry_type bila ada
--       salinan terkirim (kode 'pairtype'); (b) menandai salinan
--       terkirim jadi 'replacing' + synced_at = now() bila entry/SL/TP/
--       direction berubah (pemicu replace otomatis oleh sync).
--   Grant/revoke IDENTIK dengan sql/52 (authenticated saja).
--
-- YANG TIDAK DISENTUH: read_binance_key (tetap sql/52), copy_signal
-- (tetap sql/50), create_signal (tetap sql/46), settle_signals/view/
-- find_duplicate_original (tetap sql/43), save/disconnect_binance
-- (tetap sql/48), pg_cron binance-sync-1min (tetap sql/52).
-- R103c yang tadinya direncanakan sql/54 PINDAH ke sql/55.
--
-- TERAPKAN SETELAH 53. File ini satu Run (perkiraan ~28KB, batas ~40KB).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- (1) update_copy (salinan penuh sql/52 + delta fix5 langkah 16).
-- ---------------------------------------------------------------------------
create or replace function public.update_copy(
  p_copy_id uuid,
  p_notional_usdt numeric default null,
  p_leverage numeric default null,
  p_ref_balance_usd numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid;
  v_copy public.copies%rowtype;
  v_sig_id uuid;
  v_status text;
  v_pair text;
  v_entry numeric;
  v_stop_loss numeric;
  v_dup_flagged boolean;
  v_notional numeric;
  v_eff_notional numeric;
  v_leverage numeric;
  v_ref numeric;
  v_qty numeric;
  v_step numeric;
  v_min_notional numeric;
  v_max_leverage int;
  v_risk_usd numeric;
  v_sl_frac numeric;
  v_maint_margin numeric := 0.004;
  v_replace_required boolean := false;
begin
  -- 1. Login.
  v_actor := auth.uid();
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;

  -- 2. Salinan ada DAN milik pemanggil (pesan sama untuk keduanya,
  --    jangan bocorkan kepemilikan).
  select * into v_copy
    from public.copies c
    where c.id = p_copy_id and c.follower_id = v_actor;
  if not found then
    return public.api_error('notfound', 'Salinan tidak ditemukan.');
  end if;
  v_sig_id := v_copy.signal_id;

  -- 3. Sinyal sumber ada.
  select s.status, s.pair, s.entry, s.stop_loss, s.duplicate_flagged
    into v_status, v_pair, v_entry, v_stop_loss, v_dup_flagged
    from public.signals s where s.id = v_sig_id;
  if not found then
    return public.api_error('invalid', 'Sinyal tidak ditemukan.');
  end if;

  -- 4. Sinyal sumber masih PENDING (perintah user: edit hanya untuk
  --    order yang masih pending).
  if v_status <> 'PENDING' then
    return public.api_error('notpending', 'Sinyal sudah tidak PENDING, salinan tidak bisa diubah.');
  end if;

  -- 4b. Ronde 96: sinyal yang ditandai duplikat tidak bisa diedit
  --     (pertahanan lapis kedua; pencabutan seharusnya sudah menutup
  --     salinan sinyal yang ditandai).
  if coalesce(v_dup_flagged, false) then
    return public.api_error('duplicate', 'Sinyal ini ditandai duplikat dan salinannya tidak bisa diubah.');
  end if;

  -- 5. Status salinan harus 'copied' (closed / dicabut tidak bisa
  --    diubah; salinan AKTIF yang sinyalnya sudah jalan ikut tertolak
  --    di langkah 4 karena sinyalnya bukan PENDING lagi).
  if v_copy.status <> 'copied' then
    return public.api_error('notcopied', 'Salinan ini sudah tidak aktif, tidak bisa diubah.');
  end if;

  -- 5b. R103b (Q2): bila salinan sudah punya order Binance
  --     terkirim, edit = batalkan order lama + tempatkan ulang
  --     otomatis. Cabang ini hanya MENANDAI: nilai baru tetap
  --     disimpan di langkah 16, lalu client memanggil
  --     binance-send-order action 'replace' bila jawaban
  --     'replace_required' true. Bila posisi sudah terisi
  --     (partial/filled), edit DITOLAK di sini: posisi terbuka
  --     tidak bisa diganti levelnya lewat salinan; follower
  --     menutup posisinya di Binance sendiri (Q9 butir 1).
  if v_copy.binance_order_id is not null then
    if coalesce(v_copy.order_status, '') in ('partial', 'filled') then
      return public.api_error('order_filled', 'Posisi salinan ini sudah terisi di Binance; tutup posisinya di Binance sendiri bila ingin berhenti.');
    end if;
    if coalesce(v_copy.order_status, '') = 'sent' then
      v_replace_required := true;
    end if;
  end if;

  -- 6. Notional: NULL -> pertahankan tersimpan; bila diisi, tolak
  --    NaN/<=0 (pola sql/28:199, cermin copy_signal sql/50 langkah 6).
  if p_notional_usdt is null then
    v_notional := v_copy.notional_usdt;
  else
    if p_notional_usdt = 'NaN'::numeric or p_notional_usdt <= 0 then
      return public.api_error('invalid', 'Ukuran posisi (USDT) harus lebih dari 0.');
    end if;
    v_notional := p_notional_usdt;
  end if;
  if v_notional is null then
    return public.api_error('invalid', 'Ukuran posisi salinan tidak tersedia.');
  end if;

  -- 7. Leverage: NULL -> pertahankan tersimpan; bila diisi harus
  --    bilangan bulat >= 1 (cermin copy_signal sql/50 langkah 7).
  if p_leverage is null then
    v_leverage := v_copy.leverage;
  else
    if p_leverage = 'NaN'::numeric or p_leverage < 1
       or p_leverage <> trunc(p_leverage) then
      return public.api_error('invalid', 'Leverage harus bilangan bulat minimal 1.');
    end if;
    v_leverage := p_leverage;
  end if;
  if v_leverage is null then
    return public.api_error('invalid', 'Leverage salinan tidak tersedia.');
  end if;

  -- 8. Saldo acuan follower (Q9/Q11): NULL -> pertahankan tersimpan
  --    (lalu profil bila tersimpan NULL); bila diisi harus 100 sampai
  --    1.000.000 (cermin copy_signal sql/50 langkah 8).
  if p_ref_balance_usd is null then
    v_ref := v_copy.ref_balance_usd;
    if v_ref is null then
      select p.follower_ref_balance_usd into v_ref
        from public.profiles p where p.id = v_actor;
      v_ref := coalesce(v_ref, 10000);
    end if;
  else
    if p_ref_balance_usd = 'NaN'::numeric
       or p_ref_balance_usd < 100 or p_ref_balance_usd > 1000000 then
      return public.api_error(
        'invalid',
        'Saldo acuan minimal $100 dan maksimal $1.000.000.'
      );
    end if;
    v_ref := p_ref_balance_usd;
  end if;

  -- 9. Registry pair: min notional + step_size + maks leverage.
  select min_notional, step_size, max_leverage
    into v_min_notional, v_step, v_max_leverage
    from public.crypto_pairs where symbol = v_pair;

  -- 10. Notional efektif Q10: kuantitas dibulatkan ke BAWAH ke step_size,
  --     lalu notional efektif = qty x entry (dibulatkan ke sen). Bila
  --     registry tidak punya baris pair, pakai notional yang diminta apa
  --     adanya (fail-open, cermin copy_signal sql/50 langkah 10).
  if v_step is not null and v_step > 0 and v_entry is not null and v_entry > 0 then
    v_qty := floor(v_notional / v_entry / v_step) * v_step;
    v_eff_notional := round(v_qty * v_entry, 2);
  else
    v_eff_notional := v_notional;
  end if;
  if v_eff_notional is null or v_eff_notional <= 0 then
    return public.api_error(
      'minnotional',
      'Ukuran posisi terlalu kecil setelah dibulatkan ke step size '
      || v_pair || '.'
    );
  end if;

  -- 11. Risiko maksimal 1% SALDO ACUAN FOLLOWER per salinan (Q9; cermin
  --     copy_signal sql/50 langkah 11). Batas persis 1% DIIZINKAN.
  v_risk_usd := public.crypto_risk_usd(v_eff_notional, v_entry, v_stop_loss);
  if v_risk_usd is null then
    return public.api_error(
      'invalid',
      'Risiko tidak bisa dihitung untuk sinyal ini.'
    );
  end if;
  if v_risk_usd / v_ref > 0.01 then
    return public.api_error(
      'risk',
      'Risiko salinan ini $' || to_char(v_risk_usd, 'FM999999990.00')
      || ' melebihi 1% saldo acuan Anda ($'
      || to_char(v_ref * 0.01, 'FM999999990.00')
      || '). Perkecil ukuran posisi (USDT) atau naikkan saldo acuan.'
    );
  end if;

  -- 12. Minimum notional Binance per pair (Q18), dihitung pada notional
  --     EFEKTIF (Q10).
  if v_min_notional is not null and v_eff_notional < v_min_notional then
    return public.api_error(
      'minnotional',
      'Ukuran posisi efektif $' || to_char(v_eff_notional, 'FM999999990.00')
      || ' di bawah minimum ' || to_char(v_min_notional, 'FM999999990.00')
      || ' USDT untuk ' || v_pair || ' (setelah dibulatkan ke step size).'
    );
  end if;

  -- 13. Guard leverage < 1 / (jarak SL + m) (cermin copy_signal sql/50
  --     langkah 13; m = 0,004; pada batas persis ditolak).
  v_sl_frac := abs(v_entry - v_stop_loss) / v_entry;
  if v_leverage >= 1 / (v_sl_frac + v_maint_margin) then
    return public.api_error(
      'leverage',
      'Leverage ' || v_leverage::text || 'x membuat harga likuidasi jatuh '
      || 'di dalam stop loss. Turunkan leverage atau perketat stop loss.'
    );
  end if;

  -- 14. Maks leverage Binance per pair (cermin copy_signal sql/50
  --     langkah 14; NULL = belum diketahui, fail-open, guard 13 tetap
  --     jalan).
  if v_max_leverage is not null and v_leverage > v_max_leverage then
    return public.api_error(
      'maxleverage',
      'Leverage maksimal ' || v_max_leverage::text || 'x untuk ' || v_pair || '.'
    );
  end if;

  -- 15. Simpan saldo acuan ke profil (default salinan berikutnya) dalam
  --     transaksi yang sama dengan edit: atomic, gagal simpan = edit
  --     gagal.
  update public.profiles p
    set follower_ref_balance_usd = v_ref
    where p.id = v_actor;

  -- 16. Tulis edit (pengaman balapan: hanya baris milik pemanggil yang
  --     masih 'copied'; bila baris berubah di tengah jalan, tidak ada
  --     baris yang ter-update dan pemanggil mendapat 'notcopied').
  --     notional_usdt yang disimpan adalah notional EFEKTIF.
  update public.copies c
    set notional_usdt = v_eff_notional,
        leverage = v_leverage,
        ref_balance_usd = v_ref,
        order_status = case when v_replace_required then 'replacing' else c.order_status end,
        synced_at = case when v_replace_required then now() else c.synced_at end
    where c.id = p_copy_id and c.follower_id = v_actor
      and c.status = 'copied'
    returning * into v_copy;
  if not found then
    return public.api_error('notcopied', 'Salinan ini sudah tidak aktif, tidak bisa diubah.');
  end if;

  return jsonb_build_object(
    'ok', true, 'code', 'ok',
    'copy', jsonb_build_object(
      'id', v_copy.id, 'signal_id', v_copy.signal_id,
      'notional_usdt', v_copy.notional_usdt, 'leverage', v_copy.leverage,
      'ref_balance_usd', v_copy.ref_balance_usd,
      'status', v_copy.status,
      'created_at', v_copy.created_at
    ),
    'effective_notional_usd', v_copy.notional_usdt,
    'ref_balance_usd', v_copy.ref_balance_usd,
    'replace_required', v_replace_required
  );
end;
$func$;
comment on function public.update_copy(uuid, numeric, numeric, numeric) is
  'R103a-fix1 (ubah risiko salinan PENDING, perintah user 2026-12-03 07:48 WIB): SATU-SATUNYA jalur ubah risiko salinan untuk klien. Cek berurutan: login, salinan ada + milik sendiri (pesan sama bila tidak ada), sinyal ada, sinyal masih PENDING, tidak duplicate_flagged, status salinan copied, lalu validasi SAMA seperti copy_signal sql/50 langkah 6-14 (notional NULL = tersimpan, leverage NULL = tersimpan bulat >= 1, saldo acuan follower 100 sampai 1.000.000 NULL = tersimpan, notional efektif Q10 bulat ke BAWAH ke step_size, risiko maks 1% saldo acuan FOLLOWER, min notional pada efektif, guard likuidasi, maks leverage registry), simpan notional efektif + ref snapshot + update profil atomik. R103b (Q2, sql/52): cabang langkah 5b AKTIF: order ''sent'' -> nilai baru disimpan + order_status ''replacing'' + jawaban replace_required true (client memanggil binance-send-order action ''replace''); order ''partial''/''filled'' -> tolak ''order_filled''. TIDAK ada notifikasi baru (Q13). R103b-fix5 (Q2 lengkap, sql/54): langkah 16 menulis synced_at = now() saat menandai ''replacing'' supaya gerbang umur 90 detik di binance-sync-orders dihitung dari penandaan.';

-- Hak eksekusi update_copy: hanya pengguna login (authenticated).
revoke execute on function public.update_copy(uuid, numeric, numeric, numeric) from public;
grant execute on function public.update_copy(uuid, numeric, numeric, numeric) to authenticated;

-- ---------------------------------------------------------------------------
-- (2) update_signal (salinan penuh sql/52 + delta fix5 §2.6 + §2.1).
-- ---------------------------------------------------------------------------
create or replace function public.update_signal(
  p_signal_id uuid,
  p_pair text,
  p_direction text,
  p_entry numeric,
  p_stop_loss numeric,
  p_take_profit numeric,
  p_notional_usdt numeric,
  p_leverage numeric,
  p_entry_type text,
  p_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_trader public.traders%rowtype;
  v_old public.signals%rowtype;
  v_new public.signals%rowtype;
  v_progress public.trader_progress%rowtype;
  v_open_count integer;
  v_rr numeric;
  v_risk_usd numeric;
  v_ref_balance numeric;
  v_mark numeric;
  v_min_notional numeric;
  v_sl_frac numeric;
  v_max_leverage int;
  v_maint_margin constant numeric := 0.004;
  v_dist_points numeric;
  v_dup_id uuid;
  v_orig_trader_id uuid;
  v_margin_usd numeric;
  v_new_status text := 'PENDING';
begin
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;

  -- Ronde 72 (temuan S12-MAP-E-19): identitas trader HARUS dicek dulu,
  -- SEBELUM lock_trader_progress. Lock itu INSERT ke trader_progress
  -- dan gagal FK bila baris traders tidak ada (eksepsi mentah tanpa
  -- kode). Cermin create_signal langkah 1.
  select * into v_trader from public.traders where profile_id = v_actor;
  if not found then
    return public.api_error(
      'needusername',
      'Buat username trader terlebih dahulu sebelum memposting sinyal.'
    );
  end if;

  -- Kunci per-trader dulu (serialisasi), lalu kunci baris sinyal.
  select * into v_progress from public.lock_trader_progress(v_actor);
  -- Ronde 35: penyebut risiko adalah SALDO ACUAN LEVEL ref(level)
  -- (bukan saldo simulasi aktual), lihat create_signal.
  v_ref_balance := public.level_ref(v_progress.level);
  -- 2b. Masa jeda reset (Ronde 35): selama jeda trader tidak bisa
  --     posting atau mengubah sinyal. Akun demo dibebaskan (helper
  --     memakai reset_cooldown_until; demo selalu NULL di sana).
  if public.trader_in_reset_cooldown(v_actor) then
    return public.api_error(
      'resetcooldown',
      'Anda sedang dalam masa jeda reset sampai '
      || to_char((select reset_cooldown_until
                    from public.trader_progress
                    where trader_id = v_actor),
                 'DD Mon YYYY HH24:MI')
      || '.'
    );
  end if;

  select * into v_old
  from public.signals
  where id = p_signal_id
  for update;
  if not found then
    return public.api_error('invalid', 'Sinyal tidak ditemukan.');
  end if;
  if v_old.trader_id <> v_actor then
    return public.api_error('invalid', 'Sinyal tidak ditemukan.');
  end if;

  -- AC-EDIT-01: hanya PENDING yang bisa diubah. Status dicek ULANG saat
  -- permintaan masuk, di bawah kunci: aktivasi/pembatalan yang terjadi
  -- di antara buka-form dan simpan akan menolak di sini.
  if v_old.status <> 'PENDING' then
    return public.api_error(
      'notpending',
      'Sinyal sudah tidak dapat diubah (status: ' || v_old.status
      || '). Buka ulang sinyal dari daftar.'
    );
  end if;

  -- R9-4: sinyal yang sudah dibagikan terkunci dari edit, isi yang
  -- dibagikan tidak boleh diganti setelah dibagikan. (Batalkan tetap bisa
  -- lewat cancel_signal; itu menarik sinyal, bukan mengubah isinya.)
  if v_old.shared_at is not null then
    return public.api_error(
      'shared',
      'Sinyal ini sudah dibagikan, jadi tidak bisa diubah lagi.'
    );
  end if;

  -- AC-EDIT-06: perlindungan data basi (optimistic locking).
  if p_version is null or p_version <> v_old.version then
    return public.api_error(
      'conflict',
      'Sinyal sudah berubah sejak formulir dibuka. Buka ulang sinyal dari daftar.'
    );
  end if;

  -- R103b-fix5 (§2.6): pair / tipe entry TIDAK BOLEH berubah selama
  -- ada salinan yang sudah terkirim ke Binance. Paket lama hidup di
  -- pair lama, yang tidak tersimpan di mana pun (copies tidak punya
  -- kolom pair); entry_type lama menentukan endpoint batal (algo vs
  -- reguler). Mengubahnya membuat paket lama tidak bisa ditemukan
  -- atau dibatalkan -> orphan live. Trader yang mau ganti pair/type
  -- membatalkan sinyal lalu posting ulang. Tanpa salinan terkirim,
  -- perubahan tetap diizinkan seperti hari ini. 'replacing' ikut
  -- dihitung: baris itu juga punya paket live yang menunggu diganti.
  if (p_pair <> v_old.pair or p_entry_type <> v_old.entry_type)
     and exists (
       select 1 from public.copies c
       where c.signal_id = p_signal_id and c.status = 'copied'
         and c.binance_order_id is not null
         and coalesce(c.order_status, '') in ('sent', 'partial', 'filled', 'replacing')
     ) then
    return public.api_error(
      'pairtype',
      'Pair atau tipe entry tidak bisa diubah selama ada salinan yang sudah terkirim ke Binance. Batalkan sinyal lalu posting ulang.'
    );
  end if;

  -- Validasi field (sama seperti saat membuat).
  -- §12 bug #5: pair tidak dikenal -> kode 'pair'.
  if not public.is_allowed_pair(p_pair) then
    return public.api_error('pair', 'Pair tidak dikenal: ' || p_pair || '.');
  end if;
  if p_direction not in ('BUY', 'SELL') then
    return public.api_error('invalid', 'Arah harus BUY atau SELL.');
  end if;
  -- §12 bug #4: tolak NaN (uji `x = 'NaN'::numeric`, `x <> x` tidak
  -- berfungsi untuk numeric, lihat create_signal).
  if p_entry is null or p_entry = 'NaN'::numeric
     or p_stop_loss is null or p_stop_loss = 'NaN'::numeric
     or p_take_profit is null or p_take_profit = 'NaN'::numeric
     or p_entry <= 0 or p_stop_loss <= 0 or p_take_profit <= 0 then
    return public.api_error(
      'invalid', 'Entry, stop loss, dan take profit harus lebih dari 0.'
    );
  end if;
  if p_entry_type not in ('stop', 'limit') then
    return public.api_error('invalid', 'Tipe entry harus Stop atau Limit.');
  end if;
  if p_notional_usdt is null or p_notional_usdt = 'NaN'::numeric or p_notional_usdt <= 0 then
    return public.api_error('invalid', 'Ukuran posisi (USDT) harus lebih dari 0.');
  end if;
  if p_leverage is null or p_leverage = 'NaN'::numeric or p_leverage < 1
     or p_leverage <> trunc(p_leverage) then
    return public.api_error('invalid', 'Leverage harus bilangan bulat minimal 1.');
  end if;
  if (p_direction = 'BUY'
      and not (p_stop_loss < p_entry and p_entry < p_take_profit))
     or (p_direction = 'SELL'
      and not (p_take_profit < p_entry and p_entry < p_stop_loss)) then
    return public.api_error(
      'invalid',
      'Untuk BUY berlaku SL < entry < TP; untuk SELL berlaku TP < entry < SL.'
    );
  end if;

  -- AC-PAIR-02/03: batas dihitung di pair TUJUAN, TIDAK menghitung sinyal
  -- yang sedang diubah. Edit tanpa ganti pair tidak pernah terblokir
  -- (T-03); pindah ke pair yang sudah berisi 2 ditolak (T-02 / BUG-1).
  select count(*) into v_open_count
  from public.signals
  where trader_id = v_actor
    and pair = p_pair
    and status in ('PENDING', 'AKTIF')
    and id <> p_signal_id;
  if v_open_count >= 2 then
    return public.api_error(
      'pairlimit',
      'Pair ' || p_pair || ' sudah memiliki 2 sinyal terbuka. '
      || 'Pilih pair lain atau batalkan salah satu sinyal di pair itu.'
    );
  end if;

  -- Rasio risk:reward minimal 1:1.
  v_rr := abs(p_take_profit - p_entry) / abs(p_entry - p_stop_loss);
  if v_rr < 1 then
    return public.api_error(
      'rr',
      'Rasio risk:reward minimal 1:1. Perbesar target profit atau perketat stop loss.'
    );
  end if;

  -- Risiko maksimal 1% SALDO ACUAN LEVEL per trade (Ronde 35).
  if v_ref_balance is null or v_ref_balance <= 0 then
    return public.api_error(
      'risk', 'Saldo acuan level tidak tersedia untuk mengubah sinyal.'
    );
  end if;
  v_risk_usd := public.crypto_risk_usd(p_notional_usdt, p_entry, p_stop_loss);
  if v_risk_usd is null then
    return public.api_error(
      'invalid',
      'Risiko tidak bisa dihitung untuk sinyal ini.'
    );
  end if;
  if v_risk_usd / v_ref_balance > 0.01 then
    return public.api_error(
      'risk',
      'Risiko trade ini melebihi 1% saldo acuan level (maks. 1% per trade). '
      || 'Perkecil ukuran posisi (USDT) atau perketat stop loss.'
    );
  end if;

  -- Minimum notional Binance per pair (Q18).
  select min_notional into v_min_notional
  from public.crypto_pairs where symbol = p_pair;
  if v_min_notional is null then
    return public.api_error('pair', 'Pair tidak dikenal: ' || p_pair || '.');
  end if;
  if p_notional_usdt < v_min_notional then
    return public.api_error(
      'minnotional',
      'Ukuran posisi minimal ' || to_char(v_min_notional, 'FM999999990.00')
      || ' USDT untuk ' || p_pair || '.'
    );
  end if;

  -- Guard leverage < 1 / (jarak SL + m) (pasal 5.4; R102-fix m = 0,004; lihat create_signal).
  v_sl_frac := abs(p_entry - p_stop_loss) / p_entry;
  if p_leverage >= 1 / (v_sl_frac + v_maint_margin) then
    return public.api_error(
      'leverage',
      'Leverage terlalu tinggi untuk jarak SL ini: estimasi likuidasi '
      || 'jatuh di dalam stop loss. Turunkan leverage atau perketat '
      || 'stop loss.'
    );
  end if;

  -- 7c2. Maks leverage Binance per pair (R102, perintah user
  --      2026-12-01 07:48): dari registry crypto_pairs
  --      (leverageBracket, tier pertama). NULL = belum diketahui
  --      (belum ada yang menghubungkan key) -> lolos (fail-open);
  --      guard likuidasi 7c tetap jalan.
  select max_leverage into v_max_leverage
  from public.crypto_pairs where symbol = p_pair;
  if v_max_leverage is not null and p_leverage > v_max_leverage then
    return public.api_error(
      'maxleverage',
      'Maks leverage ' || p_pair || ' ' || v_max_leverage
      || 'x. Turunkan leverage.'
    );
  end if;

  -- Harga mark live (fail-closed) + tipe entry vs sisi harga.
  select mark_price into v_mark from public.crypto_price(p_pair);
  if v_mark is null then
    return public.api_error(
      'invalid',
      'Harga ' || p_pair || ' belum tersedia. Coba lagi sebentar.'
    );
  end if;
  if (p_entry_type = 'limit' and p_direction = 'BUY' and not (p_entry < v_mark))
     or (p_entry_type = 'limit' and p_direction = 'SELL' and not (p_entry > v_mark))
     or (p_entry_type = 'stop' and p_direction = 'BUY' and not (p_entry > v_mark))
     or (p_entry_type = 'stop' and p_direction = 'SELL' and not (p_entry < v_mark)) then
    return public.api_error(
      'entrytype',
      case when p_entry_type = 'limit' and p_direction = 'BUY'
        then 'Limit Long: entry harus di bawah harga sekarang.'
      when p_entry_type = 'limit' and p_direction = 'SELL'
        then 'Limit Short: entry harus di atas harga sekarang.'
      when p_entry_type = 'stop' and p_direction = 'BUY'
        then 'Stop Long: entry harus di atas harga sekarang.'
      else 'Stop Short: entry harus di bawah harga sekarang.'
      end
    );
  end if;

  -- Jarak entry PENDING MIN 20 POIN (Q4). Pengecekan ini diletakkan
  -- SEBELUM blok sentuhan AC-EDIT-07. Konsekuensi (cermin R60):
  -- edit ke entry == harga persis DITOLAK (jarak 0 < 20 poin), jadi
  -- edit TIDAK PERNAH lagi mengaktifkan langsung. Blok sentuhan di
  -- bawah tetap ada di kode tapi tidak terjangkau lewat edit;
  -- settlement tetap mengaktifkan PENDING normal saat harga
  -- menyentuh entry.
  v_dist_points := public.crypto_pending_distance_points(p_pair, p_entry, v_mark);
  if v_dist_points is null then
    return public.api_error(
      'invalid',
      'Harga ' || p_pair || ' belum tersedia. Coba lagi sebentar.'
    );
  end if;
  if v_dist_points < 20 then
    return public.api_error(
      'distance',
      'Entry terlalu dekat dengan harga sekarang (min 20 poin). Jauhkan entry dari harga saat ini.'
    );
  end if;
  if (p_entry_type = 'limit'
      and ((p_direction = 'BUY' and v_mark <= p_entry)
        or (p_direction = 'SELL' and v_mark >= p_entry)))
     or (p_entry_type = 'stop'
      and ((p_direction = 'BUY' and v_mark >= p_entry)
        or (p_direction = 'SELL' and v_mark <= p_entry))) then
    v_new_status := 'AKTIF';
  end if;

  -- Ronde 96: deteksi duplikat dihitung ulang tiap edit (cermin langkah
  -- 7f create_signal). Bila cocok, flag ditulis ulang di UPDATE di bawah;
  -- bila tidak cocok lagi, flag DIBERSIHKAN (duplicate_of NULL).
  v_dup_id := public.find_duplicate_original(
    p_pair, p_direction, p_entry, p_stop_loss, p_take_profit, p_notional_usdt, p_signal_id);

  -- Simpan. created_at / expires_at TIDAK disentuh: masa kedaluwarsa 3 hari
  -- tetap dihitung sejak pertama diposting (AC-EDIT-05 / BUG-2).
  -- entry_type kini EKSPLISIT dari trader (bukan hasil infer).
  v_margin_usd := p_notional_usdt / p_leverage;
  update public.signals set
    pair = p_pair,
    direction = p_direction,
    entry = p_entry,
    stop_loss = p_stop_loss,
    take_profit = p_take_profit,
    lot_size = null,
    notional_usdt = p_notional_usdt,
    leverage = p_leverage,
    margin_usd = v_margin_usd,
    entry_type = p_entry_type,
    duplicate_of = v_dup_id,
    duplicate_flagged = (v_dup_id is not null),
    status = v_new_status,
    activated_at = case when v_new_status = 'AKTIF' then now()
                        else v_old.activated_at end,
    version = v_old.version + 1,
    updated_at = now()
  where id = p_signal_id
  returning * into v_new;

  -- Audit (AC-GEN-06): sebelum & sesudah.
  insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
  values (v_actor, 'signal_update', v_new.id, to_jsonb(v_old), to_jsonb(v_new));

  -- Ronde 96: bila edit ini MENANDAI sinyal (transisi false -> true),
  -- tandai semua salinan yang sudah ada sebagai 'revoked' + beri tahu
  -- penyalin yang dicabut + beri tahu trader asli. R103b (Q3): baris
  -- TIDAK dihapus (dulu delete) supaya id order Binance tetap ada
  -- untuk dibatalkan sync loop dan salinan tetap tampil sebagai
  -- riwayat. Blok ini SEBELUM AC-EDIT-08 supaya penyalin yang dicabut
  -- TIDAK mendapat dua notifikasi (edit + cabut): AC-EDIT-08 kini
  -- menyaring status = 'copied' sehingga baris 'revoked' tidak ikut.
  -- Bila sudah flagged dan tetap flagged, TIDAK ada notifikasi ulang.
  -- Bila flag CLEAR, salinan yang sudah dicabut TIDAK dipulihkan.
  if (not coalesce(v_old.duplicate_flagged, false)) and v_dup_id is not null then
    insert into public.notifications (user_id, type, title, message, signal_id)
    select c.follower_id, 'dupflag', 'Salinan Anda dicabut',
      'Salinan Anda dicabut karena sinyalnya ditandai duplikat.', p_signal_id
    from public.copies c
    where c.signal_id = p_signal_id and c.follower_id <> v_actor;
    update public.copies set status = 'revoked'
    where signal_id = p_signal_id and status = 'copied';
    select o.trader_id into v_orig_trader_id
    from public.signals o where o.id = v_dup_id;
    if v_orig_trader_id is not null and v_orig_trader_id <> v_actor then
      insert into public.notifications (user_id, type, title, message, signal_id)
      values (v_orig_trader_id, 'dupflag', 'Sinyal mirip dengan sinyal Anda',
        '@' || coalesce(v_trader.username, 'trader') || ' memposting sinyal yang mirip dengan sinyal Anda.',
        p_signal_id);
    end if;
  end if;

  -- R103b-fix5 (Q2-A lengkap): trader mengedit sinyal PENDING ->
  -- salinan yang ordernya sudah terkirim ditandai 'replacing'
  -- supaya binance-sync-orders (loop 1 menit, service_role)
  -- membatalkan paket lama + menempatkan ulang di level baru.
  -- Trader tidak bisa memanggil replace sendiri (ownership
  -- binance-send-order menolak non-follower), jadi penandaan
  -- server-side ini satu-satunya pemicu. Hanya bila level benar
  -- berubah (entry/SL/TP/direction); edit yang hanya mengubah
  -- notional/leverage sinyal tidak memicu replace (nilai itu
  -- tidak dipakai salinan). 'sent' = ganti paket penuh;
  -- 'partial'/'filled' = ganti SL/TP saja (cabang (12a)
  -- send-order). 'sending' dikecualikan (balapan, lihat §5.2
  -- plan fix5); 'failed'/NULL dikecualikan (tidak ada paket
  -- live). Salinan yang baru dicabut Q3 (status 'revoked')
  -- dikecualikan oleh filter status = 'copied' di bawah.
  -- synced_at = now() memulai gerbang umur 90 detik sync.
  update public.copies set order_status = 'replacing',
    synced_at = now()
  where signal_id = p_signal_id and status = 'copied'
    and binance_order_id is not null
    and order_status in ('sent', 'partial', 'filled')
    and (p_entry is distinct from v_old.entry
      or p_stop_loss is distinct from v_old.stop_loss
      or p_take_profit is distinct from v_old.take_profit
      or p_direction is distinct from v_old.direction);

  -- AC-EDIT-08: beri tahu follower yang sudah menyalin sinyal ini.
  -- Ronde 79 (keputusan user B + hapus sufiks): notifikasi baru SELALU
  -- generik, tanpa pair, arah, atau entry. Trader berbayar (L5+ dengan
  -- harga) memakai pesan terkunci untuk semua penyalin; trader gratis
  -- memakai pesan generik biasa. Sufiks AKTIF DIHAPUS total (cabang mati
  -- sejak R60, lihat langkah 7c). Notifikasi lama TIDAK diubah.
  insert into public.notifications (user_id, type, title, message, signal_id)
  select
    c.follower_id,
    'signal_edited',
    'Sinyal yang Anda salin diubah',
    case
      when coalesce(v_progress.level, 1) >= 5
        and coalesce(v_trader.subscription_price_usd, 0) > 0
      then '@' || coalesce(v_trader.username, 'trader') || ' mengubah sinyal yang Anda salin (berlangganan untuk melihat detailnya).'
      else '@' || coalesce(v_trader.username, 'trader') || ' mengubah sinyal yang Anda salin.'
    end,
    v_new.id
  from public.copies c
  where c.signal_id = v_new.id and c.follower_id <> v_actor
    and c.status = 'copied';

  return jsonb_build_object(
    'ok', true, 'code', 'ok', 'signal', public.signal_to_jsonb(v_new)
  );
end;
$func$;

-- Hak eksekusi update_signal: hanya pengguna login (authenticated).
revoke execute on function public.update_signal(uuid, text, text, numeric, numeric, numeric, numeric, numeric, text, integer) from public;
grant execute on function public.update_signal(uuid, text, text, numeric, numeric, numeric, numeric, numeric, text, integer) to authenticated;

-- Verifikasi (jalankan terpisah, sesudah apply file):
-- select proname, pg_get_function_identity_arguments(oid) from pg_proc where proname in ('update_copy', 'update_signal');
-- select count(*) from public.copies where order_status = 'replacing';

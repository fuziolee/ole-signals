-- ============================================================================
-- OLE Signals - sql/51_r103a_fix1_update_copy.sql
-- Ronde 103a-fix1 (ubah risiko salinan PENDING, perintah user 2026-12-03
-- 07:48 WIB).
--
-- ISI: RPC BARU update_copy(p_copy_id, p_notional_usdt, p_leverage,
-- p_ref_balance_usd) SECURITY DEFINER: follower mengubah USDT + leverage
-- + saldo acuan salinannya sendiri selama sinyal sumber masih PENDING dan
-- status salinan 'copied'. Validasi SAMA seperti copy_signal sql/50
-- langkah 6-14 (notional, leverage, ref 100..1000000, registry, efektif
-- Q10 bulat ke BAWAH, risiko maks 1% saldo acuan FOLLOWER, min notional
-- pada efektif, guard likuidasi, maks leverage). Simpan notional EFEKTIF
-- + ref snapshot + update profil atomik (default berikutnya). TANPA
-- notifikasi baru (Q13).
--
-- YANG TIDAK DISENTUH: copy_signal (tetap sql/50), create/update_signal
-- (tetap sql/46), settle_signals/view/find_duplicate_original (tetap
-- sql/43). Pair/arah/entry/SL/TP sinyal sumber TIDAK diubah (edit hanya
-- mengubah risiko salinan).
--
-- R103b (Q2): bila salinan sudah punya order Binance (kolom order_* dari
-- sql/52), edit harus membatalkan order lama + menempatkan ulang
-- otomatis. Di R103a kolom itu BELUM ADA, jadi langkah 5b di bawah lolos
-- dengan komentar eksplisit; R103b menambahkan cabang di sana.
--
-- TERAPKAN SETELAH 50. File kecil, satu Run di SQL Editor.
-- ============================================================================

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

  -- 5b. R103b (Q2): bila salinan sudah punya order Binance (kolom
  --     order_* dari sql/52), edit = batalkan order lama + tempatkan
  --     ulang otomatis di fungsi pengirim. Di R103a kolom itu BELUM
  --     ADA dan belum ada order yang bisa dikirim, jadi langkah ini
  --     lolos; R103b menambahkan cabang di sini (cermin copy_signal
  --     yang juga akan memanggil pengirim).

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
        ref_balance_usd = v_ref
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
    'ref_balance_usd', v_copy.ref_balance_usd
  );
end;
$func$;
comment on function public.update_copy(uuid, numeric, numeric, numeric) is
  'R103a-fix1 (ubah risiko salinan PENDING, perintah user 2026-12-03 07:48 WIB): SATU-SATUNYA jalur ubah risiko salinan untuk klien. Cek berurutan: login, salinan ada + milik sendiri (pesan sama bila tidak ada), sinyal ada, sinyal masih PENDING, tidak duplicate_flagged, status salinan copied, lalu validasi SAMA seperti copy_signal sql/50 langkah 6-14 (notional NULL = tersimpan, leverage NULL = tersimpan bulat >= 1, saldo acuan follower 100 sampai 1.000.000 NULL = tersimpan, notional efektif Q10 bulat ke BAWAH ke step_size, risiko maks 1% saldo acuan FOLLOWER, min notional pada efektif, guard likuidasi, maks leverage registry), simpan notional efektif + ref snapshot + update profil atomik. R103b (Q2): tambah cabang langkah 5b bila salinan sudah punya order Binance (kolom order_* sql/52): batalkan + tempatkan ulang otomatis. TIDAK ada notifikasi baru (Q13).';

-- ---------------------------------------------------------------------------
-- Hak eksekusi RPC: hanya pengguna login (authenticated). Publik anon
-- tidak boleh memanggil fungsi tulis (pola sql/50, fungsi BARU).
-- ---------------------------------------------------------------------------
revoke execute on function public.update_copy(uuid, numeric, numeric, numeric) from public;
grant execute on function public.update_copy(uuid, numeric, numeric, numeric) to authenticated;

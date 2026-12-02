-- ============================================================================
-- OLE Signals - sql/50_r103a_copy_dialog.sql
-- Ronde 103a (dialog Salin + saldo acuan follower Q8/Q9/Q10/Q11, keputusan
-- user 2026-12-02 23:38-23:56 WIB dan 2026-12-03 00:00 WIB).
--
-- ISI: (1) profiles.follower_ref_balance_usd (default $10.000, 100 sampai
-- 1.000.000); (2) copies.ref_balance_usd (snapshot per salinan, NULL untuk
-- salinan lama); (3) copy_signal DIPERLUAS: parameter leverage + saldo
-- acuan, notional efektif Q10 (bulat ke BAWAH ke step_size), cek risiko
-- 1% terhadap saldo acuan FOLLOWER (bukan saldo acuan level trader), guard
-- likuidasi + maks leverage registry, simpan saldo acuan ke profiles
-- secara atomic. TIDAK ada notifikasi baru (Q13).
--
-- YANG TIDAK DISENTUH: create_signal/update_signal (tetap sql/46),
-- settle_signals/view/find_duplicate_original (tetap sql/43), notifikasi
-- tp_sl yang sudah ada, paywall, kuota, expiry.
--
-- TERAPKAN SETELAH 49. File kecil, satu Run di SQL Editor.
-- 50 menggantikan copy_signal dari 43. JANGAN terapkan ulang sql/43
-- sesudah 50 (43 akan mengembalikan copy_signal lama tanpa leverage,
-- tanpa saldo acuan, tanpa pembulatan efektif).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Skema: saldo acuan follower + snapshot per salinan.
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column if not exists follower_ref_balance_usd numeric(12, 2)
    not null default 10000
    check (follower_ref_balance_usd between 100 and 1000000);
comment on column public.profiles.follower_ref_balance_usd is
  'R103a (Q8/Q9): saldo acuan follower, dipakai sebagai penyebut batas risiko 1% saat menyalin. Default $10.000, min $100, maks $1.000.000. Diatur follower di dialog Salin; disimpan sebagai default salinan berikutnya. Bukan saldo Binance (self-declared); peringatan bila melebihi saldo Binance terhubung ada di pre-flight R103b.';

alter table public.copies
  add column if not exists ref_balance_usd numeric(12, 2);
comment on column public.copies.ref_balance_usd is
  'R103a (Q9): snapshot saldo acuan follower saat menyalin. Salinan lama tidak dihitung ulang. NULL untuk salinan sebelum R103a.';

-- ---------------------------------------------------------------------------
-- 2. copy_signal diperluas: salinan sql/43 dengan parameter leverage +
--    saldo acuan, notional efektif Q10, dan cek risiko terhadap saldo
--    acuan follower. DROP dulu: CREATE OR REPLACE tidak bisa mengubah
--    daftar parameter (pola sql/43:435).
-- ---------------------------------------------------------------------------
drop function if exists public.copy_signal(uuid, numeric);

create or replace function public.copy_signal(
  p_signal_id uuid,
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
  v_trader_id uuid;
  v_status text;
  v_pair text;
  v_entry numeric;
  v_stop_loss numeric;
  v_notional_source numeric;
  v_leverage_source numeric;
  v_notional numeric;
  v_eff_notional numeric;
  v_leverage numeric;
  v_ref numeric;
  v_qty numeric;
  v_step numeric;
  v_copy public.copies%rowtype;
  v_dup_flagged boolean;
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

  -- 2. Sinyal ada (tanpa lock_trader_progress, itu kunci tulis trader;
  --    salinan adalah tulis follower).
  select s.trader_id, s.status, s.pair, s.entry, s.stop_loss,
         s.notional_usdt, s.leverage, s.duplicate_flagged
    into v_trader_id, v_status, v_pair, v_entry, v_stop_loss,
         v_notional_source, v_leverage_source, v_dup_flagged
    from public.signals s where s.id = p_signal_id;
  if not found then
    return public.api_error('invalid', 'Sinyal tidak ditemukan.');
  end if;

  -- 3. Hanya PENDING yang bisa disalin.
  if v_status <> 'PENDING' then
    return public.api_error('notpending', 'Hanya sinyal PENDING yang bisa disalin.');
  end if;

  -- 4. Tidak terkunci (helper sql/30; fail-closed bila NULL).
  if coalesce(public.signal_locked_for(v_trader_id, v_status), true) then
    return public.api_error('locked', 'Sinyal terkunci (Level 5+ berbayar).');
  end if;

  -- 4b. Ronde 96: sinyal yang ditandai duplikat tidak bisa disalin.
  if coalesce(v_dup_flagged, false) then
    return public.api_error('duplicate', 'Sinyal ini ditandai duplikat dan tidak bisa disalin.');
  end if;

  -- 5. Duplikat: sukses idempoten dengan baris yang sudah ada.
  select * into v_copy
    from public.copies c
    where c.follower_id = v_actor and c.signal_id = p_signal_id;
  if found then
    return jsonb_build_object(
      'ok', true, 'code', 'ok', 'duplicate', true,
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
  end if;

  -- 6. Notional: NULL -> pakai notional sinyal sumber; bila diisi, tolak
  --    NaN/<=0 (pola sql/28:199).
  if p_notional_usdt is null then
    v_notional := v_notional_source;
  else
    if p_notional_usdt = 'NaN'::numeric or p_notional_usdt <= 0 then
      return public.api_error('invalid', 'Ukuran posisi (USDT) harus lebih dari 0.');
    end if;
    v_notional := p_notional_usdt;
  end if;
  if v_notional is null then
    return public.api_error('invalid', 'Ukuran posisi sinyal sumber tidak tersedia.');
  end if;

  -- 7. Leverage salinan: NULL -> leverage sumber; bila diisi harus
  --    bilangan bulat >= 1.
  if p_leverage is null then
    v_leverage := v_leverage_source;
  else
    if p_leverage = 'NaN'::numeric or p_leverage < 1
       or p_leverage <> trunc(p_leverage) then
      return public.api_error('invalid', 'Leverage harus bilangan bulat minimal 1.');
    end if;
    v_leverage := p_leverage;
  end if;
  if v_leverage is null then
    return public.api_error('invalid', 'Leverage sinyal sumber tidak tersedia.');
  end if;

  -- 8. Saldo acuan follower (Q9/Q11): NULL -> nilai tersimpan di profil
  --    (default $10.000); bila diisi harus 100 sampai 1.000.000.
  if p_ref_balance_usd is null then
    select p.follower_ref_balance_usd into v_ref
      from public.profiles p where p.id = v_actor;
    v_ref := coalesce(v_ref, 10000);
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
  --     adanya (fail-open, cermin maks leverage NULL di create_signal).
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

  -- 11. Risiko maksimal 1% SALDO ACUAN FOLLOWER per salinan (Q9; rumus
  --     crypto sama seperti create_signal sql/46 langkah 7, penyebutnya
  --     saja berbeda: saldo acuan follower, bukan saldo acuan level).
  --     Batas persis 1% DIIZINKAN (1% adalah maksimum, bukan nilai wajib).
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

  -- 13. Guard leverage < 1 / (jarak SL + m) (cermin create_signal sql/46
  --     langkah 7c; m = 0,004; pada batas persis ditolak).
  v_sl_frac := abs(v_entry - v_stop_loss) / v_entry;
  if v_leverage >= 1 / (v_sl_frac + v_maint_margin) then
    return public.api_error(
      'leverage',
      'Leverage ' || v_leverage::text || 'x membuat harga likuidasi jatuh '
      || 'di dalam stop loss. Turunkan leverage atau perketat stop loss.'
    );
  end if;

  -- 14. Maks leverage Binance per pair (cermin sql/46 langkah 7c2;
  --     NULL = belum diketahui, fail-open, guard 13 tetap jalan).
  if v_max_leverage is not null and v_leverage > v_max_leverage then
    return public.api_error(
      'maxleverage',
      'Leverage maksimal ' || v_max_leverage::text || 'x untuk ' || v_pair || '.'
    );
  end if;

  -- 15. Simpan saldo acuan ke profil (default salinan berikutnya) dalam
  --     transaksi yang sama dengan salinan: atomic, gagal simpan =
  --     konfirmasi gagal.
  update public.profiles p
    set follower_ref_balance_usd = v_ref
    where p.id = v_actor;

  -- 16. Tulis (balapan dua request: on conflict do nothing, lalu baca
  --     barisnya, yang kalah balapan mendapat duplicate idempoten).
  --     notional_usdt yang disimpan adalah notional EFEKTIF.
  insert into public.copies (follower_id, signal_id, notional_usdt, leverage, ref_balance_usd)
  values (v_actor, p_signal_id, v_eff_notional, v_leverage, v_ref)
  on conflict (follower_id, signal_id) do nothing
  returning * into v_copy;
  if not found then
    select * into v_copy
      from public.copies c
      where c.follower_id = v_actor and c.signal_id = p_signal_id;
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
comment on function public.copy_signal(uuid, numeric, numeric, numeric) is
  'R103a (dialog Salin, Q8/Q9/Q10/Q11): SATU-SATUNYA jalur salin sinyal untuk klien. Cek berurutan: login, sinyal ada, PENDING, tidak terkunci, tidak duplikat, duplikat idempoten, notional valid (NULL = notional sumber), leverage valid (NULL = leverage sumber, bulat >= 1), saldo acuan follower 100 sampai 1.000.000 (NULL = tersimpan di profil, default 10000; disimpan ke profil secara atomic), notional efektif Q10 (bulat ke BAWAH ke step_size), risiko maks 1% saldo acuan FOLLOWER, min notional pada efektif, guard likuidasi, maks leverage registry. Salin sendiri diizinkan. TIDAK ada notifikasi baru (Q13).';

-- ---------------------------------------------------------------------------
-- Hak eksekusi RPC: hanya pengguna login (authenticated). Publik anon
-- tidak boleh memanggil fungsi tulis (pola sql/03:895-896, fungsi BARU,
-- grant lama tidak berlaku otomatis; DROP di atas menghapus grant
-- overload lama, jadi grant di sini WAJIB ada).
-- ---------------------------------------------------------------------------
revoke execute on function public.copy_signal(uuid, numeric, numeric, numeric) from public;
grant execute on function public.copy_signal(uuid, numeric, numeric, numeric) to authenticated;

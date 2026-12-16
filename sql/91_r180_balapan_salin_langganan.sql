-- OLE Signals: 91_r180_balapan_salin_langganan.sql
-- R180: kunci balapan (audit Fase 7 NV6).
--
-- 1. Salin vs batal/edit: copy_signal_internal membaca sinyal tanpa
--    kunci, sedangkan cancel_signal/update_signal/settle mengunci
--    baris sinyal FOR UPDATE. Salin yang membaca PENDING tepat
--    sebelum batal bisa tetap tercatat sesudah sinyal CANCELLED
--    (tanpa notifikasi batal), dan salin di tengah edit memvalidasi
--    risiko dari entry/SL lama serta luput dari antrean ganti order.
--    Perbaikan: baca sinyal FOR SHARE. Kunci bersama ini menahan
--    penulis sampai transaksi salin selesai, dan salin yang datang
--    belakangan menunggu penulis lalu membaca baris terbaru.
--    Badan fungsi disalin persis dari sql/63, delta hanya langkah 2.
--    JANGAN terapkan ulang sql/63 sesudah file ini.
--
-- 2. Aktivasi langganan ganda: subscriptions tidak punya unique
--    (follower_id, trader_id). subscribe_free, activate_paid_
--    subscription, dan grant_subscription sama-sama cek-lalu-tulis,
--    jadi dua aktivasi bersamaan bisa membuat dua baris aktif
--    (klik ganda gratis, dua pembayaran, gratis vs berbayar).
--    Perbaikan: advisory lock transaksi per pasangan follower-trader
--    diambil SEBELUM cek baris aktif di ketiga jalur. Aktivasi kedua
--    menunggu, lalu melihat baris pertama: gratis menjawab already,
--    berbayar menumpuk 30 hari dari tanggal habis (perilaku
--    perpanjangan yang memang disengaja), admin memperbarui baris
--    yang sama. Badan ketiga fungsi disalin persis dari sql/89,
--    sql/70, dan sql/62; delta hanya panggilan kunci.
--    JANGAN terapkan ulang sql/62/70/89 sesudah file ini tanpa
--    membawa kunci ini.
--
-- Idempoten: aman dijalankan ulang. Tanpa perubahan klien.

-- Kunci pasangan langganan: satu-satunya definisi kunci advisory
-- aktivasi. Hanya dipanggil dari fungsi SECURITY DEFINER di bawah.
create or replace function public.subscription_pair_lock(
  p_follower_id uuid,
  p_trader_id uuid
)
returns void
language sql
security definer
set search_path = public
as $func$
  select pg_advisory_xact_lock(hashtextextended(
    'ole_sub_' || p_follower_id::text || '_' || p_trader_id::text, 0));
$func$;
comment on function public.subscription_pair_lock(uuid, uuid) is
  'R180: advisory lock transaksi per pasangan follower-trader untuk serialisasi aktivasi langganan (subscribe_free, activate_paid_subscription, grant_subscription).';
revoke execute on function public.subscription_pair_lock(uuid, uuid) from public;
revoke execute on function public.subscription_pair_lock(uuid, uuid) from anon;
revoke execute on function public.subscription_pair_lock(uuid, uuid) from authenticated;
grant execute on function public.subscription_pair_lock(uuid, uuid) to service_role;

create or replace function public.copy_signal_internal(
  p_follower_id uuid,
  p_signal_id uuid,
  p_notional_usdt numeric default null,
  p_leverage numeric default null,
  p_ref_balance_usd numeric default null,
  p_origin text default 'manual',
  p_save_ref_balance boolean default true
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
  -- 1. Actor dari parameter (R104a delta a): fan-out berjalan sebagai
  --    service_role tanpa JWT follower, jadi auth.uid() tidak bisa
  --    dipakai di sini.
  v_actor := p_follower_id;
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;

  -- 1b. Cek peran (R104a delta a): pemanggil ber-JWT (authenticated)
  --    hanya boleh menyalin untuk dirinya sendiri; service_role
  --    (auth.uid() NULL) boleh untuk follower mana pun. Tanpa cek ini,
  --    grant ke service_role akan membuka jalur salin untuk orang lain.
  if auth.uid() is not null and auth.uid() <> v_actor then
    return public.api_error('forbidden', 'Salinan ini bukan milik Anda.');
  end if;

  -- 2. Sinyal ada. R180: FOR SHARE mengunci baris sinyal sampai
  --    transaksi salin selesai. Batal/edit/settle mengambil kunci
  --    tulis baris yang sama, jadi keduanya terserialkan: salin yang
  --    datang belakangan menunggu lalu membaca status/harga TERBARU
  --    (batal = ditolak notpending, edit = validasi risiko memakai
  --    entry/SL baru), dan batal/edit yang datang belakangan menunggu
  --    salinan tercatat sehingga notifikasi batal dan antrean
  --    ganti order edit selalu melihat salinan ini.
  select s.trader_id, s.status, s.pair, s.entry, s.stop_loss,
         s.notional_usdt, s.leverage, s.duplicate_flagged
    into v_trader_id, v_status, v_pair, v_entry, v_stop_loss,
         v_notional_source, v_leverage_source, v_dup_flagged
    from public.signals s where s.id = p_signal_id
    for share;
  if not found then
    return public.api_error('invalid', 'Sinyal tidak ditemukan.');
  end if;

  -- 3. Hanya PENDING yang bisa disalin.
  if v_status <> 'PENDING' then
    return public.api_error('notpending', 'Hanya sinyal PENDING yang bisa disalin.');
  end if;

  -- 4. Tidak terkunci (helper sql/30; fail-closed bila NULL).
  --    R104a delta b: pembaca paywall adalah v_actor secara eksplisit
  --    (service_role tidak punya auth.uid()).
  if coalesce(public.signal_locked_for(v_trader_id, v_status, v_actor), true) then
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
        'origin', v_copy.origin,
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
  --     R104a delta c: hanya bila p_save_ref_balance. Fan-out memanggil
  --     dengan false: saldo acuan auto per trader TIDAK BOLEH menimpa
  --     default manual follower di profil.
  if p_save_ref_balance then
    update public.profiles p
      set follower_ref_balance_usd = v_ref
      where p.id = v_actor;
  end if;

  -- 16. Tulis (balapan dua request: on conflict do nothing, lalu baca
  --     barisnya, yang kalah balapan mendapat duplicate idempoten).
  --     notional_usdt yang disimpan adalah notional EFEKTIF.
  --     R104a delta d: simpan origin pemanggil ('manual'/'auto').
  insert into public.copies (follower_id, signal_id, notional_usdt, leverage, ref_balance_usd, origin)
  values (v_actor, p_signal_id, v_eff_notional, v_leverage, v_ref, p_origin)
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
      'origin', v_copy.origin,
      'status', v_copy.status,
      'created_at', v_copy.created_at
    ),
    'effective_notional_usd', v_copy.notional_usdt,
    'ref_balance_usd', v_copy.ref_balance_usd
  );
end;
$func$;
comment on function public.copy_signal_internal(uuid, uuid, numeric, numeric, numeric, text, boolean) is
  'R104a + R180 (kunci FOR SHARE baris sinyal, balapan salin vs batal/edit terserialkan): SATU-SATUNYA badan salin sinyal (dipakai manual + auto). Badan sql/50 dipindah persis; delta: (a) actor dari parameter p_follower_id + cek peran 1b (JWT hanya untuk diri sendiri, service_role untuk siapa pun); (b) signal_locked_for dipanggil dengan pembaca eksplisit v_actor; (c) simpan saldo acuan ke profil hanya bila p_save_ref_balance (fan-out false); (d) insert + kolom origin; (e) kembalian json tambah origin. Urutan cek, pesan, dan ambang tetap sql/50.';
revoke execute on function public.copy_signal_internal(uuid, uuid, numeric, numeric, numeric, text, boolean) from public;
grant execute on function public.copy_signal_internal(uuid, uuid, numeric, numeric, numeric, text, boolean) to service_role;

create or replace function public.activate_paid_subscription(
  p_follower_id uuid,
  p_trader_id uuid,
  p_price_usd numeric,
  p_ticket_id uuid default null,
  p_ledger_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_sub public.subscriptions;
  v_period_start timestamptz;
  v_ends timestamptz;
  v_earning public.trader_earnings;
begin
  -- R180: serialkan aktivasi per pasangan follower-trader sebelum
  -- cek baris aktif. Dua pembayaran bersamaan menjadi perpanjangan
  -- menumpuk 30+30 hari di satu baris, bukan dua baris aktif.
  perform public.subscription_pair_lock(p_follower_id, p_trader_id);
  select * into v_sub from public.subscriptions
  where follower_id = p_follower_id and trader_id = p_trader_id
    and status = 'active'
  order by ends_at desc
  limit 1
  for update;
  if found and v_sub.ends_at > now() then
    v_period_start := v_sub.ends_at;
  else
    v_period_start := now();
  end if;
  v_ends := v_period_start + interval '30 days';
  if found then
    update public.subscriptions
    set price_usd = p_price_usd, ends_at = v_ends, updated_at = now()
    where id = v_sub.id
    returning * into v_sub;
  else
    insert into public.subscriptions
      (follower_id, trader_id, price_usd, status, started_at, ends_at)
    values (p_follower_id, p_trader_id, p_price_usd, 'active', now(), v_ends)
    returning * into v_sub;
  end if;
  insert into public.trader_earnings (
    trader_id, follower_id, subscription_id, ticket_id, ledger_id,
    gross_usdt, trader_share_usdt, platform_share_usdt,
    earned_from, earned_until)
  values (
    p_trader_id, p_follower_id, v_sub.id, p_ticket_id, p_ledger_id,
    p_price_usd, round(p_price_usd * 0.8, 6),
    p_price_usd - round(p_price_usd * 0.8, 6),
    v_period_start, v_ends)
  returning * into v_earning;
  insert into public.notifications (user_id, type, title, message)
  values (p_follower_id, 'subscription', 'Langganan aktif',
    'Langganan berbayar Anda aktif sampai '
      || to_char(v_ends at time zone 'Asia/Jakarta', 'DD Mon YYYY HH24:MI')
      || ' WIB.');
  return jsonb_build_object(
    'subscription_id', v_sub.id,
    'started_at', v_sub.started_at,
    'ends_at', v_sub.ends_at,
    'period_start', v_period_start,
    'earning_id', v_earning.id,
    'trader_share_usdt', v_earning.trader_share_usdt,
    'platform_share_usdt', v_earning.platform_share_usdt);
end;
$func$;
revoke execute on function public.activate_paid_subscription(uuid, uuid, numeric, uuid, uuid) from public;
grant execute on function public.activate_paid_subscription(uuid, uuid, numeric, uuid, uuid) to service_role;

create or replace function public.subscribe_free(p_trader_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid;
  v_trader public.traders;
  v_level integer;
  v_sub public.subscriptions%rowtype;
  v_ends timestamptz;
begin
  v_actor := auth.uid();
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;
  if p_trader_id is null then
    return public.api_error('invalid', 'Trader wajib dipilih.');
  end if;
  if p_trader_id = v_actor then
    return public.api_error('self', 'Trader tidak bisa berlangganan ke diri sendiri.');
  end if;
  -- R180: serialkan aktivasi per pasangan sebelum cek langganan
  -- aktif, cermin activate_paid_subscription. Klik ganda bersamaan
  -- menghasilkan satu langganan + satu jawaban already.
  perform public.subscription_pair_lock(v_actor, p_trader_id);
  if not exists (
    select 1 from public.profiles
    where id = v_actor and username is not null
  ) then
    return public.api_error('username_required',
      'Buat username follower terlebih dahulu.');
  end if;
  select * into v_trader from public.traders where profile_id = p_trader_id;
  if not found then
    return public.api_error('notfound', 'Trader tidak ditemukan.');
  end if;
  if public.trader_in_reset_cooldown(p_trader_id) then
    return public.api_error('cooldown',
      'Trader sedang jeda reset, langganan baru ditutup sementara.');
  end if;
  v_level := coalesce(
    (select level from public.trader_progress where trader_id = p_trader_id), 1);
  if coalesce(v_trader.subscription_price_usd, 0) > 0
     and (v_level >= 5 or coalesce(v_trader.is_demo, false)) then
    return public.api_error('paid',
      'Trader ini berbayar, berlangganan lewat dialog pembayaran.');
  end if;

  -- Sudah berlangganan aktif (gratis maupun berbayar): tidak diubah,
  -- tidak diturunkan, tidak ditumpuk.
  select * into v_sub from public.subscriptions s
  where s.follower_id = v_actor
    and s.trader_id = p_trader_id
    and s.status = 'active'
    and s.ends_at > now()
  order by s.ends_at desc
  limit 1;
  if found then
    return jsonb_build_object(
      'ok', true, 'code', 'already',
      'subscription_id', v_sub.id,
      'price_usd', v_sub.price_usd,
      'ends_at', v_sub.ends_at);
  end if;

  v_ends := now() + interval '30 days';
  update public.subscriptions s
    set price_usd = 0,
        status = 'active',
        ends_at = v_ends,
        updated_at = now()
    where s.id = (
      select s2.id from public.subscriptions s2
      where s2.follower_id = v_actor
        and s2.trader_id = p_trader_id
        and s2.status = 'active'
      order by s2.ends_at desc
      limit 1)
    returning * into v_sub;
  if not found then
    insert into public.subscriptions
      (follower_id, trader_id, price_usd, status, ends_at)
    values (v_actor, p_trader_id, 0, 'active', v_ends)
    returning * into v_sub;
  end if;

  insert into public.notifications (user_id, type, title, message)
  values (v_actor, 'subscription', 'Langganan aktif',
    'Langganan gratis Anda ke @' || coalesce(v_trader.username, 'trader')
    || ' aktif sampai '
    || to_char(v_ends at time zone 'Asia/Jakarta', 'DD Mon YYYY HH24:MI')
    || ' WIB.');

  return jsonb_build_object(
    'ok', true, 'code', 'ok',
    'subscription_id', v_sub.id,
    'price_usd', v_sub.price_usd,
    'ends_at', v_sub.ends_at);
end;
$func$;
comment on function public.subscribe_free(uuid) is
  'R175 + R180 (kunci pasangan anti aktivasi ganda): langganan gratis 30 hari ke trader gratis (harga kosong/0 atau di bawah Level 5 bukan demo). Syarat username follower, bukan diri sendiri, trader tidak jeda reset. Langganan aktif yang sudah ada tidak diubah.';
revoke execute on function public.subscribe_free(uuid) from public;
revoke execute on function public.subscribe_free(uuid) from anon;
grant execute on function public.subscribe_free(uuid) to authenticated;

create or replace function public.grant_subscription(
  p_follower_id uuid,
  p_trader_id uuid,
  p_price_usd numeric,
  p_ends_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid;
  v_is_admin boolean;
  v_sub public.subscriptions%rowtype;
begin
  v_actor := auth.uid();
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;
  select exists (
    select 1 from public.profiles p where p.id = v_actor and p.is_admin
  ) into v_is_admin;
  if not coalesce(v_is_admin, false) then
    return public.api_error('forbidden', 'Hanya admin yang bisa mengisi langganan.');
  end if;
  if p_follower_id is null or p_trader_id is null then
    return public.api_error('invalid', 'Follower dan trader wajib diisi.');
  end if;
  if p_follower_id = p_trader_id then
    return public.api_error('invalid', 'Trader tidak bisa berlangganan ke diri sendiri.');
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_follower_id) then
    return public.api_error('invalid', 'Follower tidak ditemukan.');
  end if;
  if not exists (select 1 from public.traders t where t.profile_id = p_trader_id) then
    return public.api_error('invalid', 'Trader tidak ditemukan.');
  end if;
  if p_price_usd is null or p_price_usd = 'NaN'::numeric or p_price_usd < 0 then
    return public.api_error('invalid', 'Harga langganan tidak boleh negatif.');
  end if;
  if p_ends_at is null or p_ends_at <= now() then
    return public.api_error('invalid', 'Tanggal berakhir langganan harus di masa depan.');
  end if;

  -- R180: kunci pasangan yang sama dengan jalur aktivasi lain.
  perform public.subscription_pair_lock(p_follower_id, p_trader_id);
  update public.subscriptions s
    set price_usd = p_price_usd,
        ends_at = p_ends_at,
        status = 'active',
        updated_at = now()
    where s.follower_id = p_follower_id
      and s.trader_id = p_trader_id
      and s.status = 'active'
    returning * into v_sub;
  if not found then
    insert into public.subscriptions
      (follower_id, trader_id, price_usd, status, ends_at)
    values (p_follower_id, p_trader_id, p_price_usd, 'active', p_ends_at)
    returning * into v_sub;
  end if;

  return jsonb_build_object(
    'ok', true, 'code', 'ok',
    'subscription', jsonb_build_object(
      'id', v_sub.id,
      'follower_id', v_sub.follower_id,
      'trader_id', v_sub.trader_id,
      'price_usd', v_sub.price_usd,
      'status', v_sub.status,
      'started_at', v_sub.started_at,
      'ends_at', v_sub.ends_at
    )
  );
end;
$func$;
comment on function public.grant_subscription(uuid, uuid, numeric, timestamptz) is
  'R104a (ADMIN SEMENTARA sampai fase pembayaran): isi baris langganan manual (berbayar atau gratis, harga 0). Hanya is_admin. Bukan checkout; fase pembayaran nanti menulis tabel yang sama. Membatalkan langganan tetap lewat SQL Editor (UPDATE status=cancelled).';
revoke execute on function public.grant_subscription(uuid, uuid, numeric, timestamptz) from public;
grant execute on function public.grant_subscription(uuid, uuid, numeric, timestamptz) to authenticated;

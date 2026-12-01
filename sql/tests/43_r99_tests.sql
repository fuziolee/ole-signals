-- ============================================================================
-- OLE Signals - tests/43_r99_tests.sql
-- Tes verifikasi Ronde 99 (form posting crypto + settlement crypto) di
-- Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- memanggil RPC create/update/copy/cancel + settle_signals. Pola mengikuti
-- tests/41 (tabel temp test_results, satu tes gagal TIDAK menghentikan tes
-- lain). Jalankan ulang file ini untuk rerun - SETUP menghapus sisa run
-- sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis + sql/43 sudah diterapkan (urutan
-- scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17, 21, 22,
-- 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
-- 42, 43).
-- Harga mark (binance_prices): BTCUSDT 59300, ETHUSDT 1641, XAUUSDT 3640,
-- SOLUSDT 150, BNBUSDT 600 (semua trader uji L1 kecuali D, ref $10.000,
-- risiko maks $100/trade).
--
-- Yang diuji (R99):
--   H-01..H-06: skema crypto (kolom notional/leverage/margin), helper
--      crypto (point/risk/likuidasi/jarak), is_allowed_pair + Q12
--      (nonaktifkan pair), grant tanda tangan RPC baru + overload lama
--      hilang, view 29 kolom, cron forex tidak ada.
--   C-01..C-21: create_signal crypto - posting valid, semua kode galat
--      (pair/invalid/rr/risk/minnotional/leverage/entrytype/distance/
--      pairlimit/needusername), batas 20 poin persis (ALLOW) vs 19,997
--      poin (REJECT), guard leverage di batas persis, idempotensi.
--   C-16/C-17: duplikat Q13 lapis A + lapis B di create (cermin tests/41).
--   U-01..U-04: update_signal - edit valid, conflict (versi basi),
--      edit AKTIF -> notpending, RR -> rr.
--   P-01..P-04: copy_signal - null = sumber, eksplisit, minnotional,
--      AKTIF -> notpending.
--   Q-01..Q-03: aturan batal Q9 - DELETE salinan AKTIF -> 42501, DELETE
--      salinan PENDING lolos, cancel AKTIF -> notpending.
--   S-01..S-06: settlement crypto - aktivasi limit (mark), WIN
--      (profit $1,69 / R 2,0 / 61,36 poin), LOSS (profit -$0,14 /
--      R -1 / -50,01 poin), harga basi >2 mnt dilewati per pair,
--      notional NULL fail-closed, PENDING kedaluwarsa -> EXPIRED,
--      ringkasan market='crypto' + trader_progress ikut bergerak.
--   V-01..V-03: view signals_public - 29 kolom, redaksi paywall untuk
--      orang asing (entry/notional/leverage/margin/entry_type NULL),
--      pemilik melihat nilai penuh.
-- ============================================================================

drop table if exists test_results;
create temp table test_results (
  test text primary key,
  status text not null,
  detail text not null default ''
);

create temp table test_state (
  k text primary key,
  v text not null
);

create or replace function pg_temp.check(p_test text, p_ok boolean, p_detail text)
returns void
language plpgsql
as $func$
begin
  insert into test_results values (p_test, case when p_ok then 'PASS' else 'FAIL' end, p_detail)
  on conflict (test) do update set status = excluded.status, detail = excluded.detail;
end;
$func$;

create or replace function pg_temp.as_user(p_uid uuid)
returns void
language sql
as $func$
  select set_config('request.jwt.claims',
    '{"sub":"' || p_uid::text || '","role":"authenticated","aud":"authenticated"}', false);
$func$;

create or replace function pg_temp.clear_user()
returns void
language sql
as $func$
  select set_config('request.jwt.claims', '', false);
$func$;

create or replace function pg_temp.post(p_uid uuid, p_pair text, p_dir text,
  p_entry numeric, p_sl numeric, p_tp numeric, p_notional numeric,
  p_leverage numeric, p_entry_type text, p_key text default null)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user(p_uid);
  v_res := public.create_signal(p_pair, p_dir, p_entry, p_sl, p_tp,
    p_notional, p_leverage, p_entry_type, p_key);
  perform pg_temp.clear_user();
  return v_res;
end;
$func$;

-- ---------------------------------------------------------------------------
-- SETUP: 5 user uji (A/B/E trader L1, C follower saja, D trader L5
-- berharga Rp250.000). Harga mark Binance disegel segar.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'd9900000-0000-0000-0000-000000000001', -- A
    'd9900000-0000-0000-0000-000000000002', -- B
    'd9900000-0000-0000-0000-000000000003', -- C
    'd9900000-0000-0000-0000-000000000004', -- D (L5, harga 15.625)
    'd9900000-0000-0000-0000-000000000005'  -- E
  ];
  v_id uuid;
begin
  perform pg_temp.clear_user();
  reset role;
  delete from public.audit_log where actor_id = any(v_ids);
  -- Hapus notifikasi juga yang menunjuk sinyal uji (bukan hanya milik
  -- user uji): FK notifications.signal_id ON DELETE SET NULL akan
  -- meng-UPDATE notifikasi lain yang menunjuk sinyal ini, dan guard
  -- trg_guard_notification_update menolak UPDATE itu (42501).
  delete from public.notifications where user_id = any(v_ids)
    or signal_id in (select id from public.signals where trader_id = any(v_ids));
  -- Urutan R99: sinyal DULU, salinan SETELAHNYA. Guard Q9 (sql/43)
  -- menolak DELETE copies atas sinyal AKTIF; begitu sinyal dihapus,
  -- copies.signal_id jadi NULL (ON DELETE SET NULL) dan hapus salinan
  -- lolos. Notifikasi tetap harus dihapus SEBELUM sinyal (R84).
  delete from public.signals where trader_id = any(v_ids);
  delete from public.copies where follower_id = any(v_ids);
  delete from public.subscriptions where follower_id = any(v_ids) or trader_id = any(v_ids);
  delete from public.trader_progress where trader_id = any(v_ids);
  delete from public.traders where profile_id = any(v_ids);
  delete from public.profiles where id = any(v_ids);
  delete from auth.users where id = any(v_ids);

  foreach v_id in array v_ids loop
    insert into auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r99-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r99_' || substr(v_id::text, 33, 4), 'R99 ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values
    ('d9900000-0000-0000-0000-000000000001', 'r99_0001', 'R99 0001', null, false),
    ('d9900000-0000-0000-0000-000000000002', 'r99_0002', 'R99 0002', null, false),
    ('d9900000-0000-0000-0000-000000000004', 'r99_0004', 'R99 0004', 15.625, false),
    ('d9900000-0000-0000-0000-000000000005', 'r99_0005', 'R99 0005', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  -- Progress: ref(L5) = 10000 x 1,05^4 = 12155.06; ref(L1) = 10000.
  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values
    ('d9900000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('d9900000-0000-0000-0000-000000000002', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('d9900000-0000-0000-0000-000000000004', 5, 12500.00, 12155.06, 0, 0, 12500.00, 0, 0),
    ('d9900000-0000-0000-0000-000000000005', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
  on conflict (trader_id) do update set level = excluded.level, balance_usd = excluded.balance_usd,
    level_ref_balance = excluded.level_ref_balance, r_since_level = excluded.r_since_level,
    trades_since_level = excluded.trades_since_level, peak_balance_usd = excluded.peak_balance_usd,
    max_drawdown_usd = excluded.max_drawdown_usd, max_drawdown_pct = excluded.max_drawdown_pct;

  insert into public.binance_prices (pair, mark_price, last_price, fetched_at)
  values
    ('BTCUSDT', 59300, 59300, now()),
    ('ETHUSDT', 1641, 1641, now()),
    ('XAUUSDT', 3640, 3640, now()),
    ('SOLUSDT', 150, 150, now()),
    ('BNBUSDT', 600, 600, now())
  on conflict (pair) do update set mark_price = excluded.mark_price, last_price = excluded.last_price, fetched_at = excluded.fetched_at;

  perform pg_temp.check('SETUP', true, '5 user (A/B/E L1, C follower, D L5 berharga) + 5 harga mark segar');
exception when others then
  perform pg_temp.check('SETUP', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- H - skema + helper + grant + view + cron.
-- ============================================================================
do $$
declare
  v_b boolean;
  v_n int;
begin
  -- H-01: kolom crypto ada; lot_size boleh NULL (signals + copies).
  select count(*) into v_n from information_schema.columns
    where table_schema = 'public'
      and ((table_name = 'signals' and column_name in ('notional_usdt', 'leverage', 'margin_usd'))
        or (table_name = 'copies' and column_name in ('notional_usdt', 'leverage')));
  perform pg_temp.check('R99-H-01a', v_n = 5,
    format('kolom crypto=%s (harap 5: 3 signals + 2 copies)', v_n));
  select count(*) into v_n from information_schema.columns
    where table_schema = 'public'
      and table_name in ('signals', 'copies')
      and column_name = 'lot_size' and is_nullable = 'YES';
  perform pg_temp.check('R99-H-01b', v_n = 2,
    format('lot_size nullable di %s tabel (harap 2)', v_n));

  -- H-02: helper crypto (nilai kerja yang diputuskan).
  perform pg_temp.check('R99-H-02a',
    public.crypto_point_size(59260) = 1.62965,
    format('point_size(59260)=%s (harap 1.62965)', public.crypto_point_size(59260)));
  perform pg_temp.check('R99-H-02b',
    round(public.crypto_risk_usd(1000, 59260, 58700), 2) = 9.45,
    format('risk(1000,59260,58700)=%s (harap 9.45)', round(public.crypto_risk_usd(1000, 59260, 58700), 2)));
  perform pg_temp.check('R99-H-02c',
    public.crypto_liquidation_estimate('BUY', 59260, 10) = 53334
    and public.crypto_liquidation_estimate('SELL', 59260, 10) = 65186,
    format('liq BUY=%s SELL=%s (harap 53334 / 65186)',
      public.crypto_liquidation_estimate('BUY', 59260, 10),
      public.crypto_liquidation_estimate('SELL', 59260, 10)));
  perform pg_temp.check('R99-H-02d',
    public.crypto_pending_distance_points('BTCUSDT', 59267.385, 59300) = 20,
    format('jarak 59267.385 thd 59300=%s poin (harap 20 persis)',
      public.crypto_pending_distance_points('BTCUSDT', 59267.385, 59300)));
  perform pg_temp.check('R99-H-02e',
    public.crypto_pending_distance_points('BTCUSDT', 59267.39, 59300) < 20,
    format('jarak 59267.39 thd 59300=%s poin (harap < 20)',
      public.crypto_pending_distance_points('BTCUSDT', 59267.39, 59300)));

  -- H-03: is_allowed_pair registry-driven + Q12 (nonaktifkan pair).
  perform pg_temp.check('R99-H-03a',
    public.is_allowed_pair('BTCUSDT') and not public.is_allowed_pair('EURUSD'),
    'BTCUSDT true, EURUSD false');
  update public.crypto_pairs set active = false where symbol = 'HYPEUSDT';
  perform pg_temp.check('R99-H-03b', not public.is_allowed_pair('HYPEUSDT'),
    'HYPEUSDT nonaktif -> false');
  update public.crypto_pairs set active = true where symbol = 'HYPEUSDT';
  perform pg_temp.check('R99-H-03c', public.is_allowed_pair('HYPEUSDT'),
    'HYPEUSDT diaktifkan lagi -> true');

  -- H-04: grant tanda tangan RPC baru; overload lama hilang.
  v_b := has_function_privilege('authenticated',
    'public.create_signal(text, text, numeric, numeric, numeric, numeric, numeric, text, text)', 'EXECUTE');
  perform pg_temp.check('R99-H-04a', v_b is true,
    format('auth EXECUTE create_signal baru=%s (harap true)', v_b));
  v_b := has_function_privilege('anon',
    'public.create_signal(text, text, numeric, numeric, numeric, numeric, numeric, text, text)', 'EXECUTE');
  perform pg_temp.check('R99-H-04b', v_b is false,
    format('anon EXECUTE create_signal baru=%s (harap false)', v_b));
  v_b := has_function_privilege('authenticated',
    'public.update_signal(uuid, text, text, numeric, numeric, numeric, numeric, numeric, text, integer)', 'EXECUTE');
  perform pg_temp.check('R99-H-04c', v_b is true,
    format('auth EXECUTE update_signal baru=%s (harap true)', v_b));
  v_b := has_function_privilege('authenticated',
    'public.copy_signal(uuid, numeric)', 'EXECUTE');
  perform pg_temp.check('R99-H-04d', v_b is true,
    format('auth EXECUTE copy_signal=%s (harap true)', v_b));
  select count(*) into v_n from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('create_signal', 'update_signal', 'copy_signal');
  perform pg_temp.check('R99-H-04e', v_n = 3,
    format('overload create/update/copy total=%s (harap 3 = 1 tiap fungsi)', v_n));

  -- H-05: view signals_public 29 kolom.
  select count(*) into v_n from information_schema.columns
    where table_schema = 'public' and table_name = 'signals_public';
  perform pg_temp.check('R99-H-05', v_n = 29,
    format('kolom signals_public=%s (harap 29)', v_n));

  -- H-06: cron forex tidak ada (guard DO sql/43; di scratch skema cron
  -- memang tidak ada, jadi blok ini lolos lewat cabang pertama).
  -- CATATAN: `OR` tidak bisa dipakai di sini - planner tetap harus
  -- me-resolve cron.job walau cabang pertama benar, sehingga query
  -- gagal "relation cron.job does not exist" di scratch tanpa pg_cron.
  if to_regclass('cron.job') is null then
    perform pg_temp.check('R99-H-06', true,
      'skema cron tidak ada di scratch (pg_cron tidak terpasang)');
  else
    perform pg_temp.check('R99-H-06',
      not exists (select 1 from cron.job
        where jobname in ('fetch-prices-15min', 'fetch-gold-1min')),
      'cron forex tidak terjadwal');
  end if;
exception when others then
  perform pg_temp.check('R99-H', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C - create_signal crypto: valid + semua kode galat.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_id uuid;
  v_n int;
  v_flag boolean;
  v_of uuid;
begin
  -- C-01: posting valid (A, BTCUSDT limit BUY 59260/58700/60380, N1000, lev 10).
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-01', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'signal'->>'status') = 'PENDING'
    and (v_res->'signal'->>'notional_usdt')::numeric = 1000
    and (v_res->'signal'->>'leverage')::numeric = 10
    and (v_res->'signal'->>'margin_usd')::numeric = 100
    and (v_res->'signal'->>'lot_size') is null
    and (v_res->'signal'->>'entry_type') = 'limit',
    format('post valid res=%s (harap ok, PENDING, N1000, lev 10, margin 100, lot NULL)', v_res));
  insert into test_state values ('sig_c01', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  -- Stagger created_at (lihat C-16): seluruh post blok C ini berjalan
  -- dalam SATU transaksi DO, jadi now() sama untuk semua baris dan
  -- ORDER BY created_at di find_duplicate_original seri ke id (UUID
  -- acak). Di produksi tiap post transaksi sendiri-sendiri, jadi urutan
  -- created_at bermakna; di sini dibuat eksplisit supaya "paling awal"
  -- deterministik: C-01 -3 mnt, C-11b -2 mnt, C-14b -1 mnt.
  update public.signals set created_at = created_at - interval '3 minutes'
    where id = (select v from test_state where k = 'sig_c01')::uuid;

  -- C-02: pair forex -> pair.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'EURUSD', 'BUY', 59260, 58700, 60380, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-02', (v_res->>'ok') = 'false' and (v_res->>'code') = 'pair',
    format('EURUSD res=%s (harap pair)', v_res));

  -- C-03: arah salah -> invalid.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'LONG', 59260, 58700, 60380, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-03', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('arah LONG res=%s (harap invalid)', v_res));

  -- C-04: entry 0 dan NaN -> invalid.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 0, 58700, 60380, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-04a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('entry 0 res=%s (harap invalid)', v_res));
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 'NaN'::numeric, 58700, 60380, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-04b', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('entry NaN res=%s (harap invalid)', v_res));

  -- C-05: notional 0 -> invalid.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 0, 10, 'limit');
  perform pg_temp.check('R99-C-05', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('notional 0 res=%s (harap invalid)', v_res));

  -- C-06: leverage 10.5 dan 0 -> invalid.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10.5, 'limit');
  perform pg_temp.check('R99-C-06a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('leverage 10.5 res=%s (harap invalid)', v_res));
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 0, 'limit');
  perform pg_temp.check('R99-C-06b', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('leverage 0 res=%s (harap invalid)', v_res));

  -- C-07: tipe entry market -> invalid.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 'market');
  perform pg_temp.check('R99-C-07', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('entry_type market res=%s (harap invalid)', v_res));

  -- C-08: urutan SL/entry/TP salah (BUY, SL di atas entry) -> invalid.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 59800, 60380, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-08', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('SL > entry res=%s (harap invalid)', v_res));

  -- C-09: RR < 1 (TP 59300, SL 58700, RR 0,07) -> rr.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 59300, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-09', (v_res->>'ok') = 'false' and (v_res->>'code') = 'rr',
    format('RR 0,07 res=%s (harap rr)', v_res));

  -- C-10: risiko > 1% ref (N5000, SL 5% -> risiko $250 = 2,5%) -> risk.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 56297, 65223, 5000, 10, 'limit');
  perform pg_temp.check('R99-C-10', (v_res->>'ok') = 'false' and (v_res->>'code') = 'risk',
    format('risiko $250 res=%s (harap risk)', v_res));

  -- C-11: minimum notional BTCUSDT 50 (49 -> minnotional, 50 -> ok).
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 49, 10, 'limit');
  perform pg_temp.check('R99-C-11a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'minnotional',
    format('notional 49 res=%s (harap minnotional)', v_res));
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 50, 10, 'limit');
  perform pg_temp.check('R99-C-11b', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'signal'->>'notional_usdt')::numeric = 50,
    format('notional 50 res=%s (harap ok, N50)', v_res));
  insert into test_state values ('sig_c11b', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  update public.signals set created_at = created_at - interval '2 minutes'
    where id = (select v from test_state where k = 'sig_c11b')::uuid;
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals
    where id = (v_res->'signal'->>'id')::uuid;
  perform pg_temp.check('R99-C-11c', v_flag is true
    and v_of = (select v from test_state where k = 'sig_c01')::uuid,
    format('N50 level identik C-01 -> flagged lapis B, of=%s (harap of = C-01)', v_of));

  -- C-12: guard leverage, SL 2% (maks lev 41 = 1/(0,02+0,004),
  -- R102-fix): lev 50 -> leverage, lev 41 -> ok.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1640, 1607.2, 1705.6, 100, 50, 'limit');
  perform pg_temp.check('R99-C-12a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'leverage',
    format('lev 50 di batas res=%s (harap leverage)', v_res));
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1640, 1607.2, 1705.6, 100, 41, 'limit');
  perform pg_temp.check('R99-C-12b', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'signal'->>'leverage')::numeric = 41,
    format('lev 41 res=%s (harap ok)', v_res));
  insert into test_state values ('sig_c12b', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;

  -- C-13: entrytype - Limit BUY entry di atas mark -> entrytype.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 59350, 58800, 60000, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-13', (v_res->>'ok') = 'false' and (v_res->>'code') = 'entrytype',
    format('limit BUY di atas mark res=%s (harap entrytype)', v_res));

  -- C-14: jarak - 19,997 poin -> distance; 20,000 poin persis -> ok.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 59267.39, 58700, 60380, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-14a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'distance',
    format('jarak 19,997 poin res=%s (harap distance)', v_res));
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 59267.385, 58700, 60380, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-14b', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok',
    format('jarak 20,000 poin res=%s (harap ok)', v_res));
  insert into test_state values ('sig_c14', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  update public.signals set created_at = created_at - interval '1 minute'
    where id = (select v from test_state where k = 'sig_c14')::uuid;

  -- C-15: pairlimit - A sudah punya 2 BTCUSDT terbuka -> pairlimit.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-15', (v_res->>'ok') = 'false' and (v_res->>'code') = 'pairlimit',
    format('BTCUSDT ke-3 A res=%s (harap pairlimit)', v_res));

  -- C-16: duplikat lapis A - B identik dengan C-01 + USDT sama -> flagged A.
  -- of = C-01 (paling awal; created_at di-stagger di C-01/C-11b/C-14b
  -- supaya deterministik - lihat komentar stagger di C-01).
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-16', (v_res->>'ok') = 'true'
    and (v_res->'signal'->>'duplicate_flagged') = 'true'
    and (v_res->'signal'->>'duplicate_of') = (select v from test_state where k = 'sig_c01'),
    format('identik C-01 res=%s (harap ok + flagged, of = C-01)', v_res));

  -- C-17: duplikat lapis B - E level identik + USDT beda (2000) -> flagged B.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000005', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 2000, 10, 'limit');
  perform pg_temp.check('R99-C-17', (v_res->>'ok') = 'true'
    and (v_res->'signal'->>'duplicate_flagged') = 'true'
    and (v_res->'signal'->>'duplicate_of') = (select v from test_state where k = 'sig_c01'),
    format('level identik N2000 res=%s (harap ok + flagged, of = C-01)', v_res));

  -- C-18: idempotensi - kunci sama mengembalikan sinyal yang sama.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3636, 3626, 3656, 100, 10, 'limit', 'r99-key-1');
  perform pg_temp.check('R99-C-18a', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok',
    format('post kunci r99-key-1 res=%s (harap ok)', v_res));
  v_id := (v_res->'signal'->>'id')::uuid;
  insert into test_state values ('sig_c18', v_id::text) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3637, 3627, 3657, 100, 10, 'limit', 'r99-key-1');
  select count(*) into v_n from public.signals
    where trader_id = 'd9900000-0000-0000-0000-000000000001' and pair = 'XAUUSDT' and status = 'PENDING';
  perform pg_temp.check('R99-C-18b', (v_res->>'ok') = 'true' and (v_res->>'duplicate') = 'true'
    and (v_res->'signal'->>'id') = v_id::text and v_n = 1,
    format('kunci sama res=%s rows=%s (harap duplicate:true, id sama, 1 baris)', v_res, v_n));

  -- C-19: tanpa login -> invalid.
  perform pg_temp.clear_user();
  v_res := public.create_signal('BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 'limit', null);
  perform pg_temp.check('R99-C-19', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('tanpa login res=%s (harap invalid)', v_res));

  -- C-20: tanpa identitas trader (C, follower saja) -> needusername.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000003');
  v_res := public.create_signal('BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 'limit', null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-C-20', (v_res->>'ok') = 'false' and (v_res->>'code') = 'needusername',
    format('tanpa trader res=%s (harap needusername)', v_res));

  -- C-21: D (L5, harga 15.625) posting untuk uji view (V): entry 59000,
  -- SL 58500, TP 59800, N1000, lev 10 (jarak 300 dari mark = 183,9 poin).
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000004', 'BTCUSDT', 'BUY', 59000, 58500, 59800, 1000, 10, 'limit');
  perform pg_temp.check('R99-C-21', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok',
    format('post D res=%s (harap ok)', v_res));
  insert into test_state values ('sig_d', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-C', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- U - update_signal crypto.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_id uuid;
begin
  select v into v_id from test_state where k = 'sig_c01';
  v_id := v_id::uuid;

  -- U-01: edit valid (A, C-01 versi 1 -> 59265/59165/59465, N1000, lev 10).
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000001');
  v_res := public.update_signal(v_id, 'BTCUSDT', 'BUY', 59265, 59165, 59465, 1000, 10, 'limit', 1);
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-U-01', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'signal'->>'entry')::numeric = 59265
    and (v_res->'signal'->>'version')::int = 2
    and (v_res->'signal'->>'duplicate_flagged') = 'false',
    format('edit valid res=%s (harap ok, entry 59265, versi 2, bersih)', v_res));

  -- U-02: versi basi (1, padahal sudah 2) -> conflict.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000001');
  v_res := public.update_signal(v_id, 'BTCUSDT', 'BUY', 59265, 59165, 59465, 1000, 10, 'limit', 1);
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-U-02', (v_res->>'ok') = 'false' and (v_res->>'code') = 'conflict',
    format('versi basi res=%s (harap conflict)', v_res));

  -- U-04: RR < 1 saat edit (TP 59300, SL 58700, RR 0,06) -> rr.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000001');
  v_res := public.update_signal(v_id, 'BTCUSDT', 'BUY', 59265, 58700, 59300, 1000, 10, 'limit', 2);
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-U-04', (v_res->>'ok') = 'false' and (v_res->>'code') = 'rr',
    format('edit RR 0,06 res=%s (harap rr)', v_res));
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-U', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- P - copy_signal crypto (sebelum settlement: semua sinyal masih PENDING).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
begin
  -- P-01: C menyalin C-01, notional NULL -> notional sumber (1000), lev 10.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000003');
  v_res := public.copy_signal((select v from test_state where k = 'sig_c01')::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-P-01', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 1000
    and (v_res->'copy'->>'leverage')::numeric = 10,
    format('copy NULL res=%s (harap ok, N1000, lev 10)', v_res));

  -- P-02: C menyalin sinyal A (C-12b, ETHUSDT, BERSIH) dengan notional
  -- eksplisit 60 -> ok, leverage ikut sumber (41, R102-fix).
  -- CATATAN: C-14b TIDAK bisa dipakai di sini - levelnya identik dengan
  -- C-01 sehingga ter-flag duplikat Lapis B, dan copy_signal menolak
  -- menyalin sinyal ter-flag ('duplicate'). C-12b satu-satunya sinyal
  -- ETH dan tidak punya tetangga se-pair, jadi bersih.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000003');
  v_res := public.copy_signal((select v from test_state where k = 'sig_c12b')::uuid, 60);
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-P-02', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 60
    and (v_res->'copy'->>'leverage')::numeric = 41,
    format('copy 60 res=%s (harap ok, N60, lev 41)', v_res));

  -- P-03: C menyalin sinyal ETH bersih dengan notional 15 (< min ETH 20)
  -- -> minnotional, tidak ada baris baru. Sinyal diposting dulu oleh B
  -- (kuota ETH B masih 0; A/B/E sudah penuh 2 BTC sehingga sinyal BTC
  -- baru akan kena pairlimit dan merusak S-02) dengan level jauh dari
  -- C-12b (jarak SL 20 vs 32,8 = 39% > 2%) agar bersih dari Lapis B.
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'ETHUSDT', 'BUY', 1600, 1580, 1640, 100, 10, 'limit');
  perform pg_temp.check('R99-P-03x', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false',
    format('post ETH bersih B res=%s (harap ok, tidak ter-flag)', v_res));
  insert into test_state values ('sig_p03b', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000003');
  v_res := public.copy_signal((select v from test_state where k = 'sig_c01')::uuid, 30);
  perform pg_temp.clear_user();
  -- CATATAN: C sudah menyalin C-01 di P-01, jadi panggilan ini menemui
  -- duplikat idempoten DULU (bukan minnotional). Uji minnotional yang
  -- murni ada di bawah (sinyal E yang baru, belum disalin C).
  perform pg_temp.check('R99-P-03a', (v_res->>'ok') = 'true' and (v_res->>'duplicate') = 'true',
    format('copy ulang C-01 res=%s (harap duplicate:true, cek duplikat mendahului validasi)', v_res));
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000003');
  v_res := public.copy_signal((select v from test_state where k = 'sig_p03b')::uuid, 15);
  perform pg_temp.clear_user();
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_p03b')::uuid;
  perform pg_temp.check('R99-P-03b', (v_res->>'ok') = 'false' and (v_res->>'code') = 'minnotional' and v_n = 0,
    format('copy 15 res=%s rows=%s (harap minnotional, 0 baris)', v_res, v_n));
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-P', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- V - view signals_public: redaksi paywall (D, L5 berharga).
-- ============================================================================
do $$
declare
  v_entry numeric;
  v_not numeric;
  v_lev numeric;
  v_mar numeric;
  v_et text;
  v_sig_d uuid;
  v_sig_c01 uuid;
begin
  -- Baca id dari test_state SEBELUM set role: temp table milik postgres
  -- tidak bisa dibaca role authenticated (permission denied).
  select v into v_sig_d from test_state where k = 'sig_d';
  select v into v_sig_c01 from test_state where k = 'sig_c01';
  -- V-01: orang asing (C) membaca sinyal D -> semua field sensitif NULL.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000003');
  set role authenticated;
  select entry, notional_usdt, leverage, margin_usd, entry_type
    into v_entry, v_not, v_lev, v_mar, v_et
    from public.signals_public
    where id = v_sig_d;
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-V-01',
    v_entry is null and v_not is null and v_lev is null and v_mar is null and v_et is null,
    format('view asing: entry=%s notional=%s lev=%s margin=%s type=%s (harap semua NULL)',
      v_entry, v_not, v_lev, v_mar, v_et));

  -- V-02: pemilik (D) membaca sinyalnya sendiri -> nilai penuh.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000004');
  set role authenticated;
  select entry, notional_usdt, leverage, margin_usd, entry_type
    into v_entry, v_not, v_lev, v_mar, v_et
    from public.signals_public
    where id = v_sig_d;
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-V-02',
    v_entry = 59000 and v_not = 1000 and v_lev = 10 and v_mar = 100 and v_et = 'limit',
    format('view pemilik: entry=%s notional=%s lev=%s margin=%s type=%s (harap 59000/1000/10/100/limit)',
      v_entry, v_not, v_lev, v_mar, v_et));

  -- V-03: orang asing membaca sinyal L1 (C-01, tidak terkunci) -> entry ada.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000003');
  set role authenticated;
  select entry into v_entry from public.signals_public
    where id = v_sig_c01;
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-V-03', v_entry = 59265,
    format('view asing sinyal L1: entry=%s (harap 59265, tidak diredaksi)', v_entry));
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-V', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- S-01 - aktivasi: mark BTC 59250 mengaktifkan 5 PENDING limit BUY.
-- ============================================================================
do $$
declare
  v_settle jsonb;
  v_n int;
begin
  update public.binance_prices
    set mark_price = 59250, last_price = 59250, fetched_at = now()
    where pair = 'BTCUSDT';
  v_settle := public.settle_signals();
  perform pg_temp.check('R99-S-01a', (v_settle->>'market') = 'crypto'
    and (v_settle->>'activated')::int = 5 and (v_settle->>'wins')::int = 0
    and (v_settle->>'losses')::int = 0 and (v_settle->>'expired')::int = 0,
    format('settle mark 59250=%s (harap market crypto, activated 5, 0/0/0)', v_settle));
  select count(*) into v_n from public.signals
    where trader_id in ('d9900000-0000-0000-0000-000000000001',
      'd9900000-0000-0000-0000-000000000002', 'd9900000-0000-0000-0000-000000000005')
      and pair = 'BTCUSDT' and status = 'AKTIF';
  perform pg_temp.check('R99-S-01b', v_n = 5,
    format('sinyal BTCUSDT AKTIF=%s (harap 5: C-01, C-11b, C-14, C-16, C-17)', v_n));
  select count(*) into v_n from public.signals
    where id in ((select v from test_state where k = 'sig_d')::uuid,
      (select v from test_state where k = 'sig_c18')::uuid) and status = 'PENDING';
  perform pg_temp.check('R99-S-01c', v_n = 2,
    format('sinyal D + C-18 masih PENDING=%s (harap 2)', v_n));
exception when others then
  perform pg_temp.check('R99-S-01', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- Q - aturan batal Q9 (setelah S-01: sinyal A C-01 AKTIF, salinan C ada).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_ok boolean;
  v_msg text;
  v_n int;
  v_sig_c01 uuid;
  v_sig_c14 uuid;
  v_sig_c18 uuid;
begin
  v_sig_c01 := (select v from test_state where k = 'sig_c01')::uuid;
  v_sig_c14 := (select v from test_state where k = 'sig_c14')::uuid;
  v_sig_c18 := (select v from test_state where k = 'sig_c18')::uuid;

  -- Q-01: DELETE salinan sinyal AKTIF -> 42501, baris tetap ada.
  -- Salinan yang dipakai adalah salinan P-01 atas C-01 (AKTIF setelah
  -- S-01: limit BUY 59265, mark 59250 <= entry). C-14b tidak bisa
  -- dipakai: ia ter-flag duplikat sehingga P-02 tidak pernah membuat
  -- salinannya (DELETE akan cocok 0 baris, bukan 42501).
  v_ok := false; v_msg := '';
  begin
    delete from public.copies
      where follower_id = 'd9900000-0000-0000-0000-000000000003'
        and signal_id = v_sig_c01;
  exception when others then
    v_msg := sqlerrm; v_ok := (sqlstate = '42501');
  end;
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003' and signal_id = v_sig_c01;
  perform pg_temp.check('R99-Q-01', v_ok and v_n = 1,
    format('delete salinan AKTIF sqlstate-msg=%s rows=%s (harap 42501, baris tetap 1)', v_msg, v_n));

  -- Q-02: DELETE salinan sinyal PENDING (C-18, XAUUSDT) -> lolos.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000003');
  v_res := public.copy_signal(v_sig_c18, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-Q-02a', (v_res->>'ok') = 'true',
    format('copy C-18 PENDING res=%s (harap ok)', v_res));
  delete from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003' and signal_id = v_sig_c18;
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003' and signal_id = v_sig_c18;
  perform pg_temp.check('R99-Q-02b', v_n = 0,
    format('delete salinan PENDING rows=%s (harap 0, terhapus)', v_n));

  -- Q-03: trader batalkan sinyal AKTIF -> notpending (Q9 butir 3).
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000002');
  v_res := public.cancel_signal(v_sig_c14);
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-Q-03', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notpending',
    format('cancel AKTIF res=%s (harap notpending)', v_res));

  -- P-04: salin sinyal AKTIF -> notpending.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000003');
  v_res := public.copy_signal(v_sig_c14, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-P-04', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notpending',
    format('copy AKTIF res=%s (harap notpending)', v_res));

  -- U-03: edit sinyal AKTIF -> notpending.
  perform pg_temp.as_user('d9900000-0000-0000-0000-000000000002');
  v_res := public.update_signal(v_sig_c14, 'BTCUSDT', 'BUY', 59267.385, 58700, 60380, 1000, 10, 'limit', 2);
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-U-03', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notpending',
    format('edit AKTIF res=%s (harap notpending)', v_res));
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R99-Q', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- S-02 - WIN: E posting 59260/59210/59360 (RR 2), aktif di 59250,
-- menang di 59360 (TP). Profit $1,69 / R 2,0 / 61,36 poin.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_settle jsonb;
  v_id uuid;
  v_profit numeric;
  v_r numeric;
  v_pts numeric;
  v_status text;
  v_bal numeric;
  v_n int;
begin
  update public.binance_prices
    set mark_price = 59300, last_price = 59300, fetched_at = now()
    where pair = 'BTCUSDT';
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000005', 'BTCUSDT', 'BUY', 59260, 59210, 59360, 1000, 10, 'limit');
  perform pg_temp.check('R99-S-02a', (v_res->>'ok') = 'true',
    format('post sinyal WIN res=%s (harap ok)', v_res));
  v_id := (v_res->'signal'->>'id')::uuid;

  update public.binance_prices
    set mark_price = 59250, last_price = 59250, fetched_at = now()
    where pair = 'BTCUSDT';
  v_settle := public.settle_signals();
  select status into v_status from public.signals where id = v_id;
  perform pg_temp.check('R99-S-02b', (v_settle->>'activated')::int = 1 and v_status = 'AKTIF',
    format('settle 59250 activated=%s status=%s (harap 1 / AKTIF)', v_settle->>'activated', v_status));

  update public.binance_prices
    set mark_price = 59360, last_price = 59360, fetched_at = now()
    where pair = 'BTCUSDT';
  v_settle := public.settle_signals();
  select status, profit_usd, r_value, profit_pips into v_status, v_profit, v_r, v_pts
    from public.signals where id = v_id;
  perform pg_temp.check('R99-S-02c', (v_settle->>'wins')::int = 1
    and v_status = 'WIN' and v_profit = 1.69 and v_r = 2.0 and v_pts = 61.36,
    format('settle 59360 wins=%s status=%s profit=%s R=%s poin=%s (harap 1/WIN/1.69/2.0/61.36)',
      v_settle->>'wins', v_status, v_profit, v_r, v_pts));
  select balance_usd, r_since_level, trades_since_level into v_bal, v_r, v_n
    from public.trader_progress where trader_id = 'd9900000-0000-0000-0000-000000000005';
  perform pg_temp.check('R99-S-02d', v_bal = 10001.69 and v_r = 2.0 and v_n = 1,
    format('progress E: saldo=%s R=%s trades=%s (harap 10001.69 / 2.0 / 1)', v_bal, v_r, v_n));
exception when others then
  perform pg_temp.check('R99-S-02', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- S-03 - LOSS: A posting XAUUSDT 3636/3631/3646 (RR 2), aktif + kalah
-- di mark 3630 (SL). Profit -$0,14 / R -1 / -50,01 poin.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_settle jsonb;
  v_id uuid;
  v_profit numeric;
  v_r numeric;
  v_pts numeric;
  v_status text;
  v_bal numeric;
  v_n int;
begin
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3636, 3631, 3646, 100, 10, 'limit');
  perform pg_temp.check('R99-S-03a', (v_res->>'ok') = 'true',
    format('post sinyal LOSS res=%s (harap ok)', v_res));
  v_id := (v_res->'signal'->>'id')::uuid;

  update public.binance_prices
    set mark_price = 3630, last_price = 3630, fetched_at = now()
    where pair = 'XAUUSDT';
  v_settle := public.settle_signals();
  select status, profit_usd, r_value, profit_pips into v_status, v_profit, v_r, v_pts
    from public.signals where id = v_id;
  perform pg_temp.check('R99-S-03b', (v_settle->>'losses')::int = 1
    and v_status = 'LOSS' and v_profit = -0.14 and v_r = -1 and v_pts = -50.01,
    format('settle 3630 losses=%s status=%s profit=%s R=%s poin=%s (harap 1/LOSS/-0.14/-1/-50.01)',
      v_settle->>'losses', v_status, v_profit, v_r, v_pts));
  select balance_usd, r_since_level, trades_since_level into v_bal, v_r, v_n
    from public.trader_progress where trader_id = 'd9900000-0000-0000-0000-000000000001';
  perform pg_temp.check('R99-S-03c', v_bal = 9999.86 and v_r = -1 and v_n = 1,
    format('progress A: saldo=%s R=%s trades=%s (harap 9999.86 / -1 / 1)', v_bal, v_r, v_n));
exception when others then
  perform pg_temp.check('R99-S-03', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- S-04 - harga basi: mark BTC 3 menit -> settlement pair dilewati.
-- S-05 - notional NULL: sinyal AKTIF tanpa notional tetap AKTIF + gagal.
-- S-06 - PENDING kedaluwarsa -> EXPIRED.
-- ============================================================================
do $$
declare
  v_settle jsonb;
  v_status text;
begin
  -- S-04: insert langsung PENDING BTCUSDT (bypass RPC, tanpa cek mark).
  insert into public.signals (id, trader_id, pair, direction, entry, stop_loss, take_profit,
    notional_usdt, leverage, margin_usd, entry_type, status, created_at, expires_at, version)
  values ('b9900000-0000-0000-0000-000000000001', 'd9900000-0000-0000-0000-000000000001',
    'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 100, 'limit', 'PENDING',
    now(), now() + interval '3 days', 1);
  update public.binance_prices
    set fetched_at = now() - interval '3 minutes' where pair = 'BTCUSDT';
  v_settle := public.settle_signals();
  select status into v_status from public.signals
    where id = 'b9900000-0000-0000-0000-000000000001';
  perform pg_temp.check('R99-S-04', (v_settle->'stale_pairs') @> '["BTCUSDT"]'::jsonb
    and v_status = 'PENDING',
    format('settle basi stale_pairs=%s status=%s (harap berisi BTCUSDT / PENDING)',
      v_settle->>'stale_pairs', v_status));
  update public.binance_prices
    set mark_price = 59300, last_price = 59300, fetched_at = now()
    where pair = 'BTCUSDT';

  -- S-05: insert langsung AKTIF SOLUSDT tanpa notional; mark 151 (>= TP).
  insert into public.signals (id, trader_id, pair, direction, entry, stop_loss, take_profit,
    notional_usdt, leverage, margin_usd, entry_type, status, created_at, expires_at, version)
  values ('b9900000-0000-0000-0000-000000000002', 'd9900000-0000-0000-0000-000000000001',
    'SOLUSDT', 'BUY', 149.5, 149.0, 150.5, null, null, null, 'limit', 'AKTIF',
    now(), now() + interval '3 days', 1);
  update public.binance_prices
    set mark_price = 151, last_price = 151, fetched_at = now()
    where pair = 'SOLUSDT';
  v_settle := public.settle_signals();
  select status into v_status from public.signals
    where id = 'b9900000-0000-0000-0000-000000000002';
  perform pg_temp.check('R99-S-05', jsonb_array_length(v_settle->'failures') = 1
    and (v_settle->'failures')::text like '%b9900000-0000-0000-0000-000000000002%'
    and v_status = 'AKTIF',
    format('settle NULL-notional failures=%s status=%s (harap 1 entri berisi id / AKTIF)',
      v_settle->>'failures', v_status));
  update public.binance_prices
    set mark_price = 150, last_price = 150, fetched_at = now()
    where pair = 'SOLUSDT';

  -- S-06: insert langsung PENDING BTCUSDT yang sudah kedaluwarsa.
  insert into public.signals (id, trader_id, pair, direction, entry, stop_loss, take_profit,
    notional_usdt, leverage, margin_usd, entry_type, status, created_at, expires_at, version)
  values ('b9900000-0000-0000-0000-000000000003', 'd9900000-0000-0000-0000-000000000002',
    'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 100, 'limit', 'PENDING',
    now() - interval '4 days', now() - interval '1 hour', 1);
  v_settle := public.settle_signals();
  select status into v_status from public.signals
    where id = 'b9900000-0000-0000-0000-000000000003';
  perform pg_temp.check('R99-S-06', (v_settle->>'expired')::int = 1 and v_status = 'EXPIRED',
    format('settle expired=%s status=%s (harap 1 / EXPIRED)', v_settle->>'expired', v_status));
exception when others then
  perform pg_temp.check('R99-S-0406', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- Bersih-bersih: fixture suite ini dihapus (urutan: audit -> notifikasi ->
-- salinan -> sinyal) supaya suite lain + rerun tidak tercemar.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'd9900000-0000-0000-0000-000000000001',
    'd9900000-0000-0000-0000-000000000002',
    'd9900000-0000-0000-0000-000000000003',
    'd9900000-0000-0000-0000-000000000004',
    'd9900000-0000-0000-0000-000000000005'
  ];
begin
  delete from public.audit_log
    where actor_id = any(v_ids)
       or signal_id in (select id from public.signals where trader_id = any(v_ids));
  delete from public.notifications where user_id = any(v_ids)
    or signal_id in (select id from public.signals where trader_id = any(v_ids));
  -- Urutan R99: sinyal dulu, salinan setelahnya (guard Q9 menolak hapus
  -- salinan AKTIF selama sinyalnya ada; lihat SETUP).
  delete from public.signals where trader_id = any(v_ids);
  delete from public.signals where id in (
    'b9900000-0000-0000-0000-000000000001',
    'b9900000-0000-0000-0000-000000000002',
    'b9900000-0000-0000-0000-000000000003');
  delete from public.copies where follower_id = any(v_ids);
exception when others then
  perform pg_temp.check('CLEANUP', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- Ringkasan.
-- ---------------------------------------------------------------------------
select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
       count(*) filter (where status = 'FAIL') as fail,
       count(*) as total
from test_results;

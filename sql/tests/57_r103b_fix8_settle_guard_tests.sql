-- ============================================================================
-- OLE Signals - tests/57_r103b_fix8_settle_guard_tests.sql
-- Tes verifikasi Ronde R103b-fix13, butir 4B (fix8-B, sql/57) di
-- Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- mereset akun uji. Pola mengikuti 56_r103b_fix6_tests.sql: user uji
-- dibuat di auth.users, hasil dicatat ke tabel temp test_results, satu
-- tes gagal TIDAK menghentikan tes lain. Jalankan ulang file ini untuk
-- rerun - SETUP menghapus sisa run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis + sql/57 (FIX) atau tanpa sql/57
-- (REPRO). Urutan scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15,
-- 16, 17, 21, 22, 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37,
-- 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54,
-- 56, lalu 57 (hanya FIX). Identitas user disimulasikan lewat klaim
-- JWT (teknik R27); settle_signals dipanggil langsung sebagai
-- superuser scratch (SECURITY DEFINER, grant service_role saja di
-- live; superuser melewati grant).
--
-- Yang diuji (satu panggilan settle_signals menutup semua sinyal yang
-- sampelnya menyentuh TP/SL; tiap kasus di pair berbeda):
--   B1: sampel SL + salinan tp_hit -> sinyal WIN (guard mengalahkan
--       sampel; kasus V4-1). REPRO: LOSS (FAIL).
--   B2: sampel TP + salinan sl_hit -> sinyal LOSS. REPRO: WIN (FAIL).
--   B3: tanpa salinan -> putusan ikut sampel (LOSS). REPRO: sama (PASS).
--   B4a: dua salinan berkaki beda, tp_hit filled_at paling awal ->
--       WIN. REPRO: LOSS (FAIL).
--   B4b: dua salinan berkaki beda, sl_hit filled_at paling awal ->
--       LOSS. REPRO: WIN (FAIL).
--   B5: salinan tp_hit tapi sampel tidak menyentuh apa pun -> sinyal
--       tetap AKTIF (guard hanya menimpa arah, bukan memicu tutup).
--       REPRO: sama (PASS).
--   B6a: salinan TANPA order Binance (tidak pernah terkirim) ->
--       closed + failed + never_sent (kasus V6). REPRO: order_status
--       tetap NULL (FAIL).
--   B6b: salinan tanpa order + order_error lama 'risk' -> failed +
--       'risk' dipertahankan (jangan timpa). REPRO: 'risk' tetap tapi
--       order_status bukan failed (FAIL pada order_status).
--   B6c: salinan ber-order 'sent' tanpa fill -> status closed,
--       order_status tetap 'sent' (bukan never_sent).
--   B6d: sinyal B6 ikut sampel (LOSS). REPRO: sama (PASS).
--   B7: salinan ber-order 'sent' tanpa fill, sampel TP -> WIN
--       (regresi: tanpa fill, sampel tetap berwenang).
--   B8: ringkasan settle: wins 3 (B1, B4a, B7), losses 4 (B2, B3,
--       B4b, B6), activated 0.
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

create or replace function pg_temp.copy(p_uid uuid, p_sig uuid,
  p_notional numeric default null, p_lev numeric default null,
  p_ref numeric default null)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user(p_uid);
  v_res := public.copy_signal(p_sig, p_notional, p_lev, p_ref);
  perform pg_temp.clear_user();
  return v_res;
end;
$func$;

-- ---------------------------------------------------------------------------
-- SETUP: 4 user uji (A trader L1; C, D, E follower). Harga mark segar.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'e1700000-0000-0000-0000-000000000001', -- A trader
    'e1700000-0000-0000-0000-000000000003', -- C follower
    'e1700000-0000-0000-0000-000000000004', -- D follower
    'e1700000-0000-0000-0000-000000000005'  -- E follower
  ];
  v_id uuid;
  v_res jsonb;
begin
  perform pg_temp.clear_user();
  reset role;
  delete from public.audit_log where actor_id = any(v_ids);
  delete from public.notifications where user_id = any(v_ids)
    or signal_id in (select id from public.signals where trader_id = any(v_ids));
  delete from public.signals where trader_id = any(v_ids);
  delete from public.copies where follower_id = any(v_ids);
  delete from public.subscriptions where follower_id = any(v_ids) or trader_id = any(v_ids);
  delete from public.binance_connections where follower_id = any(v_ids);
  delete from public.trader_progress where trader_id = any(v_ids);
  delete from public.traders where profile_id = any(v_ids);
  delete from public.profiles where id = any(v_ids);
  delete from auth.users where id = any(v_ids);

  foreach v_id in array v_ids loop
    insert into auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r103bf13-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r103bf13_' || substr(v_id::text, 33, 4), 'R103b-fix13 ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values ('e1700000-0000-0000-0000-000000000001', 'r103bf13_0001', 'R103b-fix13 0001', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values ('e1700000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
  on conflict (trader_id) do update set level = excluded.level, balance_usd = excluded.balance_usd,
    level_ref_balance = excluded.level_ref_balance, r_since_level = excluded.r_since_level,
    trades_since_level = excluded.trades_since_level, peak_balance_usd = excluded.peak_balance_usd,
    max_drawdown_usd = excluded.max_drawdown_usd, max_drawdown_pct = excluded.max_drawdown_pct;

  insert into public.crypto_pairs
    (symbol, price_precision, quantity_precision, tick_size, step_size, min_notional, max_leverage, sanity_min, sanity_max, active)
  values
    ('BTCUSDT', 2, 4, 0.10, 0.0001, 50, 125, 10000, 300000, true),
    ('ETHUSDT', 2, 3, 0.01, 0.001, 20, 100, 200, 10000, true),
    ('XAUUSDT', 2, 3, 0.01, 0.001, 5, 50, 1000, 10000, true),
    ('XRPUSDT', 4, 1, 0.0001, 0.1, 5, 75, 0.1, 10, true),
    ('SOLUSDT', 2, 2, 0.01, 0.01, 5, 50, 10, 1000, true),
    ('DOGEUSDT', 5, 0, 0.00001, 1, 5, 50, 0.005, 1, true),
    ('BNBUSDT', 2, 2, 0.01, 0.01, 5, 75, 100, 2000, true),
    ('HYPEUSDT', 2, 2, 0.01, 0.01, 5, 75, 1, 100, true),
    ('ZECUSDT', 2, 3, 0.01, 0.001, 5, 50, 50, 1000, true),
    ('XAGUSDT', 2, 3, 0.01, 0.001, 5, 20, 10, 200, true)
  on conflict (symbol) do update set step_size = excluded.step_size,
    min_notional = excluded.min_notional, max_leverage = excluded.max_leverage;

  insert into public.binance_prices (pair, mark_price, last_price, fetched_at)
  values
    ('BTCUSDT', 59300, 59300, now()),
    ('ETHUSDT', 1641, 1641, now()),
    ('XAUUSDT', 3640, 3640, now()),
    ('XRPUSDT', 0.5, 0.5, now()),
    ('SOLUSDT', 150, 150, now()),
    ('DOGEUSDT', 0.1234, 0.1234, now()),
    ('BNBUSDT', 600, 600, now()),
    ('HYPEUSDT', 10.1, 10.1, now()),
    ('ZECUSDT', 250, 250, now()),
    ('XAGUSDT', 45.1, 45.1, now())
  on conflict (pair) do update set mark_price = excluded.mark_price, last_price = excluded.last_price, fetched_at = excluded.fetched_at;

  -- 7 sinyal (satu per kasus; level cermin tests/56: SL 2%, TP 4%).
  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 60000, 58800, 62400, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-b1', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('sig-b1', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1700, 1666, 1768, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-b2', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('sig-b2', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3700, 3626, 3848, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-b3', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('sig-b3', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'SOLUSDT', 'BUY', 155, 151.9, 161.2, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-b4a', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('sig-b4a', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'XRPUSDT', 'BUY', 0.55, 0.539, 0.572, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig-b4b', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('sig-b4b', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'DOGEUSDT', 'BUY', 0.13, 0.1274, 0.1352, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig-b5', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('sig-b5', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'BNBUSDT', 'BUY', 610, 597.8, 634.4, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-b6', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('sig-b6', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'HYPEUSDT', 'BUY', 10.5, 10.29, 10.92, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-b7', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('sig-b7', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  -- Salinan per kasus (B3 tanpa salinan; B4a/B4b dua follower; B6 tiga).
  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-b1')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-b1', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b1', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-b2')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-b2', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b2', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-b4a')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-b4a1', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b4a1', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000004',
    (select v from test_state where k = 'sig-b4a')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-b4a2', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b4a2', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-b4b')::uuid, 100, 10, 10000);
  perform pg_temp.check('SETUP-copy-b4b1', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b4b1', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000004',
    (select v from test_state where k = 'sig-b4b')::uuid, 100, 10, 10000);
  perform pg_temp.check('SETUP-copy-b4b2', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b4b2', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-b5')::uuid, 100, 10, 10000);
  perform pg_temp.check('SETUP-copy-b5', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b5', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-b6')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-b6a', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b6a', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000004',
    (select v from test_state where k = 'sig-b6')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-b6b', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b6b', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000005',
    (select v from test_state where k = 'sig-b6')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-b6c', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b6c', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-b7')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-b7', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy-b7', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
end $$;

-- ---------------------------------------------------------------------------
-- SETUP-STATE: sinyal jadi AKTIF; salinan diberi keadaan order; mark ke
-- level penutup (B5: mark = entry, tidak menyentuh apa pun).
-- ---------------------------------------------------------------------------
do $$
declare
  v_n integer;
begin
  update public.signals set status = 'AKTIF', activated_at = now()
  where id in (select v::uuid from test_state where k like 'sig-b%');
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-aktif', v_n = 8, format('sinyal AKTIF=%s (harap 8)', v_n));

  update public.copies set binance_order_id = '711111', binance_sl_order_id = '711112',
    binance_tp_order_id = '711113', order_status = 'tp_hit', filled_at = now() - interval '5 minutes'
  where id = (select v from test_state where k = 'copy-b1')::uuid;
  update public.copies set binance_order_id = '722221', binance_sl_order_id = '722222',
    binance_tp_order_id = '722223', order_status = 'sl_hit', filled_at = now() - interval '5 minutes'
  where id = (select v from test_state where k = 'copy-b2')::uuid;
  update public.copies set binance_order_id = '744a11', binance_sl_order_id = '744a12',
    binance_tp_order_id = '744a13', order_status = 'tp_hit', filled_at = now() - interval '10 minutes'
  where id = (select v from test_state where k = 'copy-b4a1')::uuid;
  update public.copies set binance_order_id = '744a21', binance_sl_order_id = '744a22',
    binance_tp_order_id = '744a23', order_status = 'sl_hit', filled_at = now() - interval '5 minutes'
  where id = (select v from test_state where k = 'copy-b4a2')::uuid;
  update public.copies set binance_order_id = '744b11', binance_sl_order_id = '744b12',
    binance_tp_order_id = '744b13', order_status = 'sl_hit', filled_at = now() - interval '10 minutes'
  where id = (select v from test_state where k = 'copy-b4b1')::uuid;
  update public.copies set binance_order_id = '744b21', binance_sl_order_id = '744b22',
    binance_tp_order_id = '744b23', order_status = 'tp_hit', filled_at = now() - interval '5 minutes'
  where id = (select v from test_state where k = 'copy-b4b2')::uuid;
  update public.copies set binance_order_id = '755551', binance_sl_order_id = '755552',
    binance_tp_order_id = '755553', order_status = 'tp_hit', filled_at = now()
  where id = (select v from test_state where k = 'copy-b5')::uuid;
  -- B6a: tanpa order (tidak pernah terkirim): biarkan NULL apa adanya.
  update public.copies set order_status = 'failed', order_error = 'risk'
  where id = (select v from test_state where k = 'copy-b6b')::uuid;
  update public.copies set binance_order_id = '766661', binance_sl_order_id = '766662',
    binance_tp_order_id = '766663', order_status = 'sent'
  where id = (select v from test_state where k = 'copy-b6c')::uuid;
  update public.copies set binance_order_id = '777771', binance_sl_order_id = '777772',
    binance_tp_order_id = '777773', order_status = 'sent'
  where id = (select v from test_state where k = 'copy-b7')::uuid;
  select count(*) into v_n from public.copies
  where id in (select v::uuid from test_state where k like 'copy-b%')
    and (binance_order_id is not null or order_status = 'failed');
  perform pg_temp.check('SETUP-order', v_n = 10, format('salinan berkeadaan=%s (harap 10; B6a sengaja NULL)', v_n));

  update public.binance_prices set mark_price = 58700, last_price = 58700, fetched_at = now() where pair = 'BTCUSDT';
  update public.binance_prices set mark_price = 1770, last_price = 1770, fetched_at = now() where pair = 'ETHUSDT';
  update public.binance_prices set mark_price = 3600, last_price = 3600, fetched_at = now() where pair = 'XAUUSDT';
  update public.binance_prices set mark_price = 150, last_price = 150, fetched_at = now() where pair = 'SOLUSDT';
  update public.binance_prices set mark_price = 0.58, last_price = 0.58, fetched_at = now() where pair = 'XRPUSDT';
  update public.binance_prices set mark_price = 0.13, last_price = 0.13, fetched_at = now() where pair = 'DOGEUSDT';
  update public.binance_prices set mark_price = 580, last_price = 580, fetched_at = now() where pair = 'BNBUSDT';
  update public.binance_prices set mark_price = 11.0, last_price = 11.0, fetched_at = now() where pair = 'HYPEUSDT';
end $$;

-- ---------------------------------------------------------------------------
-- JALANKAN settle sekali (menutup semua sinyal yang sampelnya menyentuh
-- TP/SL), lalu periksa tiap kasus.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_s text;
  v_c record;
begin
  v_res := public.settle_signals();
  insert into test_state values ('settle', v_res::text) on conflict (k) do update set v = excluded.v;

  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-b1')::uuid;
  perform pg_temp.check('B1-signal', v_s = 'WIN', format('sig-b1=%s (harap WIN; sampel SL tapi salinan tp_hit)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-b2')::uuid;
  perform pg_temp.check('B2-signal', v_s = 'LOSS', format('sig-b2=%s (harap LOSS; sampel TP tapi salinan sl_hit)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-b3')::uuid;
  perform pg_temp.check('B3-signal', v_s = 'LOSS', format('sig-b3=%s (harap LOSS; tanpa salinan, ikut sampel)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-b4a')::uuid;
  perform pg_temp.check('B4a-signal', v_s = 'WIN', format('sig-b4a=%s (harap WIN; tp_hit paling awal menang)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-b4b')::uuid;
  perform pg_temp.check('B4b-signal', v_s = 'LOSS', format('sig-b4b=%s (harap LOSS; sl_hit paling awal menang)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-b5')::uuid;
  perform pg_temp.check('B5-signal', v_s = 'AKTIF', format('sig-b5=%s (harap AKTIF; sampel tidak menyentuh)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-b6')::uuid;
  perform pg_temp.check('B6d-signal', v_s = 'LOSS', format('sig-b6=%s (harap LOSS; ikut sampel)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-b7')::uuid;
  perform pg_temp.check('B7-signal', v_s = 'WIN', format('sig-b7=%s (harap WIN; sent tanpa fill, ikut sampel)', v_s));

  select status, order_status, order_error into v_c from public.copies
  where id = (select v from test_state where k = 'copy-b6a')::uuid;
  perform pg_temp.check('B6a-never', v_c.status = 'closed' and v_c.order_status = 'failed' and v_c.order_error = 'never_sent',
    format('copy-b6a status=%s order_status=%s order_error=%s (harap closed/failed/never_sent)', v_c.status, v_c.order_status, v_c.order_error));
  select status, order_status, order_error into v_c from public.copies
  where id = (select v from test_state where k = 'copy-b6b')::uuid;
  perform pg_temp.check('B6b-never-err', v_c.status = 'closed' and v_c.order_status = 'failed' and v_c.order_error = 'risk',
    format('copy-b6b status=%s order_status=%s order_error=%s (harap closed/failed/risk dipertahankan)', v_c.status, v_c.order_status, v_c.order_error));
  select status, order_status, order_error into v_c from public.copies
  where id = (select v from test_state where k = 'copy-b6c')::uuid;
  perform pg_temp.check('B6c-sent', v_c.status = 'closed' and v_c.order_status = 'sent' and v_c.order_error is null,
    format('copy-b6c status=%s order_status=%s order_error=%s (harap closed/sent/null)', v_c.status, v_c.order_status, v_c.order_error));
  select status, order_status into v_c from public.copies
  where id = (select v from test_state where k = 'copy-b7')::uuid;
  perform pg_temp.check('B7-copy', v_c.status = 'closed' and v_c.order_status = 'sent',
    format('copy-b7 status=%s order_status=%s (harap closed/sent)', v_c.status, v_c.order_status));

  perform pg_temp.check('B8-summary',
    (v_res->>'wins') = '3' and (v_res->>'losses') = '4' and (v_res->>'activated') = '0',
    format('settle=%s (harap wins 3 losses 4 activated 0)', v_res));
end $$;

-- ============================================================================
-- Ringkasan: tampilkan semua hasil.
-- ============================================================================
select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
  count(*) filter (where status = 'FAIL') as fail,
  count(*) as total from test_results;

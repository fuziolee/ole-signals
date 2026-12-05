-- ============================================================================
-- OLE Signals - tests/59_r103b_phantom_settle_guard_tests.sql
-- Tes verifikasi Ronde R103b-phantom (fantom WIN V8) di Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- mereset akun uji. Pola mengikuti 57_r103b_fix8_settle_guard_tests.sql:
-- user uji dibuat di auth.users, hasil dicatat ke tabel temp
-- test_results, satu tes gagal TIDAK menghentikan tes lain. Jalankan
-- ulang file ini untuk rerun - SETUP menghapus sisa run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis + sql/57 + sql/59 (FIX) atau tanpa
-- sql/59 (REPRO). Urutan scratch: bootstrap auth, 01, 02, 09, 12, 13,
-- 14, 15, 16, 17, 21, 22, 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35,
-- 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52,
-- 53, 54, 56, lalu 57, lalu 59 (hanya FIX). Identitas user disimulasikan
-- lewat klaim JWT (teknik R27); settle_signals dipanggil langsung
-- sebagai superuser scratch (SECURITY DEFINER, grant service_role saja
-- di live; superuser melewati grant).
--
-- Yang diuji (satu panggilan settle_signals menutup semua sinyal yang
-- sampelnya menyentuh TP; tiap kasus di pair berbeda; semua sinyal
-- HARUS tetap WIN, yang diuji adalah perlakuan SALINAN + notifikasi):
--   P1: cermin V8 - SELL, salinan 'failed' BER-ID Binance
--       (1000000315821286, error 'unknown') -> tidak ada notifikasi
--       penyalin. REPRO: notifikasi TERKIRIM (FAIL).
--   P2: salinan 'failed' tanpa ID + order_error lama 'risk' ->
--       failed + 'risk' dipertahankan, tidak ada notifikasi penyalin.
--       REPRO: notifikasi TERKIRIM (FAIL).
--   P3: salinan 'sent' tanpa fill -> notifikasi penyalin TETAP ada
--       (regresi jalur normal). REPRO: sama (PASS).
--   P4: salinan 'tp_hit' -> sinyal WIN via fill-override +
--       notifikasi penyalin TETAP ada (regresi jalur normal).
--       REPRO: sama (PASS).
--   P5: tanpa salinan -> sinyal ikut sampel (WIN) + notifikasi
--       trader tetap ada (regresi). REPRO: sama (PASS).
--   P6: ringkasan settle: wins 5, losses 0, activated 0.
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
-- SETUP: 2 user uji (A trader L1; C follower). Harga mark segar.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'e5900000-0000-0000-0000-000000000001', -- A trader
    'e5900000-0000-0000-0000-000000000003'  -- C follower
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
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r103bphant-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r103bphant_' || substr(v_id::text, 33, 4), 'R103b-phantom ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values ('e5900000-0000-0000-0000-000000000001', 'r103bphant_0001', 'R103b-phantom 0001', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values ('e5900000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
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
    ('BTCUSDT', 46000, 46000, now()),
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

  -- 5 sinyal (satu per kasus; level cermin tests/57: SL 2%, TP 4%).
  -- P1 SELL cermin V8: entry 45000, SL 45900 (+2%), TP 43200 (-4%).
  v_res := pg_temp.post('e5900000-0000-0000-0000-000000000001', 'BTCUSDT', 'SELL', 45000, 45900, 43200, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-p1', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-p1', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  v_res := pg_temp.post('e5900000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1700, 1666, 1768, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-p2', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-p2', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  v_res := pg_temp.post('e5900000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3700, 3626, 3848, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-p3', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-p3', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  v_res := pg_temp.post('e5900000-0000-0000-0000-000000000001', 'SOLUSDT', 'BUY', 155, 151.9, 161.2, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-p4', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-p4', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  v_res := pg_temp.post('e5900000-0000-0000-0000-000000000001', 'XRPUSDT', 'BUY', 0.55, 0.539, 0.572, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig-p5', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-p5', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  -- Salinan per kasus (P5 tanpa salinan).
  v_res := pg_temp.copy('e5900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-p1')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-p1', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-p1', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  v_res := pg_temp.copy('e5900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-p2')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-p2', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-p2', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  v_res := pg_temp.copy('e5900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-p3')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-p3', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-p3', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  v_res := pg_temp.copy('e5900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-p4')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-p4', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-p4', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- SETUP-STATE: sinyal jadi AKTIF; salinan diberi keadaan order; mark ke
-- level penutup (TP tersentuh di semua kasus).
-- ---------------------------------------------------------------------------
do $$
declare
  v_n integer;
begin
  update public.signals set status = 'AKTIF', activated_at = now()
  where id in (select v::uuid from test_state where k like 'sig-p%');
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-aktif', v_n = 5, format('sinyal AKTIF=%s (harap 5)', v_n));

  -- P1 cermin V8: ID Binance live yang sama (entry + TP), status
  -- 'failed', error 'unknown'. SL order id tidak diketahui di V8,
  -- dibiarkan NULL (yang penting: ID non-null + failed).
  update public.copies set binance_order_id = '1000000315821286',
    binance_tp_order_id = '1000000315821296', order_status = 'failed', order_error = 'unknown'
  where id = (select v from test_state where k = 'copy-p1')::uuid;
  -- P2: tanpa order + error lama 'risk' (jangan timpa).
  update public.copies set order_status = 'failed', order_error = 'risk'
  where id = (select v from test_state where k = 'copy-p2')::uuid;
  update public.copies set binance_order_id = '833331', binance_sl_order_id = '833332',
    binance_tp_order_id = '833333', order_status = 'sent'
  where id = (select v from test_state where k = 'copy-p3')::uuid;
  update public.copies set binance_order_id = '844441', binance_sl_order_id = '844442',
    binance_tp_order_id = '844443', order_status = 'tp_hit', filled_at = now() - interval '5 minutes'
  where id = (select v from test_state where k = 'copy-p4')::uuid;
  select count(*) into v_n from public.copies
  where id in (select v::uuid from test_state where k like 'copy-p%')
    and (binance_order_id is not null or order_status = 'failed');
  perform pg_temp.check('SETUP-order', v_n = 4, format('salinan berkeadaan=%s (harap 4)', v_n));

  update public.binance_prices set mark_price = 43100, last_price = 43100, fetched_at = now() where pair = 'BTCUSDT';
  update public.binance_prices set mark_price = 1770, last_price = 1770, fetched_at = now() where pair = 'ETHUSDT';
  update public.binance_prices set mark_price = 3850, last_price = 3850, fetched_at = now() where pair = 'XAUUSDT';
  update public.binance_prices set mark_price = 162, last_price = 162, fetched_at = now() where pair = 'SOLUSDT';
  update public.binance_prices set mark_price = 0.58, last_price = 0.58, fetched_at = now() where pair = 'XRPUSDT';
end $$;

-- ---------------------------------------------------------------------------
-- JALANKAN settle sekali (menutup semua sinyal yang sampelnya menyentuh
-- TP), lalu periksa tiap kasus: sinyal tetap WIN; salinan gagal tidak
-- mendapat notifikasi; salinan normal tetap mendapat notifikasi.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_s text;
  v_c record;
  v_n integer;
begin
  v_res := public.settle_signals();
  insert into test_state values ('settle', v_res::text) on conflict (k) do update set v = excluded.v;

  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-p1')::uuid;
  perform pg_temp.check('P1-signal', v_s = 'WIN', format('sig-p1=%s (harap WIN; sinyal settle dari harga)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-p2')::uuid;
  perform pg_temp.check('P2-signal', v_s = 'WIN', format('sig-p2=%s (harap WIN)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-p3')::uuid;
  perform pg_temp.check('P3-signal', v_s = 'WIN', format('sig-p3=%s (harap WIN)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-p4')::uuid;
  perform pg_temp.check('P4-signal', v_s = 'WIN', format('sig-p4=%s (harap WIN; fill-override setuju)', v_s));
  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-p5')::uuid;
  perform pg_temp.check('P5-signal', v_s = 'WIN', format('sig-p5=%s (harap WIN; tanpa salinan, ikut sampel)', v_s));

  select status, order_status, order_error into v_c from public.copies
  where id = (select v from test_state where k = 'copy-p1')::uuid;
  perform pg_temp.check('P1-copy', v_c.status = 'closed' and v_c.order_status = 'failed' and v_c.order_error = 'unknown',
    format('copy-p1 status=%s order_status=%s order_error=%s (harap closed/failed/unknown dipertahankan)', v_c.status, v_c.order_status, v_c.order_error));
  select status, order_status, order_error into v_c from public.copies
  where id = (select v from test_state where k = 'copy-p2')::uuid;
  perform pg_temp.check('P2-copy', v_c.status = 'closed' and v_c.order_status = 'failed' and v_c.order_error = 'risk',
    format('copy-p2 status=%s order_status=%s order_error=%s (harap closed/failed/risk dipertahankan)', v_c.status, v_c.order_status, v_c.order_error));
  select status, order_status into v_c from public.copies
  where id = (select v from test_state where k = 'copy-p3')::uuid;
  perform pg_temp.check('P3-copy', v_c.status = 'closed' and v_c.order_status = 'sent',
    format('copy-p3 status=%s order_status=%s (harap closed/sent)', v_c.status, v_c.order_status));
  select status, order_status into v_c from public.copies
  where id = (select v from test_state where k = 'copy-p4')::uuid;
  perform pg_temp.check('P4-copy', v_c.status = 'closed' and v_c.order_status = 'tp_hit',
    format('copy-p4 status=%s order_status=%s (harap closed/tp_hit)', v_c.status, v_c.order_status));

  -- Notifikasi per sinyal (tipe tp_sl): trader selalu 1; penyalin 0
  -- untuk salinan gagal (P1, P2) dan 1 untuk salinan normal (P3, P4).
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-p1')::uuid
    and type = 'tp_sl' and user_id = 'e5900000-0000-0000-0000-000000000001';
  perform pg_temp.check('P1-notif-trader', v_n = 1, format('notif trader P1=%s (harap 1)', v_n));
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-p1')::uuid
    and type = 'tp_sl' and user_id = 'e5900000-0000-0000-0000-000000000003';
  perform pg_temp.check('P1-notif-copy', v_n = 0, format('notif penyalin P1=%s (harap 0; REPRO: 1)', v_n));
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-p2')::uuid
    and type = 'tp_sl' and user_id = 'e5900000-0000-0000-0000-000000000001';
  perform pg_temp.check('P2-notif-trader', v_n = 1, format('notif trader P2=%s (harap 1)', v_n));
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-p2')::uuid
    and type = 'tp_sl' and user_id = 'e5900000-0000-0000-0000-000000000003';
  perform pg_temp.check('P2-notif-copy', v_n = 0, format('notif penyalin P2=%s (harap 0; REPRO: 1)', v_n));
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-p3')::uuid
    and type = 'tp_sl' and user_id = 'e5900000-0000-0000-0000-000000000003';
  perform pg_temp.check('P3-notif-copy', v_n = 1, format('notif penyalin P3=%s (harap 1; regresi jalur normal)', v_n));
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-p4')::uuid
    and type = 'tp_sl' and user_id = 'e5900000-0000-0000-0000-000000000003';
  perform pg_temp.check('P4-notif-copy', v_n = 1, format('notif penyalin P4=%s (harap 1; regresi jalur normal)', v_n));
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-p5')::uuid
    and type = 'tp_sl' and user_id = 'e5900000-0000-0000-0000-000000000001';
  perform pg_temp.check('P5-notif-trader', v_n = 1, format('notif trader P5=%s (harap 1; tanpa salinan)', v_n));

  perform pg_temp.check('P6-summary',
    (v_res->>'wins') = '5' and (v_res->>'losses') = '0' and (v_res->>'activated') = '0',
    format('settle=%s (harap wins 5 losses 0 activated 0)', v_res));
end $$;

-- ============================================================================
-- Ringkasan: tampilkan semua hasil.
-- ============================================================================
select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
  count(*) filter (where status = 'FAIL') as fail,
  count(*) as total from test_results;

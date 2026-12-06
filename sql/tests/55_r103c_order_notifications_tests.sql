-- ============================================================================
-- OLE Signals - tests/55_r103c_order_notifications_tests.sql
-- Tes verifikasi Ronde R103c (notifikasi order Q17) di Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- mereset akun uji. Pola mengikuti
-- 59_r103b_phantom_settle_guard_tests.sql: user uji dibuat di
-- auth.users, hasil dicatat ke tabel temp test_results, satu tes gagal
-- TIDAK menghentikan tes lain. Jalankan ulang file ini untuk rerun -
-- SETUP menghapus sisa run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis + sql/55 (FIX) atau tanpa sql/55
-- (REPRO). Urutan scratch: bootstrap auth, 01, 02, 09, 12, 13, 14,
-- 15, 16, 17, 21, 22, 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35,
-- 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51,
-- 52, 53, 54, 56, lalu 57, lalu 55 (hanya FIX). Identitas user
-- disimulasikan lewat klaim JWT (teknik R27); notify_order_event dan
-- settle_signals dipanggil langsung sebagai superuser scratch
-- (SECURITY DEFINER, grant service_role saja di live; superuser
-- melewati grant).
--
-- Yang diuji (helper notify_order_event + Rule S di settle_signals):
--   T1: 'sent' -> baris order_sent ada; title persis; message hanya
--       pair + arah (tanpa entry/SL/TP/notional/orderId).
--       REPRO: helper tidak ada (FAIL).
--   T2: 'failed' + kode insufficient_balance -> frasa allowlist
--       persis. REPRO: helper tidak ada (FAIL).
--   T3: idempotensi: 'sent' kedua -> code 'skipped', tetap 1 baris.
--       REPRO: helper tidak ada (FAIL).
--   T4: Rule Y: tp_sl sudah ada -> 'tp' dilewati (code 'skipped'),
--       0 baris order_tp. REPRO: helper tidak ada (FAIL).
--   T5: Rule S: order_tp sudah ada -> settle TIDAK menulis tp_sl
--       penyalin (0), tp_sl trader tetap 1. REPRO: tp_sl penyalin
--       TERTULIS (FAIL).
--   T6: event tak dikenal ('floating') -> code 'ignored', 0 baris.
--       REPRO: helper tidak ada (FAIL).
--   T7: tanpa order_tp -> tp_sl penyalin tetap ditulis (1). Regresi
--       jalur normal. REPRO: sama (PASS).
--   T8: 'failed' untuk salinan tanpa binance_order_id (pre-flight)
--       tetap insert, kode tak dikenal -> frasa default.
--       REPRO: helper tidak ada (FAIL).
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

-- Pembungkus helper: di REPRO (tanpa sql/55) fungsi tidak ada; tangkap
-- undefined_function supaya tes mencatat FAIL, bukan menghentikan
-- seluruh file dengan ERROR.
create or replace function pg_temp.notify(p_copy uuid, p_event text,
  p_reason text default null)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  v_res := public.notify_order_event(p_copy, p_event, p_reason);
  return v_res;
exception when undefined_function then
  return jsonb_build_object('ok', false, 'code', 'missing');
end;
$func$;

-- ---------------------------------------------------------------------------
-- SETUP: 2 user uji (A trader L1; C follower). Harga mark segar, jauh
-- dari entry sinyal PENDING (supaya settle tidak mengaktifkannya).
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'e5500000-0000-0000-0000-000000000001', -- A trader
    'e5500000-0000-0000-0000-000000000003'  -- C follower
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
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r103c-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r103c_' || substr(v_id::text, 33, 4), 'R103c ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values ('e5500000-0000-0000-0000-000000000001', 'r103c_0001', 'R103c 0001', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values ('e5500000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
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

  -- 5 sinyal (level cermin tests/59: SL 2%, TP 4%).
  v_res := pg_temp.post('e5500000-0000-0000-0000-000000000001', 'BTCUSDT', 'SELL', 45000, 45900, 43200, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-1', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-1', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
  v_res := pg_temp.post('e5500000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1700, 1666, 1768, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-2', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-2', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
  v_res := pg_temp.post('e5500000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3700, 3626, 3848, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-3', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-3', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
  v_res := pg_temp.post('e5500000-0000-0000-0000-000000000001', 'SOLUSDT', 'BUY', 155, 151.9, 161.2, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-4', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-4', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
  v_res := pg_temp.post('e5500000-0000-0000-0000-000000000001', 'XRPUSDT', 'BUY', 0.55, 0.539, 0.572, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig-5', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-5', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  -- Salinan per sinyal (semua follower C; copy-5 tanpa order id,
  -- cermin salinan manual/pre-flight untuk T8).
  v_res := pg_temp.copy('e5500000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-1')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-1', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-1', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
  v_res := pg_temp.copy('e5500000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-2')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-2', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-2', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
  v_res := pg_temp.copy('e5500000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-3')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-3', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-3', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
  v_res := pg_temp.copy('e5500000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-4')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-4', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-4', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
  v_res := pg_temp.copy('e5500000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-5')::uuid, 100, 10, 10000);
  perform pg_temp.check('SETUP-copy-5', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-5', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  -- Keadaan order: copy-1/2/3/4 punya ID Binance (cermin 'sent');
  -- copy-5 tanpa ID (pre-flight/manual).
  update public.copies set binance_order_id = '1000000315821286',
    binance_sl_order_id = '1000000315821287', binance_tp_order_id = '1000000315821288',
    order_status = 'sent'
  where id = (select v from test_state where k = 'copy-1')::uuid;
  update public.copies set binance_order_id = '1000000315821296',
    binance_sl_order_id = '1000000315821297', binance_tp_order_id = '1000000315821298',
    order_status = 'sent'
  where id = (select v from test_state where k = 'copy-2')::uuid;
  update public.copies set binance_order_id = '833331', binance_sl_order_id = '833332',
    binance_tp_order_id = '833333', order_status = 'sent'
  where id = (select v from test_state where k = 'copy-3')::uuid;
  update public.copies set binance_order_id = '844441', binance_sl_order_id = '844442',
    binance_tp_order_id = '844443', order_status = 'sent'
  where id = (select v from test_state where k = 'copy-4')::uuid;
end $$;

-- ---------------------------------------------------------------------------
-- T1-T4, T6, T8: helper notify_order_event langsung (tanpa settle).
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_n integer;
  v_row record;
begin
  -- T1: 'sent' untuk copy-1 (BTCUSDT SELL, entry 45000, SL 45900,
  -- TP 43200, notional 5000, order id 1000000315821286).
  v_res := pg_temp.notify((select v from test_state where k = 'copy-1')::uuid, 'sent');
  perform pg_temp.check('T1-sent-insert', (v_res->>'code') = 'inserted',
    format('res=%s (harap code inserted)', v_res));
  select title, message into v_row from public.notifications
  where signal_id = (select v from test_state where k = 'sig-1')::uuid
    and type = 'order_sent' and user_id = 'e5500000-0000-0000-0000-000000000003';
  perform pg_temp.check('T1-sent-title', found and v_row.title = 'Order terkirim ke Binance',
    format('title=%s (harap "Order terkirim ke Binance")', v_row.title));
  perform pg_temp.check('T1-sent-generic', found
    and position('45000' in v_row.title || ' ' || v_row.message) = 0
    and position('45900' in v_row.title || ' ' || v_row.message) = 0
    and position('43200' in v_row.title || ' ' || v_row.message) = 0
    and position('5000' in v_row.title || ' ' || v_row.message) = 0
    and position('1000000315821286' in v_row.title || ' ' || v_row.message) = 0,
    format('msg=%s (harap tanpa entry/SL/TP/notional/orderId)', v_row.message));
  perform pg_temp.check('T1-sent-pair', found
    and v_row.message like 'BTCUSDT SELL:%',
    format('msg=%s (harap diawali "BTCUSDT SELL:")', v_row.message));

  -- T2: 'failed' + insufficient_balance untuk copy-2 (ETHUSDT BUY).
  v_res := pg_temp.notify((select v from test_state where k = 'copy-2')::uuid, 'failed', 'insufficient_balance');
  select message into v_row from public.notifications
  where signal_id = (select v from test_state where k = 'sig-2')::uuid
    and type = 'order_failed' and user_id = 'e5500000-0000-0000-0000-000000000003';
  perform pg_temp.check('T2-failed-reason', (v_res->>'code') = 'inserted' and found
    and v_row.message like '%Saldo Binance tidak cukup untuk margin order ini.%',
    format('res=%s msg=%s (harap frasa allowlist persis)', v_res, v_row.message));

  -- T3: idempotensi: 'sent' kedua untuk copy-1 -> skipped, tetap 1.
  v_res := pg_temp.notify((select v from test_state where k = 'copy-1')::uuid, 'sent');
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-1')::uuid
    and type = 'order_sent' and user_id = 'e5500000-0000-0000-0000-000000000003';
  perform pg_temp.check('T3-idempotent', (v_res->>'code') = 'skipped' and v_n = 1,
    format('res=%s count=%s (harap skipped + 1 baris)', v_res, v_n));

  -- T4: Rule Y: sisipkan tp_sl dulu untuk copy-2, lalu 'tp' harus
  -- dilewati (hasil sudah diberitakan lewat tp_sl).
  insert into public.notifications (user_id, type, title, message, signal_id)
  values ('e5500000-0000-0000-0000-000000000003', 'tp_sl', 'TP/SL', 'hasil sinyal', (select v from test_state where k = 'sig-2')::uuid);
  v_res := pg_temp.notify((select v from test_state where k = 'copy-2')::uuid, 'tp');
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-2')::uuid
    and type = 'order_tp' and user_id = 'e5500000-0000-0000-0000-000000000003';
  perform pg_temp.check('T4-ruleY', (v_res->>'code') = 'skipped' and v_n = 0,
    format('res=%s order_tp=%s (harap skipped + 0 baris)', v_res, v_n));

  -- T6: event tak dikenal ('floating') -> ignored, 0 baris.
  v_res := pg_temp.notify((select v from test_state where k = 'copy-1')::uuid, 'floating');
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-1')::uuid
    and type = 'floating';
  perform pg_temp.check('T6-floating', (v_res->>'code') = 'ignored' and v_n = 0,
    format('res=%s floating=%s (harap ignored + 0 baris)', v_res, v_n));

  -- T8: 'failed' untuk copy-5 tanpa binance_order_id, kode tak
  -- dikenal -> frasa default, tetap insert (pre-flight).
  v_res := pg_temp.notify((select v from test_state where k = 'copy-5')::uuid, 'failed', 'kode_tidak_dikenal');
  select message into v_row from public.notifications
  where signal_id = (select v from test_state where k = 'sig-5')::uuid
    and type = 'order_failed' and user_id = 'e5500000-0000-0000-0000-000000000003';
  perform pg_temp.check('T8-failed-default', (v_res->>'code') = 'inserted' and found
    and v_row.message like '%Order gagal terkirim, coba lagi.%',
    format('res=%s msg=%s (harap frasa default)', v_res, v_row.message));
end $$;

-- ---------------------------------------------------------------------------
-- T5 + T7: Rule S lewat settle_signals. Sisipkan order_tp untuk copy-3
-- (XAUUSDT) sebelum settle; copy-4 (SOLUSDT) tanpa order_tp.
-- Sinyal 3 dan 4 jadi AKTIF, mark ke TP; sinyal 1/2/5 tetap PENDING
-- (mark jauh dari entry) supaya tidak ikut settle.
-- ---------------------------------------------------------------------------
do $$
declare
  v_n integer;
begin
  insert into public.notifications (user_id, type, title, message, signal_id)
  values ('e5500000-0000-0000-0000-000000000003', 'order_tp', 'Take Profit kena di Binance', 'XAUUSDT BUY: Take Profit salinan kamu kena di Binance. Buka detail untuk melihat hasilnya.', (select v from test_state where k = 'sig-3')::uuid);

  update public.signals set status = 'AKTIF', activated_at = now()
  where id in ((select v from test_state where k = 'sig-3')::uuid, (select v from test_state where k = 'sig-4')::uuid);
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-aktif', v_n = 2, format('sinyal AKTIF=%s (harap 2)', v_n));

  update public.binance_prices set mark_price = 3850, last_price = 3850, fetched_at = now() where pair = 'XAUUSDT';
  update public.binance_prices set mark_price = 162, last_price = 162, fetched_at = now() where pair = 'SOLUSDT';
end $$;

do $$
declare
  v_res jsonb;
  v_s text;
  v_n integer;
begin
  v_res := public.settle_signals();
  insert into test_state values ('settle', v_res::text) on conflict (k) do update set v = excluded.v;

  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-3')::uuid;
  perform pg_temp.check('T5-signal', v_s = 'WIN', format('sig-3=%s (harap WIN)', v_s));
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-3')::uuid
    and type = 'tp_sl' and user_id = 'e5500000-0000-0000-0000-000000000001';
  perform pg_temp.check('T5-notif-trader', v_n = 1, format('notif trader sig-3=%s (harap 1)', v_n));
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-3')::uuid
    and type = 'tp_sl' and user_id = 'e5500000-0000-0000-0000-000000000003';
  perform pg_temp.check('T5-notif-copy', v_n = 0, format('notif penyalin sig-3=%s (harap 0; REPRO: 1, Rule S absen)', v_n));

  select status into v_s from public.signals where id = (select v from test_state where k = 'sig-4')::uuid;
  perform pg_temp.check('T7-signal', v_s = 'WIN', format('sig-4=%s (harap WIN)', v_s));
  select count(*) into v_n from public.notifications
  where signal_id = (select v from test_state where k = 'sig-4')::uuid
    and type = 'tp_sl' and user_id = 'e5500000-0000-0000-0000-000000000003';
  perform pg_temp.check('T7-notif-copy', v_n = 1, format('notif penyalin sig-4=%s (harap 1; regresi jalur normal)', v_n));

  perform pg_temp.check('T5T7-summary',
    (v_res->>'wins') = '2' and (v_res->>'losses') = '0' and (v_res->>'activated') = '0',
    format('settle=%s (harap wins 2 losses 0 activated 0)', v_res));
end $$;

-- ============================================================================
-- Ringkasan: tampilkan semua hasil.
-- ============================================================================
select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
  count(*) filter (where status = 'FAIL') as fail,
  count(*) as total from test_results;

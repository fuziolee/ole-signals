-- ============================================================================
-- OLE Signals - tests/61_r103b_fix29_tests.sql
-- Tes verifikasi Ronde r103b-fix29 (notifikasi salinan macet) di Postgres
-- SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- mereset akun uji. Pola mengikuti 55_r103c_order_notifications_tests.sql:
-- user uji dibuat di auth.users, hasil dicatat ke tabel temp test_results,
-- satu tes gagal TIDAK menghentikan tes lain. Jalankan ulang file ini
-- untuk rerun - SETUP menghapus sisa run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis + sql/55 (REPRO) atau + sql/61 (FIX).
-- Urutan scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17,
-- 21, 22, 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39,
-- 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 56, lalu
-- 57, 58, 59, 60, 55, lalu 61 (hanya FIX). notify_order_event dipanggil
-- langsung sebagai superuser scratch (SECURITY DEFINER, grant
-- service_role saja di live; superuser melewati grant).
--
-- Yang diuji (event 'replace_stuck' di notify_order_event, sql/61):
--   T1: 'replace_stuck' + 'leverage' -> inserted; type, judul, pesan
--       PERSIS (pair + arah + kalimat tindakan leverage); pesan TIDAK
--       memuat angka harga/notional fixture. Salinan ini memodelkan
--       salinan live 5352783b yang sudah macet sebelum deploy: tanpa
--       notifikasi sebelumnya, panggil pertama langsung insert.
--       REPRO: helper tidak kenal event -> 'ignored' (FAIL).
--   T2: 'risk' -> kalimat tindakan kecilkan ukuran. REPRO: FAIL.
--   T3: 'minnotional' -> kalimat tindakan besarkan ukuran. REPRO: FAIL.
--   T4: 'insufficient_balance' -> kalimat tindakan saldo. REPRO: FAIL.
--   T5: 'network' -> kalimat dicoba lagi otomatis. REPRO: FAIL.
--   T6: kode tak dikenal -> kalimat default, inserted. REPRO: FAIL.
--   T7: dedup episode sama: panggil kedua -> 'skipped', tetap 1 baris.
--       REPRO: 'missing' (FAIL).
--   T8: episode baru (signals.updated_at di-bump = simulasi edit baru)
--       -> panggil lagi -> 'inserted', jadi 2 baris. REPRO: FAIL.
--   T9: penyalin = trader sendiri (salinan sendiri) -> inserted, tanpa
--       pengecualian actor. REPRO: FAIL.
--   T10: regresi: 'sent' tetap insert + idempoten; 'failed' + 'leverage'
--       tetap memakai kalimat order_failed lama (bukan kalimat tindakan
--       baru). REPRO: sama (PASS).
--   T11: regresi: update_signal tetap menaikkan version + menulis
--       signal_edited untuk penyalin (sql/61 tidak merusak jalur itu).
--       REPRO: sama (PASS).
-- Harapan REPRO: 9 FAIL (T1-T8, T9) + sisanya PASS. Harapan FIX: semua PASS.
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

-- Pembungkus helper: di REPRO (tanpa sql/61) fungsi tidak kenal event
-- 'replace_stuck' (kembalikan 'ignored'); bila fungsi belum ada sama
-- sekali, tangkap undefined_function supaya tes mencatat FAIL, bukan
-- menghentikan seluruh file dengan ERROR.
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

  -- 7 sinyal PENDING (SL 2%, TP 4%; BNB entry di atas mark).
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
  v_res := pg_temp.post('e5500000-0000-0000-0000-000000000001', 'DOGEUSDT', 'BUY', 0.13, 0.1274, 0.1352, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig-6', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-6', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
  v_res := pg_temp.post('e5500000-0000-0000-0000-000000000001', 'BNBUSDT', 'BUY', 610, 597.8, 634.4, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig-7', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig-7', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  -- Salinan: copy-1..6 follower C; copy-7 trader A menyalin sinyalnya
  -- sendiri (kasus live: trader = penyalin).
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
  v_res := pg_temp.copy('e5500000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig-6')::uuid, 100, 10, 10000);
  perform pg_temp.check('SETUP-copy-6', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-6', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
  v_res := pg_temp.copy('e5500000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig-7')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy-7', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy-7', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  -- Keadaan order: semua salinan punya ID Binance (cermin 'sent').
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
  update public.copies set binance_order_id = '833341', binance_sl_order_id = '833342',
    binance_tp_order_id = '833343', order_status = 'sent'
  where id = (select v from test_state where k = 'copy-4')::uuid;
  update public.copies set binance_order_id = '833351', binance_sl_order_id = '833352',
    binance_tp_order_id = '833353', order_status = 'sent'
  where id = (select v from test_state where k = 'copy-5')::uuid;
  update public.copies set binance_order_id = '833361', binance_sl_order_id = '833362',
    binance_tp_order_id = '833363', order_status = 'sent'
  where id = (select v from test_state where k = 'copy-6')::uuid;
  update public.copies set binance_order_id = '833371', binance_sl_order_id = '833372',
    binance_tp_order_id = '833373', order_status = 'sent'
  where id = (select v from test_state where k = 'copy-7')::uuid;
end $$;

-- ---------------------------------------------------------------------------
-- T1: replace_stuck + leverage -> inserted, teks PERSIS, tanpa angka.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_title text;
  v_msg text;
  v_n integer;
begin
  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-1')::uuid, 'replace_stuck', 'leverage');
  perform pg_temp.check('T1-code', (v_res->>'code') = 'inserted', format('res=%s (harap inserted)', v_res));
  select title, message into v_title, v_msg from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-1')::uuid
    and type = 'order_replace_stuck';
  perform pg_temp.check('T1-type-title', v_title = 'Salinan belum mengikuti perubahan',
    format('title=%s', v_title));
  perform pg_temp.check('T1-msg-exact', v_msg = 'BTCUSDT SELL: Salinan kamu belum mengikuti perubahan terakhir. Turunkan leverage salinan lewat "Ubah risiko", atau batalkan salinan lalu salin ulang dengan leverage yang lolos.',
    format('msg=%s', v_msg));
  perform pg_temp.check('T1-no-numbers', v_msg not like '%45000%' and v_msg not like '%45900%'
    and v_msg not like '%43200%' and v_msg not like '%5000%' and v_msg not like '%10x%',
    format('msg=%s (tidak boleh memuat angka fixture)', v_msg));
  select count(*) into v_n from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-1')::uuid
    and type = 'order_replace_stuck';
  perform pg_temp.check('T1-count', v_n = 1, format('baris=%s (harap 1)', v_n));
end $$;

-- ---------------------------------------------------------------------------
-- T2-T6: pemetaan tindakan per kode (satu salinan segar per kode).
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_msg text;
begin
  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-2')::uuid, 'replace_stuck', 'risk');
  perform pg_temp.check('T2-code', (v_res->>'code') = 'inserted', format('res=%s', v_res));
  select message into v_msg from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-2')::uuid
    and type = 'order_replace_stuck';
  perform pg_temp.check('T2-action', v_msg like '%Kecilkan ukuran salinan lewat "Ubah risiko"%',
    format('msg=%s', v_msg));

  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-3')::uuid, 'replace_stuck', 'minnotional');
  perform pg_temp.check('T3-code', (v_res->>'code') = 'inserted', format('res=%s', v_res));
  select message into v_msg from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-3')::uuid
    and type = 'order_replace_stuck';
  perform pg_temp.check('T3-action', v_msg like '%Besarkan ukuran salinan lewat "Ubah risiko"%',
    format('msg=%s', v_msg));

  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-4')::uuid, 'replace_stuck', 'insufficient_balance');
  perform pg_temp.check('T4-code', (v_res->>'code') = 'inserted', format('res=%s', v_res));
  select message into v_msg from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-4')::uuid
    and type = 'order_replace_stuck';
  perform pg_temp.check('T4-action', v_msg like '%Tambah saldo Binance%',
    format('msg=%s', v_msg));

  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-5')::uuid, 'replace_stuck', 'network');
  perform pg_temp.check('T5-code', (v_res->>'code') = 'inserted', format('res=%s', v_res));
  select message into v_msg from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-5')::uuid
    and type = 'order_replace_stuck';
  perform pg_temp.check('T5-action', v_msg like '%dicoba lagi otomatis%',
    format('msg=%s', v_msg));

  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-6')::uuid, 'replace_stuck', 'kode_tidak_dikenal_xyz');
  perform pg_temp.check('T6-code', (v_res->>'code') = 'inserted', format('res=%s', v_res));
  select message into v_msg from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-6')::uuid
    and type = 'order_replace_stuck';
  perform pg_temp.check('T6-action', v_msg like '%Buka detail salinan untuk memeriksa statusnya%',
    format('msg=%s', v_msg));
end $$;

-- ---------------------------------------------------------------------------
-- T7: dedup episode sama (panggil kedua -> skipped, tetap 1 baris).
-- T8: episode baru (updated_at di-bump) -> inserted, jadi 2 baris.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-1')::uuid, 'replace_stuck', 'leverage');
  perform pg_temp.check('T7-skipped', (v_res->>'code') = 'skipped', format('res=%s (harap skipped)', v_res));
  select count(*) into v_n from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-1')::uuid
    and type = 'order_replace_stuck';
  perform pg_temp.check('T7-count', v_n = 1, format('baris=%s (harap 1)', v_n));

  update public.signals set version = version + 1, updated_at = now()
  where id = (select v from test_state where k = 'sig-1')::uuid;
  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-1')::uuid, 'replace_stuck', 'leverage');
  perform pg_temp.check('T8-inserted', (v_res->>'code') = 'inserted', format('res=%s (harap inserted)', v_res));
  select count(*) into v_n from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-1')::uuid
    and type = 'order_replace_stuck';
  perform pg_temp.check('T8-count', v_n = 2, format('baris=%s (harap 2)', v_n));
end $$;

-- ---------------------------------------------------------------------------
-- T9: penyalin = trader sendiri -> inserted (tanpa pengecualian actor).
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-7')::uuid, 'replace_stuck', 'leverage');
  perform pg_temp.check('T9-code', (v_res->>'code') = 'inserted', format('res=%s (harap inserted)', v_res));
  select count(*) into v_n from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000001'
    and signal_id = (select v from test_state where k = 'sig-7')::uuid
    and type = 'order_replace_stuck';
  perform pg_temp.check('T9-count', v_n = 1, format('baris=%s (harap 1)', v_n));
end $$;

-- ---------------------------------------------------------------------------
-- T10: regresi type lama. 'sent' tetap insert + idempoten; 'failed' +
-- 'leverage' tetap memakai kalimat order_failed lama (bukan kalimat
-- tindakan baru).
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_msg text;
  v_n integer;
begin
  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-2')::uuid, 'sent', null);
  perform pg_temp.check('T10-sent', (v_res->>'code') = 'inserted', format('res=%s', v_res));
  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-2')::uuid, 'sent', null);
  perform pg_temp.check('T10-sent-skip', (v_res->>'code') = 'skipped', format('res=%s (harap skipped)', v_res));
  select count(*) into v_n from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-2')::uuid
    and type = 'order_sent';
  perform pg_temp.check('T10-sent-count', v_n = 1, format('baris=%s (harap 1)', v_n));

  v_res := pg_temp.notify(
    (select v from test_state where k = 'copy-3')::uuid, 'failed', 'leverage');
  perform pg_temp.check('T10-failed', (v_res->>'code') = 'inserted', format('res=%s', v_res));
  select message into v_msg from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-3')::uuid
    and type = 'order_failed';
  perform pg_temp.check('T10-failed-text', v_msg like '%Leverage melanggar batas keamanan.%'
    and v_msg not like '%Ubah risiko%',
    format('msg=%s (kalimat order_failed lama, tanpa kalimat tindakan baru)', v_msg));
end $$;

-- ---------------------------------------------------------------------------
-- T11: regresi update_signal: version naik + signal_edited tertulis
-- untuk penyalin (sql/61 tidak merusak jalur itu).
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_ver integer;
  v_n integer;
begin
  perform pg_temp.as_user('e5500000-0000-0000-0000-000000000001');
  select version into v_ver from public.signals
  where id = (select v from test_state where k = 'sig-2')::uuid;
  v_res := public.update_signal(
    (select v from test_state where k = 'sig-2')::uuid,
    'ETHUSDT', 'BUY', 1701, 1667, 1769, 5000, 10, 'stop', v_ver);
  perform pg_temp.clear_user();
  perform pg_temp.check('T11-update', (v_res->>'ok') = 'true', format('res=%s', v_res));
  select version into v_ver from public.signals
  where id = (select v from test_state where k = 'sig-2')::uuid;
  perform pg_temp.check('T11-version', v_ver = 2, format('version=%s (harap 2)', v_ver));
  select count(*) into v_n from public.notifications
  where user_id = 'e5500000-0000-0000-0000-000000000003'
    and signal_id = (select v from test_state where k = 'sig-2')::uuid
    and type = 'signal_edited';
  perform pg_temp.check('T11-edited', v_n = 1, format('signal_edited penyalin=%s (harap 1)', v_n));
end $$;

-- ============================================================================
-- Ringkasan: tampilkan semua hasil.
-- ============================================================================
select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
  count(*) filter (where status = 'FAIL') as fail,
  count(*) as total from test_results;

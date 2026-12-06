-- ============================================================================
-- OLE Signals - tests/60_r103b_fix17_tests.sql
-- Tes verifikasi Ronde 103b-fix17: guard terisi di RPC delete_copy
-- (sql/60). Dijalankan HANYA DI SCRATCH (bukan live).
--
-- Pola mengikuti tests/56 (helper check/as_user/clear_user/post/copy/
-- del_copy + tabel temp test_results; satu tes gagal TIDAK menghentikan
-- tes lain). Jalankan ulang file ini untuk rerun - SETUP menghapus sisa
-- run sebelumnya. Total 24 cek: 18 SETUP (seed) + 6 tes T1-T6.
--
-- Prasyarat: rantai migrasi kanonis 00..56 sudah diterapkan, lalu
-- sql/60 untuk fase PERBAIKAN. (57..59 tidak dibutuhkan delete_copy.)
--
-- CARA PAKAI (dua fase):
--   Fase REPRODUKSI: jalankan file ini SETELAH rantai 00..56 (tanpa
--     sql/60, delete_copy masih versi sql/56). Harapkan FAIL pada
--     T1/T5/T6 (kode yang kembali 'has_order', bukan 'entry_filled'):
--     bukti guard belum ada. T2/T3/T4 PASS di kedua fase (perilaku
--     yang TIDAK berubah).
--   Fase PERBAIKAN: terapkan sql/60, jalankan ulang file ini.
--     Harapkan SEMUA PASS (0 FAIL).
--
-- Yang diuji (R103b-fix17, guard RPC saja; perbaikan UTAMA di aksi
-- cancel Edge diuji harness Node r103b-fix17-verify.mjs F1-F10):
--   T1: salinan 'filled' + qty penuh + order ID, sinyal PENDING ->
--     tolak 'entry_filled' (bukan 'has_order'), baris tetap.
--   T2: salinan 'sent' + order ID, sinyal PENDING -> tetap 'has_order'.
--   T3: salinan tanpa order, sinyal PENDING -> { ok:true }, baris hilang.
--   T4: salinan sinyal AKTIF -> tolak 'signal_active' (cek AKTIF tetap
--     pertama).
--   T5: salinan 'partial' + qty>0 -> tolak 'entry_filled'.
--   T6: salinan 'sent' + qty>0 (cabang qty saja, status belum 'filled')
--     -> tolak 'entry_filled'.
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

create or replace function pg_temp.del_copy(p_uid uuid, p_copy uuid)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user(p_uid);
  begin
    v_res := public.delete_copy(p_copy);
  exception when undefined_function then
    v_res := jsonb_build_object('ok', false, 'code', 'no_function');
  end;
  perform pg_temp.clear_user();
  return v_res;
end;
$func$;

-- ---------------------------------------------------------------------------
-- SETUP: 2 user uji (A trader L1, C follower). Harga mark disegel segar.
-- Sinyal uji (semua BUY stop; entry antar sinyal se-pair > 0,5% supaya
-- bersih dari deteksi duplikat Lapis B; jarak entry ke mark > 20 poin):
--   sig1  A BTC 60000/58800/62400 N5000 lev10 (PENDING) -> copy1 'sent'
--   sig2  A ETH 1700/1666/1768 N5000 lev10 (PENDING) -> copy2 tanpa order
--   sig3  A XAU 3700/3626/3848 N5000 lev10 (PENDING) -> copy3 'filled'
--   sig4  A SOL 155/151.9/161.2 N5000 lev10 (AKTIF) -> copy4 'sent'
--   sig5  A XRP 0.55/0.539/0.572 N100 lev10 (PENDING) -> copy5 'partial'
--   sig6  A DOGE 0.13/0.1274/0.1352 N100 lev10 (PENDING) -> copy6 'sent'
--         + qty>0 (cabang qty saja)
-- Penyalin uji: C (follower saja), ref awal 10000.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'e1700000-0000-0000-0000-000000000001', -- A
    'e1700000-0000-0000-0000-000000000003'  -- C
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
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r103bf17-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r103bf17_' || substr(v_id::text, 33, 4), 'R103b-fix17 ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values ('e1700000-0000-0000-0000-000000000001', 'r103bf17_0001', 'R103b-fix17 0001', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values ('e1700000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
  on conflict (trader_id) do update set level = excluded.level, balance_usd = excluded.balance_usd,
    level_ref_balance = excluded.level_ref_balance, r_since_level = excluded.r_since_level,
    trades_since_level = excluded.trades_since_level, peak_balance_usd = excluded.peak_balance_usd,
    max_drawdown_usd = excluded.max_drawdown_usd, max_drawdown_pct = excluded.max_drawdown_pct;

  insert into public.binance_prices (pair, mark_price, last_price, fetched_at)
  values
    ('BTCUSDT', 59300, 59300, now()),
    ('ETHUSDT', 1641, 1641, now()),
    ('XAUUSDT', 3640, 3640, now()),
    ('XRPUSDT', 0.5, 0.5, now()),
    ('SOLUSDT', 150, 150, now()),
    ('DOGEUSDT', 0.1234, 0.1234, now())
  on conflict (pair) do update set mark_price = excluded.mark_price, last_price = excluded.last_price, fetched_at = excluded.fetched_at;

  insert into public.crypto_pairs
    (symbol, price_precision, quantity_precision, tick_size, step_size, min_notional, max_leverage, sanity_min, sanity_max, active)
  values
    ('BTCUSDT', 2, 4, 0.10, 0.0001, 50, 125, 10000, 300000, true),
    ('ETHUSDT', 2, 3, 0.01, 0.001, 20, 100, 200, 10000, true),
    ('XAUUSDT', 2, 3, 0.01, 0.001, 5, 50, 1000, 10000, true),
    ('XRPUSDT', 4, 1, 0.0001, 0.1, 5, 75, 0.1, 10, true),
    ('SOLUSDT', 2, 2, 0.01, 0.01, 5, 50, 10, 1000, true),
    ('DOGEUSDT', 5, 0, 0.00001, 1, 5, 50, 0.005, 1, true)
  on conflict (symbol) do update set step_size = excluded.step_size,
    min_notional = excluded.min_notional, max_leverage = excluded.max_leverage;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 60000, 58800, 62400, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig1', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig1', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1700, 1666, 1768, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig2', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig2', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3700, 3626, 3848, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig3', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig3', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'SOLUSDT', 'BUY', 155, 151.9, 161.2, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig4', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig4', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'XRPUSDT', 'BUY', 0.55, 0.539, 0.572, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig5', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig5', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1700000-0000-0000-0000-000000000001', 'DOGEUSDT', 'BUY', 0.13, 0.1274, 0.1352, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig6', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig6', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig1')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy1', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy1', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig2')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy2', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy2', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig3')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy3', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy3', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig4')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy4', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy4', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig5')::uuid, 100, 10, 10000);
  perform pg_temp.check('SETUP-copy5', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy5', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig6')::uuid, 100, 10, 10000);
  perform pg_temp.check('SETUP-copy6', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy6', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
end $$;

-- ---------------------------------------------------------------------------
-- SETUP-ORDER: beri salinan kolom order + status terisi; sig4 jadi AKTIF.
-- ---------------------------------------------------------------------------
do $$
declare
  v_n integer;
begin
  update public.copies set binance_order_id = '111111', binance_sl_order_id = '111112',
    binance_tp_order_id = '111113', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy1')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order1', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.copies set binance_order_id = '333331', binance_sl_order_id = '333332',
    binance_tp_order_id = '333333', order_status = 'filled', binance_filled_qty = 1.351,
    filled_at = now(), synced_at = now()
  where id = (select v from test_state where k = 'copy3')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order3', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.copies set binance_order_id = '444441', binance_sl_order_id = '444442',
    binance_tp_order_id = '444443', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy4')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order4', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.copies set binance_order_id = '555551', binance_sl_order_id = '555552',
    binance_tp_order_id = '555553', order_status = 'partial', binance_filled_qty = 50,
    synced_at = now()
  where id = (select v from test_state where k = 'copy5')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order5', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.copies set binance_order_id = '666661', binance_sl_order_id = '666662',
    binance_tp_order_id = '666663', order_status = 'sent', binance_filled_qty = 0.5,
    synced_at = now()
  where id = (select v from test_state where k = 'copy6')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order6', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.signals set status = 'AKTIF'
  where id = (select v from test_state where k = 'sig4')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-aktif4', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
exception when others then
  perform pg_temp.check('SETUP-order1', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order3', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order4', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order5', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order6', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-aktif4', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- T1: salinan 'filled' + qty penuh, sinyal PENDING -> tolak 'entry_filled'
-- (bukan 'has_order'), baris tetap.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.del_copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy3')::uuid);
  select count(*) into v_n from public.copies where id = (select v from test_state where k = 'copy3')::uuid;
  perform pg_temp.check('R103bf17-T1', (v_res->>'ok') = 'false' and (v_res->>'code') = 'entry_filled' and v_n = 1,
    format('res=%s sisa=%s (harap ok=false, entry_filled, 1)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf17-T1', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- T2: salinan 'sent' + order ID, sinyal PENDING -> tetap 'has_order'.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.del_copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy1')::uuid);
  select count(*) into v_n from public.copies where id = (select v from test_state where k = 'copy1')::uuid;
  perform pg_temp.check('R103bf17-T2', (v_res->>'ok') = 'false' and (v_res->>'code') = 'has_order' and v_n = 1,
    format('res=%s sisa=%s (harap ok=false, has_order, 1)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf17-T2', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- T3: salinan tanpa order, sinyal PENDING -> { ok:true }, baris hilang.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.del_copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy2')::uuid);
  select count(*) into v_n from public.copies where id = (select v from test_state where k = 'copy2')::uuid;
  perform pg_temp.check('R103bf17-T3', (v_res->>'ok') = 'true' and v_n = 0,
    format('res=%s sisa=%s (harap ok, 0)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf17-T3', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- T4: salinan sinyal AKTIF -> tolak 'signal_active' (cek AKTIF tetap
-- pertama, mendahului guard terisi maupun 'has_order').
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.del_copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy4')::uuid);
  select count(*) into v_n from public.copies where id = (select v from test_state where k = 'copy4')::uuid;
  perform pg_temp.check('R103bf17-T4', (v_res->>'ok') = 'false' and (v_res->>'code') = 'signal_active' and v_n = 1,
    format('res=%s sisa=%s (harap ok=false, signal_active, 1)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf17-T4', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- T5: salinan 'partial' + qty>0 -> tolak 'entry_filled', baris tetap.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.del_copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy5')::uuid);
  select count(*) into v_n from public.copies where id = (select v from test_state where k = 'copy5')::uuid;
  perform pg_temp.check('R103bf17-T5', (v_res->>'ok') = 'false' and (v_res->>'code') = 'entry_filled' and v_n = 1,
    format('res=%s sisa=%s (harap ok=false, entry_filled, 1)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf17-T5', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- T6: salinan 'sent' + qty>0 (cabang qty saja) -> tolak 'entry_filled'.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.del_copy('e1700000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy6')::uuid);
  select count(*) into v_n from public.copies where id = (select v from test_state where k = 'copy6')::uuid;
  perform pg_temp.check('R103bf17-T6', (v_res->>'ok') = 'false' and (v_res->>'code') = 'entry_filled' and v_n = 1,
    format('res=%s sisa=%s (harap ok=false, entry_filled, 1)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf17-T6', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- Ringkasan: tampilkan semua hasil.
-- ============================================================================
select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
  count(*) filter (where status = 'FAIL') as fail,
  count(*) as total from test_results;

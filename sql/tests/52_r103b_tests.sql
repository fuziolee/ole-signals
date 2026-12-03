-- ============================================================================
-- OLE Signals - tests/52_r103b_tests.sql
-- Tes verifikasi Ronde 103b (kirim order ke Binance: sql/52) di Postgres
-- SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- memanggil RPC read_binance_key + update_copy + update_signal. Pola
-- mengikuti tests/51 (tabel temp test_results, satu tes gagal TIDAK
-- menghentikan tes lain). Jalankan ulang file ini untuk rerun - SETUP
-- menghapus sisa run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis 00..51 sudah diterapkan (urutan
-- scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17, 21, 22,
-- 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
-- 42, 43, 44, 45, 46, 47, 48, 49, 50, 51), lalu sql/52 untuk fase
-- PERBAIKAN.
--
-- CARA PAKAI (dua fase, lihat harness r103b-verify.mjs):
--   Fase REPRODUKSI: jalankan file ini SETELAH rantai 00..51 (definisi
--     yang berlaku = tanpa sql/52). Harapkan FAIL: kolom order belum
--     ada, read_binance_key belum ada (42883), revokasi masih DELETE
--     (baris hilang, bukan 'revoked').
--   Fase PERBAIKAN: terapkan sql/52, jalankan ulang file ini.
--     Harapkan SEMUA PASS (0 FAIL).
--
-- Harga mark (binance_prices): BTCUSDT 59300, ETHUSDT 1641, XAUUSDT 3640,
-- XRPUSDT 0.5. Semua trader uji L1.
-- Sinyal uji (semua BUY stop, entry antar sinyal se-pair > 0,5% supaya
-- bersih dari deteksi duplikat Lapis B; jarak entry ke mark > 20 poin):
--   sig_btc_a      A BTC 60000/58800/62400 N5000 lev10 (PENDING, Q2)
--   sig_btc_0      B BTC 60000/58800/62400 N5000 lev10 (PENDING; level
--                  IDENTIK dengan sig_btc_a yang dibuat lebih dulu, jadi
--                  BENAR ditandai duplikat dari sig_btc_a (R96) -- bukan
--                  original Q3; original Q3 adalah sig_btc_0b di 61500)
--   sig_btc_1      A BTC 61000/59780/63440 N5000 lev10 (PENDING, Q3;
--                  diedit jadi 61500/60270/63960 = duplikat sig_btc_0b)
--   sig_btc_0b     B BTC 61500/60270/63960 N5000 lev10 (PENDING, dibuat
--                  di blok Q3; asli Q3 yang tak ambigu)
--   sig_xrp_b      B XRP 0,52/0,5096/0,5408 N100 lev10 (regresi salin)
-- Penyalin uji: C (follower saja), ref awal 10000.
-- Vault: stub setia di file ini (secrets tabel nyata + description
-- NOT NULL + decrypted_secrets view + create_secret; pola tests/45).
--
-- Yang diuji (R103b):
--   H-01..H-06: read_binance_key ada (1 param), SECURITY DEFINER,
--     milik postgres, grant service_role saja (bukan authenticated/
--     anon/public); kolom order 9 ada + nullable; constraint status
--     mengizinkan 'revoked' dan menolak nilai lain.
--   R-01: service_role membaca secret yang benar untuk follower itu.
--   R-02: authenticated memanggil -> 42501 (live call, bukan hanya ACL).
--   R-03: service_role untuk follower lain / tidak terhubung -> 0 baris.
--   R-04: round-trip save_binance_key lalu read_binance_key sama.
--   Q2-01: edit salinan order 'sent' -> ok + replace_required true +
--     order_status 'replacing' + nilai baru tersimpan.
--   Q2-02: edit salinan order 'partial'/'filled' -> 'order_filled',
--     nilai TIDAK berubah.
--   Q2-03: edit salinan tanpa order -> replace_required false.
--   Q3-01: edit yang menandai duplikat -> salinan jadi 'revoked'
--     (baris TETAP ADA, id order tetap ada, order_status tetap 'sent').
--   Q3-02: penyalin dicabut dapat notifikasi 'dupflag' "Salinan Anda
--     dicabut"; trader asli dapat 'dupflag' "Sinyal mirip dengan
--     sinyal Anda".
--   Q3-03: penyalin dicabut TIDAK dapat notifikasi 'signal_edited'.
--   Q3-04: edit TANPA penandaan -> salinan tidak berubah (regresi).
--   E-01: regresi update_copy (edit PENDING ok 2500/10/5000).
--   E-02: regresi copy_signal tetap jalan (XRP).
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

create or replace function pg_temp.edit(p_uid uuid, p_copy uuid,
  p_notional numeric default null, p_lev numeric default null,
  p_ref numeric default null)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user(p_uid);
  begin
    v_res := public.update_copy(p_copy, p_notional, p_lev, p_ref);
  exception when undefined_function then
    v_res := '{"ok": false, "code": "no_function", "message": "update_copy belum ada"}'::jsonb;
  end;
  perform pg_temp.clear_user();
  return v_res;
end;
$func$;

create or replace function pg_temp.edit_signal(p_uid uuid, p_sig uuid,
  p_pair text, p_dir text, p_entry numeric, p_sl numeric, p_tp numeric,
  p_notional numeric, p_leverage numeric, p_entry_type text, p_version integer)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user(p_uid);
  v_res := public.update_signal(p_sig, p_pair, p_dir, p_entry, p_sl, p_tp,
    p_notional, p_leverage, p_entry_type, p_version);
  perform pg_temp.clear_user();
  return v_res;
end;
$func$;

-- Panggil read_binance_key sebagai service_role (live grant check).
create or replace function pg_temp.read_key_as_service(p_uid uuid)
returns jsonb
language plpgsql
as $func$
declare
  v_out jsonb;
begin
  set role service_role;
  select jsonb_agg(jsonb_build_object('api_key', api_key, 'api_secret', api_secret))
    into v_out from public.read_binance_key(p_uid);
  reset role;
  return coalesce(v_out, '[]'::jsonb);
exception when others then
  reset role;
  return jsonb_build_object('error', sqlstate, 'message', sqlerrm);
end;
$func$;

-- Panggil read_binance_key sebagai authenticated (harus 42501).
create or replace function pg_temp.read_key_as_auth(p_uid uuid)
returns text
language plpgsql
as $func$
declare
  v_n integer := 0;
begin
  set role authenticated;
  perform pg_temp.as_user(p_uid);
  begin
    select count(*) into v_n from public.read_binance_key(p_uid);
    perform pg_temp.clear_user();
    reset role;
    return 'called:' || v_n;
  exception when insufficient_privilege then
    perform pg_temp.clear_user();
    reset role;
    return 'denied';
  end;
end;
$func$;

-- ---------------------------------------------------------------------------
-- STUB VAULT setia (pola tests/45): secrets tabel nyata + description
-- NOT NULL (fix7) + decrypted_secrets view + create_secret. Tanpa
-- delete_secret (fix8: memang tidak ada).
-- ---------------------------------------------------------------------------
drop schema if exists vault cascade;
create schema vault;
create table vault.secrets (
  id uuid primary key default gen_random_uuid(),
  name text,
  description text not null,
  secret text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create or replace view vault.decrypted_secrets as
  select id, name, secret as decrypted_secret, description,
    created_at, updated_at
  from vault.secrets;
create or replace function vault.create_secret(p_secret text, p_name text, p_description text)
returns uuid
language sql
as $func$
  insert into vault.secrets (secret, name, description)
  values (p_secret, p_name, p_description) returning id;
$func$;

-- ---------------------------------------------------------------------------
-- SETUP: 3 user uji (A/B trader L1, C follower). Harga mark disegel
-- segar. Registry di-upsert.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'e1100000-0000-0000-0000-000000000001', -- A
    'e1100000-0000-0000-0000-000000000002', -- B
    'e1100000-0000-0000-0000-000000000003'  -- C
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
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r103b-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r103b_' || substr(v_id::text, 33, 4), 'R103b ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values
    ('e1100000-0000-0000-0000-000000000001', 'r103b_0001', 'R103b 0001', null, false),
    ('e1100000-0000-0000-0000-000000000002', 'r103b_0002', 'R103b 0002', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values
    ('e1100000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('e1100000-0000-0000-0000-000000000002', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
  on conflict (trader_id) do update set level = excluded.level, balance_usd = excluded.balance_usd,
    level_ref_balance = excluded.level_ref_balance, r_since_level = excluded.r_since_level,
    trades_since_level = excluded.trades_since_level, peak_balance_usd = excluded.peak_balance_usd,
    max_drawdown_usd = excluded.max_drawdown_usd, max_drawdown_pct = excluded.max_drawdown_pct;

  insert into public.binance_prices (pair, mark_price, last_price, fetched_at)
  values
    ('BTCUSDT', 59300, 59300, now()),
    ('ETHUSDT', 1641, 1641, now()),
    ('XAUUSDT', 3640, 3640, now()),
    ('XRPUSDT', 0.5, 0.5, now())
  on conflict (pair) do update set mark_price = excluded.mark_price, last_price = excluded.last_price, fetched_at = excluded.fetched_at;

  insert into public.crypto_pairs
    (symbol, price_precision, quantity_precision, tick_size, step_size, min_notional, max_leverage, sanity_min, sanity_max, active)
  values
    ('BTCUSDT', 2, 4, 0.10, 0.0001, 50, 125, 10000, 300000, true),
    ('ETHUSDT', 2, 3, 0.01, 0.001, 20, 100, 200, 10000, true),
    ('XAUUSDT', 2, 3, 0.01, 0.001, 5, 50, 1000, 10000, true),
    ('XRPUSDT', 4, 1, 0.0001, 0.1, 5, 75, 0.1, 10, true)
  on conflict (symbol) do update set step_size = excluded.step_size,
    min_notional = excluded.min_notional, max_leverage = excluded.max_leverage;

  v_res := pg_temp.post('e1100000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 60000, 58800, 62400, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_a', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_a', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1100000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 60000, 58800, 62400, 5000, 10, 'stop');
  -- sig_btc_0: level IDENTIK dengan sig_btc_a (dibuat lebih dulu) --
  -- R96 menandainya duplikat dari sig_btc_a. Itu perilaku BENAR, bukan
  -- kegagalan fixture: post kedua di level sama = duplikat.
  perform pg_temp.check('SETUP-sig_btc_0', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'true'
    and (v_res->'signal'->>'duplicate_of') = (select v from test_state where k = 'sig_btc_a'), format('res=%s', v_res));
  insert into test_state values ('sig_btc_0', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1100000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 61000, 59780, 63440, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_1', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_1', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1100000-0000-0000-0000-000000000002', 'XRPUSDT', 'BUY', 0.52, 0.5096, 0.5408, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig_xrp_b', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_xrp_b', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1100000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_a')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy_btc_a', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 4998, format('res=%s', v_res));
  insert into test_state values ('copy_btc_a', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1100000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_1')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy_btc_1', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 4995.90, format('res=%s', v_res));
  insert into test_state values ('copy_btc_1', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
end $$;

-- ---------------------------------------------------------------------------
-- SETUP-ORDER: beri salinan kolom order (blok terpisah supaya gagalnya
-- tidak menyembunyikan cek SETUP di atas; tanpa sql/52 kolom belum ada
-- dan blok ini mencatat FAIL, bukan abort).
-- ---------------------------------------------------------------------------
do $$
declare
  v_n integer;
begin
  update public.copies set binance_order_id = '111111', binance_sl_order_id = '111112',
    binance_tp_order_id = '111113', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order_btc_a', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.copies set binance_order_id = '222221', binance_sl_order_id = '222222',
    binance_tp_order_id = '222223', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy_btc_1')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order_btc_1', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
exception when others then
  perform pg_temp.check('SETUP-order_btc_a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order_btc_1', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- H-01..H-06: read_binance_key ada, SECURITY DEFINER, milik postgres,
-- grant service_role saja; kolom order 9 ada + nullable; constraint
-- status mengizinkan 'revoked'.
-- ---------------------------------------------------------------------------
do $$
declare
  v_is_definer boolean;
  v_owner text;
  v_has_service boolean;
  v_has_auth boolean;
  v_has_public boolean;
  v_has_anon boolean;
  v_cols integer;
begin
  perform pg_temp.check('R103b-H-01',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'read_binance_key'
      and p.pronargs = 1),
    'read_binance_key(uuid) ada');
  select p.prosecdef, pg_get_userbyid(p.proowner) into v_is_definer, v_owner
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'read_binance_key';
  perform pg_temp.check('R103b-H-02', coalesce(v_is_definer, false), 'SECURITY DEFINER');
  -- H-03: pemilik fungsi = peran yang menerapkan migrasi (postgres di
  -- live, pgtest di scratch PG 18.6 VM ini). Yang dijaga: fungsi dimiliki
  -- superuser penerap, bukan peran tak berhak.
  perform pg_temp.check('R103b-H-03', v_owner = current_user, format('owner=%s (harap peran penerap %s)', v_owner, current_user));
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'read_binance_key' and grantee = 'service_role' and privilege_type = 'EXECUTE') into v_has_service;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'read_binance_key' and grantee = 'authenticated' and privilege_type = 'EXECUTE') into v_has_auth;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'read_binance_key' and grantee = 'PUBLIC' and privilege_type = 'EXECUTE') into v_has_public;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'read_binance_key' and grantee = 'anon' and privilege_type = 'EXECUTE') into v_has_anon;
  perform pg_temp.check('R103b-H-04', v_has_service and not v_has_auth and not v_has_public and not v_has_anon,
    format('service=%s auth=%s public=%s anon=%s (harap hanya service)', v_has_service, v_has_auth, v_has_public, v_has_anon));
  select count(*) into v_cols from information_schema.columns
  where table_schema = 'public' and table_name = 'copies'
    and column_name in ('binance_order_id', 'binance_sl_order_id', 'binance_tp_order_id',
      'order_status', 'binance_filled_qty', 'filled_at', 'synced_at',
      'binance_liquidation_price', 'order_error')
    and is_nullable = 'YES';
  perform pg_temp.check('R103b-H-05', v_cols = 9, format('kolom order nullable=%s (harap 9)', v_cols));
  begin
    update public.copies set status = 'revoked'
    where id = (select v from test_state where k = 'copy_btc_a')::uuid;
    perform pg_temp.check('R103b-H-06a', true, 'status revoked diizinkan');
    -- Kembalikan ke 'copied' (BUKAN 'sent': 'sent' adalah order_status,
    -- bukan copies.status, dan akan melempar check_violation).
    update public.copies set status = 'copied'
    where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  exception when check_violation then
    perform pg_temp.check('R103b-H-06a', false, 'status revoked DITOLAK (constraint lama)');
  end;
  begin
    update public.copies set status = 'bogus_status'
    where id = (select v from test_state where k = 'copy_btc_a')::uuid;
    perform pg_temp.check('R103b-H-06b', false, 'status bogus LOLOS (constraint rusak)');
    update public.copies set status = 'copied'
    where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  exception when check_violation then
    perform pg_temp.check('R103b-H-06b', true, 'status bogus ditolak');
  end;
  update public.copies set status = 'copied'
  where id = (select v from test_state where k = 'copy_btc_a')::uuid;
exception when others then
  perform pg_temp.check('R103b-H-01', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-H-02', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-H-03', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-H-04', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-H-05', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-H-06a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-H-06b', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- R-01: service_role membaca secret yang benar untuk follower itu.
-- ============================================================================
do $$
declare
  v_key_id uuid;
  v_sec_id uuid;
  v_out jsonb;
begin
  v_key_id := vault.create_secret('AKIA-KEY-C-1234567890', 'binance_api_key_e1100000-0000-0000-0000-000000000003', 'OLE Signals Binance API key (testnet)');
  v_sec_id := vault.create_secret('SECRET-C-0987654321', 'binance_api_secret_e1100000-0000-0000-0000-000000000003', 'OLE Signals Binance API secret (testnet)');
  insert into public.binance_connections (follower_id, api_key_secret_id, api_secret_secret_id, environment, connected_at, updated_at)
  values ('e1100000-0000-0000-0000-000000000003', v_key_id, v_sec_id, 'testnet', now(), now())
  on conflict (follower_id) do update set api_key_secret_id = excluded.api_key_secret_id,
    api_secret_secret_id = excluded.api_secret_secret_id, updated_at = now();
  v_out := pg_temp.read_key_as_service('e1100000-0000-0000-0000-000000000003');
  perform pg_temp.check('R103b-R-01', v_out->0->>'api_key' = 'AKIA-KEY-C-1234567890'
    and v_out->0->>'api_secret' = 'SECRET-C-0987654321',
    format('out=%s (harap key+secret C)', v_out));
exception when others then
  perform pg_temp.check('R103b-R-01', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- R-02: authenticated memanggil read_binance_key -> 42501.
-- ============================================================================
do $$
declare
  v_res text;
begin
  v_res := pg_temp.read_key_as_auth('e1100000-0000-0000-0000-000000000003');
  perform pg_temp.check('R103b-R-02', v_res = 'denied', format('res=%s (harap denied)', v_res));
exception when others then
  perform pg_temp.check('R103b-R-02', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- R-03: service_role untuk follower lain / tidak terhubung -> 0 baris.
-- ============================================================================
do $$
declare
  v_out jsonb;
begin
  v_out := pg_temp.read_key_as_service('e1100000-0000-0000-0000-000000000001');
  perform pg_temp.check('R103b-R-03a', v_out = '[]'::jsonb, format('out=%s (harap [] untuk A, bukan follower C)', v_out));
  v_out := pg_temp.read_key_as_service('e1100000-0000-0000-0000-000000000002');
  perform pg_temp.check('R103b-R-03b', v_out = '[]'::jsonb, format('out=%s (harap [] untuk B, tidak terhubung)', v_out));
exception when others then
  perform pg_temp.check('R103b-R-03a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-R-03b', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- R-04: round-trip save_binance_key lalu read_binance_key sama.
-- ============================================================================
do $$
declare
  v_saved jsonb;
  v_out jsonb;
begin
  perform pg_temp.as_user('e1100000-0000-0000-0000-000000000003');
  v_saved := public.save_binance_key('AKIA-KEY-C-ROTASI-1', 'SECRET-C-ROTASI-1');
  perform pg_temp.clear_user();
  perform pg_temp.check('R103b-R-04a', (v_saved->>'ok') = 'true', format('saved=%s (harap ok)', v_saved));
  v_out := pg_temp.read_key_as_service('e1100000-0000-0000-0000-000000000003');
  perform pg_temp.check('R103b-R-04b', v_out->0->>'api_key' = 'AKIA-KEY-C-ROTASI-1'
    and v_out->0->>'api_secret' = 'SECRET-C-ROTASI-1',
    format('out=%s (harap key+secret hasil rotasi)', v_out));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103b-R-04a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-R-04b', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- Q2-01: edit salinan order 'sent' -> ok + replace_required true +
-- order_status 'replacing' + nilai baru tersimpan.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  v_res := pg_temp.edit('e1100000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 2500, 10, 5000);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  perform pg_temp.check('R103b-Q2-01', (v_res->>'ok') = 'true'
    and (v_res->>'replace_required') = 'true'
    and v_row.notional_usdt = 2496 and v_row.leverage = 10 and v_row.ref_balance_usd = 5000
    and v_row.order_status = 'replacing' and v_row.binance_order_id = '111111',
    format('res=%s row N=%s status=%s order=%s (harap ok, replace_required, 2496, replacing, order tetap)', v_res, v_row.notional_usdt, v_row.order_status, v_row.binance_order_id));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103b-Q2-01', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- Q2-02: edit salinan order 'partial'/'filled' -> 'order_filled',
-- nilai TIDAK berubah.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  update public.copies set order_status = 'partial', binance_filled_qty = 0.0208
  where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  v_res := pg_temp.edit('e1100000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 3000, 10, 5000);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  perform pg_temp.check('R103b-Q2-02a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'order_filled'
    and v_row.notional_usdt = 2496 and v_row.order_status = 'partial',
    format('res=%s row N=%s status=%s (harap order_filled, nilai tetap 2496/partial)', v_res, v_row.notional_usdt, v_row.order_status));
  update public.copies set order_status = 'filled', binance_filled_qty = 0.0416
  where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  v_res := pg_temp.edit('e1100000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 3000, 10, 5000);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  perform pg_temp.check('R103b-Q2-02b', (v_res->>'ok') = 'false' and (v_res->>'code') = 'order_filled'
    and v_row.notional_usdt = 2496 and v_row.order_status = 'filled',
    format('res=%s row N=%s status=%s (harap order_filled, nilai tetap 2496/filled)', v_res, v_row.notional_usdt, v_row.order_status));
  update public.copies set order_status = 'sent', binance_filled_qty = null
  where id = (select v from test_state where k = 'copy_btc_a')::uuid;
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103b-Q2-02a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-Q2-02b', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- Q2-03: edit salinan tanpa order -> replace_required false.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  update public.copies set binance_order_id = null, binance_sl_order_id = null,
    binance_tp_order_id = null, order_status = null
  where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  v_res := pg_temp.edit('e1100000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 2500, 10, 5000);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  perform pg_temp.check('R103b-Q2-03', (v_res->>'ok') = 'true'
    and (v_res->>'replace_required') = 'false'
    and v_row.notional_usdt = 2496 and v_row.order_status is null,
    format('res=%s row N=%s status=%s (harap ok, replace_required false, status tetap null)', v_res, v_row.notional_usdt, v_row.order_status));
  update public.copies set binance_order_id = '111111', binance_sl_order_id = '111112',
    binance_tp_order_id = '111113', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy_btc_a')::uuid;
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103b-Q2-03', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- Q3-01..Q3-03: edit A atas sig_btc_1 jadi duplikat sinyal B.
-- Salinan C atas sig_btc_1 harus jadi 'revoked' (baris tetap ada, id
-- order tetap ada, order_status tetap 'sent'); C dapat notifikasi
-- dupflag "Salinan Anda dicabut"; B (trader asli) dapat dupflag
-- "Sinyal mirip dengan sinyal Anda"; C TIDAK dapat signal_edited.
-- CATATAN: original yang dicari find_duplicate_original adalah yang
-- PALING AWAL. sig_btc_a (milik A sendiri, 60000) dibuat sebelum
-- sig_btc_0 (milik B, 60000), jadi edit ke 60000 menemukan original
-- A sendiri dan B TIDAK diberi tahu (benar: original = editor).
-- Supaya jalur notifikasi-ke-trader-asli terbukti, blok ini membuat
-- dulu sinyal B di level 61500 (tak cocok dengan sinyal lain), lalu
-- sig_btc_1 diedit ke level itu: satu-satunya original adalah B.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
  v_sig public.signals%rowtype;
  v_n_dup_c integer;
  v_n_dup_b integer;
  v_n_edit_c integer;
begin
  -- Original B di 61500 (risiko tepat 1% dari ref 10000: ALLOW).
  v_res := pg_temp.post('e1100000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 61500, 60270, 63960, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_0b', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false',
    format('original B 61500 res=%s (harap ok + tidak flagged)', v_res));
  insert into test_state values ('sig_btc_0b', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.edit_signal('e1100000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig_btc_1')::uuid,
    'BTCUSDT', 'BUY', 61500, 60270, 63960, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig_btc_1')::uuid));
  select * into v_sig from public.signals where id = (select v from test_state where k = 'sig_btc_1')::uuid;
  perform pg_temp.check('R103b-Q3-00', (v_res->>'ok') = 'true' and v_sig.duplicate_flagged = true,
    format('res=%s flagged=%s (harap ok + flagged)', v_res, v_sig.duplicate_flagged));
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_1')::uuid;
  perform pg_temp.check('R103b-Q3-01', v_row.status = 'revoked'
    and v_row.binance_order_id = '222221' and v_row.binance_sl_order_id = '222222'
    and v_row.binance_tp_order_id = '222223' and v_row.order_status = 'sent',
    format('row status=%s order=%s/%s/%s order_status=%s (harap revoked, id order tetap, sent)', v_row.status, v_row.binance_order_id, v_row.binance_sl_order_id, v_row.binance_tp_order_id, v_row.order_status));
  select count(*) into v_n_dup_c from public.notifications
  where user_id = 'e1100000-0000-0000-0000-000000000003' and type = 'dupflag'
    and title = 'Salinan Anda dicabut'
    and signal_id = (select v from test_state where k = 'sig_btc_1')::uuid;
  perform pg_temp.check('R103b-Q3-02a', v_n_dup_c = 1, format('dupflag ke C=%s (harap 1)', v_n_dup_c));
  select count(*) into v_n_dup_b from public.notifications
  where user_id = 'e1100000-0000-0000-0000-000000000002' and type = 'dupflag'
    and title = 'Sinyal mirip dengan sinyal Anda'
    and signal_id = (select v from test_state where k = 'sig_btc_1')::uuid;
  perform pg_temp.check('R103b-Q3-02b', v_n_dup_b = 1, format('dupflag ke B=%s (harap 1)', v_n_dup_b));
  select count(*) into v_n_edit_c from public.notifications
  where user_id = 'e1100000-0000-0000-0000-000000000003' and type = 'signal_edited'
    and signal_id = (select v from test_state where k = 'sig_btc_1')::uuid;
  perform pg_temp.check('R103b-Q3-03', v_n_edit_c = 0, format('signal_edited ke C=%s (harap 0)', v_n_edit_c));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103b-Q3-00', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-Q3-01', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-Q3-02a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-Q3-02b', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-Q3-03', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- Q3-04: edit TANPA penandaan -> salinan tidak berubah (regresi
-- update_signal). A edit sig_btc_a (60000 -> 60100, tetap jauh dari
-- sig_btc_0? TIDAK: 60100 vs 60000 = 0,17% -> Lapis A butuh entry
-- +-0,02% (tidak cocok) + Lapis B butuh entry +-0,5% (0,17% COCOK)
-- + jarak SL/TP sama +-2% + RR +-0,2 -> MASIH BISA ter-flag Lapis B.
-- Karena itu edit memakai entry 62000 (3,33% dari 60000, aman dari
-- kedua lapis; jarak ke mark 2700 = 1657 poin).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
  v_sig public.signals%rowtype;
begin
  v_res := pg_temp.edit_signal('e1100000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig_btc_a')::uuid,
    'BTCUSDT', 'BUY', 62000, 60760, 64480, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig_btc_a')::uuid));
  select * into v_sig from public.signals where id = (select v from test_state where k = 'sig_btc_a')::uuid;
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  perform pg_temp.check('R103b-Q3-04', (v_res->>'ok') = 'true' and v_sig.duplicate_flagged = false
    and v_row.status = 'copied' and v_row.order_status = 'sent',
    format('res=%s flagged=%s copy=%s/%s (harap ok, tidak flagged, salinan tetap copied/sent)', v_res, v_sig.duplicate_flagged, v_row.status, v_row.order_status));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103b-Q3-04', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-01: regresi update_copy (edit PENDING ok 2500/10/5000) pada salinan
-- tanpa order. E-02: regresi copy_signal tetap jalan (XRP).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  update public.copies set binance_order_id = null, binance_sl_order_id = null,
    binance_tp_order_id = null, order_status = null
  where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  v_res := pg_temp.edit('e1100000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 2500, 10, 5000);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  perform pg_temp.check('R103b-E-01', (v_res->>'ok') = 'true'
    and (v_res->'copy'->>'notional_usdt')::numeric = 2498.60
    and v_row.notional_usdt = 2498.60 and v_row.ref_balance_usd = 5000,
    format('res=%s row N=%s ref=%s (harap ok, 2498.60/5000: entry sinyal 62000 sesudah Q3-04)', v_res, v_row.notional_usdt, v_row.ref_balance_usd));
  v_res := pg_temp.copy('e1100000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xrp_b')::uuid, 100, 10, 10000);
  perform pg_temp.check('R103b-E-02', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 100.00,
    format('res=%s (harap ok, XRP eff 100,00: 192,3 x 0,52 = 99,996 dibulatkan 2 desimal)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103b-E-01', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103b-E-02', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- Ringkasan: tampilkan semua hasil.
-- ============================================================================
select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
  count(*) filter (where status = 'FAIL') as fail,
  count(*) as total from test_results;

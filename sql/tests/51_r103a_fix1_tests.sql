-- ============================================================================
-- OLE Signals - tests/51_r103a_fix1_tests.sql
-- Tes verifikasi Ronde 103a-fix1 (ubah risiko salinan PENDING, RPC
-- update_copy) di Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- memanggil RPC update_copy + copy_signal. Pola mengikuti tests/50
-- (tabel temp test_results, satu tes gagal TIDAK menghentikan tes lain).
-- Jalankan ulang file ini untuk rerun - SETUP menghapus sisa run
-- sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis 00..50 sudah diterapkan (urutan
-- scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17, 21, 22,
-- 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
-- 42, 43, 44, 45, 46, 47, 48, 49, 50), lalu sql/51 untuk fase
-- PERBAIKAN.
--
-- CARA PAKAI (dua fase, lihat harness r103a-fix1-verify.mjs):
--   Fase REPRODUKSI: jalankan file ini SETELAH rantai 00..50 (definisi
--     yang berlaku = tanpa update_copy). Harapkan FAIL: update_copy
--     belum ada (42883 -> kode 'no_function' dari helper).
--   Fase PERBAIKAN: terapkan sql/51, jalankan ulang file ini.
--     Harapkan SEMUA PASS (0 FAIL).
--
-- Harga mark (binance_prices): BTCUSDT 59300, ETHUSDT 1641, XAUUSDT 3640,
-- XRPUSDT 0.5. Semua trader uji L1 kecuali D (tidak dipakai di sini).
-- Sinyal uji (semua BUY, entry antar sinyal se-pair > 0,5% supaya bersih
-- dari deteksi duplikat Lapis B; jarak entry ke mark > 20 poin):
--   sig_btc_a      A BTC 60000/58800/62400 N5000 lev10 (PENDING)
--   sig_eth_a      A ETH 1700/1666/1768 N100 lev10 (PENDING)
--   sig_btc_mx     F BTC 60500/60318,5/60681,5 N1000 lev10 (PENDING, guard 142)
--   sig_btc_ak     B BTC 59000/57820/61360 N1000 lev10 -> di-AKTIF-kan
--   sig_xau_dp     A XAU 3700/3626/3848 N500 lev10 -> di-flag duplikat
--   sig_btc_cl     B BTC 64000/62720/66560 N5000 lev10 -> salinan di-closed
--   sig_xrp_b      B XRP 0,52/0,5096/0,5408 N100 lev10 (regresi salin)
-- Penyalin uji: C (follower saja), ref awal 10000.
--
-- Yang diuji (R103a-fix1):
--   H-01..H-03: update_copy ada (4 param), SECURITY DEFINER, grant
--     authenticated saja.
--   E-01: edit PENDING ok (2500/10/5000) -> efektif 2496, ref 5000,
--     profil ikut 5000.
--   E-02: edit risiko >1% (5005/10/5000, risiko $100,08) ditolak
--     'risk', baris tidak berubah.
--   E-03: edit ref 99 / 1000001 ditolak 'invalid'; ref 100 ALLOW
--     (lewat salinan ETH 25 -> efektif 23,80, risiko $0,48).
--     Catatan: notional BTC 50 -> efektif 48 di bawah min BTC 50,
--     jadi TIDAK bisa dipakai untuk batas ref 100 (ditolak
--     'minnotional' dengan benar).
--   E-04: edit guard (lev 42 ditolak 'leverage', 41 ALLOW).
--   E-05: edit min notional efektif (ETH 20 -> 18,70 ditolak, 25 ->
--     23,80 ALLOW).
--   E-06: edit maks lev (126 ditolak 'maxleverage', 125 ALLOW).
--   E-07: edit semua-null = pertahankan nilai tersimpan.
--   E-08: edit sinyal AKTIF ditolak 'notpending'.
--   E-09: edit salinan orang lain + id acak ditolak 'notfound'.
--   E-10: edit salinan 'closed' ditolak 'notcopied'.
--   E-11: edit sinyal duplicate_flagged ditolak 'duplicate'.
--   E-12: edit TIDAK membuat notifikasi baru (Q13).
--   E-13: edit tidak mengubah salinan lain + profil kembali 5000.
--   E-14: regresi copy_signal tetap jalan sesudah sql/51.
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

-- ---------------------------------------------------------------------------
-- SETUP: 6 user uji (A/B/E/F trader L1, C follower saja, D trader L5
-- tidak dipakai). Harga mark Binance disegel segar. Registry di-upsert.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'd9900000-0000-0000-0000-000000000001', -- A
    'd9900000-0000-0000-0000-000000000002', -- B
    'd9900000-0000-0000-0000-000000000003', -- C
    'd9900000-0000-0000-0000-000000000004', -- D (L5, tidak dipakai)
    'd9900000-0000-0000-0000-000000000005', -- E
    'd9900000-0000-0000-0000-000000000006'  -- F
  ];
  v_id uuid;
  v_res jsonb;
  v_sig uuid;
  v_copy uuid;
begin
  perform pg_temp.clear_user();
  reset role;
  delete from public.audit_log where actor_id = any(v_ids);
  delete from public.notifications where user_id = any(v_ids)
    or signal_id in (select id from public.signals where trader_id = any(v_ids));
  delete from public.signals where trader_id = any(v_ids);
  delete from public.copies where follower_id = any(v_ids);
  delete from public.subscriptions where follower_id = any(v_ids) or trader_id = any(v_ids);
  delete from public.trader_progress where trader_id = any(v_ids);
  delete from public.traders where profile_id = any(v_ids);
  delete from public.profiles where id = any(v_ids);
  delete from auth.users where id = any(v_ids);

  foreach v_id in array v_ids loop
    insert into auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r103a-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r103a_' || substr(v_id::text, 33, 4), 'R103a ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values
    ('d9900000-0000-0000-0000-000000000001', 'r103a_0001', 'R103a 0001', null, false),
    ('d9900000-0000-0000-0000-000000000002', 'r103a_0002', 'R103a 0002', null, false),
    ('d9900000-0000-0000-0000-000000000004', 'r103a_0004', 'R103a 0004', 15.625, false),
    ('d9900000-0000-0000-0000-000000000005', 'r103a_0005', 'R103a 0005', null, false),
    ('d9900000-0000-0000-0000-000000000006', 'r103a_0006', 'R103a 0006', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values
    ('d9900000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('d9900000-0000-0000-0000-000000000002', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('d9900000-0000-0000-0000-000000000004', 5, 12500.00, 12155.06, 0, 0, 12500.00, 0, 0),
    ('d9900000-0000-0000-0000-000000000005', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('d9900000-0000-0000-0000-000000000006', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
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
    ('BNBUSDT', 600, 600, now()),
    ('XRPUSDT', 0.5, 0.5, now())
  on conflict (pair) do update set mark_price = excluded.mark_price, last_price = excluded.last_price, fetched_at = excluded.fetched_at;

  insert into public.crypto_pairs
    (symbol, price_precision, quantity_precision, tick_size, step_size, min_notional, max_leverage, sanity_min, sanity_max, active)
  values
    ('BTCUSDT', 2, 4, 0.10, 0.0001, 50, 125, 10000, 300000, true),
    ('ETHUSDT', 2, 3, 0.01, 0.001, 20, 100, 200, 10000, true),
    ('XAUUSDT', 2, 3, 0.01, 0.001, 5, 50, 1000, 10000, true),
    ('SOLUSDT', 4, 2, 0.0100, 0.01, 5, 50, 10, 1000, true),
    ('BNBUSDT', 3, 2, 0.010, 0.01, 5, 75, 50, 3000, true),
    ('XRPUSDT', 4, 1, 0.0001, 0.1, 5, 75, 0.1, 10, true)
  on conflict (symbol) do update set step_size = excluded.step_size,
    min_notional = excluded.min_notional, max_leverage = excluded.max_leverage;

  -- Sinyal uji, diposting lewat create_signal (cek ok + tidak ter-flag).
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 60000, 58800, 62400, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_a', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_a', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1700, 1666, 1768, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig_eth_a', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_eth_a', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000006', 'BTCUSDT', 'BUY', 60500, 60318.50, 60681.50, 1000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_mx', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_mx', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 59000, 57820, 61360, 1000, 10, 'limit');
  perform pg_temp.check('SETUP-sig_btc_ak', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_ak', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3700, 3626, 3848, 500, 10, 'stop');
  perform pg_temp.check('SETUP-sig_xau_dp', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_xau_dp', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 64000, 62720, 66560, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_cl', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_cl', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'XRPUSDT', 'BUY', 0.52, 0.5096, 0.5408, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig_xrp_b', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_xrp_b', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  -- Salinan awal C (follower) atas sinyal-sinyal di atas, lewat
  -- copy_signal (cek ok). Salinan BTC: efektif 4998. ETH: 98,60.
  -- MX: 998,25. AK: 997,10. XAU: 499,13. CL: 4998,40.
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_a')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy_btc_a', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 4998, format('res=%s', v_res));
  insert into test_state values ('copy_btc_a', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_eth_a')::uuid, 100, 10, 10000);
  perform pg_temp.check('SETUP-copy_eth_a', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 98.60, format('res=%s', v_res));
  insert into test_state values ('copy_eth_a', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_mx')::uuid, 1000, 10, 10000);
  perform pg_temp.check('SETUP-copy_btc_mx', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 998.25, format('res=%s', v_res));
  insert into test_state values ('copy_btc_mx', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_ak')::uuid, 1000, 10, 10000);
  perform pg_temp.check('SETUP-copy_btc_ak', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy_btc_ak', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xau_dp')::uuid, 500, 10, 10000);
  perform pg_temp.check('SETUP-copy_xau_dp', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy_xau_dp', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_cl')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy_btc_cl', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy_btc_cl', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
end $$;

-- ---------------------------------------------------------------------------
-- H-01..H-03: update_copy ada, SECURITY DEFINER, grant authenticated saja.
-- ---------------------------------------------------------------------------
do $$
declare
  v_is_definer boolean;
  v_has_auth boolean;
  v_has_public boolean;
  v_has_anon boolean;
begin
  perform pg_temp.check('R103a-fix1-H-01',
    exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'update_copy'
      and p.pronargs = 4),
    'update_copy(uuid, numeric, numeric, numeric) ada');
  select p.prosecdef into v_is_definer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'update_copy';
  perform pg_temp.check('R103a-fix1-H-02', coalesce(v_is_definer, false), 'SECURITY DEFINER');
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'update_copy' and grantee = 'authenticated' and privilege_type = 'EXECUTE') into v_has_auth;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'update_copy' and grantee = 'PUBLIC' and privilege_type = 'EXECUTE') into v_has_public;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'update_copy' and grantee = 'anon' and privilege_type = 'EXECUTE') into v_has_anon;
  perform pg_temp.check('R103a-fix1-H-03', v_has_auth and not v_has_public and not v_has_anon,
    format('auth=%s public=%s anon=%s', v_has_auth, v_has_public, v_has_anon));
exception when others then
  perform pg_temp.check('R103a-fix1-H-01', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-H-02', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-H-03', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-01: edit PENDING ok (2500/10/5000) -> efektif 2496, ref 5000, profil
-- ikut 5000.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 2500, 10, 5000);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  perform pg_temp.check('R103a-fix1-E-01', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 2496
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 5000
    and v_row.notional_usdt = 2496 and v_row.leverage = 10 and v_row.ref_balance_usd = 5000
    and (select follower_ref_balance_usd from public.profiles where id = 'd9900000-0000-0000-0000-000000000003') = 5000,
    format('res=%s row N=%s lev=%s ref=%s (harap ok, 2496, 10, 5000, profil 5000)', v_res, v_row.notional_usdt, v_row.leverage, v_row.ref_balance_usd));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-01', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-02: edit risiko >1% (5005/10/5000, risiko $100,08) ditolak 'risk',
-- baris tidak berubah.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 5005, 10, 5000);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  perform pg_temp.check('R103a-fix1-E-02', (v_res->>'ok') = 'false' and (v_res->>'code') = 'risk'
    and v_row.notional_usdt = 2496 and v_row.ref_balance_usd = 5000,
    format('res=%s row N=%s ref=%s (harap risk, baris tetap 2496/5000)', v_res, v_row.notional_usdt, v_row.ref_balance_usd));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-02', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-03: edit ref 99 / 1000001 ditolak 'invalid'; ref 100 ALLOW
-- (lewat salinan ETH 25 -> efektif 23,80, risiko $0,48 <= cap $1,00).
-- Lalu kembalikan BTC ke (2500/10/5000).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 50, 10, 99);
  perform pg_temp.check('R103a-fix1-E-03a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('res=%s (harap invalid, ref 99)', v_res));
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 50, 10, 1000001);
  perform pg_temp.check('R103a-fix1-E-03b', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('res=%s (harap invalid, ref 1000001)', v_res));
  -- E-03c memakai salinan ETH (bukan BTC): dengan ref 100, notional BTC
  -- 50 -> efektif 48 (< min BTC 50) PASTI ditolak 'minnotional' dengan
  -- benar; batas ref 100 dibuktikan lewat ETH 25 -> efektif 23,80
  -- (>= min ETH 20, risiko $0,48 <= $1,00). Kembalikan BTC di E-03d.
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_eth_a')::uuid, 25, 10, 100);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_eth_a')::uuid;
  perform pg_temp.check('R103a-fix1-E-03c', (v_res->>'ok') = 'true'
    and (v_res->'copy'->>'notional_usdt')::numeric = 23.80
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 100,
    format('res=%s (harap ok, eff 23,80, ref 100)', v_res));
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 2500, 10, 5000);
  perform pg_temp.check('R103a-fix1-E-03d', (v_res->>'ok') = 'true'
    and (v_res->'copy'->>'notional_usdt')::numeric = 2496,
    format('res=%s (harap ok, kembali 2496/5000)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-03a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-E-03b', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-E-03c', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-E-03d', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-04: edit guard (lev 42 ditolak 'leverage', 41 ALLOW). Kembalikan 10.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, null, 42, null);
  perform pg_temp.check('R103a-fix1-E-04a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'leverage',
    format('res=%s (harap leverage, guard 42)', v_res));
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, null, 41, null);
  perform pg_temp.check('R103a-fix1-E-04b', (v_res->>'ok') = 'true'
    and (v_res->'copy'->>'leverage')::numeric = 41,
    format('res=%s (harap ok, lev 41)', v_res));
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, null, 10, null);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_a')::uuid;
  perform pg_temp.check('R103a-fix1-E-04c', (v_res->>'ok') = 'true' and v_row.leverage = 10,
    format('res=%s lev=%s (harap ok, kembali 10)', v_res, v_row.leverage));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-04a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-E-04b', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-E-04c', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-05: edit min notional efektif (ETH 20 -> 18,70 ditolak, 25 -> 23,80
-- ALLOW). Profil ikut berubah ke ref edit (10000).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_eth_a')::uuid, 20, 10, 10000);
  perform pg_temp.check('R103a-fix1-E-05a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'minnotional',
    format('res=%s (harap minnotional, ETH 20 -> 18,70)', v_res));
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_eth_a')::uuid, 25, 10, 10000);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_eth_a')::uuid;
  perform pg_temp.check('R103a-fix1-E-05b', (v_res->>'ok') = 'true'
    and (v_res->'copy'->>'notional_usdt')::numeric = 23.80
    and v_row.notional_usdt = 23.80
    and (select follower_ref_balance_usd from public.profiles where id = 'd9900000-0000-0000-0000-000000000003') = 10000,
    format('res=%s row N=%s (harap ok, 23,80, profil 10000)', v_res, v_row.notional_usdt));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-05a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-E-05b', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-06: edit maks lev (126 ditolak 'maxleverage', 125 ALLOW).
-- Kembalikan 10.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_mx')::uuid, null, 126, null);
  perform pg_temp.check('R103a-fix1-E-06a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'maxleverage',
    format('res=%s (harap maxleverage, lev 126)', v_res));
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_mx')::uuid, null, 125, null);
  perform pg_temp.check('R103a-fix1-E-06b', (v_res->>'ok') = 'true'
    and (v_res->'copy'->>'leverage')::numeric = 125,
    format('res=%s (harap ok, lev 125)', v_res));
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_mx')::uuid, null, 10, null);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy_btc_mx')::uuid;
  perform pg_temp.check('R103a-fix1-E-06c', (v_res->>'ok') = 'true' and v_row.leverage = 10,
    format('res=%s lev=%s (harap ok, kembali 10)', v_res, v_row.leverage));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-06a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-E-06b', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-E-06c', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-07: edit semua-null = pertahankan nilai tersimpan (2496/10/5000).
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, null, null, null);
  perform pg_temp.check('R103a-fix1-E-07', (v_res->>'ok') = 'true'
    and (v_res->'copy'->>'notional_usdt')::numeric = 2496
    and (v_res->'copy'->>'leverage')::numeric = 10
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 5000,
    format('res=%s (harap ok, nilai tetap 2496/10/5000)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-07', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-08: edit sinyal AKTIF ditolak 'notpending' (sinyal di-AKTIF-kan dulu).
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  update public.signals set status = 'AKTIF', activated_at = now()
    where id = (select v from test_state where k = 'sig_btc_ak')::uuid;
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_ak')::uuid, 500, 10, 5000);
  perform pg_temp.check('R103a-fix1-E-08', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notpending',
    format('res=%s (harap notpending, sinyal AKTIF)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-08', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-09: edit salinan orang lain + id acak ditolak 'notfound'.
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000002',
    (select v from test_state where k = 'copy_btc_a')::uuid, 500, 10, 5000);
  perform pg_temp.check('R103a-fix1-E-09a', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notfound',
    format('res=%s (harap notfound, salinan milik C)', v_res));
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    'd9900000-0000-0000-0000-000000000099'::uuid, 500, 10, 5000);
  perform pg_temp.check('R103a-fix1-E-09b', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notfound',
    format('res=%s (harap notfound, id acak)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-09a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103a-fix1-E-09b', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-10: edit salinan 'closed' ditolak 'notcopied' (status diubah dulu).
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  update public.copies set status = 'closed'
    where id = (select v from test_state where k = 'copy_btc_cl')::uuid;
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_cl')::uuid, 500, 10, 5000);
  perform pg_temp.check('R103a-fix1-E-10', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notcopied',
    format('res=%s (harap notcopied, salinan closed)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-10', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-11: edit sinyal duplicate_flagged ditolak 'duplicate' (flag dipasang
-- dulu, cermin keadaan sinyal yang ditandai sesudah disalin).
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  update public.signals set duplicate_flagged = true
    where id = (select v from test_state where k = 'sig_xau_dp')::uuid;
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_xau_dp')::uuid, 500, 10, 5000);
  perform pg_temp.check('R103a-fix1-E-11', (v_res->>'ok') = 'false' and (v_res->>'code') = 'duplicate',
    format('res=%s (harap duplicate, sinyal di-flag)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-11', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-12: edit TIDAK membuat notifikasi baru (Q13). Hitung notifikasi C
-- sebelum/sesudah satu edit yang sukses.
-- ============================================================================
do $$
declare
  v_before int;
  v_after int;
  v_res jsonb;
begin
  select count(*) into v_before from public.notifications where user_id = 'd9900000-0000-0000-0000-000000000003';
  v_res := pg_temp.edit('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy_btc_a')::uuid, 2500, 10, 5000);
  select count(*) into v_after from public.notifications where user_id = 'd9900000-0000-0000-0000-000000000003';
  perform pg_temp.check('R103a-fix1-E-12', (v_res->>'ok') = 'true' and v_after = v_before,
    format('res ok=%s notif %s -> %s (harap sama)', (v_res->>'ok'), v_before, v_after));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-12', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-13: edit tidak mengubah salinan lain; profil kembali 5000.
-- ============================================================================
do $$
declare
  v_eth public.copies%rowtype;
  v_mx public.copies%rowtype;
  v_prof numeric;
begin
  select * into v_eth from public.copies where id = (select v from test_state where k = 'copy_eth_a')::uuid;
  select * into v_mx from public.copies where id = (select v from test_state where k = 'copy_btc_mx')::uuid;
  select follower_ref_balance_usd into v_prof from public.profiles where id = 'd9900000-0000-0000-0000-000000000003';
  perform pg_temp.check('R103a-fix1-E-13', v_eth.notional_usdt = 23.80 and v_eth.leverage = 10 and v_eth.ref_balance_usd = 10000
    and v_mx.notional_usdt = 998.25 and v_mx.leverage = 10 and v_mx.ref_balance_usd = 10000
    and v_prof = 5000,
    format('ETH N=%s lev=%s ref=%s; MX N=%s lev=%s ref=%s; profil=%s (harap 23.80/10/10000, 998.25/10/10000, 5000)', v_eth.notional_usdt, v_eth.leverage, v_eth.ref_balance_usd, v_mx.notional_usdt, v_mx.leverage, v_mx.ref_balance_usd, v_prof));
exception when others then
  perform pg_temp.check('R103a-fix1-E-13', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- E-14: regresi copy_signal tetap jalan sesudah sql/51 (salin XRP dengan
-- semua-null -> notional sumber efektif 100, ref tersimpan 5000).
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xrp_b')::uuid, null, null, null);
  perform pg_temp.check('R103a-fix1-E-14', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 100
    and (v_res->'copy'->>'leverage')::numeric = 10
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 5000,
    format('res=%s (harap ok, N100, lev 10, ref 5000)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-fix1-E-14', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- CLEANUP: urutan R99 - notifikasi, sinyal, salinan.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'd9900000-0000-0000-0000-000000000001',
    'd9900000-0000-0000-0000-000000000002',
    'd9900000-0000-0000-0000-000000000003',
    'd9900000-0000-0000-0000-000000000004',
    'd9900000-0000-0000-0000-000000000005',
    'd9900000-0000-0000-0000-000000000006'
  ];
begin
  perform pg_temp.clear_user();
  reset role;
  delete from public.audit_log where actor_id = any(v_ids);
  delete from public.notifications where user_id = any(v_ids)
    or signal_id in (select id from public.signals where trader_id = any(v_ids));
  delete from public.signals where trader_id = any(v_ids);
  delete from public.copies where follower_id = any(v_ids);
  delete from public.subscriptions where follower_id = any(v_ids) or trader_id = any(v_ids);
  delete from public.trader_progress where trader_id = any(v_ids);
  delete from public.traders where profile_id = any(v_ids);
  delete from public.profiles where id = any(v_ids);
  delete from auth.users where id = any(v_ids);
  perform pg_temp.check('CLEANUP', true, 'sisa run dihapus');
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

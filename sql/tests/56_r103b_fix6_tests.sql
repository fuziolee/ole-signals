-- ============================================================================
-- OLE Signals - tests/56_r103b_fix6_tests.sql
-- Tes verifikasi Ronde 103b-fix6 (D3, §6.5): hapus salinan tidak boleh
-- yatim: RPC delete_copy + cabut DELETE langsung dari authenticated.
-- di Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- memanggil delete_copy + DELETE langsung sebagai peran berbeda. Pola
-- mengikuti tests/53 (as_role_count/as_role_cmd) + tests/54 (tabel
-- temp test_results, satu tes gagal TIDAK menghentikan tes lain).
-- Jalankan ulang file ini untuk rerun - SETUP menghapus sisa run
-- sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis 00..54 sudah diterapkan (urutan
-- scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17, 21, 22,
-- 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
-- 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54), lalu sql/56
-- untuk fase PERBAIKAN.
--
-- CARA PAKAI (dua fase, lihat harness r103b-fix6-verify.mjs):
--   Fase REPRODUKSI: jalankan file ini SETELAH rantai 00..54 (tanpa
--     sql/56). Harapkan FAIL pada kasus RPC + revoke (F6-01..F6-06,
--     F6-09, F6-10, F6-12): bukti tes menangkap perilaku baru.
--     F6-07/F6-08/F6-11/F6-13/F6-15 PASS di kedua fase (perilaku yang
--     TIDAK berubah / fakta Postgres yang didokumentasikan).
--   Fase PERBAIKAN: terapkan sql/56, jalankan ulang file ini.
--     Harapkan SEMUA PASS (0 FAIL).
--
-- Harga mark (binance_prices): BTCUSDT 59300, ETHUSDT 1641, XAUUSDT 3640,
-- XRPUSDT 0.5, SOLUSDT 150, DOGEUSDT 0.1234.
-- Semua trader uji L1 (ref level $10.000).
-- Sinyal uji (semua BUY stop; entry antar sinyal se-pair > 0,5% supaya
-- bersih dari deteksi duplikat Lapis B; jarak entry ke mark > 20 poin):
--   sig1  A BTC 60000/58800/62400 N5000 lev10 (PENDING) -> copy1 'sent'
--   sig2  A ETH 1700/1666/1768 N5000 lev10 (PENDING) -> copy2 manual
--   sig3  A XAU 3700/3626/3848 N5000 lev10 (PENDING) -> copy3 'sent'
--   sig4  A SOL 155/151.9/161.2 N5000 lev10 (AKTIF) -> copy4 'sent'
--   sig5  A XRP 0.55/0.539/0.572 N100 lev10 (PENDING) -> copy5 'sent'
-- Penyalin uji: C (follower saja), ref awal 10000.
--
-- Yang diuji (R103b-fix6, D3-8):
--   F6-01 (D3-8b): delete_copy pemilik atas salinan TANPA order -> ok,
--     baris hilang.
--   F6-02 (D3-8a): delete_copy pemilik atas salinan BER-order -> tolak
--     'has_order', baris tetap.
--   F6-03: delete_copy pemilik atas salinan sinyal AKTIF -> tolak
--     'signal_active', baris tetap.
--   F6-04: delete_copy BUKAN pemilik -> tolak 'forbidden', baris tetap.
--   F6-05: delete_copy salinan tidak ada -> tolak 'notfound'.
--   F6-06 (D3-8a): DELETE langsung sebagai authenticated atas salinan
--     ber-order -> DITOLAK (revoke sql/56); SEBELUM sql/56 berhasil
--     (baris hilang) -> bukti lubang lama.
--   F6-07 (D3-8c): DELETE langsung sebagai service_role atas salinan
--     ber-order -> LOLOS (jalur cancel Edge Function tetap jalan).
--   F6-08 (D3-8d): DELETE langsung sebagai service_role atas salinan
--     sinyal AKTIF -> DITOLAK trigger guard_copy_delete_active (42501),
--     baris tetap (cek AKTIF lama tidak berubah).
--   F6-09: grant delete_copy: EXECUTE hanya authenticated (bukan anon,
--     bukan service_role); 1 argumen uuid.
--   F6-10: revoke DELETE: authenticated TIDAK punya DELETE atas copies;
--     service_role MASIH punya (sql/53).
--   F6-11 (D3-8e, PENENTU): current_user di dalam fungsi SECURITY
--     DEFINER = 'postgres' (pemilik) di KEDUA simulasi peran, sementara
--     klaim JWT (request.jwt.claims -> role) membedakan keduanya.
--     Inilah bukti asumsi plan R3 (current_user = 'authenticated')
--     SALAH, dan alasan sql/56 memakai RPC + auth.uid(), bukan trigger.
--   F6-12: delete_copy tanpa login -> tolak 'notloggedin'.
--   F6-13: regresi: authenticated MASIH punya SELECT atas copies, dan
--     INSERT tetap TERCABUT (sql/35 sudah mencabutnya sejak R73; salinan
--     hanya dibuat lewat RPC copy_signal). sql/56 hanya mencabut DELETE.
--   F6-14: regresi: pemetaan update_signal sql/54 tetap jalan sesudah
--     sql/56 (edit level sig1 -> copy1 jadi 'replacing').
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

-- Jalankan perintah tulis sebagai peran tertentu; kembalikan jumlah baris
-- terpengaruh, atau -1 bila peran itu ditolak (insufficient_privilege,
-- termasuk raise trigger 42501). Pola tests/53.
create or replace function pg_temp.as_role_cmd(p_role text, p_sql text)
returns int
language plpgsql
as $func$
declare
  v_n int := -1;
begin
  execute 'set role ' || quote_ident(p_role);
  execute p_sql;
  get diagnostics v_n = row_count;
  reset role;
  return v_n;
exception when insufficient_privilege then
  reset role;
  return -1;
end;
$func$;

-- Panggil delete_copy sebagai user tertentu (klaim JWT authenticated).
-- Fungsi belum ada (fase REPRO) -> tangkap undefined_function dan
-- kembalikan sentinel 'no_function' supaya file tidak abort.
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

create or replace function pg_temp.del_copy_nologin(p_copy uuid)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  perform pg_temp.clear_user();
  begin
    v_res := public.delete_copy(p_copy);
  exception when undefined_function then
    v_res := jsonb_build_object('ok', false, 'code', 'no_function');
  end;
  return v_res;
end;
$func$;

-- Probe penentu D3-8e: konteks di dalam fungsi SECURITY DEFINER.
-- Sama seperti probe manual 2026-12-03 (sebelum sql/56 ditulis).
create or replace function pg_temp.probe_ctx()
returns table(cu text, su text, jwt_role text)
language plpgsql
security definer
as $func$
begin
  return query select current_user::text, session_user::text,
    coalesce((current_setting('request.jwt.claims', true)::jsonb ->> 'role'), '');
end;
$func$;

-- ---------------------------------------------------------------------------
-- SETUP: 2 user uji (A trader L1, C follower). Harga mark disegel segar.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'e1600000-0000-0000-0000-000000000001', -- A
    'e1600000-0000-0000-0000-000000000003'  -- C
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
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r103bf6-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r103bf6_' || substr(v_id::text, 33, 4), 'R103b-fix6 ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values ('e1600000-0000-0000-0000-000000000001', 'r103bf6_0001', 'R103b-fix6 0001', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values ('e1600000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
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

  v_res := pg_temp.post('e1600000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 60000, 58800, 62400, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig1', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig1', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1600000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1700, 1666, 1768, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig2', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig2', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1600000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3700, 3626, 3848, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig3', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig3', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1600000-0000-0000-0000-000000000001', 'SOLUSDT', 'BUY', 155, 151.9, 161.2, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig4', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig4', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1600000-0000-0000-0000-000000000001', 'XRPUSDT', 'BUY', 0.55, 0.539, 0.572, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig5', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig5', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1600000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig1')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy1', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy1', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1600000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig2')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy2', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy2', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1600000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig3')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy3', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy3', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1600000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig4')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy4', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy4', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1600000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig5')::uuid, 100, 10, 10000);
  perform pg_temp.check('SETUP-copy5', (v_res->>'ok') = 'true', format('res=%s', v_res));
  insert into test_state values ('copy5', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
end $$;

-- ---------------------------------------------------------------------------
-- SETUP-ORDER: beri salinan kolom order; sig4 jadi AKTIF.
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
    binance_tp_order_id = '333333', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy3')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order3', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.copies set binance_order_id = '444441', binance_sl_order_id = '444442',
    binance_tp_order_id = '444443', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy4')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order4', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.copies set binance_order_id = '555551', binance_sl_order_id = '555552',
    binance_tp_order_id = '555553', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy5')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order5', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.signals set status = 'AKTIF'
  where id = (select v from test_state where k = 'sig4')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-aktif4', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
exception when others then
  perform pg_temp.check('SETUP-order1', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order3', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order4', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order5', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-aktif4', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-01 (D3-8b): delete_copy pemilik atas salinan TANPA order -> ok,
-- baris hilang.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.del_copy('e1600000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy2')::uuid);
  select count(*) into v_n from public.copies where id = (select v from test_state where k = 'copy2')::uuid;
  perform pg_temp.check('R103bf6-F6-01', (v_res->>'ok') = 'true' and v_n = 0,
    format('res=%s sisa=%s (harap ok, 0)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf6-F6-01', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-02 (D3-8a): delete_copy pemilik atas salinan BER-order -> tolak
-- 'has_order', baris tetap.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.del_copy('e1600000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy1')::uuid);
  select count(*) into v_n from public.copies where id = (select v from test_state where k = 'copy1')::uuid;
  perform pg_temp.check('R103bf6-F6-02', (v_res->>'ok') = 'false' and (v_res->>'code') = 'has_order' and v_n = 1,
    format('res=%s sisa=%s (harap ok=false, has_order, 1)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf6-F6-02', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-03: delete_copy pemilik atas salinan sinyal AKTIF -> tolak
-- 'signal_active', baris tetap.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.del_copy('e1600000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'copy4')::uuid);
  select count(*) into v_n from public.copies where id = (select v from test_state where k = 'copy4')::uuid;
  perform pg_temp.check('R103bf6-F6-03', (v_res->>'ok') = 'false' and (v_res->>'code') = 'signal_active' and v_n = 1,
    format('res=%s sisa=%s (harap ok=false, signal_active, 1)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf6-F6-03', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-04: delete_copy BUKAN pemilik -> tolak 'forbidden', baris tetap.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n integer;
begin
  v_res := pg_temp.del_copy('e1600000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'copy5')::uuid);
  select count(*) into v_n from public.copies where id = (select v from test_state where k = 'copy5')::uuid;
  perform pg_temp.check('R103bf6-F6-04', (v_res->>'ok') = 'false' and (v_res->>'code') = 'forbidden' and v_n = 1,
    format('res=%s sisa=%s (harap ok=false, forbidden, 1)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf6-F6-04', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-05: delete_copy salinan tidak ada -> tolak 'notfound'.
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.del_copy('e1600000-0000-0000-0000-000000000003',
    'e1600000-0000-0000-0000-00000000ffff'::uuid);
  perform pg_temp.check('R103bf6-F6-05', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notfound',
    format('res=%s (harap ok=false, notfound)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf6-F6-05', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-06 (D3-8a): DELETE langsung sebagai authenticated atas salinan
-- ber-order -> DITOLAK sesudah sql/56; SEBELUM sql/56 berhasil.
-- ============================================================================
do $$
declare
  v_n integer;
begin
  -- Klaim JWT pemilik (C) WAJIB diset: RLS copies_delete_own memakai
  -- auth.uid(); tanpa klaim, REPRO akan menghapus 0 baris (bukan 1)
  -- dan tes kehilangan maknanya.
  perform pg_temp.as_user('e1600000-0000-0000-0000-000000000003');
  v_n := pg_temp.as_role_cmd('authenticated',
    'delete from public.copies where id = ''' || (select v from test_state where k = 'copy5') || '''');
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf6-F6-06', v_n = -1,
    format('baris terhapus=%s (harap -1 = ditolak; sebelum sql/56 = 1)', v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf6-F6-06', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-07 (D3-8c): DELETE langsung sebagai service_role atas salinan
-- ber-order -> LOLOS (jalur cancel Edge Function tetap jalan).
-- ============================================================================
do $$
declare
  v_n integer;
  v_left integer;
begin
  v_n := pg_temp.as_role_cmd('service_role',
    'delete from public.copies where id = ''' || (select v from test_state where k = 'copy3') || '''');
  select count(*) into v_left from public.copies where id = (select v from test_state where k = 'copy3')::uuid;
  perform pg_temp.check('R103bf6-F6-07', v_n = 1 and v_left = 0,
    format('baris terhapus=%s sisa=%s (harap 1, 0)', v_n, v_left));
exception when others then
  perform pg_temp.check('R103bf6-F6-07', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-08 (D3-8d): DELETE langsung sebagai service_role atas salinan
-- sinyal AKTIF -> DITOLAK trigger guard_copy_delete_active (42501),
-- baris tetap.
-- ============================================================================
do $$
declare
  v_n integer;
  v_left integer;
begin
  v_n := pg_temp.as_role_cmd('service_role',
    'delete from public.copies where id = ''' || (select v from test_state where k = 'copy4') || '''');
  select count(*) into v_left from public.copies where id = (select v from test_state where k = 'copy4')::uuid;
  perform pg_temp.check('R103bf6-F6-08', v_n = -1 and v_left = 1,
    format('baris terhapus=%s sisa=%s (harap -1 = ditolak trigger, 1)', v_n, v_left));
exception when others then
  perform pg_temp.check('R103bf6-F6-08', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-09: grant delete_copy: EXECUTE hanya authenticated; 1 argumen uuid.
-- ============================================================================
do $$
declare
  v_args integer;
  v_auth boolean;
  v_anon boolean;
  v_svc boolean;
begin
  select p.pronargs into v_args from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'delete_copy';
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'delete_copy' and grantee = 'authenticated' and privilege_type = 'EXECUTE') into v_auth;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'delete_copy' and grantee = 'anon' and privilege_type = 'EXECUTE') into v_anon;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'delete_copy' and grantee = 'service_role' and privilege_type = 'EXECUTE') into v_svc;
  perform pg_temp.check('R103bf6-F6-09', v_args = 1 and v_auth and not v_anon and not v_svc,
    format('args=%s auth=%s anon=%s service=%s (harap 1, hanya auth)', v_args, v_auth, v_anon, v_svc));
exception when others then
  perform pg_temp.check('R103bf6-F6-09', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-10: revoke DELETE: authenticated TIDAK punya DELETE atas copies;
-- service_role MASIH punya (sql/53).
-- ============================================================================
do $$
declare
  v_auth boolean;
  v_svc boolean;
begin
  v_auth := has_table_privilege('authenticated', 'public.copies', 'DELETE');
  v_svc := has_table_privilege('service_role', 'public.copies', 'DELETE');
  perform pg_temp.check('R103bf6-F6-10', not v_auth and v_svc,
    format('DELETE copies: auth=%s service=%s (harap false, true)', v_auth, v_svc));
exception when others then
  perform pg_temp.check('R103bf6-F6-10', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-11 (D3-8e, PENENTU): current_user di dalam fungsi SECURITY DEFINER
-- = pemilik ('postgres') di KEDUA simulasi peran; klaim JWT membedakan.
-- Tes ini PASS di kedua fase (fakta Postgres, bukan perilaku sql/56).
-- ============================================================================
do $$
declare
  r_auth record;
  r_svc record;
begin
  perform set_config('request.jwt.claims',
    '{"sub":"e1600000-0000-0000-0000-000000000003","role":"authenticated","aud":"authenticated"}', false);
  execute 'set role authenticated';
  select * into r_auth from pg_temp.probe_ctx();
  execute 'reset role';
  perform set_config('request.jwt.claims',
    '{"sub":"e1600000-0000-0000-0000-000000000003","role":"service_role","aud":"authenticated"}', false);
  execute 'set role service_role';
  select * into r_svc from pg_temp.probe_ctx();
  execute 'reset role';
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf6-F6-11', r_auth.cu = 'postgres' and r_svc.cu = 'postgres'
    and r_auth.jwt_role = 'authenticated' and r_svc.jwt_role = 'service_role',
    format('auth: cu=%s jwt=%s; service: cu=%s jwt=%s (harap cu=postgres di keduanya, jwt berbeda)', r_auth.cu, r_auth.jwt_role, r_svc.cu, r_svc.jwt_role));
exception when others then
  perform pg_temp.clear_user();
  execute 'reset role';
  perform pg_temp.check('R103bf6-F6-11', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-12: delete_copy tanpa login -> tolak 'notloggedin'.
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.del_copy_nologin((select v from test_state where k = 'copy1')::uuid);
  perform pg_temp.check('R103bf6-F6-12', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notloggedin',
    format('res=%s (harap ok=false, notloggedin)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf6-F6-12', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-13: regresi: authenticated MASIH punya SELECT + INSERT atas copies
-- (revoke hanya DELETE).
-- ============================================================================
do $$
declare
  v_sel boolean;
  v_ins boolean;
begin
  v_sel := has_table_privilege('authenticated', 'public.copies', 'SELECT');
  v_ins := has_table_privilege('authenticated', 'public.copies', 'INSERT');
  perform pg_temp.check('R103bf6-F6-13', v_sel and not v_ins,
    format('copies: SELECT=%s INSERT=%s (harap true, false)', v_sel, v_ins));
exception when others then
  perform pg_temp.check('R103bf6-F6-13', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F6-14: regresi: pemetaan update_signal sql/54 tetap jalan sesudah
-- sql/56 (edit level sig1 -> copy1 jadi 'replacing').
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  v_res := pg_temp.edit_signal('e1600000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig1')::uuid,
    'BTCUSDT', 'BUY', 60100, 58898, 62504, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig1')::uuid));
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy1')::uuid;
  perform pg_temp.check('R103bf6-F6-14', (v_res->>'ok') = 'true'
    and v_row.order_status = 'replacing' and v_row.binance_order_id = '111111',
    format('res=%s copy1=%s/%s (harap ok, replacing, id tetap)', v_res, v_row.order_status, v_row.binance_order_id));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf6-F6-14', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- Ringkasan: tampilkan semua hasil.
-- ============================================================================
select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
  count(*) filter (where status = 'FAIL') as fail,
  count(*) as total from test_results;

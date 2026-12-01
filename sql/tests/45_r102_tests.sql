-- ============================================================================
-- OLE Signals - tests/45_r102_tests.sql
-- Tes verifikasi Ronde 102 (Hubungkan Binance: Vault + maks leverage)
-- di Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- memanggil RPC save_binance_key / disconnect_binance / create_signal /
-- update_signal. Pola mengikuti tests/43 (tabel temp test_results,
-- satu tes gagal TIDAK menghentikan tes lain). Jalankan ulang file ini
-- untuk rerun - SETUP menghapus sisa run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis + sql/43 + sql/44 + sql/45 sudah
-- diterapkan (urutan scratch: bootstrap auth, 01, 02, 09, 12, 13, 14,
-- 15, 16, 17, 21, 22, 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36,
-- 37, 38, 39, 40, 41, 42, 43, 44, 45).
--
-- STUB VAULT: ekstensi Vault tidak ada di scratch. File ini membuat
-- schema vault tiruan (create_secret / delete_secret yang mencatat ke
-- tabel temp pg_temp.vault_stub) SEBELUM memanggil save_binance_key.
-- Migrasi sql/45 TIDAK mengandung stub ini - di live, Vault asli
-- Supabase yang dipakai. Stub hanya membuktikan logika RPC (simpan /
-- rotasi / hapus), bukan enkripsi Vault itu sendiri.
--
-- Harga mark (binance_prices): BTCUSDT 59300, ETHUSDT 1641,
-- XAUUSDT 3640, SOLUSDT 150, BNBUSDT 600 (semua trader uji L1,
-- ref $10.000, risiko maks $100/trade).
--
-- Yang diuji (R102):
--   B-01..B-08: binance_connections - skema + RLS aktif + policy
--      SELECT owner-only (struktural, pg_policies) + tanpa policy
--      tulis + save menyimpan baris + 2 secret stub + tanpa login
--      ditolak + key pendek ditolak + rotasi menghapus secret lama
--      + disconnect menghapus baris + secret (idempotent).
--   M-01..M-06: cek 7c2 maks leverage - BTC max 125: 126x ->
--      'maxleverage' (create + update), 125x lolos, max NULL
--      (ETH) -> lolos (fail-open), guard likuidasi 7c tetap
--      didahulukan (SL 2% + 60x -> 'leverage').
--   R-01..R-03: regresi rantai guard - risk > 1% tetap 'risk',
--      RR < 1 tetap 'rr', notional di bawah minimum tetap
--      'minnotional'.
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
-- STUB VAULT (scratch saja - lihat header).
-- ---------------------------------------------------------------------------
drop schema if exists vault cascade;
create schema vault;
create temp table pg_temp.vault_stub (
  id uuid primary key,
  secret text not null,
  name text not null
);
create or replace function vault.create_secret(
  p_secret text, p_name text, p_description text default null
)
returns uuid
language sql
as $func$
  insert into pg_temp.vault_stub (id, secret, name)
  values (gen_random_uuid(), p_secret, p_name)
  returning id;
$func$;
create or replace function vault.delete_secret(p_id uuid)
returns void
language sql
as $func$
  delete from pg_temp.vault_stub where id = p_id;
$func$;

create or replace function pg_temp.upd(p_uid uuid, p_id uuid, p_pair text,
  p_dir text, p_entry numeric, p_sl numeric, p_tp numeric, p_notional numeric,
  p_leverage numeric, p_entry_type text, p_version integer)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user(p_uid);
  v_res := public.update_signal(p_id, p_pair, p_dir, p_entry, p_sl, p_tp,
    p_notional, p_leverage, p_entry_type, p_version);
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
    'd4500000-0000-0000-0000-000000000001', -- A
    'd4500000-0000-0000-0000-000000000002', -- B
    'd4500000-0000-0000-0000-000000000003', -- C
    'd4500000-0000-0000-0000-000000000004', -- D (L5, harga 15.625)
    'd4500000-0000-0000-0000-000000000005'  -- E
  ];
  v_id uuid;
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
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r102-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r102_' || substr(v_id::text, 33, 4), 'R102 ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values
    ('d4500000-0000-0000-0000-000000000001', 'r102_0001', 'R102 0001', null, false),
    ('d4500000-0000-0000-0000-000000000002', 'r102_0002', 'R102 0002', null, false),
    ('d4500000-0000-0000-0000-000000000004', 'r102_0004', 'R102 0004', 15.625, false),
    ('d4500000-0000-0000-0000-000000000005', 'r102_0005', 'R102 0005', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values
    ('d4500000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('d4500000-0000-0000-0000-000000000002', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('d4500000-0000-0000-0000-000000000004', 5, 12500.00, 12155.06, 0, 0, 12500.00, 0, 0),
    ('d4500000-0000-0000-0000-000000000005', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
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

  -- Registry untuk M: BTC max 125, ETH NULL (fail-open), sisanya NULL.
  update public.crypto_pairs set max_leverage = 125 where symbol = 'BTCUSDT';
  update public.crypto_pairs set max_leverage = null where symbol <> 'BTCUSDT';

  perform pg_temp.check('SETUP', true, '5 user (A/B/E L1, C follower, D L5 berharga) + 5 harga mark segar + BTC max 125');
exception when others then
  perform pg_temp.check('SETUP', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- B - binance_connections + Vault (stub) + RPC save/disconnect.
-- ============================================================================
do $$
declare
  v_n int;
  v_res jsonb;
  v_row public.binance_connections%rowtype;
  v_key_id uuid;
  v_secret_id uuid;
  v_stub_n int;
  v_old_key uuid;
  v_old_secret uuid;
begin
  -- B-01: tabel + kolom.
  select count(*) into v_n from information_schema.columns
    where table_schema = 'public' and table_name = 'binance_connections'
      and column_name in ('follower_id', 'api_key_secret_id', 'api_secret_secret_id',
        'environment', 'connected_at', 'updated_at');
  perform pg_temp.check('R102-B-01', v_n = 6,
    format('kolom binance_connections=%s (harap 6)', v_n));

  -- B-02: RLS aktif + policy SELECT owner-only + tanpa policy tulis.
  select count(*) into v_n from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'binance_connections' and c.relrowsecurity;
  perform pg_temp.check('R102-B-02a', v_n = 1, 'RLS aktif di binance_connections');
  select count(*) into v_n from pg_policies
    where schemaname = 'public' and tablename = 'binance_connections'
      and cmd = 'SELECT' and qual like '%follower_id = auth.uid()%';
  perform pg_temp.check('R102-B-02b', v_n = 1, 'policy SELECT owner-only ada');
  select count(*) into v_n from pg_policies
    where schemaname = 'public' and tablename = 'binance_connections'
      and cmd in ('INSERT', 'UPDATE', 'DELETE');
  perform pg_temp.check('R102-B-02c', v_n = 0,
    format('policy tulis=%s (harap 0: tulis hanya lewat RPC)', v_n));

  -- B-03: save menyimpan baris + 2 secret stub; return ok.
  perform pg_temp.as_user('d4500000-0000-0000-0000-000000000001');
  v_res := public.save_binance_key('kunci-api-palsu-0123456789', 'rahasia-palsu-0123456789');
  perform pg_temp.clear_user();
  perform pg_temp.check('R102-B-03a', v_res ->> 'ok' = 'true'
    and v_res ->> 'connected' = 'true' and v_res ->> 'environment' = 'testnet',
    'save return: ' || v_res::text);
  select * into v_row from public.binance_connections
  where follower_id = 'd4500000-0000-0000-0000-000000000001';
  perform pg_temp.check('R102-B-03b', found
    and v_row.api_key_secret_id is not null
    and v_row.api_secret_secret_id is not null
    and v_row.environment = 'testnet',
    'baris tersimpan, 2 id secret ada, environment testnet');
  select count(*) into v_stub_n from pg_temp.vault_stub;
  perform pg_temp.check('R102-B-03c', v_stub_n = 2,
    format('secret stub=%s (harap 2)', v_stub_n));
  select count(*) into v_n from pg_temp.vault_stub
    where name like 'binance_api_key_%' or name like 'binance_api_secret_%';
  perform pg_temp.check('R102-B-03d', v_n = 2,
    'nama secret stub memakai awalan binance_api_key_/binance_api_secret_');

  -- B-04: save tanpa login ditolak.
  perform pg_temp.clear_user();
  v_res := public.save_binance_key('kunci-api-palsu-0123456789', 'rahasia-palsu-0123456789');
  perform pg_temp.check('R102-B-04', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'notloggedin', 'tanpa login -> ' || v_res::text);

  -- B-05: save key pendek / kosong ditolak.
  perform pg_temp.as_user('d4500000-0000-0000-0000-000000000002');
  v_res := public.save_binance_key('pendek', 'rahasia-palsu-0123456789');
  perform pg_temp.check('R102-B-05a', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'invalid', 'key pendek -> ' || v_res::text);
  v_res := public.save_binance_key(null, 'rahasia-palsu-0123456789');
  perform pg_temp.check('R102-B-05b', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'invalid', 'key null -> ' || v_res::text);
  perform pg_temp.clear_user();

  -- B-06: save kedua = rotasi, secret lama dihapus dari stub.
  v_old_key := v_row.api_key_secret_id;
  v_old_secret := v_row.api_secret_secret_id;
  perform pg_temp.as_user('d4500000-0000-0000-0000-000000000001');
  v_res := public.save_binance_key('kunci-api-baru-0123456789', 'rahasia-baru-0123456789');
  perform pg_temp.clear_user();
  select count(*) into v_stub_n from pg_temp.vault_stub
    where id in (v_old_key, v_old_secret);
  perform pg_temp.check('R102-B-06a', v_res ->> 'ok' = 'true' and v_stub_n = 0,
    'rotasi: secret lama hilang dari stub');
  select count(*) into v_stub_n from pg_temp.vault_stub;
  perform pg_temp.check('R102-B-06b', v_stub_n = 2,
    format('secret stub sesudah rotasi=%s (harap 2)', v_stub_n));

  -- B-07: disconnect menghapus baris + secret; kedua kalinya tetap ok.
  perform pg_temp.as_user('d4500000-0000-0000-0000-000000000001');
  v_res := public.disconnect_binance();
  perform pg_temp.clear_user();
  perform pg_temp.check('R102-B-07a', v_res ->> 'ok' = 'true'
    and v_res ->> 'connected' = 'false', 'disconnect return: ' || v_res::text);
  select count(*) into v_n from public.binance_connections
  where follower_id = 'd4500000-0000-0000-0000-000000000001';
  select count(*) into v_stub_n from pg_temp.vault_stub;
  perform pg_temp.check('R102-B-07b', v_n = 0 and v_stub_n = 0,
    format('baris=%s, secret stub=%s (harap 0, 0)', v_n, v_stub_n));
  perform pg_temp.as_user('d4500000-0000-0000-0000-000000000001');
  v_res := public.disconnect_binance();
  perform pg_temp.clear_user();
  perform pg_temp.check('R102-B-07c', v_res ->> 'ok' = 'true',
    'disconnect kedua (idempotent) -> ' || v_res::text);

  -- B-08: RPC save/disconnect ter-grant ke authenticated; revoke public.
  select count(*) into v_n from information_schema.routine_privileges
    where routine_schema = 'public'
      and routine_name in ('save_binance_key', 'disconnect_binance')
      and grantee = 'authenticated' and privilege_type = 'EXECUTE';
  perform pg_temp.check('R102-B-08', v_n = 2,
    format('grant EXECUTE authenticated=%s (harap 2)', v_n));
exception when others then
  perform pg_temp.check('R102-B-EX', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- M - cek 7c2 maks leverage (create + update).
-- Angka: BTC mark 59300. Entry 59000, SL 58823 (slFrac 0,003),
-- TP 59590 (RR 3,33), notional 100, risiko $0,30. Limit BUY
-- (entry < mark). Jarak entry-mark 300 = ~185 poin >= 20.
-- ETH mark 1641. Entry 1630, SL 1625,11 (slFrac 0,003),
-- TP 1646,30 (RR 3,33), notional 20, risiko $0,06.
-- CATATAN R102-fix: SL dulu 0,5% (58705 / 1621,85). Guard baru
-- 1/(slFrac+0,004) memberi maks 111x pada SL 0,5%, sehingga 125x/126x
-- kena 'leverage' duluan dan cek maxleverage tidak terjangkau.
-- SL dipersempit ke 0,3% (maks guard 142x) agar maks 125x tetap
-- teruji; batas SL 0,5% diuji di tests/46 G-04/G-05/G-08.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_id uuid;
  v_ver integer;
begin
  -- M-01: BTC 126x > max 125 -> 'maxleverage' (create).
  v_res := pg_temp.post('d4500000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    59000, 58823, 59590, 100, 126, 'limit');
  perform pg_temp.check('R102-M-01', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'maxleverage'
    and v_res ->> 'message' like '%BTCUSDT 125x%',
    'BTC 126x -> ' || v_res::text);

  -- M-02: BTC 125x = maks persis -> lolos cek itu (PENDING dibuat).
  v_res := pg_temp.post('d4500000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    59000, 58823, 59590, 100, 125, 'limit');
  perform pg_temp.check('R102-M-02', v_res ->> 'ok' = 'true',
    'BTC 125x -> ' || v_res::text);
  v_id := (v_res -> 'signal' ->> 'id')::uuid;

  -- M-03: ETH max NULL -> 126x lolos (fail-open).
  v_res := pg_temp.post('d4500000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY',
    1630, 1625.11, 1646.30, 20, 126, 'limit');
  perform pg_temp.check('R102-M-03', v_res ->> 'ok' = 'true',
    'ETH max NULL, 126x -> ' || v_res::text);

  -- M-04: guard likuidasi 7c didahulukan: SL 2% (entry 59000,
  -- SL 57820), lev 60x -> 'leverage' (bukan 'maxleverage'),
  -- karena 60 >= 1/0,02 = 50 walau 60 < 125.
  v_res := pg_temp.post('d4500000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    59000, 57820, 61360, 100, 60, 'limit');
  perform pg_temp.check('R102-M-04', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'leverage',
    'BTC SL 2% 60x -> ' || v_res::text);

  -- M-05: update ke 126x -> 'maxleverage'; kembali ke 125x -> ok.
  select version into v_ver from public.signals where id = v_id;
  v_res := pg_temp.upd('d4500000-0000-0000-0000-000000000001', v_id, 'BTCUSDT', 'BUY',
    59000, 58823, 59590, 100, 126, 'limit', v_ver);
  perform pg_temp.check('R102-M-05a', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'maxleverage',
    'update BTC 126x -> ' || v_res::text);
  select version into v_ver from public.signals where id = v_id;
  v_res := pg_temp.upd('d4500000-0000-0000-0000-000000000001', v_id, 'BTCUSDT', 'BUY',
    59000, 58823, 59590, 100, 125, 'limit', v_ver);
  perform pg_temp.check('R102-M-05b', v_res ->> 'ok' = 'true',
    'update BTC 125x -> ' || v_res::text);

  -- M-06: update ETH max NULL ke 126x -> ok (fail-open).
  select id, version into v_id, v_ver from public.signals
  where trader_id = 'd4500000-0000-0000-0000-000000000001' and pair = 'ETHUSDT'
  order by created_at desc limit 1;
  v_res := pg_temp.upd('d4500000-0000-0000-0000-000000000001', v_id, 'ETHUSDT', 'BUY',
    1630, 1625.11, 1646.30, 20, 126, 'limit', v_ver);
  perform pg_temp.check('R102-M-06', v_res ->> 'ok' = 'true',
    'update ETH max NULL 126x -> ' || v_res::text);
exception when others then
  perform pg_temp.check('R102-M-EX', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- R - regresi rantai guard (7c2 tidak merusak cek lama).
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  -- R-01: risiko > 1% tetap 'risk' (notional 10000, SL 2% -> $200).
  v_res := pg_temp.post('d4500000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    59000, 57820, 61360, 10000, 10, 'limit');
  perform pg_temp.check('R102-R-01', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'risk', 'risiko $200 -> ' || v_res::text);

  -- R-02: RR < 1 tetap 'rr' (TP 59100: jarak 100 vs SL 295).
  v_res := pg_temp.post('d4500000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    59000, 58705, 59100, 100, 10, 'limit');
  perform pg_temp.check('R102-R-02', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'rr', 'RR 0,34 -> ' || v_res::text);

  -- R-03: notional di bawah minimum tetap 'minnotional' (BTC min 50).
  v_res := pg_temp.post('d4500000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    59000, 58705, 59590, 10, 10, 'limit');
  perform pg_temp.check('R102-R-03', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'minnotional', 'notional 10 -> ' || v_res::text);
exception when others then
  perform pg_temp.check('R102-R-EX', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- CLEANUP: hapus fixture R102 (urutan R99: notifikasi -> sinyal ->
-- salinan; koneksi Binance tidak punya FK ke sinyal).
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'd4500000-0000-0000-0000-000000000001',
    'd4500000-0000-0000-0000-000000000002',
    'd4500000-0000-0000-0000-000000000003',
    'd4500000-0000-0000-0000-000000000004',
    'd4500000-0000-0000-0000-000000000005'
  ];
begin
  perform pg_temp.clear_user();
  reset role;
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
  perform pg_temp.check('CLEANUP', true, 'fixture R102 dihapus');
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

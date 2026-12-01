-- ============================================================================
-- OLE Signals - tests/46_r102fix_tests.sql
-- Tes verifikasi Ronde 102-fix (guard likuidasi + maintenance margin
-- m = 0,004) di Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- memanggil RPC create_signal / update_signal. Pola mengikuti
-- tests/45 (tabel temp test_results, satu tes gagal TIDAK menghentikan
-- tes lain). Jalankan ulang file ini untuk rerun - SETUP menghapus
-- sisa run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis + sql/43 + sql/44 + sql/45 +
-- sql/46 sudah diterapkan (urutan scratch: bootstrap auth, 01, 02,
-- 09, 12, 13, 14, 15, 16, 17, 21, 22, 03, 18, 23, 25, 26, 28, 30,
-- 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46).
--
-- TIDAK perlu stub Vault (tes ini tidak memanggil RPC Vault).
--
-- Harga mark (binance_prices): BTCUSDT 59300 (semua trader uji L1,
-- ref $10.000, risiko maks $100/trade). Semua kasus BUY, notional
-- 100, entryType 'stop' (entry 90000 > mark 59300), RR tepat 1,0.
--
-- Yang diuji (R102-fix):
--   G-01..G-03: SL 2% (entry 90000, SL 88200, TP 91800) - 41x
--      ALLOW, 42x 'leverage', 45x 'leverage'.
--   G-04..G-05: SL 0,5% (entry 90000, SL 89550, TP 90450) - 111x
--      ALLOW, 112x 'leverage'.
--   G-06: SL 50% (entry 90000, SL 45000, TP 135000) - 1x ALLOW,
--      2x 'leverage'.
--   G-07: guard didahulukan atas maxleverage - SL 2% + 45x dengan
--      max pair 40 -> 'leverage' (bukan 'maxleverage').
--   G-08: maxleverage tetap jalan - SL 0,5% + 110x dengan max pair
--      100 -> 'maxleverage' (guard mengizinkan: 110 < 111,11).
--   G-09: update cermin - 41x -> 42x 'leverage' -> kembali 41x ok.
--   R-01..R-02: regresi rantai guard - risk > 1% tetap 'risk',
--      RR < 1 tetap 'rr'.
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
-- SETUP: 3 user uji (A/B/E trader L1). Harga mark BTC disegel segar.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'd4600000-0000-0000-0000-000000000001', -- A
    'd4600000-0000-0000-0000-000000000002', -- B
    'd4600000-0000-0000-0000-000000000003', -- C
    'd4600000-0000-0000-0000-000000000005'  -- E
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
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r102f-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r102f_' || substr(v_id::text, 33, 4), 'R102-fix ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values
    ('d4600000-0000-0000-0000-000000000001', 'r102f_0001', 'R102-fix 0001', null, false),
    ('d4600000-0000-0000-0000-000000000002', 'r102f_0002', 'R102-fix 0002', null, false),
    ('d4600000-0000-0000-0000-000000000003', 'r102f_0003', 'R102-fix 0003', null, false),
    ('d4600000-0000-0000-0000-000000000005', 'r102f_0005', 'R102-fix 0005', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values
    ('d4600000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('d4600000-0000-0000-0000-000000000002', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('d4600000-0000-0000-0000-000000000003', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('d4600000-0000-0000-0000-000000000005', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
  on conflict (trader_id) do update set level = excluded.level, balance_usd = excluded.balance_usd,
    level_ref_balance = excluded.level_ref_balance, r_since_level = excluded.r_since_level,
    trades_since_level = excluded.trades_since_level, peak_balance_usd = excluded.peak_balance_usd,
    max_drawdown_usd = excluded.max_drawdown_usd, max_drawdown_pct = excluded.max_drawdown_pct;

  insert into public.binance_prices (pair, mark_price, last_price, fetched_at)
  values
    ('BTCUSDT', 59300, 59300, now()),
    ('ETHUSDT', 1641, 1641, now())
  on conflict (pair) do update set mark_price = excluded.mark_price, last_price = excluded.last_price, fetched_at = excluded.fetched_at;

  -- Registry untuk G: BTC max 125, sisanya NULL.
  update public.crypto_pairs set max_leverage = 125 where symbol = 'BTCUSDT';
  update public.crypto_pairs set max_leverage = null where symbol <> 'BTCUSDT';

  perform pg_temp.check('SETUP', true, '4 user (A/B/C/E L1) + 2 harga mark segar + BTC max 125');
exception when others then
  perform pg_temp.check('SETUP', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- G - batas guard baru lev < 1 / (slFrac + 0,004).
-- Angka: BTC mark 59300. SL 2%: entry 90000, SL 88200, TP 91800
-- (RR 1,0, risiko $2,00). SL 0,5%: entry 90000, SL 89550,
-- TP 90450 (RR 1,0, risiko $0,50). SL 50%: entry 90000,
-- SL 45000, TP 135000 (RR 1,0, risiko $50,00). Semua 'stop'
-- (entry > mark), jarak entry-mark ~18825 poin >= 20.
-- Kasus disebar ke user A/B/C supaya tidak kena 'pairlimit'
-- (maks 2 sinyal terbuka per pair per trader).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_id uuid;
  v_ver integer;
begin
  -- G-01: SL 2% + 41x -> ALLOW (41 < 1/0,024 = 41,67).
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    90000, 88200, 91800, 100, 41, 'stop');
  perform pg_temp.check('R102F-G-01', v_res ->> 'ok' = 'true',
    'BTC SL 2% 41x -> ' || v_res::text);
  v_id := (v_res -> 'signal' ->> 'id')::uuid;

  -- G-02: SL 2% + 42x -> 'leverage' (42 >= 41,67).
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    90000, 88200, 91800, 100, 42, 'stop');
  perform pg_temp.check('R102F-G-02', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'leverage',
    'BTC SL 2% 42x -> ' || v_res::text);

  -- G-03: SL 2% + 45x -> 'leverage' (dulu ALLOW di guard lama 50x).
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    90000, 88200, 91800, 100, 45, 'stop');
  perform pg_temp.check('R102F-G-03', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'leverage',
    'BTC SL 2% 45x -> ' || v_res::text);

  -- G-04: SL 0,5% + 111x -> ALLOW (111 < 1/0,009 = 111,11).
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY',
    90000, 89550, 90450, 100, 111, 'stop');
  perform pg_temp.check('R102F-G-04', v_res ->> 'ok' = 'true',
    'BTC SL 0,5% 111x -> ' || v_res::text);

  -- G-05: SL 0,5% + 112x -> 'leverage' (112 >= 111,11).
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY',
    90000, 89550, 90450, 100, 112, 'stop');
  perform pg_temp.check('R102F-G-05', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'leverage',
    'BTC SL 0,5% 112x -> ' || v_res::text);

  -- G-06: SL 50% + 1x -> ALLOW, 2x -> 'leverage' (1 < 1/0,504 = 1,98).
  -- User C: A punya 1 BTC terbuka (G-01) dan B 1 (G-04); G-06a membuat
  -- sinyal ke-2, sehingga G-06b untuk A/B kena 'pairlimit' duluan
  -- (cek 4 sebelum guard 7c) - bukan 'leverage'.
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000003', 'BTCUSDT', 'BUY',
    90000, 45000, 135000, 100, 1, 'stop');
  perform pg_temp.check('R102F-G-06a', v_res ->> 'ok' = 'true',
    'BTC SL 50% 1x -> ' || v_res::text);
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000003', 'BTCUSDT', 'BUY',
    90000, 45000, 135000, 100, 2, 'stop');
  perform pg_temp.check('R102F-G-06b', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'leverage',
    'BTC SL 50% 2x -> ' || v_res::text);

  -- G-07: guard didahulukan atas maxleverage - SL 2% + 45x dengan
  -- max pair 40 -> 'leverage' (keduanya kena: 45 > 41,67 dan 45 > 40).
  update public.crypto_pairs set max_leverage = 40 where symbol = 'BTCUSDT';
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    90000, 88200, 91800, 100, 45, 'stop');
  perform pg_temp.check('R102F-G-07', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'leverage',
    'BTC SL 2% 45x max 40 -> ' || v_res::text);
  update public.crypto_pairs set max_leverage = 125 where symbol = 'BTCUSDT';

  -- G-08: maxleverage tetap jalan - SL 0,5% + 110x dengan max pair
  -- 100 -> 'maxleverage' (guard mengizinkan: 110 < 111,11).
  update public.crypto_pairs set max_leverage = 100 where symbol = 'BTCUSDT';
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    90000, 89550, 90450, 100, 110, 'stop');
  perform pg_temp.check('R102F-G-08', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'maxleverage',
    'BTC SL 0,5% 110x max 100 -> ' || v_res::text);
  update public.crypto_pairs set max_leverage = 125 where symbol = 'BTCUSDT';

  -- G-09: update cermin - sinyal G-01 (41x) ke 42x -> 'leverage';
  -- kembali ke 41x -> ok.
  select version into v_ver from public.signals where id = v_id;
  v_res := pg_temp.upd('d4600000-0000-0000-0000-000000000001', v_id, 'BTCUSDT', 'BUY',
    90000, 88200, 91800, 100, 42, 'stop', v_ver);
  perform pg_temp.check('R102F-G-09a', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'leverage',
    'update BTC 42x -> ' || v_res::text);
  select version into v_ver from public.signals where id = v_id;
  v_res := pg_temp.upd('d4600000-0000-0000-0000-000000000001', v_id, 'BTCUSDT', 'BUY',
    90000, 88200, 91800, 100, 41, 'stop', v_ver);
  perform pg_temp.check('R102F-G-09b', v_res ->> 'ok' = 'true',
    'update BTC 41x -> ' || v_res::text);
exception when others then
  perform pg_temp.check('R102F-G-EX', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- R - regresi rantai guard (guard baru tidak merusak cek lama).
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  -- R-01: risiko > 1% tetap 'risk' (notional 10000, SL 2% -> $200).
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    59000, 57820, 61360, 10000, 10, 'limit');
  perform pg_temp.check('R102F-R-01', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'risk', 'risiko $200 -> ' || v_res::text);

  -- R-02: RR < 1 tetap 'rr' (TP 59100: jarak 100 vs SL 295).
  v_res := pg_temp.post('d4600000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY',
    59000, 58705, 59100, 100, 10, 'limit');
  perform pg_temp.check('R102F-R-02', v_res ->> 'ok' = 'false'
    and v_res ->> 'code' = 'rr', 'RR 0,34 -> ' || v_res::text);
exception when others then
  perform pg_temp.check('R102F-R-EX', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- CLEANUP: hapus fixture R102-fix (urutan R99: notifikasi -> sinyal ->
-- salinan; koneksi Binance tidak punya FK ke sinyal).
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'd4600000-0000-0000-0000-000000000001',
    'd4600000-0000-0000-0000-000000000002',
    'd4600000-0000-0000-0000-000000000003',
    'd4600000-0000-0000-0000-000000000005'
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
  perform pg_temp.check('CLEANUP', true, 'fixture R102-fix dihapus');
exception when others then
  perform pg_temp.check('CLEANUP', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- OLE Signals - tests/50_r103a_tests.sql
-- Tes verifikasi Ronde 103a (dialog Salin + saldo acuan follower Q8/Q9/
-- Q10/Q11) di Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- memanggil RPC copy_signal. Pola mengikuti tests/43 (tabel temp
-- test_results, satu tes gagal TIDAK menghentikan tes lain). Jalankan ulang
-- file ini untuk rerun - SETUP menghapus sisa run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis 00..49 sudah diterapkan (urutan
-- scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17, 21, 22,
-- 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
-- 42, 43, 44, 45, 46, 47, 48, 49), lalu sql/50 untuk fase PERBAIKAN.
--
-- CARA PAKAI (dua fase, lihat harness r103a-verify.mjs):
--   Fase REPRODUKSI: jalankan file ini SETELAH rantai 00..49 (definisi
--     yang berlaku = copy_signal sql/43, 2 parameter). Harapkan FAIL:
--     copy_signal 4 parameter belum ada (42883) + kolom baru belum ada.
--   Fase PERBAIKAN: terapkan sql/50, jalankan ulang file ini.
--     Harapkan SEMUA PASS (0 FAIL).
--
-- Harga mark (binance_prices): BTCUSDT 59300, ETHUSDT 1641, XAUUSDT 3640,
-- SOLUSDT 150, BNBUSDT 600, XRPUSDT 0.5 (semua trader uji L1 kecuali D,
-- ref $10.000; D L5 ref $12.155,06, harga 15.625; F trader L1 baru
-- untuk sinyal yang tidak boleh terkunci).
-- Sinyal uji (semua BUY, RR 2,0 kecuali sig_btc_d_maxlev RR 1,0; level
-- antar sinyal se-pair berbeda > 0,5% supaya bersih dari deteksi
-- duplikat Lapis B; jarak entry ke mark > 20 poin):
--   sig_btc_a      A BTC 60000/58800/62400 N5000 lev10
--   sig_btc_a2     A BTC 62000/60760/64480 N5000 lev10
--   sig_btc_b2     B BTC 64000/62720/66560 N5000 lev10
--   sig_btc_e_s    E BTC 50000/49000/52000 N100 lev10
--   sig_btc_d      D BTC 61000/59780/63440 N5000 lev10 (terkunci L5+)
--   sig_btc_b_ak   B BTC 59000/57820/61360 N1000 lev10 -> AKTIF
--   sig_btc_e_g    E BTC 68000/66640/70720 N1000 lev10 (guard)
--   sig_btc_d_mx   F BTC 60500/60318,5/60681,5 N1000 lev10 (maks lev)
--   sig_eth_d      A ETH 1641/1608,18/1706,64 N5000 lev10 (insert langsung,
--     entry = mark, tidak bisa diposting)
--   sig_eth_a      A ETH 1700/1666/1768 N100 lev10
--   sig_xau_a_dp   A XAU 3700/3626/3848 N500 lev10 -> duplicate_flagged
--   sig_xau_b      B XAU 3730/3655,4/3879,2 N500 lev10
--   sig_xau_a2     A XAU 3780/3704,4/3931,2 N500 lev20
--   sig_xau_e      E XAU 3850/3773/4004 N500 lev10
--   sig_xau_d      F XAU 3900/3822/4056 N500 lev10
--   sig_sol_b      B SOL 155/151,9/161,2 N100 lev10
--   sig_sol_e      E SOL 160/156,8/166,4 N100 lev10
--   sig_bnb_b      B BNB 620/607,6/644,8 N100 lev10
--   sig_xrp_b      B XRP 0,52/0,5096/0,5408 N100 lev10
--
-- Yang diuji (R103a):
--   H-01..H-04: skema (kolom baru + default 10000 + CHECK 100..1000000,
--     overload lama hilang, overload baru SECURITY DEFINER + grant,
--     ref_balance_usd nullable).
--   C-01: salin eksplisit (2500/10/5000) -> ok, notional efektif 2496,
--     ref 5000, profil ikut tersimpan 5000.
--   C-02: ref NULL -> pakai tersimpan (5000); ETH 25 -> efektif 24,62.
--   C-03a/b/c: risiko 1% pada EFEKTIF (5003 ALLOW 99,94; 5005 REJECT
--     100,10; risiko $1,00 = 0,01% ALLOW).
--   C-04a/b: saldo acuan 99 REJECT, 1000001 REJECT, 100 ALLOW, 1000000
--     ALLOW.
--   C-05a/b: min notional efektif (ETH 20 -> 18,70 REJECT, 25 -> 23,80
--     ALLOW; SOL 5 -> 4,65 REJECT, 10 -> 9,30 ALLOW).
--   C-06a/b/c: leverage 0/2,5 invalid, guard 42 REJECT 41 ALLOW,
--     maks lev 126 REJECT 125 ALLOW, leverage NULL = sumber (20).
--   C-07: idempoten (parameter baru tetap duplicate:true, nilai lama
--     tidak berubah).
--   C-08: sinyal duplicate_flagged -> duplicate.
--   C-09: sinyal AKTIF -> notpending.
--   C-10: sinyal terkunci L5+ -> locked.
--   C-11: salinan TIDAK membuat notifikasi baru (Q13).
--   C-12: baris salinan lama dengan ref_balance_usd NULL diizinkan.
--   C-13: snapshot ref (ubah profil sesudah salin, salinan tetap 5000).
--   C-14: regresi semua-null = perilaku lama (sumber + tersimpan).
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
-- SETUP: 6 user uji (A/B/E/F trader L1, C follower saja, D trader L5
-- berharga Rp250.000). Harga mark Binance disegel segar. Registry
-- di-upsert dengan step/min/maks yang dipakai tes.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'd9900000-0000-0000-0000-000000000001', -- A
    'd9900000-0000-0000-0000-000000000002', -- B
    'd9900000-0000-0000-0000-000000000003', -- C
    'd9900000-0000-0000-0000-000000000004', -- D (L5, harga 15.625)
    'd9900000-0000-0000-0000-000000000005', -- E
    'd9900000-0000-0000-0000-000000000006'  -- F
  ];
  v_id uuid;
  v_res jsonb;
  v_sig uuid;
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

  -- Progress: ref(L5) = 10000 x 1,05^4 = 12155.06; ref(L1) = 10000.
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
  insert into test_state values ('sig_btc_a', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 62000, 60760, 64480, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_a2', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_a2', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 64000, 62720, 66560, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_b2', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_b2', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000005', 'BTCUSDT', 'BUY', 50000, 49000, 52000, 100, 10, 'limit');
  perform pg_temp.check('SETUP-sig_btc_e_s', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_e_s', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000004', 'BTCUSDT', 'BUY', 61000, 59780, 63440, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_d', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_d', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 59000, 57820, 61360, 1000, 10, 'limit');
  perform pg_temp.check('SETUP-sig_btc_b_ak', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_b_ak', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  update public.signals set status = 'AKTIF' where id = (select nullif(v, '')::uuid from test_state where k = 'sig_btc_b_ak');
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000005', 'BTCUSDT', 'BUY', 68000, 66640, 70720, 1000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_e_g', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_e_g', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000006', 'BTCUSDT', 'BUY', 60500, 60318.5, 60681.5, 1000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc_d_mx', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_btc_d_mx', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1700, 1666, 1768, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig_eth_a', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_eth_a', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3700, 3626, 3848, 500, 10, 'stop');
  perform pg_temp.check('SETUP-sig_xau_a_dp', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_xau_a_dp', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  update public.signals set duplicate_flagged = true,
    duplicate_of = (select nullif(v, '')::uuid from test_state where k = 'sig_btc_a')
    where id = (select nullif(v, '')::uuid from test_state where k = 'sig_xau_a_dp');
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'XAUUSDT', 'BUY', 3730, 3655.4, 3879.2, 500, 10, 'stop');
  perform pg_temp.check('SETUP-sig_xau_b', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_xau_b', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3780, 3704.4, 3931.2, 500, 20, 'stop');
  perform pg_temp.check('SETUP-sig_xau_a2', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_xau_a2', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000005', 'XAUUSDT', 'BUY', 3850, 3773, 4004, 500, 10, 'stop');
  perform pg_temp.check('SETUP-sig_xau_e', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_xau_e', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000006', 'XAUUSDT', 'BUY', 3900, 3822, 4056, 500, 10, 'stop');
  perform pg_temp.check('SETUP-sig_xau_d', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_xau_d', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'SOLUSDT', 'BUY', 155, 151.9, 161.2, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig_sol_b', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_sol_b', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000005', 'SOLUSDT', 'BUY', 160, 156.8, 166.4, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig_sol_e', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_sol_e', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'BNBUSDT', 'BUY', 620, 607.6, 644.8, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig_bnb_b', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_bnb_b', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;
  v_res := pg_temp.post('d9900000-0000-0000-0000-000000000002', 'XRPUSDT', 'BUY', 0.52, 0.5096, 0.5408, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig_xrp_b', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig_xrp_b', coalesce(v_res->'signal'->>'id', '')) on conflict (k) do update set v = excluded.v;

  -- Sinyal ETH entry = mark (1641): tidak bisa diposting (jarak 0 poin),
  -- jadi insert langsung. lot_size NULL (crypto, sql/43).
  insert into public.signals (trader_id, pair, direction, entry, stop_loss, take_profit,
    lot_size, status, entry_type, notional_usdt, leverage, margin_usd)
  values ('d9900000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1641, 1608.18, 1706.64,
    null, 'PENDING', 'limit', 5000, 10, 500)
  returning id into v_sig;
  insert into test_state values ('sig_eth_d', v_sig::text) on conflict (k) do update set v = excluded.v;

  perform pg_temp.check('SETUP', true, '6 user + 19 sinyal uji + mark + registry');
exception when others then
  perform pg_temp.check('SETUP', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- H - skema + grant.
-- ============================================================================
do $$
declare
  v_n int;
  v_def text;
  v_b boolean;
begin
  select count(*) into v_n from information_schema.columns
    where table_schema = 'public'
      and ((table_name = 'profiles' and column_name = 'follower_ref_balance_usd')
        or (table_name = 'copies' and column_name = 'ref_balance_usd'));
  perform pg_temp.check('R103a-H-01a', v_n = 2,
    format('kolom baru=%s (harap 2)', v_n));
  select column_default into v_def from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles'
      and column_name = 'follower_ref_balance_usd';
  perform pg_temp.check('R103a-H-01b', v_def is not null and v_def like '%10000%',
    format('default=%s (harap 10000)', v_def));

  -- H-02: CHECK 100..1000000 ditegakkan database (pakai user B supaya
  -- alur ref user C tidak terganggu).
  begin
    update public.profiles set follower_ref_balance_usd = 99
      where id = 'd9900000-0000-0000-0000-000000000002';
    perform pg_temp.check('R103a-H-02a', false, 'update 99 lolos (harap ditolak)');
  exception when check_violation then
    perform pg_temp.check('R103a-H-02a', true, 'update 99 ditolak 23514');
  end;
  begin
    update public.profiles set follower_ref_balance_usd = 1000001
      where id = 'd9900000-0000-0000-0000-000000000002';
    perform pg_temp.check('R103a-H-02b', false, 'update 1000001 lolos (harap ditolak)');
  exception when check_violation then
    perform pg_temp.check('R103a-H-02b', true, 'update 1000001 ditolak 23514');
  end;

  -- H-03: overload lama hilang, overload baru SECURITY DEFINER + grant.
  perform pg_temp.check('R103a-H-03a',
    to_regprocedure('public.copy_signal(uuid, numeric)') is null,
    'overload lama (uuid, numeric) masih ada');
  perform pg_temp.check('R103a-H-03b',
    to_regprocedure('public.copy_signal(uuid, numeric, numeric, numeric)') is not null,
    'overload baru (uuid, numeric, numeric, numeric) tidak ada');
  select prosecdef into v_b from pg_proc
    where oid = 'public.copy_signal(uuid, numeric, numeric, numeric)'::regprocedure;
  perform pg_temp.check('R103a-H-03c', coalesce(v_b, false),
    'copy_signal baru bukan SECURITY DEFINER');
  perform pg_temp.check('R103a-H-03d',
    has_function_privilege('authenticated', 'public.copy_signal(uuid, numeric, numeric, numeric)', 'execute')
    and not has_function_privilege('anon', 'public.copy_signal(uuid, numeric, numeric, numeric)', 'execute'),
    'grant execute: authenticated harus bisa, anon tidak');

  -- H-04: ref_balance_usd nullable (salinan lama tetap NULL).
  select count(*) into v_n from information_schema.columns
    where table_schema = 'public' and table_name = 'copies'
      and column_name = 'ref_balance_usd' and is_nullable = 'YES';
  perform pg_temp.check('R103a-H-04', v_n = 1,
    format('ref_balance_usd nullable=%s (harap 1)', v_n));
exception when others then
  perform pg_temp.check('R103a-H', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-01: salin eksplisit (2500/10/5000) -> ok, efektif 2496, ref 5000,
-- profil ikut tersimpan 5000.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_ref numeric;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_a')::uuid, 2500, 10, 5000);
  select follower_ref_balance_usd into v_ref from public.profiles
    where id = 'd9900000-0000-0000-0000-000000000003';
  perform pg_temp.check('R103a-C-01', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 2496
    and (v_res->'copy'->>'leverage')::numeric = 10
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 5000
    and (v_res->>'effective_notional_usd')::numeric = 2496
    and v_ref = 5000,
    format('res=%s profil_ref=%s (harap ok, N2496, lev 10, ref 5000, profil 5000)', v_res, v_ref));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-01', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-02: ref NULL -> pakai tersimpan (5000); ETH 25 -> efektif 24,62.
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_eth_d')::uuid, 25, 10, null);
  perform pg_temp.check('R103a-C-02', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 24.62
    and (v_res->'copy'->>'leverage')::numeric = 10
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 5000,
    format('res=%s (harap ok, N24.62, lev 10, ref 5000)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-02', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-03a: risiko 1% pada EFEKTIF - 5003 ALLOW (efektif 4997,20,
-- risiko 99,94 dari batas 100).
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_a2')::uuid, 5003, 10, 10000);
  perform pg_temp.check('R103a-C-03a', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 4997.20
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 10000,
    format('res=%s (harap ok, N4997.20, ref 10000)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-03a', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-03b: risiko 1% pada EFEKTIF - 5005 REJECT (efektif 5004,80,
-- risiko 100,10 dari batas 100). Tidak ada baris baru.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_b2')::uuid, 5005, 10, 10000);
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_btc_b2')::uuid;
  perform pg_temp.check('R103a-C-03b', (v_res->>'ok') = 'false' and (v_res->>'code') = 'risk' and v_n = 0,
    format('res=%s rows=%s (harap risk, 0 baris)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-03b', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-03c: risiko $1,00 dari saldo acuan $10.000 = 0,01% -> ALLOW.
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_e_s')::uuid, 50, 10, 10000);
  perform pg_temp.check('R103a-C-03c', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 50
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 10000,
    format('res=%s (harap ok, N50, ref 10000)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-03c', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-04a: saldo acuan 99 REJECT, 1000001 REJECT, lalu 100 ALLOW
-- (XAU B 3730; 50 USDT -> efektif 48,49, risiko 0,97 dari batas 1).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
  v_ref numeric;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xau_b')::uuid, 500, 10, 99);
  perform pg_temp.check('R103a-C-04a1', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('ref 99 res=%s (harap invalid)', v_res));
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xau_b')::uuid, 500, 10, 1000001);
  perform pg_temp.check('R103a-C-04a2', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('ref 1000001 res=%s (harap invalid)', v_res));
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_xau_b')::uuid;
  perform pg_temp.check('R103a-C-04a3', v_n = 0,
    format('rows=%s setelah 2 tolak (harap 0)', v_n));
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xau_b')::uuid, 50, 10, 100);
  select follower_ref_balance_usd into v_ref from public.profiles
    where id = 'd9900000-0000-0000-0000-000000000003';
  perform pg_temp.check('R103a-C-04a4', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 48.49
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 100
    and v_ref = 100,
    format('ref 100 res=%s profil=%s (harap ok, N48.49, ref 100, profil 100)', v_res, v_ref));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-04a', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-04b: saldo acuan 1000000 ALLOW (XAU E 3850; 500 USDT -> 496,65).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_ref numeric;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xau_e')::uuid, 500, 10, 1000000);
  select follower_ref_balance_usd into v_ref from public.profiles
    where id = 'd9900000-0000-0000-0000-000000000003';
  perform pg_temp.check('R103a-C-04b', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 496.65
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 1000000
    and v_ref = 1000000,
    format('res=%s profil=%s (harap ok, N496.65, ref 1000000, profil 1000000)', v_res, v_ref));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-04b', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-05a: min notional efektif ETH (1700): 20 -> 18,70 REJECT, lalu
-- 25 -> 23,80 ALLOW.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_eth_a')::uuid, 20, 10, 10000);
  perform pg_temp.check('R103a-C-05a1', (v_res->>'ok') = 'false' and (v_res->>'code') = 'minnotional',
    format('ETH 20 res=%s (harap minnotional)', v_res));
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_eth_a')::uuid;
  perform pg_temp.check('R103a-C-05a2', v_n = 0,
    format('rows=%s (harap 0)', v_n));
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_eth_a')::uuid, 25, 10, 10000);
  perform pg_temp.check('R103a-C-05a3', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 23.80,
    format('ETH 25 res=%s (harap ok, N23.80)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-05a', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-05b: min notional efektif SOL (155): 5 -> 4,65 REJECT, lalu
-- 10 -> 9,30 ALLOW.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_sol_b')::uuid, 5, 10, 10000);
  perform pg_temp.check('R103a-C-05b1', (v_res->>'ok') = 'false' and (v_res->>'code') = 'minnotional',
    format('SOL 5 res=%s (harap minnotional)', v_res));
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_sol_b')::uuid;
  perform pg_temp.check('R103a-C-05b2', v_n = 0,
    format('rows=%s (harap 0)', v_n));
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_sol_b')::uuid, 10, 10, 10000);
  perform pg_temp.check('R103a-C-05b3', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 9.30,
    format('SOL 10 res=%s (harap ok, N9.30)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-05b', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-06a: leverage - 0 invalid, 2,5 invalid, 42 guard REJECT, 41 ALLOW
-- (BTC E 68000, SL 2%: ambang guard 41,67).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_e_g')::uuid, 1000, 0, 10000);
  perform pg_temp.check('R103a-C-06a1', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('lev 0 res=%s (harap invalid)', v_res));
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_e_g')::uuid, 1000, 2.5, 10000);
  perform pg_temp.check('R103a-C-06a2', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('lev 2.5 res=%s (harap invalid)', v_res));
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_e_g')::uuid, 1000, 42, 10000);
  perform pg_temp.check('R103a-C-06a3', (v_res->>'ok') = 'false' and (v_res->>'code') = 'leverage',
    format('lev 42 res=%s (harap leverage)', v_res));
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_btc_e_g')::uuid;
  perform pg_temp.check('R103a-C-06a4', v_n = 0,
    format('rows=%s setelah 3 tolak (harap 0)', v_n));
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_e_g')::uuid, 1000, 41, 10000);
  perform pg_temp.check('R103a-C-06a5', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 999.60
    and (v_res->'copy'->>'leverage')::numeric = 41,
    format('lev 41 res=%s (harap ok, N999.60, lev 41)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-06a', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-06b: maks leverage - 126 REJECT (maxleverage), 125 ALLOW
-- (BTC F 60500, SL 0,3%: ambang guard 142,86, jadi guard tidak menutupi
-- cek maks).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_d_mx')::uuid, 1000, 126, 10000);
  perform pg_temp.check('R103a-C-06b1', (v_res->>'ok') = 'false' and (v_res->>'code') = 'maxleverage',
    format('lev 126 res=%s (harap maxleverage)', v_res));
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_btc_d_mx')::uuid;
  perform pg_temp.check('R103a-C-06b2', v_n = 0,
    format('rows=%s (harap 0)', v_n));
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_d_mx')::uuid, 1000, 125, 10000);
  perform pg_temp.check('R103a-C-06b3', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 998.25
    and (v_res->'copy'->>'leverage')::numeric = 125,
    format('lev 125 res=%s (harap ok, N998.25, lev 125)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-06b', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-06c: leverage NULL = leverage sumber (20) (XAU A 3780).
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xau_a2')::uuid, 500, null, 10000);
  perform pg_temp.check('R103a-C-06c', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 498.96
    and (v_res->'copy'->>'leverage')::numeric = 20,
    format('res=%s (harap ok, N498.96, lev 20)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-06c', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-07: idempoten - salin ulang sig_btc_a dengan parameter berbeda tetap
-- duplicate:true, 1 baris, nilai lama (2496/10/5000) tidak berubah.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
  v_row public.copies%rowtype;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_a')::uuid, 9999, 50, 5000);
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_btc_a')::uuid;
  select * into v_row from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_btc_a')::uuid;
  perform pg_temp.check('R103a-C-07', (v_res->>'ok') = 'true' and (v_res->>'duplicate') = 'true'
    and v_n = 1 and v_row.notional_usdt = 2496 and v_row.leverage = 10
    and v_row.ref_balance_usd = 5000,
    format('res=%s rows=%s N=%s lev=%s ref=%s (harap duplicate, 1 baris, 2496/10/5000)',
      v_res, v_n, v_row.notional_usdt, v_row.leverage, v_row.ref_balance_usd));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-07', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-08: sinyal duplicate_flagged -> duplicate, tidak ada baris.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xau_a_dp')::uuid, 500, 10, 10000);
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_xau_a_dp')::uuid;
  perform pg_temp.check('R103a-C-08', (v_res->>'ok') = 'false' and (v_res->>'code') = 'duplicate' and v_n = 0,
    format('res=%s rows=%s (harap duplicate, 0 baris)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-08', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-09: sinyal AKTIF -> notpending, tidak ada baris.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_b_ak')::uuid, 1000, 10, 10000);
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_btc_b_ak')::uuid;
  perform pg_temp.check('R103a-C-09', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notpending' and v_n = 0,
    format('res=%s rows=%s (harap notpending, 0 baris)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-09', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-10: sinyal terkunci L5+ (D, harga 15.625) -> locked, tidak ada baris.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_btc_d')::uuid, 5000, 10, 10000);
  select count(*) into v_n from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_btc_d')::uuid;
  perform pg_temp.check('R103a-C-10', (v_res->>'ok') = 'false' and (v_res->>'code') = 'locked' and v_n = 0,
    format('res=%s rows=%s (harap locked, 0 baris)', v_res, v_n));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-10', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-11: salinan TIDAK membuat notifikasi baru (Q13). C tidak mengikuti
-- siapa pun, jadi jumlah notifikasi C sebelum dan sesudah salin sama (0).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_before int;
  v_after int;
begin
  select count(*) into v_before from public.notifications
    where user_id = 'd9900000-0000-0000-0000-000000000003';
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_bnb_b')::uuid, 100, 10, 10000);
  select count(*) into v_after from public.notifications
    where user_id = 'd9900000-0000-0000-0000-000000000003';
  perform pg_temp.check('R103a-C-11', (v_res->>'ok') = 'true' and v_before = v_after,
    format('res ok=%s notif sebelum=%s sesudah=%s (harap sama)', v_res->>'ok', v_before, v_after));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-11', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-12: baris salinan lama dengan ref_balance_usd NULL diizinkan (insert
-- langsung, cermin baris sebelum R103a).
-- ============================================================================
do $$
declare
  v_ref numeric;
begin
  insert into public.copies (follower_id, signal_id, notional_usdt, leverage, ref_balance_usd)
  values ('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_sol_e')::uuid, 9.30, 10, null);
  select ref_balance_usd into v_ref from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_sol_e')::uuid;
  perform pg_temp.check('R103a-C-12', v_ref is null,
    format('ref=%s (harap NULL)', v_ref));
exception when others then
  perform pg_temp.check('R103a-C-12', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-13: snapshot ref - salin dengan ref 5000, lalu ubah profil ke 7000;
-- salinan tetap 5000.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_copy_ref numeric;
  v_prof_ref numeric;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xau_d')::uuid, 500, 10, 5000);
  perform pg_temp.check('R103a-C-13a', (v_res->>'ok') = 'true'
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 5000,
    format('res=%s (harap ok, ref 5000)', v_res));
  update public.profiles set follower_ref_balance_usd = 7000
    where id = 'd9900000-0000-0000-0000-000000000003';
  select ref_balance_usd into v_copy_ref from public.copies
    where follower_id = 'd9900000-0000-0000-0000-000000000003'
      and signal_id = (select v from test_state where k = 'sig_xau_d')::uuid;
  select follower_ref_balance_usd into v_prof_ref from public.profiles
    where id = 'd9900000-0000-0000-0000-000000000003';
  perform pg_temp.check('R103a-C-13b', v_copy_ref = 5000 and v_prof_ref = 7000,
    format('salinan=%s profil=%s (harap 5000 dan 7000)', v_copy_ref, v_prof_ref));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-13', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- C-14: regresi semua-null = perilaku lama (notional sumber efektif +
-- leverage sumber + ref tersimpan saat ini, 7000 dari C-13).
-- ============================================================================
do $$
declare
  v_res jsonb;
begin
  v_res := pg_temp.copy('d9900000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig_xrp_b')::uuid, null, null, null);
  perform pg_temp.check('R103a-C-14', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 100
    and (v_res->'copy'->>'leverage')::numeric = 10
    and (v_res->'copy'->>'ref_balance_usd')::numeric = 7000,
    format('res=%s (harap ok, N100, lev 10, ref 7000)', v_res));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103a-C-14', false, 'exception: ' || sqlerrm);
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

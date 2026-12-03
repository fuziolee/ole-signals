-- ============================================================================
-- OLE Signals - tests/54_r103b_fix5_tests.sql
-- Tes verifikasi Ronde 103b-fix5 (Q2-A lengkap: edit sinyal menandai
-- salinan terkirim jadi 'replacing'; tolak ubah pair/entry_type bila
-- ada salinan terkirim; update_copy langkah 16 menulis synced_at)
-- di Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- memanggil update_signal + update_copy. Pola mengikuti tests/52
-- (tabel temp test_results, satu tes gagal TIDAK menghentikan tes
-- lain). Jalankan ulang file ini untuk rerun - SETUP menghapus sisa
-- run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis 00..53 sudah diterapkan (urutan
-- scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17, 21, 22,
-- 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
-- 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53), lalu sql/54 untuk
-- fase PERBAIKAN.
--
-- CARA PAKAI (dua fase, lihat harness r103b-fix5-verify.mjs):
--   Fase REPRODUKSI: jalankan file ini SETELAH rantai 00..53 (definisi
--     yang berlaku = sql/52, tanpa sql/54). Harapkan FAIL pada kasus
--     penandaan (F5-01..F5-03, F5-08, F5-10, F5-12, F5-14): bukti tes
--     menangkap perilaku baru.
--   Fase PERBAIKAN: terapkan sql/54, jalankan ulang file ini.
--     Harapkan SEMUA PASS (0 FAIL).
--
-- Harga mark (binance_prices): BTCUSDT 59300, ETHUSDT 1641, XAUUSDT 3640,
-- XRPUSDT 0.5, SOLUSDT 150, DOGEUSDT 0.1234.
-- Semua trader uji L1 (ref level $10.000).
-- Sinyal uji (semua BUY stop; se-pair maks 1-2 sinyal terbuka supaya
-- lolos pairlimit server (maks 2 terbuka per pair per trader); entry
-- antar sinyal se-pair > 0,5% supaya bersih dari deteksi duplikat
-- Lapis B; jarak entry ke mark > 20 poin):
--   sig1  A BTC 60000/58800/62400 N5000 lev10 (PENDING) -> copy1 'sent'
--   sig2  A ETH 1700/1666/1768 N5000 lev10 (PENDING) -> copy2 'sent'
--   sig3  A XAU 3700/3626/3848 N5000 lev10 (PENDING) -> copy3 'sent'
--   sig4  A XRP 0.52/0.5096/0.5408 N100 lev10 (PENDING, tanpa salinan)
--   sig5  A SOL 155/151.9/161.2 N5000 lev10 (PENDING) -> copy5 'sent'
--   sig6  A XRP 0.55/0.539/0.572 N100 lev10 (PENDING, tanpa salinan)
-- Penyalin uji: C (follower saja), ref awal 10000.
--
-- Yang diuji (R103b-fix5):
--   F5-01: edit level sig1 -> copy1 'sent' jadi 'replacing' +
--     synced_at terisi + id order tetap; salinan sinyal lain tidak
--     tersentuh.
--   F5-02: edit level sig2 (copy2 'partial') -> 'replacing'.
--   F5-03: edit level sig2 (copy2 'filled') -> 'replacing'.
--   F5-04: edit level sig3 (copy3 'failed') -> tetap 'failed'.
--   F5-05: edit level sig3 (copy3 tanpa order id / status NULL) ->
--     tetap NULL.
--   F5-06: edit level sig3 (copy3 status 'revoked', order 'sent') ->
--     tetap 'revoked' + order_status tetap 'sent'.
--   F5-07: edit sig3 HANYA notional/leverage (level sama) -> copy3
--     (direset 'copied'/'sent') tetap 'sent'.
--   F5-08: ubah pair sig1 (copy1 'replacing') -> ditolak 'pairtype',
--     sinyal TIDAK berubah.
--   F5-09: ubah pair sig4 (tanpa salinan) -> diizinkan (ok).
--   F5-10: ubah entry_type sig1 (copy1 'replacing') -> ditolak
--     'pairtype', sinyal TIDAK berubah.
--   F5-11: ubah entry_type sig6 (tanpa salinan, entry disesuaikan
--     supaya valid sebagai Limit) -> diizinkan (ok).
--   F5-12: ubah direction sig5 (copy5 'sent', entry/SL/TP
--     disesuaikan supaya valid sebagai SELL Stop) -> diizinkan (ok)
--     + copy5 jadi 'replacing' + direction jadi 'SELL'.
--   F5-13: edit versi basi -> 'conflict', salinan tidak berubah.
--   F5-14: update_copy langkah 16 menulis synced_at saat menandai
--     'replacing' (synced_at lama 2026-01-01 -> baru).
--   F5-15: grant/revoke update_signal (10 argumen) + update_copy
--     (4 argumen) identik sql/52: authenticated EXECUTE, anon dan
--     service_role TIDAK (pelajaran sql/52: hitung argumen grant
--     terhadap CREATE).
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
  v_res := public.update_copy(p_copy, p_notional, p_lev, p_ref);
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

-- ---------------------------------------------------------------------------
-- SETUP: 3 user uji (A/B trader L1, C follower). Harga mark disegel
-- segar. Registry di-upsert.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'e1200000-0000-0000-0000-000000000001', -- A
    'e1200000-0000-0000-0000-000000000002', -- B
    'e1200000-0000-0000-0000-000000000003'  -- C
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
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r103bf5-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r103bf5_' || substr(v_id::text, 33, 4), 'R103b-fix5 ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values
    ('e1200000-0000-0000-0000-000000000001', 'r103bf5_0001', 'R103b-fix5 0001', null, false),
    ('e1200000-0000-0000-0000-000000000002', 'r103bf5_0002', 'R103b-fix5 0002', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values
    ('e1200000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0),
    ('e1200000-0000-0000-0000-000000000002', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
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

  v_res := pg_temp.post('e1200000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 60000, 58800, 62400, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig1', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig1', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1200000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1700, 1666, 1768, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig2', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig2', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1200000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3700, 3626, 3848, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig3', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig3', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1200000-0000-0000-0000-000000000001', 'XRPUSDT', 'BUY', 0.55, 0.539, 0.572, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig4', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig4', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1200000-0000-0000-0000-000000000001', 'SOLUSDT', 'BUY', 155, 151.9, 161.2, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig5', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig5', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.post('e1200000-0000-0000-0000-000000000001', 'XRPUSDT', 'BUY', 0.52, 0.5096, 0.5408, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig6', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  insert into test_state values ('sig6', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1200000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig1')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy1', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 4998, format('res=%s', v_res));
  insert into test_state values ('copy1', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1200000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig2')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy2', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 4999.70, format('res=%s', v_res));
  insert into test_state values ('copy2', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1200000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig3')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy3', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 4998.70, format('res=%s', v_res));
  insert into test_state values ('copy3', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;

  v_res := pg_temp.copy('e1200000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig5')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy5', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 4998.75, format('res=%s', v_res));
  insert into test_state values ('copy5', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
end $$;

-- ---------------------------------------------------------------------------
-- SETUP-ORDER: beri salinan kolom order (blok terpisah supaya gagalnya
-- tidak menyembunyikan cek SETUP di atas; kolom ada sejak sql/52, jadi
-- di kedua fase REPRO/FIX blok ini jalan).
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
  update public.copies set binance_order_id = '222221', binance_sl_order_id = '222222',
    binance_tp_order_id = '222223', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy2')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order2', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.copies set binance_order_id = '333331', binance_sl_order_id = '333332',
    binance_tp_order_id = '333333', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy3')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order3', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
  update public.copies set binance_order_id = '555551', binance_sl_order_id = '555552',
    binance_tp_order_id = '555553', order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy5')::uuid;
  get diagnostics v_n = row_count;
  perform pg_temp.check('SETUP-order5', v_n = 1, format('baris diubah=%s (harap 1)', v_n));
exception when others then
  perform pg_temp.check('SETUP-order1', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order2', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order3', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('SETUP-order5', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-01: edit level sig1 -> copy1 'sent' jadi 'replacing' + synced_at
-- terisi + id order tetap; salinan sinyal lain tidak tersentuh.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
  v_row2 public.copies%rowtype;
begin
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig1')::uuid,
    'BTCUSDT', 'BUY', 60100, 58898, 62504, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig1')::uuid));
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy1')::uuid;
  select * into v_row2 from public.copies where id = (select v from test_state where k = 'copy2')::uuid;
  perform pg_temp.check('R103bf5-F5-01', (v_res->>'ok') = 'true'
    and v_row.order_status = 'replacing' and v_row.synced_at is not null
    and v_row.binance_order_id = '111111' and v_row.binance_sl_order_id = '111112'
    and v_row.binance_tp_order_id = '111113' and v_row2.order_status = 'sent',
    format('res=%s copy1=%s/%s order=%s copy2=%s (harap ok, replacing, synced_at terisi, id tetap, copy2 tetap sent)', v_res, v_row.order_status, v_row.synced_at, v_row.binance_order_id, v_row2.order_status));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-01', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-02: edit level sig2 (copy2 'partial') -> 'replacing'.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  update public.copies set order_status = 'partial', binance_filled_qty = 0.0201
  where id = (select v from test_state where k = 'copy2')::uuid;
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig2')::uuid,
    'ETHUSDT', 'BUY', 1710, 1675.8, 1783.2, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig2')::uuid));
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy2')::uuid;
  perform pg_temp.check('R103bf5-F5-02', (v_res->>'ok') = 'true'
    and v_row.order_status = 'replacing' and v_row.synced_at is not null
    and v_row.binance_order_id = '222221',
    format('res=%s copy2=%s/%s (harap ok, replacing, synced_at terisi)', v_res, v_row.order_status, v_row.synced_at));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-02', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-03: edit level sig2 (copy2 'filled') -> 'replacing'.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  update public.copies set order_status = 'filled', binance_filled_qty = 0.0402
  where id = (select v from test_state where k = 'copy2')::uuid;
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig2')::uuid,
    'ETHUSDT', 'BUY', 1720, 1685.6, 1793.6, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig2')::uuid));
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy2')::uuid;
  perform pg_temp.check('R103bf5-F5-03', (v_res->>'ok') = 'true'
    and v_row.order_status = 'replacing' and v_row.synced_at is not null
    and v_row.binance_order_id = '222221',
    format('res=%s copy2=%s/%s (harap ok, replacing, synced_at terisi)', v_res, v_row.order_status, v_row.synced_at));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-03', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-04: edit level sig3 (copy3 'failed') -> tetap 'failed'.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
  v_synced timestamptz;
begin
  update public.copies set order_status = 'failed', order_error = 'risk',
    synced_at = '2026-01-01 00:00:00+00'
  where id = (select v from test_state where k = 'copy3')::uuid;
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig3')::uuid,
    'XAUUSDT', 'BUY', 3710, 3635.8, 3858.4, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig3')::uuid));
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy3')::uuid;
  perform pg_temp.check('R103bf5-F5-04', (v_res->>'ok') = 'true'
    and v_row.order_status = 'failed' and v_row.synced_at = '2026-01-01 00:00:00+00',
    format('res=%s copy3=%s/%s (harap ok, tetap failed, synced_at tidak berubah)', v_res, v_row.order_status, v_row.synced_at));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-04', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-05: edit level sig3 (copy3 tanpa order id / status NULL) ->
-- tetap NULL.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  update public.copies set binance_order_id = null, binance_sl_order_id = null,
    binance_tp_order_id = null, order_status = null, synced_at = null
  where id = (select v from test_state where k = 'copy3')::uuid;
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig3')::uuid,
    'XAUUSDT', 'BUY', 3720, 3645.6, 3868.8, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig3')::uuid));
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy3')::uuid;
  perform pg_temp.check('R103bf5-F5-05', (v_res->>'ok') = 'true'
    and v_row.order_status is null and v_row.binance_order_id is null
    and v_row.synced_at is null,
    format('res=%s copy3=%s/%s (harap ok, tetap null)', v_res, v_row.order_status, v_row.binance_order_id));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-05', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-06: edit level sig3 (copy3 status 'revoked', order 'sent') ->
-- tetap 'revoked' + order_status tetap 'sent'.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  update public.copies set status = 'revoked', binance_order_id = '333331',
    binance_sl_order_id = '333332', binance_tp_order_id = '333333',
    order_status = 'sent', synced_at = now()
  where id = (select v from test_state where k = 'copy3')::uuid;
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig3')::uuid,
    'XAUUSDT', 'BUY', 3730, 3655.4, 3879.2, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig3')::uuid));
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy3')::uuid;
  perform pg_temp.check('R103bf5-F5-06', (v_res->>'ok') = 'true'
    and v_row.status = 'revoked' and v_row.order_status = 'sent',
    format('res=%s copy3=%s/%s (harap ok, tetap revoked/sent)', v_res, v_row.status, v_row.order_status));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-06', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-07: edit sig3 HANYA notional/leverage (level sama) -> copy3
-- (direset 'copied'/'sent') tetap 'sent'.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
begin
  update public.copies set status = 'copied', order_status = 'sent'
  where id = (select v from test_state where k = 'copy3')::uuid;
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig3')::uuid,
    'XAUUSDT', 'BUY', 3730, 3655.4, 3879.2, 4000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig3')::uuid));
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy3')::uuid;
  perform pg_temp.check('R103bf5-F5-07', (v_res->>'ok') = 'true'
    and v_row.order_status = 'sent',
    format('res=%s copy3=%s (harap ok, tetap sent: edit notional saja tidak memicu replace)', v_res, v_row.order_status));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-07', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-08: ubah pair sig1 (copy1 'replacing') -> ditolak 'pairtype',
-- sinyal TIDAK berubah (pair/entry/version tetap).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_sig public.signals%rowtype;
  v_ver integer;
begin
  select version into v_ver from public.signals where id = (select v from test_state where k = 'sig1')::uuid;
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig1')::uuid,
    'ETHUSDT', 'BUY', 60100, 58898, 62504, 5000, 10, 'stop', v_ver);
  select * into v_sig from public.signals where id = (select v from test_state where k = 'sig1')::uuid;
  perform pg_temp.check('R103bf5-F5-08', (v_res->>'ok') = 'false' and (v_res->>'code') = 'pairtype'
    and v_sig.pair = 'BTCUSDT' and v_sig.entry = 60100 and v_sig.version = v_ver,
    format('res=%s sig pair=%s entry=%s ver=%s (harap pairtype, sinyal tidak berubah)', v_res, v_sig.pair, v_sig.entry, v_sig.version));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-08', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-09: ubah pair sig4 (tanpa salinan) -> diizinkan (ok).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_sig public.signals%rowtype;
begin
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig4')::uuid,
    'ETHUSDT', 'BUY', 66000, 64680, 68640, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig4')::uuid));
  select * into v_sig from public.signals where id = (select v from test_state where k = 'sig4')::uuid;
  perform pg_temp.check('R103bf5-F5-09', (v_res->>'ok') = 'true' and v_sig.pair = 'ETHUSDT',
    format('res=%s sig pair=%s (harap ok, pair jadi ETHUSDT)', v_res, v_sig.pair));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-09', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-10: ubah entry_type sig1 (copy1 'replacing') -> ditolak 'pairtype',
-- sinyal TIDAK berubah.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_sig public.signals%rowtype;
  v_ver integer;
begin
  select version into v_ver from public.signals where id = (select v from test_state where k = 'sig1')::uuid;
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig1')::uuid,
    'BTCUSDT', 'BUY', 60100, 58898, 62504, 5000, 10, 'limit', v_ver);
  select * into v_sig from public.signals where id = (select v from test_state where k = 'sig1')::uuid;
  perform pg_temp.check('R103bf5-F5-10', (v_res->>'ok') = 'false' and (v_res->>'code') = 'pairtype'
    and v_sig.entry_type = 'stop' and v_sig.version = v_ver,
    format('res=%s sig entry_type=%s ver=%s (harap pairtype, sinyal tidak berubah)', v_res, v_sig.entry_type, v_sig.version));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-10', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-11: ubah entry_type sig6 (tanpa salinan, entry disesuaikan supaya
-- valid sebagai Limit BUY: SL 0,4802 < entry 0,49 < TP 0,5096,
-- entry 0,49 < mark 0,5) -> diizinkan (ok).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_sig public.signals%rowtype;
begin
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig6')::uuid,
    'XRPUSDT', 'BUY', 0.49, 0.4802, 0.5096, 100, 10, 'limit',
    (select version from public.signals where id = (select v from test_state where k = 'sig6')::uuid));
  select * into v_sig from public.signals where id = (select v from test_state where k = 'sig6')::uuid;
  perform pg_temp.check('R103bf5-F5-11', (v_res->>'ok') = 'true' and v_sig.entry_type = 'limit'
    and v_sig.entry = 0.49,
    format('res=%s sig entry_type=%s entry=%s (harap ok, jadi limit/0,49)', v_res, v_sig.entry_type, v_sig.entry));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-11', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-12: ubah direction sig5 (copy5 'sent', entry/SL/TP disesuaikan
-- supaya valid sebagai SELL Stop SOL: entry 148 < mark 150, SL 150,96
-- di atas entry, TP 142,08 di bawah entry) -> diizinkan (ok) + copy5
-- jadi 'replacing' + direction jadi 'SELL'.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_sig public.signals%rowtype;
  v_row public.copies%rowtype;
begin
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig5')::uuid,
    'SOLUSDT', 'SELL', 148, 150.96, 142.08, 5000, 10, 'stop',
    (select version from public.signals where id = (select v from test_state where k = 'sig5')::uuid));
  select * into v_sig from public.signals where id = (select v from test_state where k = 'sig5')::uuid;
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy5')::uuid;
  perform pg_temp.check('R103bf5-F5-12', (v_res->>'ok') = 'true'
    and v_sig.direction = 'SELL' and v_sig.entry = 148
    and v_row.order_status = 'replacing' and v_row.synced_at is not null,
    format('res=%s sig dir=%s entry=%s copy5=%s (harap ok, SELL/148, copy5 replacing)', v_res, v_sig.direction, v_sig.entry, v_row.order_status));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-12', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-13: edit versi basi -> 'conflict', salinan tidak berubah.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
  v_ver integer;
begin
  update public.copies set order_status = 'sent'
  where id = (select v from test_state where k = 'copy5')::uuid;
  select version into v_ver from public.signals where id = (select v from test_state where k = 'sig5')::uuid;
  v_res := pg_temp.edit_signal('e1200000-0000-0000-0000-000000000001',
    (select v from test_state where k = 'sig5')::uuid,
    'SOLUSDT', 'SELL', 148, 150.96, 142.08, 5000, 10, 'stop', v_ver + 99);
  select * into v_row from public.copies where id = (select v from test_state where k = 'copy5')::uuid;
  perform pg_temp.check('R103bf5-F5-13', (v_res->>'ok') = 'false' and (v_res->>'code') = 'conflict'
    and v_row.order_status = 'sent',
    format('res=%s copy5=%s (harap conflict, copy5 tetap sent)', v_res, v_row.order_status));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('R103bf5-F5-13', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-14: update_copy langkah 16 menulis synced_at saat menandai
-- 'replacing' (synced_at lama 2026-01-01 -> baru). Salinan baru
-- copy6 atas sig4 (kini ETHUSDT, entry 66000).
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_row public.copies%rowtype;
  v_copy uuid;
begin
  v_res := pg_temp.copy('e1200000-0000-0000-0000-000000000003',
    (select v from test_state where k = 'sig4')::uuid, 5000, 10, 10000);
  perform pg_temp.check('SETUP-copy6', (v_res->>'ok') = 'true' and (v_res->'copy'->>'notional_usdt')::numeric = 4950, format('res=%s (harap ok, eff 4950)', v_res));
  v_copy := (v_res->'copy'->>'id')::uuid;
  insert into test_state values ('copy6', v_copy::text) on conflict (k) do update set v = excluded.v;
  update public.copies set binance_order_id = '666661', binance_sl_order_id = '666662',
    binance_tp_order_id = '666663', order_status = 'sent',
    synced_at = '2026-01-01 00:00:00+00'
  where id = v_copy;
  v_res := pg_temp.edit('e1200000-0000-0000-0000-000000000003', v_copy, 2500, 10, 5000);
  select * into v_row from public.copies where id = v_copy;
  perform pg_temp.check('R103bf5-F5-14', (v_res->>'ok') = 'true'
    and (v_res->>'replace_required') = 'true'
    and v_row.order_status = 'replacing' and v_row.synced_at > '2026-01-01 00:00:00+00',
    format('res=%s copy6=%s/%s (harap ok, replace_required, replacing, synced_at baru)', v_res, v_row.order_status, v_row.synced_at));
exception when others then
  perform pg_temp.clear_user();
  perform pg_temp.check('SETUP-copy6', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103bf5-F5-14', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- F5-15: grant/revoke update_signal (10 argumen) + update_copy
-- (4 argumen) identik sql/52: authenticated EXECUTE, anon dan
-- service_role TIDAK (pelajaran sql/52: hitung argumen grant
-- terhadap CREATE).
-- ============================================================================
do $$
declare
  v_n_sig integer;
  v_n_copy integer;
  v_sig_auth boolean;
  v_sig_anon boolean;
  v_sig_svc boolean;
  v_copy_auth boolean;
  v_copy_anon boolean;
  v_copy_svc boolean;
begin
  select p.pronargs into v_n_sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'update_signal';
  select p.pronargs into v_n_copy from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'update_copy';
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'update_signal' and grantee = 'authenticated' and privilege_type = 'EXECUTE') into v_sig_auth;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'update_signal' and grantee = 'anon' and privilege_type = 'EXECUTE') into v_sig_anon;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'update_signal' and grantee = 'service_role' and privilege_type = 'EXECUTE') into v_sig_svc;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'update_copy' and grantee = 'authenticated' and privilege_type = 'EXECUTE') into v_copy_auth;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'update_copy' and grantee = 'anon' and privilege_type = 'EXECUTE') into v_copy_anon;
  select exists (select 1 from information_schema.routine_privileges where routine_schema = 'public' and routine_name = 'update_copy' and grantee = 'service_role' and privilege_type = 'EXECUTE') into v_copy_svc;
  perform pg_temp.check('R103bf5-F5-15a', v_n_sig = 10 and v_n_copy = 4,
    format('pronargs update_signal=%s (harap 10), update_copy=%s (harap 4)', v_n_sig, v_n_copy));
  perform pg_temp.check('R103bf5-F5-15b', v_sig_auth and not v_sig_anon and not v_sig_svc,
    format('update_signal grant: auth=%s anon=%s service=%s (harap hanya auth)', v_sig_auth, v_sig_anon, v_sig_svc));
  perform pg_temp.check('R103bf5-F5-15c', v_copy_auth and not v_copy_anon and not v_copy_svc,
    format('update_copy grant: auth=%s anon=%s service=%s (harap hanya auth)', v_copy_auth, v_copy_anon, v_copy_svc));
exception when others then
  perform pg_temp.check('R103bf5-F5-15a', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103bf5-F5-15b', false, 'exception: ' || sqlerrm);
  perform pg_temp.check('R103bf5-F5-15c', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- Ringkasan: tampilkan semua hasil.
-- ============================================================================
select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
  count(*) filter (where status = 'FAIL') as fail,
  count(*) as total from test_results;

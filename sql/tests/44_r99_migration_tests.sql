-- ============================================================================
-- OLE Signals - tests/44_r99_migration_tests.sql
-- Tes verifikasi Ronde 99 (migrasi data forex -> crypto, Q1) di Postgres
-- SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- memanggil migrate_forex_to_crypto(). Pola mengikuti tests/41 (tabel
-- temp test_results, satu tes gagal TIDAK menghentikan tes lain).
-- Jalankan ulang file ini untuk rerun - SETUP menghapus sisa run
-- sebelumnya. CATATAN: sql/44 diakhiri `select migrate_forex_to_crypto()`
-- sehingga saat rantai diterapkan migrasi sudah jalan sekali dengan 0
-- baris (tidak ada fixture saat itu); suite ini membuat fixture forex
-- sendiri lalu memanggil fungsinya langsung. Harness wajib menyegel
-- 10 mark binance_prices segar SEBELUM menerapkan sql/44, kalau tidak
-- pemanggilan di akhir file itu RAISE (mark hilang).
--
-- Prasyarat: rantai migrasi kanonis + sql/44 sudah diterapkan (urutan
-- scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17, 21, 22,
-- 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
-- 42, 43, 44).
--
-- Yang diuji (R99-M):
--   M01: sinyal terbuka forex (PENDING + AKTIF) -> CANCELLED, ringkasan
--      closed_open=3 (F3 PENDING, F4 AKTIF, F6 PENDING), converted=13.
--   M02: profit_usd + r_value dipertahankan PERSIS per id sinyal.
--   M03: pemetaan 11 pair forex -> 10 crypto (sesuai sql/44).
--   M04: entry baru = mark target dibulatkan ke price_precision registry.
--   M05: urutan SL/entry/TP utuh sesudah pembulatan + 0 pair forex tersisa.
--   M06: notional diturunkan benar (jalur profit/R + jalur risiko lama),
--      tidak ada baris crypto tanpa notional; lot/leverage/margin NULL.
--   M07: trader_progress TIDAK berubah (level/R/saldo).
--   M08: idempoten - panggilan kedua closed_open=0, converted=0, data sama.
--   M09: mark basi -> RAISE, tidak ada perubahan (fail-closed).
--   M10: copies TIDAK disentuh (signal_id stabil) + penyalin sinyal
--      terbuka yang ditutup DIBERI TAHU (signal_cancelled generik).
--   M11: version naik (tutup +1, konversi +1); created_at/closed_at utuh.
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

create temp table mig_snapshot (
  id uuid primary key,
  pair text not null,
  direction text not null,
  entry numeric not null,
  stop_loss numeric not null,
  take_profit numeric not null,
  profit_usd numeric,
  r_value numeric,
  lot_size numeric,
  status text not null,
  version int not null,
  closed_at timestamptz
);

-- ---------------------------------------------------------------------------
-- SETUP: trader A (L2) + follower C + 13 sinyal forex (semua 11 pair) +
-- 1 salinan (C menyalin F6) + harga forex (quote_to_usd) + 10 mark segar.
-- ---------------------------------------------------------------------------
do $$
declare
  v_a uuid := 'e9900000-0000-0000-0000-000000000001';
  v_c uuid := 'e9900000-0000-0000-0000-000000000003';
  v_ids uuid[] := array[
    'e9900000-0000-0000-0000-000000000001',
    'e9900000-0000-0000-0000-000000000003'
  ];
  v_sigs uuid[] := array[
    'e9900000-0000-0000-0000-000000000101',
    'e9900000-0000-0000-0000-000000000102',
    'e9900000-0000-0000-0000-000000000103',
    'e9900000-0000-0000-0000-000000000104',
    'e9900000-0000-0000-0000-000000000105',
    'e9900000-0000-0000-0000-000000000106',
    'e9900000-0000-0000-0000-000000000107',
    'e9900000-0000-0000-0000-000000000108',
    'e9900000-0000-0000-0000-000000000109',
    'e9900000-0000-0000-0000-000000000110',
    'e9900000-0000-0000-0000-000000000111',
    'e9900000-0000-0000-0000-000000000112',
    'e9900000-0000-0000-0000-000000000113'
  ];
  v_id uuid;
begin
  reset role;
  delete from public.audit_log where actor_id = any(v_ids);
  delete from public.notifications where user_id = any(v_ids);
  delete from public.copies where follower_id = any(v_ids);
  delete from public.signals where id = any(v_sigs);
  delete from public.trader_progress where trader_id = any(v_ids);
  delete from public.traders where profile_id = any(v_ids);
  delete from public.profiles where id = any(v_ids);
  delete from auth.users where id = any(v_ids);

  foreach v_id in array v_ids loop
    insert into auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r99m-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r99m_' || substr(v_id::text, 33, 4), 'R99M ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values (v_a, 'r99m_0001', 'R99M 0001', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values (v_a, 2, 10600.00, 10500.00, 2, 7, 10600.00, 100, 1.00)
  on conflict (trader_id) do update set level = excluded.level, balance_usd = excluded.balance_usd,
    level_ref_balance = excluded.level_ref_balance, r_since_level = excluded.r_since_level,
    trades_since_level = excluded.trades_since_level, peak_balance_usd = excluded.peak_balance_usd,
    max_drawdown_usd = excluded.max_drawdown_usd, max_drawdown_pct = excluded.max_drawdown_pct;

  -- Harga forex untuk quote_to_usd (jalur risiko lama F5: USDJPY).
  insert into public.prices (pair, price, fetched_at)
  values ('USDJPY', 149.50, now()), ('GBPUSD', 1.2650, now())
  on conflict (pair) do update set price = excluded.price, fetched_at = excluded.fetched_at;

  -- 10 mark crypto segar (dengan desimal, untuk uji pembulatan M04).
  insert into public.binance_prices (pair, mark_price, last_price, fetched_at)
  values
    ('BTCUSDT', 59300.123, 59300.123, now()),
    ('ETHUSDT', 1641.456, 1641.456, now()),
    ('SOLUSDT', 150.123456, 150.123456, now()),
    ('BNBUSDT', 600.1234, 600.1234, now()),
    ('XRPUSDT', 0.512345, 0.512345, now()),
    ('DOGEUSDT', 0.123456, 0.123456, now()),
    ('XAUUSDT', 3640.555, 3640.555, now()),
    ('XAGUSDT', 45.123456, 45.123456, now()),
    ('ZECUSDT', 250.123, 250.123, now()),
    ('HYPEUSDT', 10.123456, 10.123456, now())
  on conflict (pair) do update set mark_price = excluded.mark_price, last_price = excluded.last_price, fetched_at = excluded.fetched_at;

  -- Fixture forex (insert langsung, bypass RPC):
  -- F1 WIN EURUSD, F2 LOSS XAUUSD, F3 PENDING EURUSD (tanpa profit/R),
  -- F4 AKTIF GBPUSD SELL (tanpa profit/R), F5 CANCELLED USDJPY (tanpa profit/R),
  -- F6 PENDING EURUSD (disalin C), F7-F13 satu per sisa pair (WIN/LOSS).
  insert into public.signals (id, trader_id, pair, direction, entry, stop_loss, take_profit, close_price, lot_size, entry_type, status, profit_usd, profit_pips, r_value, created_at, expires_at, closed_at, version)
  values
    ('e9900000-0000-0000-0000-000000000101', v_a, 'EURUSD', 'BUY', 1.1000, 1.0900, 1.1200, 1.1200, 0.05, 'limit', 'WIN', 45.00, 200.00, 1.5000, now() - interval '5 days', now() + interval '3 days', now() - interval '4 days', 1),
    ('e9900000-0000-0000-0000-000000000102', v_a, 'XAUUSD', 'BUY', 4000, 3990, 4020, 3990, 0.02, 'limit', 'LOSS', -20.00, -100.00, -1.0000, now() - interval '5 days', now() + interval '3 days', now() - interval '4 days', 1),
    ('e9900000-0000-0000-0000-000000000103', v_a, 'EURUSD', 'BUY', 1.1000, 1.0900, 1.1200, null, 0.05, 'limit', 'PENDING', null, null, null, now(), now() + interval '3 days', null, 1),
    ('e9900000-0000-0000-0000-000000000104', v_a, 'GBPUSD', 'SELL', 1.2650, 1.2750, 1.2450, null, 0.03, 'limit', 'AKTIF', null, null, null, now(), now() + interval '3 days', null, 1),
    ('e9900000-0000-0000-0000-000000000105', v_a, 'USDJPY', 'BUY', 149.50, 149.00, 150.50, null, 0.05, 'limit', 'CANCELLED', null, null, null, now() - interval '6 days', now() + interval '3 days', now() - interval '5 days', 1),
    ('e9900000-0000-0000-0000-000000000106', v_a, 'EURUSD', 'BUY', 1.1000, 1.0900, 1.1200, null, 0.05, 'limit', 'PENDING', null, null, null, now(), now() + interval '3 days', null, 1),
    ('e9900000-0000-0000-0000-000000000107', v_a, 'GBPJPY', 'BUY', 192.50, 191.50, 194.50, 194.50, 0.02, 'limit', 'WIN', 40.00, 200.00, 2.0000, now() - interval '5 days', now() + interval '3 days', now() - interval '4 days', 1),
    ('e9900000-0000-0000-0000-000000000108', v_a, 'AUDUSD', 'SELL', 0.6500, 0.6600, 0.6300, 0.6300, 0.05, 'limit', 'WIN', 25.00, 200.00, 1.0000, now() - interval '5 days', now() + interval '3 days', now() - interval '4 days', 1),
    ('e9900000-0000-0000-0000-000000000109', v_a, 'USDCHF', 'BUY', 0.8800, 0.8700, 0.9000, 0.9000, 0.05, 'limit', 'WIN', 10.00, 200.00, 1.0000, now() - interval '5 days', now() + interval '3 days', now() - interval '4 days', 1),
    ('e9900000-0000-0000-0000-000000000110', v_a, 'NZDUSD', 'BUY', 0.6000, 0.5950, 0.6100, 0.5950, 0.05, 'limit', 'LOSS', -5.00, -100.00, -1.0000, now() - interval '5 days', now() + interval '3 days', now() - interval '4 days', 1),
    ('e9900000-0000-0000-0000-000000000111', v_a, 'USDCAD', 'SELL', 1.3600, 1.3700, 1.3400, 1.3400, 0.05, 'limit', 'WIN', 15.00, 150.00, 1.5000, now() - interval '5 days', now() + interval '3 days', now() - interval '4 days', 1),
    ('e9900000-0000-0000-0000-000000000112', v_a, 'EURJPY', 'SELL', 170.00, 171.00, 168.00, 168.00, 0.02, 'limit', 'WIN', 20.00, 200.00, 1.0000, now() - interval '5 days', now() + interval '3 days', now() - interval '4 days', 1),
    ('e9900000-0000-0000-0000-000000000113', v_a, 'EURGBP', 'BUY', 0.8500, 0.8400, 0.8700, 0.8700, 0.05, 'limit', 'WIN', 30.00, 200.00, 2.0000, now() - interval '5 days', now() + interval '3 days', now() - interval '4 days', 1);

  -- Salinan F6 oleh C (insert langsung sebagai pemilik; RPC menolak
  -- insert langsung, tapi superuser boleh).
  insert into public.copies (follower_id, signal_id, lot_size)
  values (v_c, 'e9900000-0000-0000-0000-000000000106', 0.05);

  -- Snapshot sebelum migrasi (untuk M02/M03/M06/M07/M11).
  insert into mig_snapshot (id, pair, direction, entry, stop_loss, take_profit, profit_usd, r_value, lot_size, status, version, closed_at)
  select id, pair, direction, entry, stop_loss, take_profit, profit_usd, r_value, lot_size, status, version, closed_at
  from public.signals where id = any(v_sigs);
  insert into test_state values ('progress_before',
    (select level::text || '|' || balance_usd::text || '|' || r_since_level::text || '|' || trades_since_level::text || '|' || peak_balance_usd::text || '|' || max_drawdown_usd::text || '|' || max_drawdown_pct::text
     from public.trader_progress where trader_id = v_a))
  on conflict (k) do update set v = excluded.v;

  perform pg_temp.check('SETUP', true, 'trader A L2 + follower C + 13 sinyal forex (11 pair) + 1 salinan + 10 mark segar');
exception when others then
  perform pg_temp.check('SETUP', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- M01 - jalankan migrasi: 2 terbuka ditutup, 13 dikonversi.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n int;
begin
  v_res := public.migrate_forex_to_crypto();
  perform pg_temp.check('R99-M-01a', (v_res->>'ok') = 'true'
    and (v_res->>'closed_open')::int = 3 and (v_res->>'converted')::int = 13,
    format('migrasi=%s (harap ok, closed_open 3, converted 13)', v_res));
  select count(*) into v_n from public.signals
    where id in ('e9900000-0000-0000-0000-000000000103', 'e9900000-0000-0000-0000-000000000104')
      and status = 'CANCELLED';
  perform pg_temp.check('R99-M-01b', v_n = 2,
    format('F3+F4 CANCELLED=%s (harap 2)', v_n));
  select count(*) into v_n from public.signals
    where id in ('e9900000-0000-0000-0000-000000000106') and status = 'CANCELLED';
  perform pg_temp.check('R99-M-01c', v_n = 1,
    format('F6 (disalin) CANCELLED=%s (harap 1)', v_n));
exception when others then
  perform pg_temp.check('R99-M-01', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- M02-M06, M11 - isi hasil migrasi vs snapshot.
-- ============================================================================
do $$
declare
  v_bad int;
  v_n int;
begin
  -- M02: profit_usd + r_value dipertahankan PERSIS (termasuk NULL).
  select count(*) into v_bad
  from public.signals s join mig_snapshot m on m.id = s.id
  where s.profit_usd is distinct from m.profit_usd
     or s.r_value is distinct from m.r_value;
  perform pg_temp.check('R99-M-02', v_bad = 0,
    format('profit/R berubah=%s baris (harap 0)', v_bad));

  -- M03: pemetaan 11 pair forex -> 10 crypto.
  select count(*) into v_bad
  from public.signals s join mig_snapshot m on m.id = s.id
  where s.pair <> case m.pair
    when 'XAUUSD' then 'XAUUSDT'
    when 'EURUSD' then 'BTCUSDT'
    when 'GBPUSD' then 'ETHUSDT'
    when 'USDJPY' then 'SOLUSDT'
    when 'GBPJPY' then 'BNBUSDT'
    when 'AUDUSD' then 'XRPUSDT'
    when 'USDCHF' then 'DOGEUSDT'
    when 'NZDUSD' then 'XAGUSDT'
    when 'USDCAD' then 'ZECUSDT'
    when 'EURJPY' then 'HYPEUSDT'
    when 'EURGBP' then 'BTCUSDT'
  end;
  perform pg_temp.check('R99-M-03', v_bad = 0,
    format('pemetaan salah=%s baris (harap 0)', v_bad));

  -- M04: entry baru = mark target dibulatkan ke price_precision.
  select count(*) into v_bad
  from public.signals s
  join mig_snapshot m on m.id = s.id
  join public.binance_prices b on b.pair = s.pair
  join public.crypto_pairs c on c.symbol = s.pair
  where s.entry <> round(b.mark_price, c.price_precision);
  perform pg_temp.check('R99-M-04', v_bad = 0,
    format('entry != round(mark, precision)=%s baris (harap 0)', v_bad));

  -- M05: 0 pair forex tersisa + urutan SL/entry/TP utuh + notional terisi.
  select count(*) into v_n from public.signals s
  where s.id in (select id from mig_snapshot)
    and s.pair in ('XAUUSD','EURUSD','GBPUSD','USDJPY','GBPJPY','AUDUSD',
      'USDCHF','NZDUSD','USDCAD','EURJPY','EURGBP');
  perform pg_temp.check('R99-M-05a', v_n = 0,
    format('pair forex tersisa=%s (harap 0)', v_n));
  select count(*) into v_bad
  from public.signals s
  where s.id in (select id from mig_snapshot)
    and ((s.direction = 'BUY' and not (s.stop_loss < s.entry and s.entry < s.take_profit))
      or (s.direction = 'SELL' and not (s.take_profit < s.entry and s.entry < s.stop_loss)));
  perform pg_temp.check('R99-M-05b', v_bad = 0,
    format('urutan SL/entry/TP rusak=%s baris (harap 0)', v_bad));
  select count(*) into v_n from public.signals s
  where s.id in (select id from mig_snapshot) and s.notional_usdt is null;
  perform pg_temp.check('R99-M-05c', v_n = 0,
    format('baris tanpa notional=%s (harap 0)', v_n));

  -- M06: notional = hitung ulang dari snapshot (kedua jalur).
  select count(*) into v_bad
  from public.signals s join mig_snapshot m on m.id = s.id
  where s.notional_usdt <> round(
    case
      when m.profit_usd is not null and m.r_value is not null and abs(m.r_value) > 0
      then abs(m.profit_usd) / (abs(m.r_value) * (abs(m.entry - m.stop_loss) / m.entry))
      else (abs(m.entry - m.stop_loss) * m.lot_size
            * public.contract_size(m.pair) * public.quote_to_usd(m.pair))
           / (abs(m.entry - m.stop_loss) / m.entry)
    end, 2);
  perform pg_temp.check('R99-M-06a', v_bad = 0,
    format('notional tidak cocok rumus=%s baris (harap 0)', v_bad));
  select count(*) into v_n from public.signals s
  where (s.id = 'e9900000-0000-0000-0000-000000000101' and s.notional_usdt = 3300.00)
     or (s.id = 'e9900000-0000-0000-0000-000000000102' and s.notional_usdt = 8000.00)
     or (s.id = 'e9900000-0000-0000-0000-000000000103' and s.notional_usdt = 5500.00)
     or (s.id = 'e9900000-0000-0000-0000-000000000104' and s.notional_usdt = 3795.00)
     or (s.id = 'e9900000-0000-0000-0000-000000000105' and s.notional_usdt = 5000.00);
  perform pg_temp.check('R99-M-06b', v_n = 5,
    format('notional spot F1..F5 cocok=%s (harap 5: 3300/8000/5500/3795/5000)', v_n));
  select count(*) into v_n from public.signals s
  where s.id in (select id from mig_snapshot)
    and (s.lot_size is not null or s.leverage is not null or s.margin_usd is not null);
  perform pg_temp.check('R99-M-06c', v_n = 0,
    format('lot/leverage/margin tidak NULL=%s baris (harap 0)', v_n));

  -- M11: version naik (tutup +1, konversi +1); created_at/closed_at utuh.
  select count(*) into v_bad
  from public.signals s join mig_snapshot m on m.id = s.id
  where s.version <> m.version + case when m.status in ('PENDING', 'AKTIF') then 2 else 1 end;
  perform pg_temp.check('R99-M-11a', v_bad = 0,
    format('version tidak naik benar=%s baris (harap 0; terbuka +2, tertutup +1)', v_bad));
  -- M11b: closed_at sinyal yang SUDAH tertutup dipertahankan; sinyal yang
  -- baru ditutup migrasi (F3/F4/F6) justru mendapat closed_at baru.
  select count(*) into v_bad
  from public.signals s join mig_snapshot m on m.id = s.id
  where m.status not in ('PENDING', 'AKTIF')
    and s.closed_at is distinct from m.closed_at;
  perform pg_temp.check('R99-M-11b', v_bad = 0,
    format('closed_at sinyal lama berubah=%s baris (harap 0)', v_bad));
  select count(*) into v_n from public.signals s
  where s.id in ('e9900000-0000-0000-0000-000000000103',
    'e9900000-0000-0000-0000-000000000104', 'e9900000-0000-0000-0000-000000000106')
    and s.closed_at is not null;
  perform pg_temp.check('R99-M-11c', v_n = 3,
    format('sinyal baru ditutup punya closed_at=%s (harap 3)', v_n));
exception when others then
  perform pg_temp.check('R99-M-0206', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- M12 - close_price + profit_pips baris tertutup dikonversi ke crypto
-- (F-12 parent review: Detail "Harga tutup" + sparkline kartu bagikan
-- memakai close_price; profit_pips kini berisi POIN, bukan pips forex).
-- ============================================================================
do $$
declare
  v_bad int;
  v_ids text[] := array[
    'e9900000-0000-0000-0000-000000000101', 'e9900000-0000-0000-0000-000000000102',
    'e9900000-0000-0000-0000-000000000107', 'e9900000-0000-0000-0000-000000000108',
    'e9900000-0000-0000-0000-000000000109', 'e9900000-0000-0000-0000-000000000110',
    'e9900000-0000-0000-0000-000000000111', 'e9900000-0000-0000-0000-000000000112',
    'e9900000-0000-0000-0000-000000000113'];
begin
  -- M12a: WIN tutup di TP baru, LOSS tutup di SL baru (bukan harga forex lama).
  select count(*) into v_bad from public.signals s
  where s.id = any(v_ids::uuid[])
    and ((s.status = 'WIN' and s.close_price is distinct from s.take_profit)
      or (s.status = 'LOSS' and s.close_price is distinct from s.stop_loss));
  perform pg_temp.check('R99-M-12a', v_bad = 0,
    format('close_price tidak sama TP/SL baru=%s baris (harap 0)', v_bad));
  -- M12b: profit_pips = poin dari close baru vs entry baru (tanda ikut arah).
  select count(*) into v_bad from public.signals s
  where s.id = any(v_ids::uuid[])
    and abs(s.profit_pips - round((case when s.direction = 'SELL' then -1 else 1 end)
        * (s.close_price - s.entry) / (s.entry * 0.0000275), 2)) > 0.01;
  perform pg_temp.check('R99-M-12b', v_bad = 0,
    format('profit_pips bukan poin=%s baris (harap 0)', v_bad));
  -- M12c: baris terbuka/dibatalkan tetap tanpa close_price + profit_pips.
  select count(*) into v_bad from public.signals s
  where s.id in ('e9900000-0000-0000-0000-000000000103',
    'e9900000-0000-0000-0000-000000000104',
    'e9900000-0000-0000-0000-000000000105',
    'e9900000-0000-0000-0000-000000000106')
    and (s.close_price is not null or s.profit_pips is not null);
  perform pg_temp.check('R99-M-12c', v_bad = 0,
    format('baris terbuka/batal punya close/profit_pips=%s baris (harap 0)', v_bad));
exception when others then
  perform pg_temp.check('R99-M-0207', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- M07 - trader_progress tidak berubah.
-- ============================================================================
do $$
declare
  v_now text;
begin
  select level::text || '|' || balance_usd::text || '|' || r_since_level::text || '|' || trades_since_level::text || '|' || peak_balance_usd::text || '|' || max_drawdown_usd::text || '|' || max_drawdown_pct::text
    into v_now
    from public.trader_progress
    where trader_id = 'e9900000-0000-0000-0000-000000000001';
  perform pg_temp.check('R99-M-07', v_now = (select v from test_state where k = 'progress_before'),
    format('progress sesudah=%s (harap sama dengan sebelum: %s)', v_now, (select v from test_state where k = 'progress_before')));
exception when others then
  perform pg_temp.check('R99-M-07', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- M08 - idempoten: panggilan kedua 0 perubahan.
-- ============================================================================
do $$
declare
  v_res jsonb;
  v_n1 int;
  v_n2 int;
  v_sum1 numeric;
  v_sum2 numeric;
begin
  select count(*), coalesce(sum(profit_usd), 0) into v_n1, v_sum1
  from public.signals where trader_id = 'e9900000-0000-0000-0000-000000000001';
  v_res := public.migrate_forex_to_crypto();
  select count(*), coalesce(sum(profit_usd), 0) into v_n2, v_sum2
  from public.signals where trader_id = 'e9900000-0000-0000-0000-000000000001';
  perform pg_temp.check('R99-M-08', (v_res->>'ok') = 'true'
    and (v_res->>'closed_open')::int = 0 and (v_res->>'converted')::int = 0
    and v_n1 = v_n2 and v_sum1 = v_sum2,
    format('panggilan kedua=%s count %s->%s sum %s->%s (harap 0/0, data sama)',
      v_res, v_n1, v_n2, v_sum1, v_sum2));
exception when others then
  perform pg_temp.check('R99-M-08', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- M09 - mark basi -> RAISE, tidak ada perubahan.
-- ============================================================================
do $$
declare
  v_ok boolean := false;
  v_msg text := '';
  v_pair text;
  v_status text;
begin
  insert into public.signals (id, trader_id, pair, direction, entry, stop_loss, take_profit, lot_size, entry_type, status, profit_usd, profit_pips, r_value, created_at, expires_at, closed_at, version)
  values ('e9900000-0000-0000-0000-000000000114', 'e9900000-0000-0000-0000-000000000001',
    'EURJPY', 'SELL', 170.00, 171.00, 168.00, 0.02, 'limit', 'PENDING', null, null, null,
    now(), now() + interval '3 days', null, 1);
  update public.binance_prices
    set fetched_at = now() - interval '3 minutes' where pair = 'HYPEUSDT';
  begin
    perform public.migrate_forex_to_crypto();
  exception when others then
    v_msg := sqlerrm; v_ok := v_msg like '%mark basi/hilang%';
  end;
  select pair, status into v_pair, v_status from public.signals
    where id = 'e9900000-0000-0000-0000-000000000114';
  perform pg_temp.check('R99-M-09', v_ok and v_pair = 'EURJPY' and v_status = 'PENDING',
    format('migrasi basi msg=%s pair=%s status=%s (harap RAISE mark basi/hilang, fixture utuh)',
      v_msg, v_pair, v_status));
  update public.binance_prices
    set fetched_at = now() where pair = 'HYPEUSDT';
exception when others then
  update public.binance_prices set fetched_at = now() where pair = 'HYPEUSDT';
  perform pg_temp.check('R99-M-09', false, 'exception: ' || sqlerrm);
end $$;

-- ============================================================================
-- M10 - copies tidak disentuh + penyalin diberi tahu.
-- ============================================================================
do $$
declare
  v_n int;
begin
  select count(*) into v_n from public.copies
  where follower_id = 'e9900000-0000-0000-0000-000000000003'
    and signal_id = 'e9900000-0000-0000-0000-000000000106'
    and lot_size = 0.05 and status = 'copied';
  perform pg_temp.check('R99-M-10a', v_n = 1,
    format('salinan F6 utuh=%s (harap 1: follower, signal_id, lot 0.05, copied)', v_n));
  select count(*) into v_n from public.notifications
  where user_id = 'e9900000-0000-0000-0000-000000000003'
    and type = 'signal_cancelled'
    and signal_id = 'e9900000-0000-0000-0000-000000000106';
  perform pg_temp.check('R99-M-10b', v_n = 1,
    format('notif batal ke C=%s (harap 1, signal_cancelled generik)', v_n));
exception when others then
  perform pg_temp.check('R99-M-10', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- Bersih-bersih: fixture suite ini dihapus (urutan: audit -> notifikasi ->
-- salinan -> sinyal) supaya suite lain + rerun tidak tercemar.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'e9900000-0000-0000-0000-000000000001',
    'e9900000-0000-0000-0000-000000000003'
  ];
begin
  delete from public.audit_log
    where actor_id = any(v_ids)
       or signal_id in (select id from public.signals where trader_id = any(v_ids));
  delete from public.notifications where user_id = any(v_ids);
  delete from public.copies where follower_id = any(v_ids);
  delete from public.signals where trader_id = any(v_ids);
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

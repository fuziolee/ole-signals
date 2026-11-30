-- ============================================================================
-- OLE Signals - tests/42_r98_tests.sql
-- Tes verifikasi Ronde 98 (feed Binance + registry crypto) di Postgres
-- SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai data uji dan
-- memanggil helper crypto_price. Pola mengikuti tests/41 (tabel temp
-- test_results, satu tes gagal TIDAK menghentikan tes lain). Jalankan
-- ulang file ini untuk rerun - SETUP menghapus sisa run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis + sql/43 sudah diterapkan (urutan
-- scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17, 21, 22,
-- 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
-- 42, 43). sql/20 + sql/31 (cron) TIDAK masuk rantai scratch (pg_cron /
-- pg_net tidak ada di Postgres lokal); blok cron sql/42 dibungkus guard
-- DO sehingga file tetap bisa diterapkan di scratch (T-12).
--
-- Yang diuji (R98-T):
--   T-01: tabel binance_prices ada + kolom + PK pair.
--   T-02: tabel crypto_pairs ada + kolom + PK symbol.
--   T-03: CHECK menolak mark_price <= 0 (baris lama utuh).
--   T-04: registry tepat 10 baris, semua active = true.
--   T-05: seed cocok dengan exchangeInfo testnet (tick/step/
--      minNotional/precisions per pair - nilai eksplisit di bawah).
--   T-06: max_leverage NULL semua (bukan tebakan).
--   T-07: pita sanity memuat harga mark nyata (saat seed) dan
--      menolak harga absurd (BTC 1 dan BTC 10.000.000 di luar pita).
--   T-08: crypto_price pair segar -> mark + is_fresh true.
--   T-09: crypto_price pair basi (3 menit) -> mark NULL + is_fresh
--      false (fail-closed Q14).
--   T-10: crypto_price pair tidak dikenal -> 0 baris.
--   T-11 (R99): SELECT anon/authenticated ADA di kedua tabel (baca
--      klien, sql/43) + tidak ada grant EXECUTE crypto_price untuk
--      anon/authenticated.
--   T-12: skema cron TIDAK ada di scratch (guard DO bekerja - job
--      tidak dibuat; verifikasi job dilakukan di live, lihat sql/42).
--   T-13: upsert idempotent (tulis 2x, tetap 1 baris/pair).
--   T-14: seed upsert TIDAK menimpa max_leverage yang sudah terisi
--      (salinan statement seed dari sql/42 - bila seed berubah,
--      ubah juga di sini).
-- Regresi: jalankan tests/35_fase5_copy_tests.sql +
-- tests/40_r84_tests.sql + tests/41_r96_duplicate_tests.sql sesudah
-- file ini (file terpisah, UUID sendiri).
-- ============================================================================

drop table if exists test_results;
create temp table test_results (
  test text primary key,
  status text not null,
  detail text not null default ''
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

-- SETUP: bersihkan harga uji (registry dibiarkan - itu seed sql/42).
delete from public.binance_prices;

-- T-01: tabel binance_prices ada + kolom + PK pair.
do $t$
declare
  n int;
  pk text;
begin
  select count(*) into n from information_schema.columns
  where table_schema = 'public' and table_name = 'binance_prices'
    and column_name in ('pair', 'mark_price', 'last_price', 'fetched_at');
  select ccu.column_name into pk
  from information_schema.table_constraints tc
  join information_schema.constraint_column_usage ccu
    on tc.constraint_name = ccu.constraint_name
  where tc.table_schema = 'public' and tc.table_name = 'binance_prices'
    and tc.constraint_type = 'PRIMARY KEY';
  perform pg_temp.check('T-01', n = 4 and pk = 'pair',
    format('kolom=%s pk=%s', n, coalesce(pk, '(tidak ada)')));
end;
$t$;

-- T-02: tabel crypto_pairs ada + kolom + PK symbol.
do $t$
declare
  n int;
  pk text;
begin
  select count(*) into n from information_schema.columns
  where table_schema = 'public' and table_name = 'crypto_pairs'
    and column_name in ('symbol', 'price_precision', 'quantity_precision',
      'tick_size', 'step_size', 'min_notional', 'max_leverage',
      'sanity_min', 'sanity_max', 'active', 'updated_at');
  select ccu.column_name into pk
  from information_schema.table_constraints tc
  join information_schema.constraint_column_usage ccu
    on tc.constraint_name = ccu.constraint_name
  where tc.table_schema = 'public' and tc.table_name = 'crypto_pairs'
    and tc.constraint_type = 'PRIMARY KEY';
  perform pg_temp.check('T-02', n = 11 and pk = 'symbol',
    format('kolom=%s pk=%s', n, coalesce(pk, '(tidak ada)')));
end;
$t$;

-- T-03: CHECK menolak mark_price <= 0 (dan baris lama utuh).
do $t$
declare
  ok boolean := false;
begin
  insert into public.binance_prices (pair, mark_price, last_price)
  values ('BTCUSDT', 59020.79, 59025.10);
  begin
    insert into public.binance_prices (pair, mark_price, last_price)
    values ('ETHUSDT', -5, 1635.13);
    ok := false;
  exception when check_violation then
    ok := true;
  end;
  perform pg_temp.check('T-03', ok and exists (
    select 1 from public.binance_prices
    where pair = 'BTCUSDT' and mark_price = 59020.79
  ), 'insert mark negatif ditolak check_violation, baris BTC utuh');
end;
$t$;

-- T-04: registry tepat 10 baris, semua active = true.
select pg_temp.check('T-04',
  (select count(*) from public.crypto_pairs) = 10
  and (select count(*) from public.crypto_pairs where active) = 10,
  format('baris=%s aktif=%s',
    (select count(*) from public.crypto_pairs),
    (select count(*) from public.crypto_pairs where active)));

-- T-05: seed cocok dengan exchangeInfo testnet (nilai persis 2026-11-30).
select pg_temp.check('T-05',
  (select count(*) from public.crypto_pairs p where
    (p.symbol, p.price_precision, p.quantity_precision, p.tick_size, p.step_size, p.min_notional) in (
      ('BTCUSDT', 2, 4, 0.10,     0.0001, 50),
      ('ETHUSDT', 2, 3, 0.01,     0.001,  20),
      ('SOLUSDT', 4, 2, 0.0100,   0.01,   5),
      ('BNBUSDT', 3, 2, 0.010,    0.01,   5),
      ('XRPUSDT', 4, 1, 0.0001,   0.1,    5),
      ('DOGEUSDT', 6, 0, 0.000010, 1,     5),
      ('XAUUSDT', 2, 3, 0.01,     0.001,  5),
      ('XAGUSDT', 4, 3, 0.0100,   0.001,  5),
      ('ZECUSDT', 2, 3, 0.01,     0.001,  5),
      ('HYPEUSDT', 5, 2, 0.00100, 0.01,   5)
    )) = 10,
  '10/10 baris seed cocok dengan exchangeInfo');

-- T-06: max_leverage NULL semua (bukan tebakan).
select pg_temp.check('T-06',
  (select count(*) from public.crypto_pairs where max_leverage is not null) = 0,
  'max_leverage NULL 10/10');

-- T-07: pita sanity memuat harga mark nyata (saat seed) dan menolak absurd.
-- Harga mark testnet 2026-11-30 ~23:30 WIB (premiumIndex bulk).
select pg_temp.check('T-07',
  (select count(*) from public.crypto_pairs p where
    (p.symbol, p.sanity_min, p.sanity_max) in (
      ('BTCUSDT', 10000, 300000), ('ETHUSDT', 200, 10000),
      ('SOLUSDT', 10, 1000), ('BNBUSDT', 50, 3000),
      ('XRPUSDT', 0.1, 10), ('DOGEUSDT', 0.005, 1),
      ('XAUUSDT', 1000, 10000), ('XAGUSDT', 5, 200),
      ('ZECUSDT', 50, 5000), ('HYPEUSDT', 5, 500)
    )
    and exists (select 1 from (values
      ('BTCUSDT', 59020.79), ('ETHUSDT', 1635.27), ('SOLUSDT', 70.82),
      ('BNBUSDT', 552.30), ('XRPUSDT', 0.9287), ('DOGEUSDT', 0.05766),
      ('XAUUSDT', 3634.19), ('XAGUSDT', 43.06), ('ZECUSDT', 779.94),
      ('HYPEUSDT', 64.89)) as live(sym, px)
      where live.sym = p.symbol
        and live.px >= p.sanity_min and live.px <= p.sanity_max)) = 10
  and not exists (select 1 from public.crypto_pairs
    where symbol = 'BTCUSDT' and 1 >= sanity_min and 1 <= sanity_max)
  and not exists (select 1 from public.crypto_pairs
    where symbol = 'BTCUSDT' and 10000000 >= sanity_min and 10000000 <= sanity_max),
  'mark live 10/10 di dalam pita; BTC 1 dan 10.000.000 di luar pita');

-- T-08: crypto_price pair segar -> mark + is_fresh true.
do $t$
declare
  r record;
begin
  insert into public.binance_prices (pair, mark_price, last_price, fetched_at)
  values ('ETHUSDT', 1635.27, 1635.13, now())
  on conflict (pair) do update set
    mark_price = excluded.mark_price, last_price = excluded.last_price,
    fetched_at = excluded.fetched_at;
  select * into r from public.crypto_price('ETHUSDT');
  perform pg_temp.check('T-08',
    r.mark_price = 1635.27 and r.last_price = 1635.13 and r.is_fresh,
    format('mark=%s last=%s fresh=%s', r.mark_price, r.last_price, r.is_fresh));
end;
$t$;

-- T-09: crypto_price pair basi (3 menit) -> mark NULL + is_fresh false.
do $t$
declare
  r record;
begin
  insert into public.binance_prices (pair, mark_price, last_price, fetched_at)
  values ('SOLUSDT', 70.82, 70.85, now() - interval '3 minutes')
  on conflict (pair) do update set
    mark_price = excluded.mark_price, last_price = excluded.last_price,
    fetched_at = excluded.fetched_at;
  select * into r from public.crypto_price('SOLUSDT');
  perform pg_temp.check('T-09',
    r.mark_price is null and r.last_price is null and not r.is_fresh,
    format('mark=%s fresh=%s fetched_at=%s', r.mark_price, r.is_fresh, r.fetched_at));
end;
$t$;

-- T-10: crypto_price pair tidak dikenal -> 0 baris.
select pg_temp.check('T-10',
  (select count(*) from public.crypto_price('NOPEUSDT')) = 0,
  '0 baris untuk pair tidak dikenal');

-- T-11 (R99): klien BOLEH membaca kedua tabel (SELECT anon/authenticated,
-- sql/43 §11) tetapi crypto_price tetap tertutup (EXECUTE 0) - harga mark
-- lewat REST dibaca dari binance_prices langsung, bukan lewat helper.
select pg_temp.check('T-11',
  (select count(*) from information_schema.role_table_grants
    where table_schema = 'public'
      and table_name in ('binance_prices', 'crypto_pairs')
      and grantee in ('anon', 'authenticated')
      and privilege_type = 'SELECT') = 4
  and (select count(*) from information_schema.role_routine_grants
    where routine_schema = 'public' and routine_name = 'crypto_price'
      and grantee in ('anon', 'authenticated', 'PUBLIC')) = 0,
  'SELECT anon/authenticated = 4 (2 tabel x 2 peran) + EXECUTE crypto_price = 0');

-- T-12: skema cron TIDAK ada di scratch (guard DO bekerja).
select pg_temp.check('T-12',
  not exists (select 1 from pg_namespace where nspname = 'cron'),
  'skema cron tidak ada di scratch -> job tidak dibuat (ekspektasi guard)');

-- T-13: upsert idempotent (tulis 2x, tetap 1 baris/pair).
do $t$
declare
  n int;
  px numeric;
begin
  insert into public.binance_prices (pair, mark_price, last_price)
  values ('XRPUSDT', 0.9287, 0.9287)
  on conflict (pair) do update set
    mark_price = excluded.mark_price, last_price = excluded.last_price,
    fetched_at = now();
  insert into public.binance_prices (pair, mark_price, last_price)
  values ('XRPUSDT', 0.9300, 0.9301)
  on conflict (pair) do update set
    mark_price = excluded.mark_price, last_price = excluded.last_price,
    fetched_at = now();
  select count(*), max(mark_price) into n, px
  from public.binance_prices where pair = 'XRPUSDT';
  perform pg_temp.check('T-13', n = 1 and px = 0.9300,
    format('baris=%s mark=%s', n, px));
end;
$t$;

-- T-14: seed upsert TIDAK menimpa max_leverage yang sudah terisi.
-- (Salinan statement seed dari sql/42 - bila seed berubah, ubah juga di sini.)
do $t$
declare
  lev int;
  n int;
begin
  update public.crypto_pairs set max_leverage = 125 where symbol = 'BTCUSDT';
  insert into public.crypto_pairs
    (symbol, price_precision, quantity_precision, tick_size, step_size, min_notional, max_leverage, sanity_min, sanity_max, active)
  values
    ('BTCUSDT', 2, 4, 0.10,     0.0001, 50, null, 10000, 300000, true),
    ('ETHUSDT', 2, 3, 0.01,     0.001,  20, null, 200,   10000,  true),
    ('SOLUSDT', 4, 2, 0.0100,   0.01,   5,  null, 10,    1000,   true),
    ('BNBUSDT', 3, 2, 0.010,    0.01,   5,  null, 50,    3000,   true),
    ('XRPUSDT', 4, 1, 0.0001,   0.1,    5,  null, 0.1,   10,     true),
    ('DOGEUSDT', 6, 0, 0.000010, 1,     5,  null, 0.005, 1,      true),
    ('XAUUSDT', 2, 3, 0.01,     0.001,  5,  null, 1000,  10000,  true),
    ('XAGUSDT', 4, 3, 0.0100,   0.001,  5,  null, 5,     200,    true),
    ('ZECUSDT', 2, 3, 0.01,     0.001,  5,  null, 50,    5000,   true),
    ('HYPEUSDT', 5, 2, 0.00100, 0.01,   5,  null, 5,     500,    true)
  on conflict (symbol) do update set
    price_precision = excluded.price_precision,
    quantity_precision = excluded.quantity_precision,
    tick_size = excluded.tick_size,
    step_size = excluded.step_size,
    min_notional = excluded.min_notional,
    sanity_min = excluded.sanity_min,
    sanity_max = excluded.sanity_max,
    active = excluded.active,
    updated_at = now();
  select max_leverage, count(*) into lev, n
  from public.crypto_pairs where symbol = 'BTCUSDT' group by max_leverage;
  select count(*) into n from public.crypto_pairs;
  perform pg_temp.check('T-14', lev = 125 and n = 10,
    format('max_leverage BTC=%s baris=%s', lev, n));
  -- Kembalikan ke NULL (seed asli) supaya rerun bersih.
  update public.crypto_pairs set max_leverage = null where symbol = 'BTCUSDT';
end;
$t$;

-- Hasil.
select * from test_results order by test;

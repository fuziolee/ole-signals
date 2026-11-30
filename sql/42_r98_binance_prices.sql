-- ============================================================================
-- OLE Signals: 42_r98_binance_prices.sql
-- Ronde 98: feed harga Binance Futures TESTNET + registry 10 pair crypto.
-- Fondasi SAJA (tanpa UI, tanpa form posting, tanpa Hubungkan Binance,
-- tanpa salin otomatis, tanpa migrasi forex - itu R99+).
--
-- Isi:
--  (1) public.binance_prices - cache harga live crypto (satu baris per
--      pair). Ditulis HANYA oleh Edge Function fetch-binance-prices
--      (service_role). Tabel prices forex TIDAK disentuh.
--  (2) public.crypto_pairs - registry SATU sumber kebenaran (pair aktif
--      + desimal + tick/step + min notional + pita kewajaran). Seed
--      dari exchangeInfo TESTNET live 2026-11-30 (lihat bawah).
--  (3) public.crypto_price(p_pair) - akses harga mark dengan fail-closed
--      basi > 120 detik (Q14): mark NULL bila basi/tidak ada.
--  (4) pg_cron fetch-binance-1min - panggil Edge Function tiap 1 menit.
--
-- SUMBER NILAI SEED (terverifikasi live 2026-11-30, testnet):
--  GET /fapi/v1/exchangeInfo -> status TRADING untuk ke-10 pair;
--  pricePrecision / quantityPrecision / PRICE_FILTER.tickSize /
--  LOT_SIZE.stepSize / MIN_NOTIONAL.notional diambil persis dari sana.
--  minNotional testnet: BTCUSDT 50, ETHUSDT 20, 8 pair lain 5.
--  PENTING: nilai ini dari TESTNET - mainnet bisa beda. Refresh dari
--  exchangeInfo mainnet sebelum akun asli (checklist R102).
--  max_leverage di-seed NULL (TIDAK DIKETAHUI, bukan ditebak):
--  exchangeInfo TIDAK memuat leverage maks; leverageBracket butuh
--  API key + signature (tanpa key: -2014). Angka web (125x/150x)
--  bertingkat per notional + umur akun dan berubah menurut tanggal.
--  Diisi R100 dari leverageBracket saat kunci testnet tersedia.
--  Pita sanity: tripwire lebar (~0,17x-5x harga mark saat seed),
--  BUKAN batas trading; tinjau bila harga bergerak jauh.
--
-- KEAMANAN (R98: server-only, belum ada UI):
--  * RLS aktif di kedua tabel, TANPA policy baca untuk anon /
--    authenticated; grant eksplisit hanya ke service_role.
--  * crypto_price: REVOKE EXECUTE dari public, grant hanya ke
--    service_role. Grant baca klien (ticker R99) diputuskan R99.
--
-- DEPLOY (untuk parent, BUKAN builder ronde ini):
--  1. Deploy Edge Function fetch-binance-prices dulu (tidak ada
--     secret baru).
--  2. Di SQL Editor, ganti '<ANON_KEY>' di bawah dengan anon key
--     dari js/config.js, lalu jalankan file ini (kecil, satu query
--     cukup; bila ditolak, pecah per statement).
--  3. Verifikasi: select jobid, jobname from cron.job where
--     jobname = 'fetch-binance-1min'; + invoke function manual +
--     select * from public.binance_prices; (10 baris, fetched_at
--     < 1 menit) + select * from public.crypto_pairs; (10 baris).
--
-- CATATAN scratch: pg_cron/pg_net TIDAK ada di Postgres lokal,
--  jadi blok jadwal dibungkus guard DO (cek pg_available_extensions):
--  bila ekstensi tidak ada, job TIDAK dibuat + NOTICE (bukan error).
--  Di live (ekstensi ada) job dibuat normal. Tes scratch
--  menegaskan perilaku ini (tests/42 T-12).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- (1) binance_prices - cache harga live crypto.
-- ---------------------------------------------------------------------------
create table if not exists public.binance_prices (
  pair text primary key,
  mark_price numeric(20, 8) not null check (mark_price > 0),
  last_price numeric(20, 8) check (last_price is null or last_price > 0),
  fetched_at timestamptz not null default now()
);
comment on table public.binance_prices is
  'Cache harga live crypto dari Binance Futures TESTNET (satu baris per pair). Ditulis hanya oleh Edge Function fetch-binance-prices (service_role). Mark price = harga settlement (keputusan user 19:21 WIB). Tabel prices forex TIDAK disentuh.';

-- ---------------------------------------------------------------------------
-- (2) crypto_pairs - registry pair crypto (SATU sumber kebenaran).
-- ---------------------------------------------------------------------------
create table if not exists public.crypto_pairs (
  symbol text primary key,
  price_precision int not null check (price_precision >= 0),
  quantity_precision int not null check (quantity_precision >= 0),
  tick_size numeric(20, 8) not null check (tick_size > 0),
  step_size numeric(20, 8) not null check (step_size > 0),
  min_notional numeric(14, 2) not null check (min_notional > 0),
  max_leverage int check (max_leverage is null or (max_leverage >= 1 and max_leverage <= 150)),
  sanity_min numeric(20, 8) not null check (sanity_min > 0),
  sanity_max numeric(20, 8) not null check (sanity_max > sanity_min),
  active boolean not null default true,
  updated_at timestamptz not null default now()
);
comment on table public.crypto_pairs is
  'Registry 10 pair crypto (R98). Seed dari exchangeInfo TESTNET live 2026-11-30. max_leverage NULL = belum diketahui (leverageBracket butuh API key; JANGAN tebak angka). Pita sanity = tripwire, bukan batas trading.';

-- Seed 10 pair (nilai persis dari exchangeInfo testnet 2026-11-30;
-- pita sanity ~0,17x-5x harga mark saat seed, lihat r98-build-plan.md §2).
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
-- NOTE: max_leverage TIDAK di-overwrite oleh upsert di atas (tetap NULL
-- sampai diisi dari leverageBracket; bila suatu hari terisi, jalankan
-- ulang file ini TIDAK akan menghapusnya).

-- ---------------------------------------------------------------------------
-- RLS + grant: server-only di R98 (cermin sql/21 untuk prices forex).
-- ---------------------------------------------------------------------------
alter table public.binance_prices enable row level security;
alter table public.crypto_pairs enable row level security;

revoke all on public.binance_prices from anon, authenticated;
revoke all on public.crypto_pairs from anon, authenticated;
grant select, insert, update on public.binance_prices to service_role;
grant select on public.crypto_pairs to service_role;

-- ---------------------------------------------------------------------------
-- (3) Helper harga mark dengan fail-closed basi > 120 detik (Q14).
--  Kembalikan 0 baris bila pair tidak ada; mark/last NULL + is_fresh
--  false bila baris ada tapi basi. R99 memakai ini untuk validasi
--  jarak + settlement (tidak pernah memakai harga basi).
-- ---------------------------------------------------------------------------
create or replace function public.crypto_price(p_pair text)
returns table (
  mark_price numeric,
  last_price numeric,
  fetched_at timestamptz,
  is_fresh boolean
)
language sql
stable
as $func$
  select
    case when b.fetched_at >= now() - interval '120 seconds'
      then b.mark_price end,
    case when b.fetched_at >= now() - interval '120 seconds'
      then b.last_price end,
    b.fetched_at,
    b.fetched_at >= now() - interval '120 seconds'
  from public.binance_prices b
  where b.pair = p_pair;
$func$;
comment on function public.crypto_price(text) is
  'Harga mark crypto + flag segar (Q14, R98). Basi > 120 detik -> mark/last NULL (fail-closed); pair tidak ada -> 0 baris. Server-only di R98 (grant R99).';

revoke execute on function public.crypto_price(text) from public;
grant execute on function public.crypto_price(text) to service_role;

-- ---------------------------------------------------------------------------
-- (4) pg_cron fetch-binance-1min (cermin sql/31 fetch-gold-1min).
--  Seluruh blok ini di dalam SATU DO guard: `create extension` di
--  tingkat atas akan GAGAL di Postgres lokal (ekstensi tidak terpasang),
--  jadi ketersediaan dicek dulu lewat pg_available_extensions.
--  Bila ekstensi tidak ada (scratch): job dilewati + NOTICE, bukan
--  error. Di live (ekstensi ada): job dibuat. Idempotent: job lama
--  bernama sama di-unschedule dulu bila ada.
--  GANTI '<ANON_KEY>' dengan anon key dari js/config.js sebelum apply.
-- ---------------------------------------------------------------------------
do $do$
declare
  has_cron boolean;
  has_net boolean;
begin
  select exists (select 1 from pg_available_extensions where name = 'pg_cron') into has_cron;
  select exists (select 1 from pg_available_extensions where name = 'pg_net') into has_net;
  if has_cron then
    execute 'create extension if not exists pg_cron';
  end if;
  if has_net then
    execute 'create extension if not exists pg_net';
  end if;
  if has_cron and has_net then
    if exists (select 1 from cron.job where jobname = 'fetch-binance-1min') then
      perform cron.unschedule('fetch-binance-1min');
    end if;
    perform cron.schedule(
      'fetch-binance-1min',
      '* * * * *',
      $$
      select net.http_post(
        url := 'https://hhukbtpcsepjkszveejx.supabase.co/functions/v1/fetch-binance-prices',
        headers := jsonb_build_object(
          'Authorization', 'Bearer <ANON_KEY>',
          'Content-Type', 'application/json'
        ),
        body := '{}'::jsonb
      );
      $$
    );
  else
    raise notice 'pg_cron/pg_net tidak tersedia - job fetch-binance-1min TIDAK dibuat (lingkungan scratch?)';
  end if;
end
$do$;

-- Verifikasi (jalankan terpisah, sesudah deploy function + apply file):
-- select jobid, jobname, schedule, active from cron.job where jobname = 'fetch-binance-1min';
-- select * from public.crypto_pairs order by symbol;  -- harus 10 baris
-- select * from public.binance_prices order by pair; -- 10 baris sesudah invoke pertama
-- select * from public.crypto_price('BTCUSDT');      -- mark terisi bila segar

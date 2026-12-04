-- sql/58_r103b_fix10_leverage_brackets.sql
-- Ronde R103b-fix10 (2026-12-04): simpan TABEL BRACKET leverage lengkap
-- Binance per pair, supaya dialog Salin + form posting tahu maks leverage
-- yang diizinkan untuk notional tertentu (bukan hanya maks tier pertama).
--
-- Latar: registry hanya menyimpan max_leverage = initialLeverage tier
-- pertama leverageBracket (sql/42 + binance-connect). XAUUSDT notional
-- $36.550 maks 10x (observasi user 2026-12-04), padahal registry
-- menyimpan 50x  -  dialog membiarkan follower memilih leverage yang
-- Binance tolak untuk ukuran itu.
--
-- Fakta Binance (dok resmi, developers.binance.info, "Notional and
-- Leverage Brackets", GET /fapi/v1/leverageBracket): tiap bracket =
-- {bracket, initialLeverage ("Max initial leverage for this bracket"),
-- notionalCap ("Cap notional of this bracket"), notionalFloor
-- ("Notional threshold of this bracket"), maintMarginRatio, cum}.
-- Bracket berlaku bila notionalFloor <= notional < notionalCap.
--
-- Kolom baru:
--   leverage_brackets jsonb  -  array objek {bracket, initialLeverage,
--     notionalFloor, notionalCap} (nama field persis Binance).
--   brackets_updated_at timestamptz  -  kapan tabel ini terakhir
--     di-refresh (client fail-closed bila NULL/basi > 7 hari).
-- Validasi bentuk dalam dilakukan di PARSER server
-- (_shared/binance.ts parseLeverageBracketsFull), satu-satunya titik
-- ingest; CHECK di sini hanya menangkap bukan-array.
-- max_leverage TIDAK berubah semantiknya (tetap tier pertama).
--
-- TERAPKAN SETELAH 56. Ganti <ANON_KEY> dengan anon key dari
-- js/config.js sebelum apply (cron job, seperti sql/52). JANGAN
-- commit key ke repo.
-- Idempotent: add column if not exists; cron lama di-unschedule dulu.

alter table public.crypto_pairs
  add column if not exists leverage_brackets jsonb,
  add column if not exists brackets_updated_at timestamptz;

alter table public.crypto_pairs add constraint
  crypto_pairs_brackets_shape check
  (leverage_brackets is null or jsonb_typeof(leverage_brackets) = 'array');

-- Grant column-scoped ke service_role (cermin sql/49 untuk
-- max_leverage): hanya UPDATE dua kolom baru. SELECT table-level ke
-- anon/authenticated sudah ada (sql/43:1608) dan otomatis mencakup
-- kolom baru  -  tidak ada grant baca baru.
grant update (leverage_brackets, brackets_updated_at)
  on public.crypto_pairs to service_role;

-- (6) pg_cron binance-brackets-1h - panggil Edge Function
-- binance-refresh-brackets tiap jam (cermin sql/52 binance-sync-1min).
-- Seluruh blok dalam SATU DO guard: `create extension` di tingkat
-- atas akan GAGAL di Postgres lokal (ekstensi tidak terpasang), jadi
-- ketersediaan dicek dulu lewat pg_available_extensions. Bila
-- ekstensi tidak ada (scratch): job dilewati + NOTICE, bukan error.
-- Di live (ekstensi ada): job dibuat. Idempotent: job lama bernama
-- sama di-unschedule dulu bila ada.
--     GANTI '<ANON_KEY>' dengan anon key dari js/config.js sebelum apply.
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
    if exists (select 1 from cron.job where jobname = 'binance-brackets-1h') then
      perform cron.unschedule('binance-brackets-1h');
    end if;
    perform cron.schedule(
      'binance-brackets-1h',
      '0 * * * *',
      $$
      select net.http_post(
        url := 'https://hhukbtpcsepjkszveejx.supabase.co/functions/v1/binance-refresh-brackets',
        headers := jsonb_build_object(
          'Authorization', 'Bearer <ANON_KEY>',
          'Content-Type', 'application/json'
        ),
        body := '{}'::jsonb
      );
      $$
    );
  else
    raise notice 'pg_cron/pg_net tidak tersedia - job binance-brackets-1h TIDAK dibuat (lingkungan scratch?)';
  end if;
end
$do$;

-- Verifikasi (jalankan terpisah, sesudah apply file):
-- select column_name, data_type from information_schema.columns where table_name = 'crypto_pairs' and column_name like '%bracket%';
-- select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.crypto_pairs'::regclass and conname = 'crypto_pairs_brackets_shape';
-- select grantee, privilege_type from information_schema.column_privileges where table_name = 'crypto_pairs' and column_name in ('leverage_brackets', 'brackets_updated_at');
-- select jobid, jobname, schedule, active from cron.job where jobname = 'binance-brackets-1h';

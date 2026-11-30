-- ============================================================================
-- OLE Signals: 44_r99_migrate_forex_to_crypto.sql
-- Ronde 99, migrasi data Q1 (diputuskan user 2026-11-30 21:46-21:49 WIB):
-- level/R/saldo trader pindah, sinyal terbuka DITUTUP, riwayat lama
-- DIKONVERSI dengan profit/R dipertahankan persis dan pair + entry/SL/TP
-- diganti harga crypto setara.
--
-- CARA KERJA: satu fungsi `migrate_forex_to_crypto()` yang berjalan dalam
-- SATU transaksi (fungsi Postgres atomik). Gagal di satu titik = batal
-- semua, tidak ada tulisan parsial. Idempoten: hanya baris ber-pair
-- forex yang disentuh; jalankan dua kali = tidak ada perubahan kedua.
-- JALANKAN SESUDAH sql/43 + sesudah 1 putaran cron fetch-binance-1min
-- (binance_prices harus segar < 2 menit; fungsi memeriksa ini dulu dan
-- RAISE bila ada mark yang hilang/basi).
--
-- PEMETAAN PAIR (eksplisit, satu-satunya penilaian arbitrer ronde ini):
--   XAUUSD -> XAUUSDT; EURUSD -> BTCUSDT; GBPUSD -> ETHUSDT;
--   USDJPY -> SOLUSDT; GBPJPY -> BNBUSDT; AUDUSD -> XRPUSDT;
--   USDCHF -> DOGEUSDT; NZDUSD -> XAGUSDT; USDCAD -> ZECUSDT;
--   EURJPY -> HYPEUSDT; EURGBP -> BTCUSDT (11 forex ke 10 crypto).
--
-- TURUNAN HARGA (per baris, dari data lama SEBELUM ditulis ulang):
--   sl_pct = |entry - SL| / entry; tp_pct = |TP - entry| / entry.
--   entry baru = mark pair target saat migrasi (dibulatkan ke
--   price_precision registry); SL baru = entry x (1 - sl_pct) BUY /
--   entry x (1 + sl_pct) SELL; TP baru = entry x (1 + tp_pct) BUY /
--   entry x (1 - tp_pct) SELL (dibulatkan ke precision yang sama).
--   notional baru = |profit_usd| / (|r_value| x sl_pct) bila sinyal
--   punya profit + R (jalur utama: risiko crypto = risiko lama, R
--   cocok); bila tidak (CANCELLED/EXPIRED/terbuka yang ditutup),
--   notional = risiko lama / sl_pct dengan risiko lama =
--   |entry - SL| x lot x contractSize x quote_to_usd.
--   leverage -> NULL (tidak diketahui untuk trade forex lama, jujur
--   NULL); margin_usd -> NULL; lot_size -> NULL.
--   close_price (baris WIN/LOSS saja): TP baru bila WIN, SL baru bila
--   LOSS (settlement selalu menutup di TP/SL); baris lain dipertahankan.
--   profit_pips (baris WIN/LOSS saja): dihitung ulang jadi POIN dari
--   close baru vs entry baru, tanda ikut arah (cermin settle sql/43);
--   baris lain dipertahankan. Tanpa ini Detail "Harga tutup" + sparkline
--   kartu bagikan akan menampilkan harga forex lama di sinyal crypto.
--   profit_usd + r_value dipertahankan PERSIS (tidak pernah dihitung
--   ulang). created_at/closed_at/activated_at/expires_at/version
--   (naik 1)/shared_at/duplicate_of/duplicate_flagged dipertahankan.
--   trader_progress TIDAK disentuh (level/R/saldo berasal dari
--   profit_usd/r_value yang dipertahankan). copies TIDAK disentuh
--   (signal_id stabil).
--
-- PENUTUPAN SINYAL TERBUKA: generik (bukan hardcode ID): semua baris
-- PENDING/AKTIF ber-pair forex -> CANCELLED + audit
-- 'signal_migrate_close' + notifikasi 'signal_cancelled' generik ke
-- penyalin (teks sama seperti cancel_signal sql/39). Penutupan ini
-- ADMINISTRATIF, bukan bukti WIN/LOSS.
--
-- TIDAK ADA data seed, TIDAK ADA kunci/password di file ini.
-- ============================================================================

create or replace function public.migrate_forex_to_crypto()
returns jsonb
language plpgsql
set search_path = public
as $func$
declare
  v_targets text[] := array['BTCUSDT','ETHUSDT','SOLUSDT','BNBUSDT','XRPUSDT','DOGEUSDT','XAUUSDT','XAGUSDT','ZECUSDT','HYPEUSDT'];
  v_missing text[];
  v_closed integer := 0;
  v_converted integer := 0;
  v_bad integer;
  v_row record;
begin
  -- -----------------------------------------------------------------------
  -- 1. Harga: semua 10 mark target harus ada DAN segar (< 120 detik).
  --    Bila satu pun hilang/basi -> RAISE, migrasi tidak jalan.
  -- -----------------------------------------------------------------------
  select coalesce(array_agg(t), '{}'::text[]) into v_missing
  from unnest(v_targets) as t
  where not exists (
    select 1 from public.binance_prices b
    where b.pair = t and b.fetched_at >= now() - interval '120 seconds'
  );
  if array_length(v_missing, 1) is not null then
    raise exception 'migrasi dibatalkan: mark basi/hilang untuk % (tunggu 1 putaran cron fetch-binance-1min lalu ulangi)', v_missing;
  end if;

  -- -----------------------------------------------------------------------
  -- 2. Sinyal terbuka ber-pair forex -> CANCELLED (administratif).
  --    Audit + notifikasi generik ke penyalin (cermin cancel_signal).
  --    Hitung dulu (row_count sesudah rantai CTE adalah jumlah
  --    notifikasi, bukan jumlah sinyal yang ditutup).
  -- -----------------------------------------------------------------------
  select count(*) into v_closed
  from public.signals s
  where s.status in ('PENDING', 'AKTIF')
    and s.pair in ('XAUUSD','EURUSD','GBPUSD','USDJPY','GBPJPY','AUDUSD',
      'USDCHF','NZDUSD','USDCAD','EURJPY','EURGBP');
  with to_close as (
    select id, status as old_status
    from public.signals s
    where s.status in ('PENDING', 'AKTIF')
      and s.pair in ('XAUUSD','EURUSD','GBPUSD','USDJPY','GBPJPY','AUDUSD',
        'USDCHF','NZDUSD','USDCAD','EURJPY','EURGBP')
  ), closed as (
    update public.signals s
    set status = 'CANCELLED',
        closed_at = now(),
        version = version + 1,
        updated_at = now()
    where s.id in (select id from to_close)
    returning *
  ), aud as (
    insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
    select closed.trader_id, 'signal_migrate_close', closed.id,
      jsonb_build_object('id', closed.id, 'status', to_close.old_status),
      to_jsonb(closed)
    from closed
    join to_close on to_close.id = closed.id
    returning 1
  )
  insert into public.notifications (user_id, type, title, message, signal_id)
  select
    c.follower_id,
    'signal_cancelled',
    'Sinyal yang Anda salin dibatalkan',
    case
      when coalesce((select level from public.trader_progress where trader_id = closed.trader_id), 1) >= 5
        and coalesce((select subscription_price_usd from public.traders where profile_id = closed.trader_id), 0) > 0
      then '@' || coalesce((select username from public.traders where profile_id = closed.trader_id), 'trader') || ' membatalkan sinyal yang Anda salin (berlangganan untuk melihat detailnya). Jangan eksekusi sinyal ini.'
      else '@' || coalesce((select username from public.traders where profile_id = closed.trader_id), 'trader') || ' membatalkan sinyal yang Anda salin. Jangan eksekusi sinyal ini.'
    end,
    closed.id
  from closed
  join public.copies c on c.signal_id = closed.id
  where c.follower_id <> closed.trader_id;

  -- -----------------------------------------------------------------------
  -- 3. Konversi semua baris ber-pair forex (termasuk yang baru ditutup).
  --    Guard pra-konversi: sl_pct/tp_pct harus > 0 dan lot harus ada
  --    bila jalur risiko lama dipakai.
  -- -----------------------------------------------------------------------
  select count(*) into v_bad
  from public.signals s
  where s.pair in ('XAUUSD','EURUSD','GBPUSD','USDJPY','GBPJPY','AUDUSD',
    'USDCHF','NZDUSD','USDCAD','EURJPY','EURGBP')
    and (abs(s.entry - s.stop_loss) <= 0
      or abs(s.take_profit - s.entry) <= 0
      or ((s.profit_usd is null or s.r_value is null or abs(s.r_value) <= 0)
        and s.lot_size is null));
  if v_bad > 0 then
    raise exception 'migrasi dibatalkan: % sinyal forex tidak bisa diturunkan notionalnya (SL/TP nempel entry atau lot hilang tanpa profit/R)', v_bad;
  end if;

  with mapped as (
    select
      s.id,
      case s.pair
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
      end as target_pair,
      abs(s.entry - s.stop_loss) / s.entry as sl_pct,
      abs(s.take_profit - s.entry) / s.entry as tp_pct,
      s.direction,
      s.profit_usd,
      s.r_value,
      s.lot_size,
      abs(s.entry - s.stop_loss) * s.lot_size
        * public.contract_size(s.pair) * public.quote_to_usd(s.pair) as risk_old
    from public.signals s
    where s.pair in ('XAUUSD','EURUSD','GBPUSD','USDJPY','GBPJPY','AUDUSD',
      'USDCHF','NZDUSD','USDCAD','EURJPY','EURGBP')
  ), priced as (
    select
      m.*,
      round(b.mark_price, c.price_precision) as entry_new,
      c.price_precision as prec,
      case when m.direction = 'BUY'
        then round(round(b.mark_price, c.price_precision) * (1 - m.sl_pct), c.price_precision)
        else round(round(b.mark_price, c.price_precision) * (1 + m.sl_pct), c.price_precision) end as sl_new,
      case when m.direction = 'BUY'
        then round(round(b.mark_price, c.price_precision) * (1 + m.tp_pct), c.price_precision)
        else round(round(b.mark_price, c.price_precision) * (1 - m.tp_pct), c.price_precision) end as tp_new,
      case
        when m.profit_usd is not null and m.r_value is not null and abs(m.r_value) > 0
        then abs(m.profit_usd) / (abs(m.r_value) * m.sl_pct)
        else m.risk_old / m.sl_pct
      end as notional_new
    from mapped m
    join public.binance_prices b on b.pair = m.target_pair
    join public.crypto_pairs c on c.symbol = m.target_pair
  ), converted as (
    update public.signals s
    set pair = p.target_pair,
        entry = p.entry_new,
        stop_loss = p.sl_new,
        take_profit = p.tp_new,
        close_price = case when s.status = 'WIN' then p.tp_new
                           when s.status = 'LOSS' then p.sl_new
                           else s.close_price end,
        profit_pips = case when s.status in ('WIN', 'LOSS') then
            round((case when p.direction = 'SELL' then -1 else 1 end)
              * ((case when s.status = 'WIN' then p.tp_new else p.sl_new end) - p.entry_new)
              / (p.entry_new * 0.0000275), 2)
          else s.profit_pips end,
        lot_size = null,
        notional_usdt = round(p.notional_new, 2),
        leverage = null,
        margin_usd = null,
        version = version + 1,
        updated_at = now()
    from priced p
    where s.id = p.id
    returning s.id
  )
  select count(*) into v_converted from converted;

  -- -----------------------------------------------------------------------
  -- 4. Verifikasi akhir (gagal -> RAISE, seluruh transaksi batal).
  -- -----------------------------------------------------------------------
  -- 4a. Tidak ada lagi pair forex di tabel.
  select count(*) into v_bad
  from public.signals s
  where s.pair in ('XAUUSD','EURUSD','GBPUSD','USDJPY','GBPJPY','AUDUSD',
    'USDCHF','NZDUSD','USDCAD','EURJPY','EURGBP');
  if v_bad > 0 then
    raise exception 'verifikasi migrasi gagal: % baris masih ber-pair forex', v_bad;
  end if;
  -- 4b. Urutan SL/entry/TP tetap benar sesudah pembulatan.
  select count(*) into v_bad
  from public.signals s
  where s.pair in (select unnest(v_targets))
    and ((s.direction = 'BUY' and not (s.stop_loss < s.entry and s.entry < s.take_profit))
      or (s.direction = 'SELL' and not (s.take_profit < s.entry and s.entry < s.stop_loss)));
  if v_bad > 0 then
    raise exception 'verifikasi migrasi gagal: % baris urutan SL/entry/TP rusak sesudah pembulatan', v_bad;
  end if;
  -- 4c. Semua baris crypto punya notional terisi (aturan R99: baris
  --     crypto tanpa notional adalah data tidak valid; RPC mewajibkan
  --     notional, migrasi menurunkannya untuk semua baris forex).
  select count(*) into v_bad
  from public.signals s
  where s.pair in (select unnest(v_targets))
    and s.notional_usdt is null;
  if v_bad > 0 then
    raise exception 'verifikasi migrasi gagal: % baris crypto tanpa notional', v_bad;
  end if;

  return jsonb_build_object(
    'ok', true,
    'closed_open', v_closed,
    'converted', v_converted,
    'note', 'profit_usd/r_value dipertahankan; trader_progress + copies tidak disentuh'
  );
end;
$func$;
comment on function public.migrate_forex_to_crypto() is
  'R99 (Q1): migrasi data forex -> crypto, satu transaksi, idempoten. Tutup sinyal terbuka (CANCELLED administratif) + konversi riwayat (profit/R persis, pair + entry/SL/TP crypto setara, notional diturunkan dari risiko/R lama). Hanya dijalankan pemilik via SQL Editor (tanpa grant public).';

-- Hanya pemilik yang boleh menjalankan (SQL Editor dashboard).
revoke execute on function public.migrate_forex_to_crypto() from public;

-- Jalankan migrasi (satu transaksi; RAISE di dalam fungsi membatalkan semua):
select public.migrate_forex_to_crypto();

-- Verifikasi sesudah jalan (jalankan terpisah):
-- select pair, count(*) from public.signals group by pair order by pair; -- TIDAK ADA pair forex
-- select count(*) from public.signals where notional_usdt is null; -- 0 (semua baris crypto punya notional)
-- select trader_id, level, balance_usd, r_since_level from public.trader_progress order by trader_id; -- SAMA dengan snapshot sebelum migrasi
-- select jobname from cron.job; -- pastikan fetch-binance-1min tetap ada

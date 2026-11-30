-- ============================================================================
-- OLE Signals: 43_r99_crypto_signals.sql
-- Ronde 99 (keputusan user Q1-Q20, 2026-11-30; statistik poin 2026-12-01):
-- form posting crypto + settlement crypto + feed forex dimatikan.
-- Pivot PENUH ke crypto (Binance Futures, 10 pair): TIDAK ADA lagi
-- sinyal forex sesudah migrasi data (sql/44). File ini hanya mengubah
-- ATURAN + SKEMA; data lama dikonversi sql/44.
--
-- ATURAN CRYPTO (satu sumber kebenaran per rumus; cermin js/risk.js):
--   1 poin = 0,00275% harga pair = harga x 0,0000275 (ukuran poin dari
--   harga ENTRY sinyal). Jarak poin = |selisih harga| / (entry x 0,0000275).
--   Risiko USD = notional x |entry - SL| / entry; batas 1% ref(L).
--   Margin USD = notional / leverage (TIDAK dibatasi 1%, Q3).
--   Estimasi likuidasi isolated TANPA maintenance margin (Q7, dilabeli
--   "estimasi" di form): LONG = entry x (1 - 1/leverage);
--   SHORT = entry x (1 + 1/leverage).
--   Guard leverage (pasal 5.4 r98-plan): leverage < 1 / jarak SL
--   (jarak SL = |entry - SL| / entry, desimal, ketat `<`).
--   Jarak minimum pending (Q4): |entry - mark| / mark >= 0,00055
--   (0,055%), minimum saja; ditampilkan sebagai 20 poin minimum.
--   Minimum notional (Q18): dari registry crypto_pairs per pair.
--   RR min 1:1; kuota 2 open/pair/trader; PENDING kedaluwarsa 3 hari.
--   Tipe entry EKSPLISIT trader (Stop/Limit), bukan hasil infer;
--   sisi entry harus benar untuk tipenya (Limit Long entry < mark,
--   Stop Long entry > mark, cermin untuk Short).
--   profit_pips: NAMA kolom dipertahankan, isi = POIN (semua baris
--   pasca migrasi adalah crypto; penulis satu-satunya adalah
--   settlement crypto di file ini).
--
-- ISI FILE INI:
--   1. Kolom baru signals (notional_usdt, leverage, margin_usd) +
--      lot_size jadi NULLABLE + kolom baru copies (notional_usdt,
--      leverage).
--   2. Helper crypto baru (crypto_point_size,
--      crypto_pending_distance_points, crypto_risk_usd,
--      crypto_liquidation_estimate).
--   3. is_allowed_pair jadi registry-driven (crypto_pairs active).
--   4. signal_to_jsonb + kolom crypto.
--   5. find_duplicate_original versi crypto (Q13 ketat + syarat entry).
--   6. View signals_public + 3 kolom crypto (di AKHIR select).
--   7. create_signal / update_signal versi crypto (salinan sql/41).
--   8. copy_signal versi crypto (salinan sql/41) + trigger
--      guard_copy_delete_active (Q9 butir 1).
--   9. settle_signals versi crypto (ganti isi sql/18; nama + grant sama).
--  10. Grant baca klien binance_prices + crypto_pairs (R98 menunda).
--  11. Cron forex dimatikan (unschedule fetch-prices-15min +
--      fetch-gold-1min).
--
-- PERINGATAN TANDA TANGAN: parameter RPC berubah (p_lot -> p_notional_usdt
-- + p_leverage). CREATE OR REPLACE TIDAK menghapus overload lama di
-- Postgres; overload lama di-DROP dulu di bawah, kalau tidak jalur forex
-- tetap bisa dipanggil. JANGAN terapkan ulang sql/03, 22, 23, 26, 28,
-- 30, 34, 35, 36, 37, 38, 39, 40, 41 sesudah file ini. **43 menggantikan
-- create_signal dari 41, update_signal dari 41, copy_signal dari 41,
-- find_duplicate_original dari 41, settle_signals dari 18, view dari 41,
-- is_allowed_pair dari 03, signal_to_jsonb dari 22.**
-- Helper forex lama (contract_size, quote_to_usd, pip_size,
-- pending_entry_distance_usd, infer_entry_type) DIBIARKAN di database
-- sebagai artefak rantai migrasi berversi; tidak ada pemanggil live
-- sesudah file ini. TIDAK ADA data seed, TIDAK ADA kunci/password.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Skema: kolom crypto di signals + copies; lot_size jadi NULLABLE.
--    (Opsi (a) pasal 4.2 r98-plan: NULL untuk crypto. Dummy 0,01 ditolak.)
-- ---------------------------------------------------------------------------
alter table public.signals
  add column if not exists notional_usdt numeric(14, 2) check (notional_usdt is null or notional_usdt > 0),
  add column if not exists leverage numeric(10, 4) check (leverage is null or leverage >= 1),
  add column if not exists margin_usd numeric(14, 2) check (margin_usd is null or margin_usd > 0);
alter table public.signals alter column lot_size drop not null;
comment on column public.signals.notional_usdt is
  'R99: ukuran posisi crypto dalam USDT (nilai notional, bukan lot, bukan jumlah koin). NULL untuk baris forex lama yang dikonversi tanpa notional yang bisa diturunkan (tidak terjadi: migrasi sql/44 selalu menurunkan notional).';
comment on column public.signals.leverage is
  'R99: leverage manual trader (bilangan bulat >= 1). NULL untuk baris forex lama yang dikonversi (leverage tidak diketahui, jujur NULL).';
comment on column public.signals.margin_usd is
  'R99: margin isolated = notional_usdt / leverage, dihitung server saat insert/update. NULL untuk baris forex lama yang dikonversi.';
comment on column public.signals.lot_size is
  'R99: NULL untuk semua baris crypto (lot hanya forex). Kolom dipertahankan untuk rantai migrasi + snapshot lama; JANGAN diisi dummy.';

alter table public.copies
  add column if not exists notional_usdt numeric(14, 2) check (notional_usdt is null or notional_usdt > 0),
  add column if not exists leverage numeric(10, 4) check (leverage is null or leverage >= 1);
comment on column public.copies.notional_usdt is
  'R99: ukuran salinan dalam USDT. NULL = pakai notional sinyal sumber (perilaku lama lot NULL = lot sumber). Diisi R101 saat follower mengatur sendiri.';
comment on column public.copies.leverage is
  'R99: leverage salinan. R99 = leverage sinyal sumber; R101 = leverage yang diatur follower.';

-- ---------------------------------------------------------------------------
-- 2. Helper crypto baru. STABLE (membaca registry/harga bila perlu) dan
--    TANPA grant public: hanya dipanggil dari RPC SECURITY DEFINER.
-- ---------------------------------------------------------------------------
-- Satu poin = 0,00275% harga pair (keputusan user 2026-12-01 00:13 WIB).
create or replace function public.crypto_point_size(p_price numeric)
returns numeric
language sql
immutable
as $func$
  select p_price * 0.0000275::numeric;
$func$;
comment on function public.crypto_point_size(numeric) is
  'R99: 1 poin = 0,00275% harga pair. Dipakai settlement + statistik (poin dari harga ENTRY sinyal).';

-- Jarak entry dari harga mark live, dalam POIN. NULL bila mark NULL
-- (harga belum ada/basi -> pemanggil menolak fail-closed).
create or replace function public.crypto_pending_distance_points(
  p_pair text,
  p_entry numeric,
  p_mark numeric
)
returns numeric
language sql
stable
as $func$
  select case
    when p_mark is null or p_mark <= 0 then null::numeric
    else abs(p_entry - p_mark) / public.crypto_point_size(p_mark)
  end;
$func$;
comment on function public.crypto_pending_distance_points(text, numeric, numeric) is
  'R99: jarak entry dari mark live dalam poin (Q4). NULL bila mark NULL. Batas minimum 20 poin = 0,055% harga live.';

-- Risiko USD satu trade crypto: notional x |entry - SL| / entry.
create or replace function public.crypto_risk_usd(
  p_notional numeric,
  p_entry numeric,
  p_stop_loss numeric
)
returns numeric
language sql
immutable
as $func$
  select case
    when p_entry is null or p_entry <= 0 then null::numeric
    else p_notional * abs(p_entry - p_stop_loss) / p_entry
  end;
$func$;
comment on function public.crypto_risk_usd(numeric, numeric, numeric) is
  'R99: risiko USD crypto = notional x |entry - SL| / entry.';

-- Estimasi likuidasi isolated TANPA maintenance margin (Q7): nilai
-- resmi Binance baru ada sesudah posisi terbuka; form menampilkan
-- estimasi ini dengan label "estimasi". LONG di bawah entry, SHORT
-- di atas entry.
create or replace function public.crypto_liquidation_estimate(
  p_direction text,
  p_entry numeric,
  p_leverage numeric
)
returns numeric
language sql
immutable
as $func$
  select case
    when p_direction = 'BUY' then p_entry * (1 - 1 / nullif(p_leverage, 0))
    when p_direction = 'SELL' then p_entry * (1 + 1 / nullif(p_leverage, 0))
    else null::numeric
  end;
$func$;
comment on function public.crypto_liquidation_estimate(text, numeric, numeric) is
  'R99: estimasi likuidasi isolated tanpa maintenance margin (r98-plan pasal 5.4). BUKAN harga likuidasi Binance (itu baru ada sesudah posisi terbuka, Q7).';

revoke execute on function public.crypto_point_size(numeric) from public;
revoke execute on function public.crypto_pending_distance_points(text, numeric, numeric) from public;
revoke execute on function public.crypto_risk_usd(numeric, numeric, numeric) from public;
revoke execute on function public.crypto_liquidation_estimate(text, numeric, numeric) from public;

-- ---------------------------------------------------------------------------
-- 3. is_allowed_pair jadi registry-driven (Q12 + Q16): pair crypto aktif
--    di crypto_pairs. STABLE (dulu IMMUTABLE di sql/03 karena daftar
--    hardcode; sekarang membaca tabel). Pair nonaktif ditolak posting;
--    sinyal terbuka di pair itu tetap berjalan (settlement tidak
--    memakai fungsi ini; feed tetap jalan untuk pair ber-sinyal
--    terbuka, lihat fetch-binance-prices).
-- ---------------------------------------------------------------------------
create or replace function public.is_allowed_pair(p_pair text)
returns boolean
language sql
stable
as $func$
  select exists (
    select 1 from public.crypto_pairs
    where symbol = p_pair and active
  );
$func$;
comment on function public.is_allowed_pair(text) is
  'R99: pair diizinkan = ada di registry crypto_pairs DAN active (Q12/Q16). Menggantikan daftar forex hardcode sql/03.';
revoke execute on function public.is_allowed_pair(text) from public;

-- ---------------------------------------------------------------------------
-- 4. signal_to_jsonb: salinan sql/22 + 3 kolom crypto.
-- ---------------------------------------------------------------------------
create or replace function public.signal_to_jsonb(s public.signals)
returns jsonb
language sql
immutable
as $func$
  select jsonb_build_object(
    'id', s.id, 'trader_id', s.trader_id, 'pair', s.pair,
    'direction', s.direction, 'entry', s.entry,
    'stop_loss', s.stop_loss, 'take_profit', s.take_profit,
    'lot_size', s.lot_size, 'status', s.status,
    'entry_type', s.entry_type,
    'notional_usdt', s.notional_usdt,
    'leverage', s.leverage,
    'margin_usd', s.margin_usd,
    'version', s.version,
    'created_at', s.created_at, 'expires_at', s.expires_at,
    'activated_at', s.activated_at, 'closed_at', s.closed_at,
    'close_price', s.close_price, 'profit_usd', s.profit_usd,
    'profit_pips', s.profit_pips, 'r_value', s.r_value,
    'holding_minutes', s.holding_minutes,
    'duplicate_of', s.duplicate_of, 'duplicate_flagged', s.duplicate_flagged
  );
$func$;

-- ---------------------------------------------------------------------------
-- 5. Deteksi duplikat crypto (Q13, DIPUTUSKAN user 2026-11-30 23:06 WIB):
--    KETAT + syarat entry Lapis B. Lapis A: entry/SL/TP sama dalam
--    +-0,02% harga, pair + arah sama, USDT sama, <= 24 jam, asli masih
--    terbuka. Lapis B: jarak SL/TP dari entry sama +-2% (relatif), RR
--    sama +-0,2, jendela 24 jam, DITAMBAH entry juga dekat (+-0,5%).
--    Leverage TIDAK ikut (paralel lot forex adalah USDT, sudah di
--    Lapis A). Tanpa eskalasi (R96): flag saja, seperti forex.
--    DROP dulu: tanda tangan sama persis dengan versi lama, TETAPI
--    parameter ke-6 ganti nama (p_lot -> p_notional_usdt) dan PostgreSQL
--    MENOLAK ganti nama parameter lewat CREATE OR REPLACE (pelajaran S1:
--    "cannot change name of input parameter p_lot"). DROP di sini, sebelum
--    definisi baru; tidak ada dependensi (view/trigger tidak memanggilnya).
-- ---------------------------------------------------------------------------
drop function if exists public.find_duplicate_original(text, text, numeric, numeric, numeric, numeric, uuid);
create or replace function public.find_duplicate_original(
  p_pair text,
  p_direction text,
  p_entry numeric,
  p_stop_loss numeric,
  p_take_profit numeric,
  p_notional_usdt numeric,
  p_exclude_id uuid default null
)
returns uuid
language sql
stable
set search_path = public
as $func$
  select o.id
  from public.signals o
  where o.pair = p_pair
    and o.direction = p_direction
    and o.status in ('PENDING', 'AKTIF')
    and o.created_at >= now() - interval '24 hours'
    and (p_exclude_id is null or o.id <> p_exclude_id)
    and (
      -- Lapis A: cocok dekat (entry/SL/TP dalam +-0,02% harga + USDT sama).
      (abs(o.entry - p_entry) <= 0.0002 * p_entry
       and abs(o.stop_loss - p_stop_loss) <= 0.0002 * p_entry
       and abs(o.take_profit - p_take_profit) <= 0.0002 * p_entry
       and o.notional_usdt = p_notional_usdt)
      or
      -- Lapis B: bentuk sama (jarak SL/TP dari entry +-2% relatif +
      -- RR sama +-0,2) + entry dekat +-0,5%.
      (abs(abs(o.entry - o.stop_loss) - abs(p_entry - p_stop_loss))
         <= 0.02 * abs(p_entry - p_stop_loss)
       and abs(abs(o.take_profit - o.entry) - abs(p_take_profit - p_entry))
         <= 0.02 * abs(p_take_profit - p_entry)
       and abs(abs(o.take_profit - o.entry) / nullif(abs(o.entry - o.stop_loss), 0)
             - abs(p_take_profit - p_entry) / nullif(abs(p_entry - p_stop_loss), 0)) <= 0.2
       and abs(o.entry - p_entry) <= 0.005 * p_entry)
    )
  order by o.created_at asc, o.id asc
  limit 1;
$func$;
comment on function public.find_duplicate_original(text, text, numeric, numeric, numeric, numeric, uuid) is
  'R99: deteksi duplikat crypto Q13 (KETAT + syarat entry Lapis B). Lapis A: entry/SL/TP +-0,02% harga + USDT sama. Lapis B: jarak SL/TP dari entry +-2% relatif + RR +-0,2 + entry +-0,5%. Jendela 24 jam, asli harus terbuka; paling dulu = aslinya. Leverage tidak ikut.';

revoke execute on function public.find_duplicate_original(text, text, numeric, numeric, numeric, numeric, uuid) from public;

-- ---------------------------------------------------------------------------
-- 6. View signals_public: salinan sql/41 + 3 kolom crypto di AKHIR daftar
--    select (CREATE OR REPLACE VIEW tidak boleh menyisipkan kolom di
--    tengah; pelajaran R96). Redaksi paywall yang sama berlaku untuk
--    notional/leverage/margin seperti untuk lot_size.
-- ---------------------------------------------------------------------------
create or replace view public.signals_public
with (security_invoker = false) as
select
  s.id,
  s.trader_id,
  s.pair,
  s.direction,
  case when coalesce(public.signal_locked_for(s.trader_id, s.status), true)
    or (
      s.status in ('CANCELLED', 'EXPIRED')
      and coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid) <> s.trader_id
      and coalesce((select t.subscription_price_usd from public.traders t where t.profile_id = s.trader_id), 0) > 0
      and coalesce((select tp.level from public.trader_progress tp where tp.trader_id = s.trader_id), 1) >= 5
      and not exists (
        select 1 from public.subscriptions sub
        where sub.trader_id = s.trader_id
          and sub.follower_id = auth.uid()
          and sub.status = 'active'
      )
    )
    then null else s.entry end as entry,
  case when coalesce(public.signal_locked_for(s.trader_id, s.status), true)
    or (
      s.status in ('CANCELLED', 'EXPIRED')
      and coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid) <> s.trader_id
      and coalesce((select t.subscription_price_usd from public.traders t where t.profile_id = s.trader_id), 0) > 0
      and coalesce((select tp.level from public.trader_progress tp where tp.trader_id = s.trader_id), 1) >= 5
      and not exists (
        select 1 from public.subscriptions sub
        where sub.trader_id = s.trader_id
          and sub.follower_id = auth.uid()
          and sub.status = 'active'
      )
    )
    then null else s.stop_loss end as stop_loss,
  case when coalesce(public.signal_locked_for(s.trader_id, s.status), true)
    or (
      s.status in ('CANCELLED', 'EXPIRED')
      and coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid) <> s.trader_id
      and coalesce((select t.subscription_price_usd from public.traders t where t.profile_id = s.trader_id), 0) > 0
      and coalesce((select tp.level from public.trader_progress tp where tp.trader_id = s.trader_id), 1) >= 5
      and not exists (
        select 1 from public.subscriptions sub
        where sub.trader_id = s.trader_id
          and sub.follower_id = auth.uid()
          and sub.status = 'active'
      )
    )
    then null else s.take_profit end as take_profit,
  case when coalesce(public.signal_locked_for(s.trader_id, s.status), true)
    or (
      s.status in ('CANCELLED', 'EXPIRED')
      and coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid) <> s.trader_id
      and coalesce((select t.subscription_price_usd from public.traders t where t.profile_id = s.trader_id), 0) > 0
      and coalesce((select tp.level from public.trader_progress tp where tp.trader_id = s.trader_id), 1) >= 5
      and not exists (
        select 1 from public.subscriptions sub
        where sub.trader_id = s.trader_id
          and sub.follower_id = auth.uid()
          and sub.status = 'active'
      )
    )
    then null else s.lot_size end as lot_size,
  s.status,
  s.version,
  s.idempotency_key,
  s.created_at,
  s.expires_at,
  s.activated_at,
  s.closed_at,
  s.close_price,
  s.profit_usd,
  s.profit_pips,
  s.r_value,
  s.holding_minutes,
  s.duplicate_of,
  s.duplicate_flagged,
  s.updated_at,
  s.shared_at,
  case when coalesce(public.signal_locked_for(s.trader_id, s.status), true)
    or (
      s.status in ('CANCELLED', 'EXPIRED')
      and coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid) <> s.trader_id
      and coalesce((select t.subscription_price_usd from public.traders t where t.profile_id = s.trader_id), 0) > 0
      and coalesce((select tp.level from public.trader_progress tp where tp.trader_id = s.trader_id), 1) >= 5
      and not exists (
        select 1 from public.subscriptions sub
        where sub.trader_id = s.trader_id
          and sub.follower_id = auth.uid()
          and sub.status = 'active'
      )
    )
    then null else s.entry_type end as entry_type,
  ot.username as duplicate_of_username,
  case when coalesce(public.signal_locked_for(s.trader_id, s.status), true)
    or (
      s.status in ('CANCELLED', 'EXPIRED')
      and coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid) <> s.trader_id
      and coalesce((select t.subscription_price_usd from public.traders t where t.profile_id = s.trader_id), 0) > 0
      and coalesce((select tp.level from public.trader_progress tp where tp.trader_id = s.trader_id), 1) >= 5
      and not exists (
        select 1 from public.subscriptions sub
        where sub.trader_id = s.trader_id
          and sub.follower_id = auth.uid()
          and sub.status = 'active'
      )
    )
    then null else s.notional_usdt end as notional_usdt,
  case when coalesce(public.signal_locked_for(s.trader_id, s.status), true)
    or (
      s.status in ('CANCELLED', 'EXPIRED')
      and coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid) <> s.trader_id
      and coalesce((select t.subscription_price_usd from public.traders t where t.profile_id = s.trader_id), 0) > 0
      and coalesce((select tp.level from public.trader_progress tp where tp.trader_id = s.trader_id), 1) >= 5
      and not exists (
        select 1 from public.subscriptions sub
        where sub.trader_id = s.trader_id
          and sub.follower_id = auth.uid()
          and sub.status = 'active'
      )
    )
    then null else s.leverage end as leverage,
  case when coalesce(public.signal_locked_for(s.trader_id, s.status), true)
    or (
      s.status in ('CANCELLED', 'EXPIRED')
      and coalesce(auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid) <> s.trader_id
      and coalesce((select t.subscription_price_usd from public.traders t where t.profile_id = s.trader_id), 0) > 0
      and coalesce((select tp.level from public.trader_progress tp where tp.trader_id = s.trader_id), 1) >= 5
      and not exists (
        select 1 from public.subscriptions sub
        where sub.trader_id = s.trader_id
          and sub.follower_id = auth.uid()
          and sub.status = 'active'
      )
    )
    then null else s.margin_usd end as margin_usd
from public.signals s
left join public.signals osig on osig.id = s.duplicate_of
left join public.traders ot on ot.profile_id = osig.trader_id
where s.status not in ('CANCELLED', 'EXPIRED') or s.trader_id = auth.uid()
  or exists (select 1 from public.copies c where c.signal_id = s.id and c.follower_id = auth.uid());
comment on view public.signals_public is
  'R84: SATU-SATUNYA jalur baca sinyal untuk klien (anon + authenticated). Entry/SL/TP/lot/entry_type di-NULL-kan untuk sinyal terkunci L5+ (PENDING/AKTIF via signal_locked_for; CANCELLED/EXPIRED via redaksi S1b bila pembaca bukan pemilik/subscriber aktif); CANCELLED dan EXPIRED disembunyikan kecuali milik sendiri atau pernah disalin pembaca. Baca tabel mentah dicabut (revoke di sql/30). R96: kolom duplicate_of_username. R99: kolom notional_usdt, leverage, margin_usd (redaksi paywall yang sama; lot_size tetap ada tapi NULL untuk crypto).';

-- ---------------------------------------------------------------------------
-- 7. create_signal: salinan sql/41, versi crypto.
--    DROP overload lama dulu (tanda tangan berubah; CREATE OR REPLACE
--    tidak menghapus overload lama).
-- ---------------------------------------------------------------------------
drop function if exists public.create_signal(text, text, numeric, numeric, numeric, numeric, text);
drop function if exists public.update_signal(uuid, text, text, numeric, numeric, numeric, numeric, integer);
drop function if exists public.copy_signal(uuid, numeric);
-- CATATAN: find_duplicate_original TIDAK di-drop di sini: ia sudah
-- di-drop + dibuat ulang di bagian 5 (ganti nama parameter p_lot ->
-- p_notional_usdt tidak bisa lewat CREATE OR REPLACE).

create or replace function public.create_signal(
  p_pair text,
  p_direction text,
  p_entry numeric,
  p_stop_loss numeric,
  p_take_profit numeric,
  p_notional_usdt numeric,
  p_leverage numeric,
  p_entry_type text,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_trader public.traders%rowtype;
  v_progress public.trader_progress%rowtype;
  v_existing public.signals%rowtype;
  v_signal public.signals%rowtype;
  v_open_count integer;
  v_rr numeric;
  v_risk_usd numeric;
  v_ref_balance numeric;
  v_mark numeric;
  v_min_notional numeric;
  v_sl_frac numeric;
  v_dist_points numeric;
  v_dup_id uuid;
  v_orig_trader_id uuid;
  v_margin_usd numeric;
begin
  -- 0. Harus login.
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;

  -- 1. Identitas trader harus sudah dibuat.
  select * into v_trader from public.traders where profile_id = v_actor;
  if not found then
    return public.api_error(
      'needusername',
      'Buat username trader terlebih dahulu sebelum memposting sinyal.'
    );
  end if;

  -- 2. Kunci per-trader (serialisasi tulis sinyal trader ini).
  select * into v_progress from public.lock_trader_progress(v_actor);
  -- Ronde 35: penyebut risiko adalah SALDO ACUAN LEVEL ref(level),
  -- bukan saldo simulasi aktual.
  v_ref_balance := public.level_ref(v_progress.level);
  -- 2b. Masa jeda reset (Ronde 35): selama jeda trader tidak bisa
  --     posting atau mengubah sinyal. Akun demo dibebaskan (helper
  --     memakai reset_cooldown_until; demo selalu NULL di sana).
  if public.trader_in_reset_cooldown(v_actor) then
    return public.api_error(
      'resetcooldown',
      'Anda sedang dalam masa jeda reset sampai '
      || to_char((select reset_cooldown_until
                    from public.trader_progress
                    where trader_id = v_actor),
                 'DD Mon YYYY HH24:MI')
      || '.'
    );
  end if;

  -- 3. Idempotensi (AC-GEN-05 / T-09): kunci yang sama mengembalikan
  --    sinyal yang sudah dibuat, bukan membuat duplikat.
  if p_idempotency_key is not null then
    select * into v_existing
    from public.signals
    where trader_id = v_actor and idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object(
        'ok', true, 'code', 'ok', 'duplicate', true,
        'signal', public.signal_to_jsonb(v_existing)
      );
    end if;
  end if;

  -- 4. Validasi field (urutan mengikuti prototipe).
  --    §12 bug #5: pair tidak dikenal mengembalikan kode 'pair' (bukan
  --    'invalid' generik) supaya UI bisa menampilkan pesan yang tepat.
  if not public.is_allowed_pair(p_pair) then
    return public.api_error('pair', 'Pair tidak dikenal: ' || p_pair || '.');
  end if;
  if p_direction not in ('BUY', 'SELL') then
    return public.api_error('invalid', 'Arah harus BUY atau SELL.');
  end if;
  --    §12 bug #4: NaN lolos dari perbandingan `<= 0` di Postgres (NaN
  --    diurutkan di atas semua angka). Uji yang benar untuk numeric:
  --    `x = 'NaN'::numeric`.
  if p_entry is null or p_entry = 'NaN'::numeric
     or p_stop_loss is null or p_stop_loss = 'NaN'::numeric
     or p_take_profit is null or p_take_profit = 'NaN'::numeric
     or p_entry <= 0 or p_stop_loss <= 0 or p_take_profit <= 0 then
    return public.api_error(
      'invalid', 'Entry, stop loss, dan take profit harus lebih dari 0.'
    );
  end if;
  if p_entry_type not in ('stop', 'limit') then
    return public.api_error('invalid', 'Tipe entry harus Stop atau Limit.');
  end if;
  if p_notional_usdt is null or p_notional_usdt = 'NaN'::numeric or p_notional_usdt <= 0 then
    return public.api_error('invalid', 'Ukuran posisi (USDT) harus lebih dari 0.');
  end if;
  if p_leverage is null or p_leverage = 'NaN'::numeric or p_leverage < 1
     or p_leverage <> trunc(p_leverage) then
    return public.api_error('invalid', 'Leverage harus bilangan bulat minimal 1.');
  end if;
  if (p_direction = 'BUY'
      and not (p_stop_loss < p_entry and p_entry < p_take_profit))
     or (p_direction = 'SELL'
      and not (p_take_profit < p_entry and p_entry < p_stop_loss)) then
    return public.api_error(
      'invalid',
      'Untuk BUY berlaku SL < entry < TP; untuk SELL berlaku TP < entry < SL.'
    );
  end if;

  -- 5. Batas 2 sinyal terbuka per pair (AC-PAIR-01 / T-01).
  select count(*) into v_open_count
  from public.signals
  where trader_id = v_actor
    and pair = p_pair
    and status in ('PENDING', 'AKTIF');
  if v_open_count >= 2 then
    return public.api_error(
      'pairlimit',
      'Pair ' || p_pair || ' sudah memiliki 2 sinyal terbuka. '
      || 'Batalkan atau tunggu salah satunya selesai.'
    );
  end if;

  -- 6. Rasio risk:reward minimal 1:1 (AC-EDIT-03).
  v_rr := abs(p_take_profit - p_entry) / abs(p_entry - p_stop_loss);
  if v_rr < 1 then
    return public.api_error(
      'rr',
      'Rasio risk:reward minimal 1:1. Perbesar target profit atau perketat stop loss.'
    );
  end if;

  -- 7. Risiko maksimal 1% SALDO ACUAN LEVEL per trade (Ronde 35).
  --    Rumus crypto: notional x |entry - SL| / entry.
  if v_ref_balance is null or v_ref_balance <= 0 then
    return public.api_error(
      'risk', 'Saldo acuan level tidak tersedia untuk memposting sinyal.'
    );
  end if;
  v_risk_usd := public.crypto_risk_usd(p_notional_usdt, p_entry, p_stop_loss);
  if v_risk_usd is null then
    return public.api_error(
      'invalid',
      'Risiko tidak bisa dihitung untuk sinyal ini.'
    );
  end if;
  if v_risk_usd / v_ref_balance > 0.01 then
    return public.api_error(
      'risk',
      'Risiko trade ini melebihi 1% saldo acuan level (maks. 1% per trade). '
      || 'Perkecil ukuran posisi (USDT) atau perketat stop loss.'
    );
  end if;

  -- 7b. Minimum notional Binance per pair (Q18): dari registry.
  select min_notional into v_min_notional
  from public.crypto_pairs where symbol = p_pair;
  if v_min_notional is null then
    return public.api_error('pair', 'Pair tidak dikenal: ' || p_pair || '.');
  end if;
  if p_notional_usdt < v_min_notional then
    return public.api_error(
      'minnotional',
      'Ukuran posisi minimal ' || to_char(v_min_notional, 'FM999999990.00')
      || ' USDT untuk ' || p_pair || '.'
    );
  end if;

  -- 7c. Guard leverage < 1 / jarak SL (pasal 5.4 r98-plan, ketat `<`).
  --     Pada batas persis, estimasi likuidasi jatuh PERSIS di SL, jadi
  --     harus DITOLAK. Guard ini SAMA DENGAN syarat "likuidasi di luar
  --     SL" untuk estimasi tanpa maintenance margin (bukti: liq LONG =
  --     entry x (1 - 1/lev) < SL  <=>  lev < 1 / ((entry - SL)/entry));
  --     karena itu hanya satu kode galat 'leverage' yang dipakai,
  --     pesannya menyebut likuidasi.
  v_sl_frac := abs(p_entry - p_stop_loss) / p_entry;
  if p_leverage >= 1 / v_sl_frac then
    return public.api_error(
      'leverage',
      'Leverage terlalu tinggi untuk jarak SL ini: estimasi likuidasi '
      || 'jatuh di dalam stop loss. Turunkan leverage atau perketat '
      || 'stop loss.'
    );
  end if;

  -- 7d. Harga mark live (fail-closed bila tidak ada/basi > 120 detik)
  --     + tipe entry vs sisi harga (keputusan user 20:31 WIB: tipe
  --     EKSPLISIT, bukan hasil infer). Limit Long entry < mark,
  --     Stop Long entry > mark; cermin untuk Short.
  select mark_price into v_mark from public.crypto_price(p_pair);
  if v_mark is null then
    return public.api_error(
      'invalid',
      'Harga ' || p_pair || ' belum tersedia. Coba lagi sebentar.'
    );
  end if;
  if (p_entry_type = 'limit' and p_direction = 'BUY' and not (p_entry < v_mark))
     or (p_entry_type = 'limit' and p_direction = 'SELL' and not (p_entry > v_mark))
     or (p_entry_type = 'stop' and p_direction = 'BUY' and not (p_entry > v_mark))
     or (p_entry_type = 'stop' and p_direction = 'SELL' and not (p_entry < v_mark)) then
    return public.api_error(
      'entrytype',
      case when p_entry_type = 'limit' and p_direction = 'BUY'
        then 'Limit Long: entry harus di bawah harga sekarang.'
      when p_entry_type = 'limit' and p_direction = 'SELL'
        then 'Limit Short: entry harus di atas harga sekarang.'
      when p_entry_type = 'stop' and p_direction = 'BUY'
        then 'Stop Long: entry harus di atas harga sekarang.'
      else 'Stop Short: entry harus di bawah harga sekarang.'
      end
    );
  end if;

  -- 7e. Jarak entry PENDING MIN 20 POIN dari harga live (Q4):
  --     |entry - mark| / mark >= 0,055%. Minimum saja, tanpa maksimum
  --     (cermin forex R60). Pesan menyebut poin, bukan USD/persen.
  v_dist_points := public.crypto_pending_distance_points(p_pair, p_entry, v_mark);
  if v_dist_points is null then
    return public.api_error(
      'invalid',
      'Harga ' || p_pair || ' belum tersedia. Coba lagi sebentar.'
    );
  end if;
  if v_dist_points < 20 then
    return public.api_error(
      'distance',
      'Entry terlalu dekat dengan harga sekarang (min 20 poin). Jauhkan entry dari harga saat ini.'
    );
  end if;

  -- 7f. Deteksi duplikat crypto dua lapis (R99, Q13): cocok-dekat
  --     (lapis A) atau bentuk sama (lapis B) dengan sinyal terbuka
  --     lain dalam 24 jam terakhir. Bila cocok, sinyal baru ditandai
  --     (duplicate_of + duplicate_flagged) tapi tetap dibuat dan tetap
  --     tampil berlabel; TANPA eskalasi.
  v_dup_id := public.find_duplicate_original(
    p_pair, p_direction, p_entry, p_stop_loss, p_take_profit, p_notional_usdt, null);

  -- 8. Simpan. Jam server (created_at/expires_at default now() + 3 hari).
  --    lot_size NULL (crypto tidak memakai lot); margin dihitung server.
  v_margin_usd := p_notional_usdt / p_leverage;
  insert into public.signals
    (trader_id, pair, direction, entry, stop_loss, take_profit, lot_size,
     notional_usdt, leverage, margin_usd,
     entry_type, idempotency_key, duplicate_of, duplicate_flagged)
  values
    (v_actor, p_pair, p_direction, p_entry, p_stop_loss, p_take_profit, null,
     p_notional_usdt, p_leverage, v_margin_usd,
     p_entry_type, p_idempotency_key, v_dup_id, (v_dup_id is not null))
  returning * into v_signal;

  -- 9. Log audit (AC-GEN-06).
  insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
  values (v_actor, 'signal_create', v_signal.id, null, to_jsonb(v_signal));

  -- 10. Beri tahu follower trader ini (§6 blueprint).
  -- Ronde 78 (keputusan user A+B): notifikasi baru SELALU generik,
  -- tanpa pair, arah, atau entry. Detail hanya ada di sinyal itu
  -- sendiri. Trader berbayar (L5+ dengan harga) memakai pesan
  -- terkunci untuk semua follower; trader gratis memakai pesan
  -- generik biasa. Notifikasi lama TIDAK diubah (opsi A).
  insert into public.notifications (user_id, type, title, message, signal_id)
  select
    f.follower_id,
    'new_signal',
    'Sinyal baru dari trader yang Anda ikuti',
    case
      when coalesce((select level from public.trader_progress where trader_id = v_actor), 1) >= 5
        and coalesce(v_trader.subscription_price_usd, 0) > 0
      then '@' || coalesce(v_trader.username, 'trader') || ' memposting sinyal baru (berlangganan untuk melihat detailnya).'
      else '@' || coalesce(v_trader.username, 'trader') || ' memposting sinyal baru.'
    end,
    v_signal.id
  from public.follows f
  where f.trader_id = v_actor;

  -- 10b. Ronde 96: bila sinyal baru ini duplikat, beri tahu trader asli
  --     (tipe 'dupflag', generik, tanpa pair/arah/entry). Duplikat diri
  --     sendiri tidak diberi tahu (asli = diri sendiri).
  if v_dup_id is not null then
    select o.trader_id into v_orig_trader_id
    from public.signals o where o.id = v_dup_id;
    if v_orig_trader_id is not null and v_orig_trader_id <> v_actor then
      insert into public.notifications (user_id, type, title, message, signal_id)
      values (v_orig_trader_id, 'dupflag', 'Sinyal mirip dengan sinyal Anda',
        '@' || coalesce(v_trader.username, 'trader') || ' memposting sinyal yang mirip dengan sinyal Anda.',
        v_signal.id);
    end if;
  end if;

  return jsonb_build_object(
    'ok', true, 'code', 'ok', 'signal', public.signal_to_jsonb(v_signal)
  );
exception
  when unique_violation then
    -- Balapan dua permintaan dengan kunci idempotensi yang sama: kembalikan
    -- baris yang sudah dibuat (T-09), bukan galat.
    if p_idempotency_key is not null then
      select * into v_existing
      from public.signals
      where trader_id = v_actor and idempotency_key = p_idempotency_key;
      if found then
        return jsonb_build_object(
          'ok', true, 'code', 'ok', 'duplicate', true,
          'signal', public.signal_to_jsonb(v_existing)
        );
      end if;
    end if;
    raise;
end;
$func$;

-- ---------------------------------------------------------------------------
-- 8. update_signal: salinan sql/41, versi crypto (parameter + validasi
--    yang sama seperti create_signal di atas).
-- ---------------------------------------------------------------------------
create or replace function public.update_signal(
  p_signal_id uuid,
  p_pair text,
  p_direction text,
  p_entry numeric,
  p_stop_loss numeric,
  p_take_profit numeric,
  p_notional_usdt numeric,
  p_leverage numeric,
  p_entry_type text,
  p_version integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_trader public.traders%rowtype;
  v_old public.signals%rowtype;
  v_new public.signals%rowtype;
  v_progress public.trader_progress%rowtype;
  v_open_count integer;
  v_rr numeric;
  v_risk_usd numeric;
  v_ref_balance numeric;
  v_mark numeric;
  v_min_notional numeric;
  v_sl_frac numeric;
  v_dist_points numeric;
  v_dup_id uuid;
  v_orig_trader_id uuid;
  v_margin_usd numeric;
  v_new_status text := 'PENDING';
begin
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;

  -- Ronde 72 (temuan S12-MAP-E-19): identitas trader HARUS dicek dulu,
  -- SEBELUM lock_trader_progress. Lock itu INSERT ke trader_progress
  -- dan gagal FK bila baris traders tidak ada (eksepsi mentah tanpa
  -- kode). Cermin create_signal langkah 1.
  select * into v_trader from public.traders where profile_id = v_actor;
  if not found then
    return public.api_error(
      'needusername',
      'Buat username trader terlebih dahulu sebelum memposting sinyal.'
    );
  end if;

  -- Kunci per-trader dulu (serialisasi), lalu kunci baris sinyal.
  select * into v_progress from public.lock_trader_progress(v_actor);
  -- Ronde 35: penyebut risiko adalah SALDO ACUAN LEVEL ref(level)
  -- (bukan saldo simulasi aktual), lihat create_signal.
  v_ref_balance := public.level_ref(v_progress.level);
  -- 2b. Masa jeda reset (Ronde 35): selama jeda trader tidak bisa
  --     posting atau mengubah sinyal. Akun demo dibebaskan (helper
  --     memakai reset_cooldown_until; demo selalu NULL di sana).
  if public.trader_in_reset_cooldown(v_actor) then
    return public.api_error(
      'resetcooldown',
      'Anda sedang dalam masa jeda reset sampai '
      || to_char((select reset_cooldown_until
                    from public.trader_progress
                    where trader_id = v_actor),
                 'DD Mon YYYY HH24:MI')
      || '.'
    );
  end if;

  select * into v_old
  from public.signals
  where id = p_signal_id
  for update;
  if not found then
    return public.api_error('invalid', 'Sinyal tidak ditemukan.');
  end if;
  if v_old.trader_id <> v_actor then
    return public.api_error('invalid', 'Sinyal tidak ditemukan.');
  end if;

  -- AC-EDIT-01: hanya PENDING yang bisa diubah. Status dicek ULANG saat
  -- permintaan masuk, di bawah kunci: aktivasi/pembatalan yang terjadi
  -- di antara buka-form dan simpan akan menolak di sini.
  if v_old.status <> 'PENDING' then
    return public.api_error(
      'notpending',
      'Sinyal sudah tidak dapat diubah (status: ' || v_old.status
      || '). Buka ulang sinyal dari daftar.'
    );
  end if;

  -- R9-4: sinyal yang sudah dibagikan terkunci dari edit, isi yang
  -- dibagikan tidak boleh diganti setelah dibagikan. (Batalkan tetap bisa
  -- lewat cancel_signal; itu menarik sinyal, bukan mengubah isinya.)
  if v_old.shared_at is not null then
    return public.api_error(
      'shared',
      'Sinyal ini sudah dibagikan, jadi tidak bisa diubah lagi.'
    );
  end if;

  -- AC-EDIT-06: perlindungan data basi (optimistic locking).
  if p_version is null or p_version <> v_old.version then
    return public.api_error(
      'conflict',
      'Sinyal sudah berubah sejak formulir dibuka. Buka ulang sinyal dari daftar.'
    );
  end if;

  -- Validasi field (sama seperti saat membuat).
  -- §12 bug #5: pair tidak dikenal -> kode 'pair'.
  if not public.is_allowed_pair(p_pair) then
    return public.api_error('pair', 'Pair tidak dikenal: ' || p_pair || '.');
  end if;
  if p_direction not in ('BUY', 'SELL') then
    return public.api_error('invalid', 'Arah harus BUY atau SELL.');
  end if;
  -- §12 bug #4: tolak NaN (uji `x = 'NaN'::numeric`, `x <> x` tidak
  -- berfungsi untuk numeric, lihat create_signal).
  if p_entry is null or p_entry = 'NaN'::numeric
     or p_stop_loss is null or p_stop_loss = 'NaN'::numeric
     or p_take_profit is null or p_take_profit = 'NaN'::numeric
     or p_entry <= 0 or p_stop_loss <= 0 or p_take_profit <= 0 then
    return public.api_error(
      'invalid', 'Entry, stop loss, dan take profit harus lebih dari 0.'
    );
  end if;
  if p_entry_type not in ('stop', 'limit') then
    return public.api_error('invalid', 'Tipe entry harus Stop atau Limit.');
  end if;
  if p_notional_usdt is null or p_notional_usdt = 'NaN'::numeric or p_notional_usdt <= 0 then
    return public.api_error('invalid', 'Ukuran posisi (USDT) harus lebih dari 0.');
  end if;
  if p_leverage is null or p_leverage = 'NaN'::numeric or p_leverage < 1
     or p_leverage <> trunc(p_leverage) then
    return public.api_error('invalid', 'Leverage harus bilangan bulat minimal 1.');
  end if;
  if (p_direction = 'BUY'
      and not (p_stop_loss < p_entry and p_entry < p_take_profit))
     or (p_direction = 'SELL'
      and not (p_take_profit < p_entry and p_entry < p_stop_loss)) then
    return public.api_error(
      'invalid',
      'Untuk BUY berlaku SL < entry < TP; untuk SELL berlaku TP < entry < SL.'
    );
  end if;

  -- AC-PAIR-02/03: batas dihitung di pair TUJUAN, TIDAK menghitung sinyal
  -- yang sedang diubah. Edit tanpa ganti pair tidak pernah terblokir
  -- (T-03); pindah ke pair yang sudah berisi 2 ditolak (T-02 / BUG-1).
  select count(*) into v_open_count
  from public.signals
  where trader_id = v_actor
    and pair = p_pair
    and status in ('PENDING', 'AKTIF')
    and id <> p_signal_id;
  if v_open_count >= 2 then
    return public.api_error(
      'pairlimit',
      'Pair ' || p_pair || ' sudah memiliki 2 sinyal terbuka. '
      || 'Pilih pair lain atau batalkan salah satu sinyal di pair itu.'
    );
  end if;

  -- Rasio risk:reward minimal 1:1.
  v_rr := abs(p_take_profit - p_entry) / abs(p_entry - p_stop_loss);
  if v_rr < 1 then
    return public.api_error(
      'rr',
      'Rasio risk:reward minimal 1:1. Perbesar target profit atau perketat stop loss.'
    );
  end if;

  -- Risiko maksimal 1% SALDO ACUAN LEVEL per trade (Ronde 35).
  if v_ref_balance is null or v_ref_balance <= 0 then
    return public.api_error(
      'risk', 'Saldo acuan level tidak tersedia untuk mengubah sinyal.'
    );
  end if;
  v_risk_usd := public.crypto_risk_usd(p_notional_usdt, p_entry, p_stop_loss);
  if v_risk_usd is null then
    return public.api_error(
      'invalid',
      'Risiko tidak bisa dihitung untuk sinyal ini.'
    );
  end if;
  if v_risk_usd / v_ref_balance > 0.01 then
    return public.api_error(
      'risk',
      'Risiko trade ini melebihi 1% saldo acuan level (maks. 1% per trade). '
      || 'Perkecil ukuran posisi (USDT) atau perketat stop loss.'
    );
  end if;

  -- Minimum notional Binance per pair (Q18).
  select min_notional into v_min_notional
  from public.crypto_pairs where symbol = p_pair;
  if v_min_notional is null then
    return public.api_error('pair', 'Pair tidak dikenal: ' || p_pair || '.');
  end if;
  if p_notional_usdt < v_min_notional then
    return public.api_error(
      'minnotional',
      'Ukuran posisi minimal ' || to_char(v_min_notional, 'FM999999990.00')
      || ' USDT untuk ' || p_pair || '.'
    );
  end if;

  -- Guard leverage < 1 / jarak SL (pasal 5.4; lihat create_signal).
  v_sl_frac := abs(p_entry - p_stop_loss) / p_entry;
  if p_leverage >= 1 / v_sl_frac then
    return public.api_error(
      'leverage',
      'Leverage terlalu tinggi untuk jarak SL ini: estimasi likuidasi '
      || 'jatuh di dalam stop loss. Turunkan leverage atau perketat '
      || 'stop loss.'
    );
  end if;

  -- Harga mark live (fail-closed) + tipe entry vs sisi harga.
  select mark_price into v_mark from public.crypto_price(p_pair);
  if v_mark is null then
    return public.api_error(
      'invalid',
      'Harga ' || p_pair || ' belum tersedia. Coba lagi sebentar.'
    );
  end if;
  if (p_entry_type = 'limit' and p_direction = 'BUY' and not (p_entry < v_mark))
     or (p_entry_type = 'limit' and p_direction = 'SELL' and not (p_entry > v_mark))
     or (p_entry_type = 'stop' and p_direction = 'BUY' and not (p_entry > v_mark))
     or (p_entry_type = 'stop' and p_direction = 'SELL' and not (p_entry < v_mark)) then
    return public.api_error(
      'entrytype',
      case when p_entry_type = 'limit' and p_direction = 'BUY'
        then 'Limit Long: entry harus di bawah harga sekarang.'
      when p_entry_type = 'limit' and p_direction = 'SELL'
        then 'Limit Short: entry harus di atas harga sekarang.'
      when p_entry_type = 'stop' and p_direction = 'BUY'
        then 'Stop Long: entry harus di atas harga sekarang.'
      else 'Stop Short: entry harus di bawah harga sekarang.'
      end
    );
  end if;

  -- Jarak entry PENDING MIN 20 POIN (Q4). Pengecekan ini diletakkan
  -- SEBELUM blok sentuhan AC-EDIT-07. Konsekuensi (cermin R60):
  -- edit ke entry == harga persis DITOLAK (jarak 0 < 20 poin), jadi
  -- edit TIDAK PERNAH lagi mengaktifkan langsung. Blok sentuhan di
  -- bawah tetap ada di kode tapi tidak terjangkau lewat edit;
  -- settlement tetap mengaktifkan PENDING normal saat harga
  -- menyentuh entry.
  v_dist_points := public.crypto_pending_distance_points(p_pair, p_entry, v_mark);
  if v_dist_points is null then
    return public.api_error(
      'invalid',
      'Harga ' || p_pair || ' belum tersedia. Coba lagi sebentar.'
    );
  end if;
  if v_dist_points < 20 then
    return public.api_error(
      'distance',
      'Entry terlalu dekat dengan harga sekarang (min 20 poin). Jauhkan entry dari harga saat ini.'
    );
  end if;
  if (p_entry_type = 'limit'
      and ((p_direction = 'BUY' and v_mark <= p_entry)
        or (p_direction = 'SELL' and v_mark >= p_entry)))
     or (p_entry_type = 'stop'
      and ((p_direction = 'BUY' and v_mark >= p_entry)
        or (p_direction = 'SELL' and v_mark <= p_entry))) then
    v_new_status := 'AKTIF';
  end if;

  -- Ronde 96: deteksi duplikat dihitung ulang tiap edit (cermin langkah
  -- 7f create_signal). Bila cocok, flag ditulis ulang di UPDATE di bawah;
  -- bila tidak cocok lagi, flag DIBERSIHKAN (duplicate_of NULL).
  v_dup_id := public.find_duplicate_original(
    p_pair, p_direction, p_entry, p_stop_loss, p_take_profit, p_notional_usdt, p_signal_id);

  -- Simpan. created_at / expires_at TIDAK disentuh: masa kedaluwarsa 3 hari
  -- tetap dihitung sejak pertama diposting (AC-EDIT-05 / BUG-2).
  -- entry_type kini EKSPLISIT dari trader (bukan hasil infer).
  v_margin_usd := p_notional_usdt / p_leverage;
  update public.signals set
    pair = p_pair,
    direction = p_direction,
    entry = p_entry,
    stop_loss = p_stop_loss,
    take_profit = p_take_profit,
    lot_size = null,
    notional_usdt = p_notional_usdt,
    leverage = p_leverage,
    margin_usd = v_margin_usd,
    entry_type = p_entry_type,
    duplicate_of = v_dup_id,
    duplicate_flagged = (v_dup_id is not null),
    status = v_new_status,
    activated_at = case when v_new_status = 'AKTIF' then now()
                        else v_old.activated_at end,
    version = v_old.version + 1,
    updated_at = now()
  where id = p_signal_id
  returning * into v_new;

  -- Audit (AC-GEN-06): sebelum & sesudah.
  insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
  values (v_actor, 'signal_update', v_new.id, to_jsonb(v_old), to_jsonb(v_new));

  -- Ronde 96: bila edit ini MENANDAI sinyal (transisi false -> true),
  -- cabut semua salinan yang sudah ada + beri tahu penyalin yang dicabut
  -- + beri tahu trader asli. Blok ini SEBELUM AC-EDIT-08 supaya penyalin
  -- yang dicabut TIDAK mendapat dua notifikasi (edit + cabut): AC-EDIT-08
  -- membaca copies sesudah pencabutan sehingga otomatis nol baris untuk
  -- mereka. Bila sudah flagged dan tetap flagged, TIDAK ada notifikasi
  -- ulang. Bila flag CLEAR, salinan yang sudah dicabut TIDAK dipulihkan.
  if (not coalesce(v_old.duplicate_flagged, false)) and v_dup_id is not null then
    insert into public.notifications (user_id, type, title, message, signal_id)
    select c.follower_id, 'dupflag', 'Salinan Anda dicabut',
      'Salinan Anda dicabut karena sinyalnya ditandai duplikat.', p_signal_id
    from public.copies c
    where c.signal_id = p_signal_id and c.follower_id <> v_actor;
    delete from public.copies where signal_id = p_signal_id;
    select o.trader_id into v_orig_trader_id
    from public.signals o where o.id = v_dup_id;
    if v_orig_trader_id is not null and v_orig_trader_id <> v_actor then
      insert into public.notifications (user_id, type, title, message, signal_id)
      values (v_orig_trader_id, 'dupflag', 'Sinyal mirip dengan sinyal Anda',
        '@' || coalesce(v_trader.username, 'trader') || ' memposting sinyal yang mirip dengan sinyal Anda.',
        p_signal_id);
    end if;
  end if;

  -- AC-EDIT-08: beri tahu follower yang sudah menyalin sinyal ini.
  -- Ronde 79 (keputusan user B + hapus sufiks): notifikasi baru SELALU
  -- generik, tanpa pair, arah, atau entry. Trader berbayar (L5+ dengan
  -- harga) memakai pesan terkunci untuk semua penyalin; trader gratis
  -- memakai pesan generik biasa. Sufiks AKTIF DIHAPUS total (cabang mati
  -- sejak R60, lihat langkah 7c). Notifikasi lama TIDAK diubah.
  insert into public.notifications (user_id, type, title, message, signal_id)
  select
    c.follower_id,
    'signal_edited',
    'Sinyal yang Anda salin diubah',
    case
      when coalesce(v_progress.level, 1) >= 5
        and coalesce(v_trader.subscription_price_usd, 0) > 0
      then '@' || coalesce(v_trader.username, 'trader') || ' mengubah sinyal yang Anda salin (berlangganan untuk melihat detailnya).'
      else '@' || coalesce(v_trader.username, 'trader') || ' mengubah sinyal yang Anda salin.'
    end,
    v_new.id
  from public.copies c
  where c.signal_id = v_new.id and c.follower_id <> v_actor;

  return jsonb_build_object(
    'ok', true, 'code', 'ok', 'signal', public.signal_to_jsonb(v_new)
  );
end;
$func$;

-- ---------------------------------------------------------------------------
-- 9. copy_signal: salinan sql/41, versi crypto (p_lot -> p_notional_usdt).
--    R99 manual: follower menyalin ukuran sumber; p_notional_usdt NULL =
--    notional sumber. Dialog salin R101 (follower mengatur USDT +
--    leverage sendiri) memakai parameter yang sama.
-- ---------------------------------------------------------------------------
create or replace function public.copy_signal(p_signal_id uuid, p_notional_usdt numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid;
  v_trader_id uuid;
  v_status text;
  v_pair text;
  v_notional_source numeric;
  v_leverage_source numeric;
  v_notional numeric;
  v_copy public.copies%rowtype;
  v_dup_flagged boolean;
  v_min_notional numeric;
begin
  -- 1. Login.
  v_actor := auth.uid();
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;

  -- 2. Sinyal ada (tanpa lock_trader_progress, itu kunci tulis trader;
  --    salinan adalah tulis follower).
  select s.trader_id, s.status, s.pair, s.notional_usdt, s.leverage, s.duplicate_flagged
    into v_trader_id, v_status, v_pair, v_notional_source, v_leverage_source, v_dup_flagged
    from public.signals s where s.id = p_signal_id;
  if not found then
    return public.api_error('invalid', 'Sinyal tidak ditemukan.');
  end if;

  -- 3. Hanya PENDING yang bisa disalin.
  if v_status <> 'PENDING' then
    return public.api_error('notpending', 'Hanya sinyal PENDING yang bisa disalin.');
  end if;

  -- 4. Tidak terkunci (helper sql/30; fail-closed bila NULL).
  if coalesce(public.signal_locked_for(v_trader_id, v_status), true) then
    return public.api_error('locked', 'Sinyal terkunci (Level 5+ berbayar).');
  end if;

  -- 4b. Ronde 96: sinyal yang ditandai duplikat tidak bisa disalin.
  if coalesce(v_dup_flagged, false) then
    return public.api_error('duplicate', 'Sinyal ini ditandai duplikat dan tidak bisa disalin.');
  end if;

  -- 5. Duplikat: sukses idempoten dengan baris yang sudah ada.
  select * into v_copy
    from public.copies c
    where c.follower_id = v_actor and c.signal_id = p_signal_id;
  if found then
    return jsonb_build_object(
      'ok', true, 'code', 'ok', 'duplicate', true,
      'copy', jsonb_build_object(
        'id', v_copy.id, 'signal_id', v_copy.signal_id,
        'notional_usdt', v_copy.notional_usdt, 'leverage', v_copy.leverage,
        'status', v_copy.status,
        'created_at', v_copy.created_at
      )
    );
  end if;

  -- 6. Notional: NULL -> pakai notional sinyal sumber; bila diisi, tolak
  --    NaN/<=0 (pola sql/28:199) dan tolak di bawah minimum notional
  --    Binance pair itu (Q18).
  if p_notional_usdt is null then
    v_notional := v_notional_source;
  else
    if p_notional_usdt = 'NaN'::numeric or p_notional_usdt <= 0 then
      return public.api_error('invalid', 'Ukuran posisi (USDT) harus lebih dari 0.');
    end if;
    v_notional := p_notional_usdt;
  end if;
  select min_notional into v_min_notional
  from public.crypto_pairs where symbol = v_pair;
  if v_min_notional is not null and v_notional is not null and v_notional < v_min_notional then
    return public.api_error(
      'minnotional',
      'Ukuran posisi minimal ' || to_char(v_min_notional, 'FM999999990.00')
      || ' USDT untuk ' || v_pair || '.'
    );
  end if;

  -- 7. Tulis (balapan dua request: on conflict do nothing, lalu baca
  --    barisnya, yang kalah balapan mendapat duplicate idempoten).
  insert into public.copies (follower_id, signal_id, notional_usdt, leverage)
  values (v_actor, p_signal_id, v_notional, v_leverage_source)
  on conflict (follower_id, signal_id) do nothing
  returning * into v_copy;
  if not found then
    select * into v_copy
      from public.copies c
      where c.follower_id = v_actor and c.signal_id = p_signal_id;
  end if;

  return jsonb_build_object(
    'ok', true, 'code', 'ok',
    'copy', jsonb_build_object(
      'id', v_copy.id, 'signal_id', v_copy.signal_id,
      'notional_usdt', v_copy.notional_usdt, 'leverage', v_copy.leverage,
      'status', v_copy.status,
      'created_at', v_copy.created_at
    )
  );
end;
$func$;
comment on function public.copy_signal(uuid, numeric) is
  'R99 (Fase 5, iris 1, versi crypto): SATU-SATUNYA jalur salin sinyal untuk klien. Cek berurutan: login, sinyal ada, PENDING, tidak terkunci (helper sql/30, kode locked), duplikat idempoten, notional valid (NULL = notional sumber; NaN/<=0 -> invalid; di bawah min notional Binance -> minnotional). Salin sendiri diizinkan. Leverage salinan = leverage sumber (R101: follower mengatur sendiri).';

-- ---------------------------------------------------------------------------
-- Hak eksekusi RPC: hanya pengguna login (authenticated). Publik anon
-- tidak boleh memanggil fungsi tulis (pola sql/03:895-896, fungsi BARU,
-- grant lama tidak berlaku otomatis; DROP di atas menghapus grant
-- overload lama, jadi grant di sini WAJIB ada).
-- ---------------------------------------------------------------------------
revoke execute on function public.create_signal(text, text, numeric, numeric, numeric, numeric, numeric, text, text) from public;
grant execute on function public.create_signal(text, text, numeric, numeric, numeric, numeric, numeric, text, text) to authenticated;
revoke execute on function public.update_signal(uuid, text, text, numeric, numeric, numeric, numeric, numeric, text, integer) from public;
grant execute on function public.update_signal(uuid, text, text, numeric, numeric, numeric, numeric, numeric, text, integer) to authenticated;
revoke execute on function public.copy_signal(uuid, numeric) from public;
grant execute on function public.copy_signal(uuid, numeric) to authenticated;

-- ---------------------------------------------------------------------------
-- Backstop tulis: INSERT copies atas sinyal tertandai duplikat ditolak
-- server (42501), cermin guard_copy_locked (sql/30). Trigger ini dari
-- sql/41 dan TETAP BERLAKU (tidak didefinisikan ulang di sini).
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Q9 butir 1: follower TIDAK BISA membatalkan salinan sinyal yang sudah
-- AKTIF (terisi); untuk menutup posisi, ia menutupnya di akun Binance
-- sendiri. Selama masih PENDING (order NEW, belum terisi), batal
-- diizinkan (hapus baris copies). UI sudah menonaktifkan tombol hapus
-- untuk AKTIF; trigger ini backstop server (42501). Aman terhadap
-- reset_trader_stats: reset memakai ON DELETE SET NULL (sql/23),
-- bukan DELETE baris copies; dan pencabutan salinan R96 hanya
-- menyentuh sinyal PENDING (update_signal hanya untuk PENDING).
-- ---------------------------------------------------------------------------
create or replace function public.guard_copy_delete_active()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_status text;
begin
  select s.status into v_status
  from public.signals s where s.id = old.signal_id;
  -- Sinyal tidak ada (sudah dihapus / signal_id NULL): biarkan.
  if v_status is null then
    return old;
  end if;
  if v_status = 'AKTIF' then
    raise exception 'Salinan sinyal AKTIF tidak bisa dibatalkan dari sini. Tutup posisinya di akun Binance Anda.'
      using errcode = '42501';
  end if;
  return old;
end;
$$;
comment on function public.guard_copy_delete_active() is
  'R99 (Q9 butir 1): sisi TULIS anti-batal-AKTIF, DELETE copies atas sinyal AKTIF ditolak server (42501). Backstop UI yang menonaktifkan tombol hapus untuk AKTIF.';

drop trigger if exists trg_guard_copy_delete_active on public.copies;
create trigger trg_guard_copy_delete_active
  before delete on public.copies
  for each row execute function public.guard_copy_delete_active();

-- ---------------------------------------------------------------------------
-- 10. settle_signals versi crypto: ganti isi sql/18 (nama + grant sama;
--     CREATE OR REPLACE mempertahankan grant service_role).
--     Mark price dari binance_prices (BUKAN last price, keputusan user
--     19:21 WIB). Basi > 120 detik dilewati per pair (Q14, fail-closed).
--     Satu putaran: kedaluwarsa, aktivasi, penutupan, notifikasi, audit,
--     salinan, recalc. recalc_trader_progress TIDAK berubah
--     (pair-agnostic; memakai profit_usd/r_value tersimpan).
-- ---------------------------------------------------------------------------
create or replace function public.settle_signals()
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_now timestamptz := now();
  v_fresh interval := interval '120 seconds';
  v_activated integer := 0;
  v_wins integer := 0;
  v_losses integer := 0;
  v_expired integer := 0;
  v_failures jsonb := '[]'::jsonb;
  v_stale_pairs text[] := '{}';
  v_sig record;
  v_is_win boolean;
  v_close_price numeric;
  v_profit numeric;
  v_points numeric;
  v_r numeric;
  v_hold integer;
  v_recalc jsonb;
  v_ok boolean;
  v_username text;
  v_title text;
  v_msg_trader text;
  v_msg_copy text;
  v_new public.signals%rowtype;
begin
  -- -------------------------------------------------------------------------
  -- 0. PENDING kedaluwarsa -> EXPIRED (tanpa notifikasi - itu Fase 5).
  --    Audit dicatat; kuota pair pulih otomatis (EXPIRED bukan terbuka).
  -- -------------------------------------------------------------------------
  with expired as (
    update public.signals
    set status = 'EXPIRED',
        closed_at = v_now,
        version = version + 1,
        updated_at = v_now
    where status = 'PENDING'
      and expires_at <= v_now
    returning *
  )
  insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
  select
    trader_id,
    'signal_expire',
    id,
    jsonb_build_object('id', id, 'status', 'PENDING'),
    to_jsonb(expired)
  from expired;
  get diagnostics v_expired = row_count;

  -- -------------------------------------------------------------------------
  -- 1. Aktivasi PENDING -> AKTIF (hanya mark SEGAR <= 120 detik; PENDING
  --    kedaluwarsa sudah diubah di langkah 0 sehingga tidak bisa aktif
  --    lagi). Cabang mengikuti entry_type (Ronde 35): LIMIT - BUY aktif
  --    bila mark <= entry, SELL bila mark >= entry; STOP - BUY aktif
  --    bila mark >= entry, SELL bila mark <= entry.
  -- -------------------------------------------------------------------------
  for v_sig in
    select s.*
    from public.signals s
    join public.binance_prices pr
      on pr.pair = s.pair
     and pr.fetched_at >= v_now - v_fresh
    where s.status = 'PENDING'
      and s.expires_at > v_now
      and (((s.entry_type = 'limit')
            and ((s.direction = 'BUY' and pr.mark_price <= s.entry)
              or (s.direction = 'SELL' and pr.mark_price >= s.entry)))
        or ((s.entry_type = 'stop')
            and ((s.direction = 'BUY' and pr.mark_price >= s.entry)
              or (s.direction = 'SELL' and pr.mark_price <= s.entry))))
    order by s.created_at
    for update of s skip locked
  loop
    v_ok := false;
    begin
      update public.signals
      set status = 'AKTIF',
          activated_at = v_now,
          version = version + 1,
          updated_at = v_now
      where id = v_sig.id
        and status = 'PENDING'
      returning * into v_new;
      if found then
        insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
        values (v_sig.trader_id, 'signal_activate', v_sig.id, to_jsonb(v_sig), to_jsonb(v_new));
        v_ok := true;
      end if;
    exception when others then
      v_failures := v_failures || jsonb_build_object(
        'signal_id', v_sig.id, 'stage', 'activate', 'error', sqlerrm);
    end;
    if v_ok then
      v_activated := v_activated + 1;
    end if;
  end loop;

  -- -------------------------------------------------------------------------
  -- 2. Penutupan AKTIF -> WIN / LOSS (termasuk yang baru diaktifkan di
  --    langkah 1 - putaran ini membaca ulang tabel, jadi sinyal yang baru
  --    AKTIF ikut dievaluasi dengan harga yang sama). Mark price yang
  --    sama tidak bisa menyentuh TP dan SL sekaligus (SL < entry < TP
  --    untuk BUY, TP < entry < SL untuk SELL).
  -- -------------------------------------------------------------------------
  for v_sig in
    select s.*, pr.mark_price as live_price
    from public.signals s
    join public.binance_prices pr
      on pr.pair = s.pair
     and pr.fetched_at >= v_now - v_fresh
    where s.status = 'AKTIF'
      and ((s.direction = 'BUY' and (pr.mark_price >= s.take_profit or pr.mark_price <= s.stop_loss))
        or (s.direction = 'SELL' and (pr.mark_price <= s.take_profit or pr.mark_price >= s.stop_loss)))
    order by s.created_at
    for update of s skip locked
  loop
    v_ok := false;
    begin
      -- Menang bila mark menyentuh TP ke arah trade; kalah bila SL.
      v_is_win := (v_sig.direction = 'BUY' and v_sig.live_price >= v_sig.take_profit)
        or (v_sig.direction = 'SELL' and v_sig.live_price <= v_sig.take_profit);
      v_close_price := case when v_is_win then v_sig.take_profit else v_sig.stop_loss end;

      -- Fail-closed: sinyal crypto tanpa notional tidak bisa dinilai
      -- (profit akan $0 palsu). Sinyal tetap AKTIF + tercatat gagal.
      if v_sig.notional_usdt is null then
        raise exception 'notional_usdt kosong pada sinyal %', v_sig.id;
      end if;

      -- Profit crypto (rencana pasal 3.2 langkah 4): LONG WIN = notional
      -- x (TP - entry) / entry; LONG LOSS = -notional x (entry - SL) /
      -- entry; SHORT cermin. Ditulis sebagai |close - entry| / entry x
      -- notional dengan tanda WIN/LOSS (sama hasilnya karena close =
      -- TP/SL). r_value = profit / risiko (WIN = RR, LOSS = -1).
      -- profit_pips berisi POIN: (close - entry) / ukuran poin entry.
      v_profit := round(
        abs(v_close_price - v_sig.entry)
        / v_sig.entry
        * v_sig.notional_usdt, 2);
      if not v_is_win then
        v_profit := -v_profit;
      end if;
      v_points := round(
        (case when v_sig.direction = 'SELL' then -1 else 1 end)
        * (v_close_price - v_sig.entry)
        / public.crypto_point_size(v_sig.entry), 2);
      v_r := case when v_is_win then
          round(
            abs(v_sig.take_profit - v_sig.entry)
            / nullif(abs(v_sig.entry - v_sig.stop_loss), 0), 4)
        else -1 end;
      v_hold := greatest(0,
        floor(extract(epoch from (v_now - coalesce(v_sig.activated_at, v_sig.created_at))) / 60)
      )::integer;

      update public.signals
      set status = case when v_is_win then 'WIN' else 'LOSS' end,
          close_price = v_close_price,
          profit_usd = v_profit,
          profit_pips = v_points,
          r_value = v_r,
          holding_minutes = v_hold,
          closed_at = v_now,
          version = version + 1,
          updated_at = v_now
      where id = v_sig.id
        and status = 'AKTIF'
      returning * into v_new;

      if found then
        -- Salinan ikut tertutup (frontend membagi dari status sinyal).
        update public.copies
        set status = 'closed'
        where signal_id = v_sig.id and status = 'copied';

        insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
        values (v_sig.trader_id, 'signal_close', v_sig.id, to_jsonb(v_sig), to_jsonb(v_new));

        -- Notifikasi hasil ke trader + penyalin (tipe 'tp_sl' sudah
        -- dipetakan frontend). Pesan memakai @username, bukan nama.
        -- Hasil WIN/LOSS tetap publik (keputusan user).
        select username into v_username
        from public.traders where profile_id = v_sig.trader_id;
        v_username := coalesce(v_username, 'trader');
        v_title := case when v_is_win
          then 'Sinyal mencapai Take Profit'
          else 'Sinyal mencapai Stop Loss' end;
        v_msg_trader := '@' || v_username || ' ' || v_sig.pair || ' ' || v_sig.direction
          || case when v_is_win then ' mencapai Take Profit: +$' else ' mencapai Stop Loss: -$' end
          || to_char(abs(v_profit), 'FM999999990.00')
          || ' (' || case when v_is_win then '+' else '' end
          || to_char(v_r, 'FM999990.00') || 'R).';
        v_msg_copy := '@' || v_username || ' ' || v_sig.pair || ' ' || v_sig.direction
          || ' yang Anda salin'
          || case when v_is_win then ' mencapai Take Profit: +$' else ' mencapai Stop Loss: -$' end
          || to_char(abs(v_profit), 'FM999999990.00')
          || ' (' || case when v_is_win then '+' else '' end
          || to_char(v_r, 'FM999990.00') || 'R).';

        insert into public.notifications (user_id, type, title, message, signal_id)
        values (v_sig.trader_id, 'tp_sl', v_title, v_msg_trader, v_sig.id);

        insert into public.notifications (user_id, type, title, message, signal_id)
        select c.follower_id, 'tp_sl', v_title, v_msg_copy, v_sig.id
        from public.copies c
        where c.signal_id = v_sig.id
          and c.follower_id <> v_sig.trader_id;

        -- Terapkan ke saldo/level trader (gagal -> sinyal tetap AKTIF,
        -- blok exception di bawah mengembalikan subtransaksi ini).
        v_recalc := public.recalc_trader_progress(v_sig.trader_id, v_sig.id);
        if (v_recalc ->> 'ok') <> 'true' then
          raise exception 'recalc gagal: %', (v_recalc ->> 'code');
        end if;

        if v_is_win then
          v_wins := v_wins + 1;
        else
          v_losses := v_losses + 1;
        end if;
        v_ok := true;
      end if;
    exception when others then
      v_failures := v_failures || jsonb_build_object(
        'signal_id', v_sig.id, 'stage', 'close', 'error', sqlerrm);
    end;
  end loop;

  -- -------------------------------------------------------------------------
  -- 3. Pair terbuka yang mark-nya hilang/basi (info, bukan galat).
  -- -------------------------------------------------------------------------
  select coalesce(array_agg(distinct s.pair), '{}'::text[])
  into v_stale_pairs
  from public.signals s
  left join public.binance_prices pr
    on pr.pair = s.pair
   and pr.fetched_at >= v_now - v_fresh
  where s.status in ('PENDING', 'AKTIF')
    and pr.pair is null;

  insert into public.settlement_runs (summary)
  values (jsonb_build_object(
    'ok', true,
    'market', 'crypto',
    'run_at', v_now,
    'activated', v_activated,
    'wins', v_wins,
    'losses', v_losses,
    'expired', v_expired,
    'stale_pairs', to_jsonb(v_stale_pairs),
    'failures', v_failures
  ));

  return jsonb_build_object(
    'ok', true,
    'market', 'crypto',
    'run_at', v_now,
    'activated', v_activated,
    'wins', v_wins,
    'losses', v_losses,
    'expired', v_expired,
    'stale_pairs', to_jsonb(v_stale_pairs),
    'failures', v_failures
  );
end;
$func$;

-- Hak eksekusi: HANYA service_role (Edge Function). JANGAN beri grant ke
-- anon/authenticated - fungsi ini menulis saldo/level semua trader.
-- (CREATE OR REPLACE mempertahankan grant sql/18; ditegaskan ulang di
-- sini supaya file ini berdiri sendiri.)
revoke execute on function public.settle_signals() from public;
grant execute on function public.settle_signals() to service_role;

-- ---------------------------------------------------------------------------
-- 11. Grant baca klien untuk binance_prices + crypto_pairs (R98 menunda
--     ini ke R99; keduanya data referensi publik Binance). RLS aktif di
--     kedua tabel sejak sql/42; tanpa policy + grant, REST klien
--     mengembalikan 0 baris. Tulis tetap service_role saja (tidak ada
--     grant INSERT/UPDATE/DELETE ke anon/authenticated).
--     crypto_price() tetap server-only (service_role, sql/42).
-- ---------------------------------------------------------------------------
create policy binance_prices_read_all on public.binance_prices
  for select using (true);
create policy crypto_pairs_read_all on public.crypto_pairs
  for select using (true);
grant select on public.binance_prices to anon, authenticated;
grant select on public.crypto_pairs to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 12. Feed forex dimatikan: unschedule dua cron forex. Blok DO guard
--     (cermin sql/42): di scratch pg_cron tidak ada -> dilewati +
--     NOTICE, bukan error. Di live job dihapus; fetch-binance-1min
--     (sql/42) TIDAK disentuh. Edge Function fetch-prices/fetch-gold
--     dibiarkan ter-deploy tanpa pemanggil; tabel prices forex
--     dibiarkan (dorman).
-- ---------------------------------------------------------------------------
do $do$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'fetch-prices-15min') then
      perform cron.unschedule('fetch-prices-15min');
      raise notice 'cron fetch-prices-15min dimatikan (R99: feed forex off)';
    end if;
    if exists (select 1 from cron.job where jobname = 'fetch-gold-1min') then
      perform cron.unschedule('fetch-gold-1min');
      raise notice 'cron fetch-gold-1min dimatikan (R99: feed forex off)';
    end if;
  else
    raise notice 'pg_cron tidak tersedia - unschedule forex dilewati (lingkungan scratch?)';
  end if;
end
$do$;

-- Verifikasi (jalankan terpisah, sesudah apply file ini):
-- select column_name from information_schema.columns where table_name = 'signals_public' order by ordinal_position; -- harus 29 kolom
-- select proname, pg_get_function_identity_arguments(oid) from pg_proc where proname in ('create_signal','update_signal','copy_signal','find_duplicate_original','settle_signals','is_allowed_pair');
--   -- create_signal/update_signal/copy_signal overload lama HARUS hilang (hanya 1 baris tiap nama)
-- select * from public.crypto_price('BTCUSDT'); -- service_role saja
-- select jobname from cron.job; -- TIDAK ADA fetch-prices-15min / fetch-gold-1min; ADA fetch-binance-1min

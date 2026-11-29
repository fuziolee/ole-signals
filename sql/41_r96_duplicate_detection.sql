-- ============================================================================
-- OLE Signals: 41_r96_duplicate_detection.sql
-- Ronde 96 (diputuskan user 2026-11-30 00:17-00:20 WIB, diskusi + revisi
-- aturan anti-duplikasi blueprint §5): deteksi duplikat sinyal dua lapis,
-- TANPA eskalasi apa pun (tanpa peringatan, tanpa jeda posting, tanpa hapus
-- sinyal, tanpa blokir akun).
--
-- ATURAN:
--   Lapis A (cocok dekat, 7 kriteria): pair sama, arah sama, entry sama
--   (toleransi 5 pips forex / $1 XAUUSD), SL sama, TP sama, LOT SAMA,
--   diposting <= 24 jam setelah aslinya, asli masih terbuka
--   (PENDING/AKTIF). Yang diposting duluan = aslinya.
--   Lapis B (fuzzy copy, 24 jam juga): jarak SL dari entry sama (+-5 pips),
--   jarak TP dari entry sama (+-5 pips), RR sama (selisih <= 0,2), pair +
--   arah sama, diposting setelah aslinya. Ubah lot saja tidak menghapus
--   tanda. (Toleransi lapis B dibaca literal "+-5 pips": XAUUSD $0,50,
--   lebih ketat dari tolA $1; lihat plan R96 pasal 7b.)
--   Berlaku juga duplikat diri sendiri. Edit PENDING yang menciptakan
--   kemiripan ikut dideteksi (flag dihitung ulang tiap edit; CLEAR bila
--   tidak cocok lagi).
--   Sinyal tertandai: label "Mirip sinyal @username", TIDAK dihitung ke
--   level/R/statistik/leaderboard (server: sql/18 sudah mengecualikan,
--   cabang dormant; klien: computeStats), TIDAK BOLEH disalin (tombol
--   hilang + copy_signal menolak kode 'duplicate' + trigger backstop),
--   salinan lama ikut DICABUT + penyalin DIBERI TAHU (notifikasi generik
--   tipe 'dupflag', tanpa pair/arah/entry).
--   Notifikasi ke trader ASLI saat sinyalnya dijiplak (tipe 'dupflag').
--
-- ISI FILE INI:
--   1. Helper baru find_duplicate_original (STABLE, tanpa grant public).
--   2. View signals_public: salinan sql/40 + kolom duplicate_of_username.
--   3. create_signal: salinan sql/36 + deteksi 7d + notifikasi asli 10b.
--   4. update_signal: salinan sql/38 + deteksi ulang + pencabutan salinan.
--   5. copy_signal: salinan sql/35 + penolakan 'duplicate' (langkah 4b).
--   6. Trigger guard_copy_duplicate (backstop INSERT copies langsung).
-- TIDAK diubah: sql/18 (cabang duplikat sudah ada), signal_locked_for /
-- guard_copy_locked (sql/30), cancel_signal (sql/39), signal_to_jsonb.
-- JANGAN terapkan ulang sql/03, 22, 23, 26, 28, 30, 34, 35, 36, 37, 38,
-- 39, 40 sesudah file ini. **41 menggantikan create_signal dari 36,
-- update_signal dari 38, copy_signal dari 35, view dari 40.**
-- TIDAK ADA data seed, TIDAK ADA kunci/password di file ini.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Deteksi duplikat dua lapis. Mengembalikan id sinyal ASLI (paling dulu
--    diposting) atau NULL bila tidak ada yang cocok. Hanya sinyal terbuka
--    (PENDING/AKTIF) dalam 24 jam terakhir yang bisa jadi aslinya.
--    STABLE; hanya dipanggil dari RPC SECURITY DEFINER (tanpa grant public).
-- ---------------------------------------------------------------------------
create or replace function public.find_duplicate_original(
  p_pair text,
  p_direction text,
  p_entry numeric,
  p_stop_loss numeric,
  p_take_profit numeric,
  p_lot numeric,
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
      -- Lapis A: cocok dekat (entry/SL/TP dalam toleransi + lot sama).
      (abs(o.entry - p_entry) <= case when p_pair = 'XAUUSD' then 1.0 else 5 * public.pip_size(p_pair) end
       and abs(o.stop_loss - p_stop_loss) <= case when p_pair = 'XAUUSD' then 1.0 else 5 * public.pip_size(p_pair) end
       and abs(o.take_profit - p_take_profit) <= case when p_pair = 'XAUUSD' then 1.0 else 5 * public.pip_size(p_pair) end
       and o.lot_size = p_lot)
      or
      -- Lapis B: bentuk sama (jarak SL/TP dari entry + RR sama).
      (abs(abs(o.entry - o.stop_loss) - abs(p_entry - p_stop_loss)) <= 5 * public.pip_size(p_pair)
       and abs(abs(o.take_profit - o.entry) - abs(p_take_profit - p_entry)) <= 5 * public.pip_size(p_pair)
       and abs(abs(o.take_profit - o.entry) / nullif(abs(o.entry - o.stop_loss), 0)
             - abs(p_take_profit - p_entry) / nullif(abs(p_entry - p_stop_loss), 0)) <= 0.2)
    )
  order by o.created_at asc, o.id asc
  limit 1;
$func$;
comment on function public.find_duplicate_original(text, text, numeric, numeric, numeric, numeric, uuid) is
  'R96: deteksi duplikat dua lapis (§5). Lapis A: entry/SL/TP dalam toleransi (5 pips forex / $1 XAUUSD) + lot sama. Lapis B: jarak SL/TP dari entry sama (+-5 pips) + RR sama (+-0,2). Jendela 24 jam, asli harus terbuka; paling dulu = aslinya.';

revoke execute on function public.find_duplicate_original(text, text, numeric, numeric, numeric, numeric, uuid) from public;

-- ---------------------------------------------------------------------------
-- 2. View signals_public: salinan sql/40 + kolom duplicate_of_username.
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
  ot.username as duplicate_of_username
from public.signals s
left join public.signals osig on osig.id = s.duplicate_of
left join public.traders ot on ot.profile_id = osig.trader_id
where s.status not in ('CANCELLED', 'EXPIRED') or s.trader_id = auth.uid()
  or exists (select 1 from public.copies c where c.signal_id = s.id and c.follower_id = auth.uid());
comment on view public.signals_public is
  'R84: SATU-SATUNYA jalur baca sinyal untuk klien (anon + authenticated). Entry/SL/TP/lot/entry_type di-NULL-kan untuk sinyal terkunci L5+ (PENDING/AKTIF via signal_locked_for; CANCELLED/EXPIRED via redaksi S1b bila pembaca bukan pemilik/subscriber aktif); CANCELLED dan EXPIRED disembunyikan kecuali milik sendiri atau pernah disalin pembaca. Baca tabel mentah dicabut (revoke di sql/30). R96: kolom duplicate_of_username (username trader asli sinyal duplikat, join lewat duplicate_of; ditambahkan di AKHIR daftar select karena CREATE OR REPLACE VIEW tidak boleh menyisipkan kolom di tengah).';

-- ---------------------------------------------------------------------------
-- 3. create_signal: salinan sql/36 + deteksi 7d + notifikasi asli 10b.
-- ---------------------------------------------------------------------------
create or replace function public.create_signal(
  p_pair text,
  p_direction text,
  p_entry numeric,
  p_stop_loss numeric,
  p_take_profit numeric,
  p_lot numeric,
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
  v_entry_type text;
  v_price numeric;
  v_dist_usd numeric;
  v_dup_id uuid;
  v_orig_trader_id uuid;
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
  -- bukan saldo simulasi aktual. ref tidak pernah turun (hanya naik
  -- ikut level); saldo simulasi yang naik/turun tidak memengaruhi
  -- batas risiko per trade.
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
  --    diurutkan di atas semua angka). PERHATIAN: untuk tipe numeric,
  --    NaN SAMA DENGAN dirinya sendiri ('NaN'::numeric =
  --    'NaN'::numeric adalah true), jadi uji `x <> x` TIDAK menangkap
  --    NaN, terbukti T-11 gagal 23 Nov 2026. Uji yang benar:
  --    `x = 'NaN'::numeric`. (Lewat API REST JSON NaN tidak bisa
  --    sampai ke sini, JSON mengubahnya jadi null, tapi pertahanan
  --    ini menutup jalur SQL langsung.)
  if p_entry is null or p_entry = 'NaN'::numeric
     or p_stop_loss is null or p_stop_loss = 'NaN'::numeric
     or p_take_profit is null or p_take_profit = 'NaN'::numeric
     or p_entry <= 0 or p_stop_loss <= 0 or p_take_profit <= 0 then
    return public.api_error(
      'invalid', 'Entry, stop loss, dan take profit harus lebih dari 0.'
    );
  end if;
  if p_lot is null or p_lot = 'NaN'::numeric or p_lot <= 0 then
    return public.api_error('invalid', 'Lot harus lebih dari 0.');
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

  -- 7. Risiko maksimal 1% SALDO ACUAN LEVEL per trade (AC-EDIT-03,
  --    diubah Ronde 35, dulu 1% saldo simulasi aktual).
  --    Risiko > 1% adalah LARANGAN posting (§5), bukan penurunan level.
  if v_ref_balance is null or v_ref_balance <= 0 then
    return public.api_error(
      'risk', 'Saldo acuan level tidak tersedia untuk memposting sinyal.'
    );
  end if;
  v_risk_usd := abs(p_entry - p_stop_loss) * p_lot
    * public.contract_size(p_pair) * public.quote_to_usd(p_pair);
  if v_risk_usd is null then
    return public.api_error(
      'invalid',
      'Harga konversi untuk ' || p_pair || ' belum tersedia. Coba lagi sebentar.'
    );
  end if;
  if v_risk_usd / v_ref_balance > 0.01 then
    return public.api_error(
      'risk',
      'Risiko trade ini melebihi 1% saldo acuan level (maks. 1% per trade). '
      || 'Perkecil lot atau perketat stop loss.'
    );
  end if;

  -- 7b. Jenis entry (Ronde 35): disimpulkan dari entry vs harga live
  --     saat posting, BUY di atas harga = stop, di bawah = limit
  --     (sama persis = limit); SELL sebaliknya. Tanpa harga di tabel
  --     prices, fallback 'limit' (settlement mengaktifkan saat harga
  --     masuk, dengan cabang limit).
  select price into v_price from public.prices where pair = p_pair;
  v_entry_type := public.infer_entry_type(p_direction, p_entry, v_price);

  -- 7c. Jarak entry PENDING MIN $2 (Ronde 60, koreksi user 27 Nov 2026,
  --     pembalikan R59): entry tidak boleh KURANG dari $2 (lot acuan
  --     TETAP 0,01) dari harga live saat posting, STOP maupun LIMIT.
  --     Batas >= $2,00 lolos; < $2,00 ditolak (kode 'distance' -> 422).
  --     Tanpa harga di tabel prices, posting DITOLAK (fail-closed,
  --     cermin pola cek risiko di langkah 7: v_risk_usd null ->
  --     'invalid'), jarak tidak bisa diverifikasi tanpa harga. Harga
  --     BASI (fetcher telat) tetap dipakai apa adanya, sama seperti
  --     inferensi entry_type di 7b; gate basi 30 menit hanya berlaku
  --     di settlement (sql/18), bukan di posting. Sinyal PENDING yang
  --     sudah ada TIDAK disentuh aturan ini (tidak ada UPDATE ke
  --     signals di file ini), aturan hanya berjalan di create/update.
  v_dist_usd := public.pending_entry_distance_usd(p_pair, p_entry, v_price);
  if v_dist_usd is null then
    return public.api_error(
      'invalid',
      'Harga ' || p_pair || ' belum tersedia. Coba lagi sebentar.'
    );
  end if;
  if v_dist_usd < 2.00 then
    return public.api_error(
      'distance',
      'Entry terlalu dekat dengan harga sekarang (min $2). Jauhkan entry dari harga saat ini.'
    );
  end if;

  -- 7d. Deteksi duplikat dua lapis (Ronde 96, §5): cocok-dekat (lapis A)
  --     atau bentuk sama (lapis B) dengan sinyal terbuka lain dalam 24
  --     jam terakhir. Bila cocok, sinyal baru ditandai (duplicate_of +
  --     duplicate_flagged) tapi tetap dibuat dan tetap tampil berlabel;
  --     TANPA eskalasi (tanpa peringatan, jeda, hapus, blokir).
  v_dup_id := public.find_duplicate_original(
    p_pair, p_direction, p_entry, p_stop_loss, p_take_profit, p_lot, null);

  -- 8. Simpan. Jam server (created_at/expires_at default now() + 3 hari).
  insert into public.signals
    (trader_id, pair, direction, entry, stop_loss, take_profit, lot_size,
     entry_type, idempotency_key, duplicate_of, duplicate_flagged)
  values
    (v_actor, p_pair, p_direction, p_entry, p_stop_loss, p_take_profit,
     p_lot, v_entry_type, p_idempotency_key, v_dup_id, (v_dup_id is not null))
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
-- 4. update_signal: salinan sql/38 + deteksi ulang + pencabutan salinan.
-- ---------------------------------------------------------------------------
create or replace function public.update_signal(
  p_signal_id uuid,
  p_pair text,
  p_direction text,
  p_entry numeric,
  p_stop_loss numeric,
  p_take_profit numeric,
  p_lot numeric,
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
  v_price numeric;
  v_dist_usd numeric;
  v_entry_type text;
  v_dup_id uuid;
  v_orig_trader_id uuid;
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
  if p_lot is null or p_lot = 'NaN'::numeric or p_lot <= 0 then
    return public.api_error('invalid', 'Lot harus lebih dari 0.');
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
  v_risk_usd := abs(p_entry - p_stop_loss) * p_lot
    * public.contract_size(p_pair) * public.quote_to_usd(p_pair);
  if v_risk_usd is null then
    return public.api_error(
      'invalid',
      'Harga konversi untuk ' || p_pair || ' belum tersedia. Coba lagi sebentar.'
    );
  end if;
  if v_risk_usd / v_ref_balance > 0.01 then
    return public.api_error(
      'risk',
      'Risiko trade ini melebihi 1% saldo acuan level (maks. 1% per trade). '
      || 'Perkecil lot atau perketat stop loss.'
    );
  end if;

  -- AC-EDIT-07: bila entry baru sudah tersentuh harga saat ini, sinyal
  -- langsung menjadi AKTIF dan terkunci.
  -- Ronde 35: jenis entry disimpulkan ulang dari entry baru vs harga saat
  -- ini (infer_entry_type) dan cabang sentuhan mengikuti jenisnya:
  -- LIMIT: BUY harga <= entry, SELL harga >= entry; STOP: BUY harga
  -- >= entry, SELL harga <= entry. Bila tidak ada harga di tabel prices,
  -- sinyal tetap PENDING dan settlement akan mengaktifkannya saat harga
  -- masuk.
  select price into v_price from public.prices where pair = p_pair;
  v_entry_type := public.infer_entry_type(p_direction, p_entry, v_price);

  -- 7c. Jarak entry PENDING MIN $2 (Ronde 60, koreksi user 27 Nov 2026,
  --     pembalikan R59): edit entry PENDING dicek ulang terhadap harga
  --     saat edit, aturan yang sama seperti create (lot acuan tetap
  --     0,01; >= $2,00 lolos; < $2,00 ditolak kode 'distance' -> 422;
  --     tanpa harga DITOLAK fail-closed seperti di create). Pengecekan
  --     ini diletakkan SEBELUM blok sentuhan AC-EDIT-07. Konsekuensi
  --     pembalikan: edit ke entry == harga persis kini DITOLAK (jarak
  --     $0 < $2), jadi edit TIDAK PERNAH lagi mengaktifkan langsung.
  --     Blok sentuhan di bawah tetap ada di kode tapi tidak terjangkau
  --     lewat edit; settlement (sql/18) tetap mengaktifkan PENDING
  --     normal saat harga menyentuh entry. Sinyal PENDING lama (dibuat
  --     sebelum aturan ini) tetap bisa diedit, tapi editnya harus
  --     memenuhi jarak min $2.
  v_dist_usd := public.pending_entry_distance_usd(p_pair, p_entry, v_price);
  if v_dist_usd is null then
    return public.api_error(
      'invalid',
      'Harga ' || p_pair || ' belum tersedia. Coba lagi sebentar.'
    );
  end if;
  if v_dist_usd < 2.00 then
    return public.api_error(
      'distance',
      'Entry terlalu dekat dengan harga sekarang (min $2). Jauhkan entry dari harga saat ini.'
    );
  end if;
  if v_price is not null then
    if (v_entry_type = 'limit'
        and ((p_direction = 'BUY' and v_price <= p_entry)
          or (p_direction = 'SELL' and v_price >= p_entry)))
       or (v_entry_type = 'stop'
        and ((p_direction = 'BUY' and v_price >= p_entry)
          or (p_direction = 'SELL' and v_price <= p_entry))) then
      v_new_status := 'AKTIF';
    end if;
  end if;

  -- Ronde 96: deteksi duplikat dihitung ulang tiap edit (cermin langkah
  -- 7d create_signal). Bila cocok, flag ditulis ulang di UPDATE di bawah;
  -- bila tidak cocok lagi, flag DIBERSIHKAN (duplicate_of NULL).
  v_dup_id := public.find_duplicate_original(
    p_pair, p_direction, p_entry, p_stop_loss, p_take_profit, p_lot, p_signal_id);

  -- Simpan. created_at / expires_at TIDAK disentuh: masa kedaluwarsa 3 hari
  -- tetap dihitung sejak pertama diposting (AC-EDIT-05 / BUG-2).
  update public.signals set
    pair = p_pair,
    direction = p_direction,
    entry = p_entry,
    stop_loss = p_stop_loss,
    take_profit = p_take_profit,
    lot_size = p_lot,
    entry_type = v_entry_type,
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
-- 5. copy_signal: salinan sql/35 + penolakan 'duplicate' (langkah 4b).
-- ---------------------------------------------------------------------------
create or replace function public.copy_signal(p_signal_id uuid, p_lot numeric default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid;
  v_trader_id uuid;
  v_status text;
  v_lot_source numeric;
  v_lot numeric;
  v_copy public.copies%rowtype;
  v_dup_flagged boolean;
begin
  -- 1. Login.
  v_actor := auth.uid();
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;

  -- 2. Sinyal ada (tanpa lock_trader_progress, itu kunci tulis trader;
  --    salinan adalah tulis follower).
  select s.trader_id, s.status, s.lot_size, s.duplicate_flagged
    into v_trader_id, v_status, v_lot_source, v_dup_flagged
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
        'lot_size', v_copy.lot_size, 'status', v_copy.status,
        'created_at', v_copy.created_at
      )
    );
  end if;

  -- 6. Lot: NULL -> pakai lot sinyal sumber; bila diisi, tolak NaN/<=0.
  --    (Pola sql/28:199, NaN lolos dari perbandingan `<= 0`, jadi uji
  --    `= 'NaN'::numeric` eksplisit; `x <> x` TIDAK menangkap NaN.)
  if p_lot is null then
    v_lot := v_lot_source;
  else
    if p_lot = 'NaN'::numeric or p_lot <= 0 then
      return public.api_error('invalid', 'Lot harus lebih dari 0.');
    end if;
    v_lot := p_lot;
  end if;

  -- 7. Tulis (balapan dua request: on conflict do nothing, lalu baca
  --    barisnya, yang kalah balapan mendapat duplicate idempoten).
  insert into public.copies (follower_id, signal_id, lot_size)
  values (v_actor, p_signal_id, v_lot)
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
      'lot_size', v_copy.lot_size, 'status', v_copy.status,
      'created_at', v_copy.created_at
    )
  );
end;
$func$;
comment on function public.copy_signal(uuid, numeric) is
  'R73 (Fase 5, iris 1): SATU-SATUNYA jalur salin sinyal untuk klien. Cek berurutan: login, sinyal ada, PENDING, tidak terkunci (helper sql/30, kode locked), duplikat idempoten, lot valid (NULL = lot sumber). Salin sendiri diizinkan.';

-- ---------------------------------------------------------------------------
-- Hak eksekusi RPC: hanya pengguna login (authenticated). Publik anon
-- tidak boleh memanggil fungsi tulis (pola sql/03:895-896, fungsi BARU,
-- grant lama tidak berlaku otomatis).
-- ---------------------------------------------------------------------------
revoke execute on function public.copy_signal(uuid, numeric) from public;
grant execute on function public.copy_signal(uuid, numeric) to authenticated;

-- ---------------------------------------------------------------------------
-- Cabut insert langsung ke copies dari klien (cermin R61 yang mencabut
-- SELECT `signals`). RPC SECURITY DEFINER di atas tetap jalan; select +
-- delete (uncopy) tetap. Policy `copies_insert_own` (02_rls.sql) tetap
-- ada sebagai defense in depth, tapi tanpa grant INSERT ia tidak lagi
-- memberi jalur tulis apa pun.
-- ---------------------------------------------------------------------------
revoke insert on public.copies from authenticated;

-- ---------------------------------------------------------------------------
-- 6. Backstop tulis: INSERT copies atas sinyal tertandai duplikat ditolak
--    server (42501), cermin guard_copy_locked (sql/30). RPC copy_signal
--    sudah menolak lebih dulu (kode 'duplicate'); trigger ini menutup jalur
--    insert langsung bila grant INSERT suatu hari dikembalikan.
-- ---------------------------------------------------------------------------
create or replace function public.guard_copy_duplicate()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_flagged boolean;
begin
  select s.duplicate_flagged into v_flagged
  from public.signals s where s.id = new.signal_id;
  -- Sinyal tidak ada: biarkan FK yang menolak (bukan urusan trigger ini).
  if v_flagged is null then
    return new;
  end if;
  if v_flagged then
    raise exception 'Sinyal ditandai duplikat dan tidak bisa disalin.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;
comment on function public.guard_copy_duplicate() is
  'R96: sisi TULIS anti-duplikat, INSERT copies atas sinyal tertandai duplikat ditolak server (42501). Backstop RPC copy_signal (cermin guard_copy_locked sql/30).';

drop trigger if exists trg_guard_copy_duplicate on public.copies;
create trigger trg_guard_copy_duplicate
  before insert on public.copies
  for each row execute function public.guard_copy_duplicate();

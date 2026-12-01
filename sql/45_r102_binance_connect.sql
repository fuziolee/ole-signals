-- sql/45_r102_binance_connect.sql
-- Ronde 102 - Hubungkan Binance (testnet). Bagian 2 + 3 dari 3.
-- (1) menu Binance + form Hubungkan (client, js/app.js).
-- (2) penyimpanan key di Supabase Vault + fetch leverageBracket
--     (Edge Function binance-connect) + registry max_leverage.
-- (3) enforcement maks leverage per pair di create_signal /
--     update_signal (cek 7c2, persis sesudah guard likuidasi 7c).
--
-- Asumsi: ekstensi Vault SUDAH AKTIF di Supabase (default pada
-- proyek Supabase). Bila belum, apply gagal jelas di langkah
-- save_binance_key (bukan diam-diam). JANGAN jalankan di live
-- sebelum parent memverifikasi Vault aktif.
-- create_signal + update_signal disalin LENGKAP dari sql/43
-- (byte-diff: hanya 16 baris tambahan tiap fungsi - 1 declare
-- + 15 blok 7c2). copy_signal / settle_signals / view TIDAK
-- berubah (tetap di sql/43).
-- Testnet-only (Q6/Q19): environment dikunci 'testnet'; TIDAK
-- ada jalur simpan key akun asli di ronde ini.

-- ===========================================================================
-- 1. Tabel binance_connections - status koneksi per follower.
--    Nilai key/secret TIDAK PERNAH disimpan di sini, hanya ID
--    secret Vault (uuid). RLS: SELECT owner-only; tulis HANYA
--    lewat RPC SECURITY DEFINER (tanpa policy tulis).
-- ===========================================================================
create table if not exists public.binance_connections (
  follower_id uuid primary key references public.profiles(id) on delete cascade,
  api_key_secret_id uuid,
  api_secret_secret_id uuid,
  environment text not null default 'testnet' check (environment = 'testnet'),
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.binance_connections enable row level security;

drop policy if exists binance_connections_select_own on public.binance_connections;
create policy binance_connections_select_own on public.binance_connections
  for select using (follower_id = auth.uid());

revoke all on public.binance_connections from anon;
grant select on public.binance_connections to authenticated;

-- ===========================================================================
-- 2. RPC save_binance_key - simpan key ke Vault (dipanggil Edge
--    Function binance-connect SETELAH verifikasi ke testnet lolos;
--    jangan panggil langsung dari client tanpa verifikasi).
-- ===========================================================================
create or replace function public.save_binance_key(
  p_api_key text,
  p_api_secret text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_old public.binance_connections%rowtype;
  v_key_id uuid;
  v_secret_id uuid;
begin
  -- 0. Harus login.
  if v_actor is null then
    return public.api_error('notloggedin', 'Harus login.');
  end if;
  -- 1. Validasi bentuk: panjang wajar + tanpa spasi di dalam.
  if p_api_key is null or p_api_secret is null
    or char_length(p_api_key) < 10 or char_length(p_api_key) > 200
    or char_length(p_api_secret) < 10 or char_length(p_api_secret) > 200
    or p_api_key like '% %' or p_api_secret like '% %' then
    return public.api_error('invalid', 'API key atau secret tidak valid.');
  end if;
  -- 2. Hapus secret lama bila sudah pernah terhubung (rotasi).
  select * into v_old from public.binance_connections
  where follower_id = v_actor;
  if found then
    if v_old.api_key_secret_id is not null then
      perform vault.delete_secret(v_old.api_key_secret_id);
    end if;
    if v_old.api_secret_secret_id is not null then
      perform vault.delete_secret(v_old.api_secret_secret_id);
    end if;
  end if;
  -- 3. Simpan ke Vault (satu secret per nilai, nama per user).
  select vault.create_secret(p_api_key, 'binance_api_key_' || v_actor::text, null)
  into v_key_id;
  select vault.create_secret(p_api_secret, 'binance_api_secret_' || v_actor::text, null)
  into v_secret_id;
  -- 4. Upsert baris status (nilai key TIDAK PERNAH disimpan di sini).
  insert into public.binance_connections
    (follower_id, api_key_secret_id, api_secret_secret_id, environment, connected_at, updated_at)
  values (v_actor, v_key_id, v_secret_id, 'testnet', now(), now())
  on conflict (follower_id) do update set
    api_key_secret_id = excluded.api_key_secret_id,
    api_secret_secret_id = excluded.api_secret_secret_id,
    environment = 'testnet',
    connected_at = excluded.connected_at,
    updated_at = now();
  return jsonb_build_object('ok', true, 'connected', true, 'environment', 'testnet');
end;
$func$;

revoke all on function public.save_binance_key(text, text) from public;
grant execute on function public.save_binance_key(text, text) to authenticated;

-- ===========================================================================
-- 3. RPC disconnect_binance - putuskan: hapus secret Vault + baris.
--    Idempotent (memanggil dua kali tetap ok).
-- ===========================================================================
create or replace function public.disconnect_binance()
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_old public.binance_connections%rowtype;
begin
  if v_actor is null then
    return public.api_error('notloggedin', 'Harus login.');
  end if;
  select * into v_old from public.binance_connections
  where follower_id = v_actor;
  if found then
    if v_old.api_key_secret_id is not null then
      perform vault.delete_secret(v_old.api_key_secret_id);
    end if;
    if v_old.api_secret_secret_id is not null then
      perform vault.delete_secret(v_old.api_secret_secret_id);
    end if;
    delete from public.binance_connections where follower_id = v_actor;
  end if;
  return jsonb_build_object('ok', true, 'connected', false);
end;
$func$;

revoke all on function public.disconnect_binance() from public;
grant execute on function public.disconnect_binance() to authenticated;

-- ===========================================================================
-- 4. create_signal + update_signal - salinan lengkap sql/43 dengan
--    cek 7c2 (maks leverage Binance per pair) sesudah guard 7c.
-- ===========================================================================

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
  v_max_leverage int;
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

  -- 7c2. Maks leverage Binance per pair (R102, perintah user
  --      2026-12-01 07:48): dari registry crypto_pairs
  --      (leverageBracket, tier pertama). NULL = belum diketahui
  --      (belum ada yang menghubungkan key) -> lolos (fail-open);
  --      guard likuidasi 7c tetap jalan.
  select max_leverage into v_max_leverage
  from public.crypto_pairs where symbol = p_pair;
  if v_max_leverage is not null and p_leverage > v_max_leverage then
    return public.api_error(
      'maxleverage',
      'Maks leverage ' || p_pair || ' ' || v_max_leverage
      || 'x. Turunkan leverage.'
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
  v_max_leverage int;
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

  -- 7c2. Maks leverage Binance per pair (R102, perintah user
  --      2026-12-01 07:48): dari registry crypto_pairs
  --      (leverageBracket, tier pertama). NULL = belum diketahui
  --      (belum ada yang menghubungkan key) -> lolos (fail-open);
  --      guard likuidasi 7c tetap jalan.
  select max_leverage into v_max_leverage
  from public.crypto_pairs where symbol = p_pair;
  if v_max_leverage is not null and p_leverage > v_max_leverage then
    return public.api_error(
      'maxleverage',
      'Maks leverage ' || p_pair || ' ' || v_max_leverage
      || 'x. Turunkan leverage.'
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

-- ============================================================================
-- OLE Signals: 75_r141_email_change.sql
-- R141 backend ubah email satu layar model Binance + kata sandi saat
-- ini. Preview UI ?v=187 disetujui user 2026-12-14.
--
-- ATURAN:
--   Ambil kode: JWT + kata sandi saat ini diverifikasi server di Edge
--   Function wallet-email yang sudah ada, kode 6 digit dikirim ke
--   email BARU lewat Gmail SMTP existing. Kode tersimpan hash, sekali
--   pakai, kedaluwarsa 15 menit, maks 5 percobaan.
--   Kirim: kata sandi diverifikasi lagi + kode diklaim atomik, email
--   Auth diubah server-side terkonfirmasi langsung, sesi perangkat
--   lain dikeluarkan, sesi ini tetap.
--   Sesudah berubah: penarikan terkunci 24 jam lewat kunci yang sama
--   dengan wallet (wallet_security.withdraw_locked_until, pemeriksa
--   tunggal wallet_withdrawal_block; penarikan belum dibangun, kunci
--   ini yang dipakai ronde penarikan), notifikasi aplikasi + email
--   ke email lama berisi Ini bukan saya pola wallet (bekukan
--   penarikan, keluarkan sesi lain, wajib ganti kata sandi).
--   Email baru yang sudah dipakai akun lain ditolak dengan pesan
--   umum, tidak membocorkan kepemilikan. Akun beku tidak bisa ubah
--   email, supaya jalur buka beku tidak bisa dialihkan.
--   Gagal di tengah tidak setengah berubah: klaim berlease, email
--   Auth yang sudah berubah dikenali saat pengulangan, finalisasi
--   idempoten.
--
-- TERAPKAN SETELAH 74. Idempotent. Tidak ada rahasia di file ini.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Permintaan ubah email. Kode mentah TIDAK disimpan, hanya hash
--    berkait pengguna + email baru.
-- ---------------------------------------------------------------------------
create table if not exists public.email_change_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  old_email text not null,
  new_email text not null,
  code_hash text not null,
  status text not null default 'pending'
    check (status in ('pending', 'claimed', 'completed', 'cancelled')),
  attempts integer not null default 0,
  expires_at timestamptz not null,
  claimed_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);
comment on table public.email_change_requests is
  'Permintaan ubah email R141: kode hash sekali pakai 15 menit maks 5 percobaan, klaim berlease, finalisasi idempoten. Hanya RPC service_role.';
create index if not exists email_change_requests_user_idx
  on public.email_change_requests (user_id, created_at desc);
alter table public.email_change_requests enable row level security;
grant select, insert, update, delete on public.email_change_requests to service_role;

-- Batas laju per pengguna untuk ambil kode dan kirim. Dihitung
-- sebelum verifikasi kata sandi di Edge Function, supaya tebakan
-- kata sandi paralel ikut tertahan.
create table if not exists public.email_change_rate_limits (
  user_id uuid not null references public.profiles (id) on delete cascade,
  action text not null check (action in ('request', 'confirm')),
  window_started_at timestamptz not null default now(),
  attempt_count integer not null default 0,
  primary key (user_id, action)
);
comment on table public.email_change_rate_limits is
  'Batas laju ubah email R141 per pengguna per jam. Hanya RPC service_role.';
alter table public.email_change_rate_limits enable row level security;
grant select, insert, update, delete on public.email_change_rate_limits to service_role;

create or replace function public.consume_email_change_attempt(
  p_user_id uuid,
  p_action text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_limit integer := case p_action when 'request' then 5 when 'confirm' then 10 end;
  v_count integer;
  v_window timestamptz;
begin
  if v_limit is null then
    return jsonb_build_object('ok', false, 'code', 'invalid',
      'message', 'Jenis permintaan tidak dikenal.');
  end if;
  insert into public.email_change_rate_limits (user_id, action, window_started_at, attempt_count)
  values (p_user_id, p_action, now(), 1)
  on conflict (user_id, action) do update
  set attempt_count = case
        when public.email_change_rate_limits.window_started_at <= now() - interval '1 hour'
        then 1
        else public.email_change_rate_limits.attempt_count + 1 end,
      window_started_at = case
        when public.email_change_rate_limits.window_started_at <= now() - interval '1 hour'
        then now()
        else public.email_change_rate_limits.window_started_at end
  returning attempt_count, window_started_at into v_count, v_window;
  if v_count > v_limit then
    return jsonb_build_object('ok', false, 'code', 'rate_limited',
      'message', 'Terlalu banyak percobaan. Coba lagi nanti.',
      'retry_after', v_window + interval '1 hour');
  end if;
  return jsonb_build_object('ok', true, 'code', 'ok');
end;
$func$;
revoke execute on function public.consume_email_change_attempt(uuid, text) from public;
grant execute on function public.consume_email_change_attempt(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Buat permintaan. service_role SAJA: Edge Function sudah
--    memverifikasi JWT + kata sandi saat ini. Kode hanya kembali ke
--    Edge Function untuk dikirim ke email baru.
-- ---------------------------------------------------------------------------
create or replace function public.create_email_change_request(
  p_user_id uuid,
  p_old_email text,
  p_new_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_sec public.wallet_security := public.wallet_security_row(p_user_id);
  v_old text := lower(trim(coalesce(p_old_email, '')));
  v_new text := lower(trim(coalesce(p_new_email, '')));
  v_current text;
  v_code text;
  v_id uuid;
begin
  if v_sec.frozen_at is not null then
    return jsonb_build_object('ok', false, 'code', 'frozen',
      'message', 'Akun sedang dibekukan. Buka beku dulu sebelum mengubah email.');
  end if;
  if v_new !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_new) > 254 then
    return jsonb_build_object('ok', false, 'code', 'bademail',
      'message', 'Email tidak valid.');
  end if;
  select lower(email) into v_current from auth.users where id = p_user_id;
  if v_current is null or v_current <> v_old then
    return jsonb_build_object('ok', false, 'code', 'unavailable',
      'message', 'Email baru tidak bisa dipakai.');
  end if;
  if v_new = v_current then
    return jsonb_build_object('ok', false, 'code', 'sameemail',
      'message', 'Email baru sama dengan email saat ini.');
  end if;
  -- Pesan umum: tidak membocorkan email ini milik siapa.
  if exists (select 1 from auth.users
             where lower(email) = v_new and id <> p_user_id) then
    return jsonb_build_object('ok', false, 'code', 'unavailable',
      'message', 'Email baru tidak bisa dipakai.');
  end if;
  if exists (select 1 from public.email_change_requests
             where user_id = p_user_id and status = 'claimed'
               and claimed_at > now() - interval '2 minutes') then
    return jsonb_build_object('ok', false, 'code', 'busy',
      'message', 'Perubahan email sedang diproses. Coba lagi sebentar.');
  end if;

  update public.email_change_requests
  set status = 'cancelled'
  where user_id = p_user_id and status in ('pending', 'claimed');

  v_code := lpad((100000 + (abs(hashtext(gen_random_uuid()::text)) % 900000))::text, 6, '0');
  insert into public.email_change_requests
    (user_id, old_email, new_email, code_hash, expires_at)
  values (p_user_id, v_current, v_new,
    public.wallet_code_hash(p_user_id::text || ':' || v_new || ':' || v_code),
    now() + interval '15 minutes')
  returning id into v_id;

  return jsonb_build_object('ok', true, 'code', 'ok',
    'request_id', v_id, 'confirm_code', v_code, 'new_email', v_new,
    'expires_at', now() + interval '15 minutes');
end;
$func$;
revoke execute on function public.create_email_change_request(uuid, text, text) from public;
grant execute on function public.create_email_change_request(uuid, text, text) to service_role;

-- Batalkan permintaan (Edge Function bila email kode gagal terkirim).
create or replace function public.cancel_email_change_request(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
begin
  update public.email_change_requests
  set status = 'cancelled'
  where id = p_request_id and status = 'pending';
  return jsonb_build_object('ok', true, 'code', 'ok');
end;
$func$;
revoke execute on function public.cancel_email_change_request(uuid) from public;
grant execute on function public.cancel_email_change_request(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Klaim kode sebelum mengubah email Auth. Lease 2 menit: gagal
--    sesudah klaim bisa diulang, email Auth yang sudah berubah
--    dikenali sebagai already_applied.
-- ---------------------------------------------------------------------------
create or replace function public.claim_email_change_request(
  p_user_id uuid,
  p_request_id uuid,
  p_code text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_req public.email_change_requests;
  v_current text;
begin
  select * into v_req from public.email_change_requests
  where id = p_request_id and user_id = p_user_id
  for update;
  if not found or v_req.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'code', 'requestgone',
      'message', 'Permintaan tidak ditemukan atau sudah dipakai. Ambil kode baru.');
  end if;
  if v_req.code_hash <> public.wallet_code_hash(
       p_user_id::text || ':' || v_req.new_email || ':' || trim(coalesce(p_code, ''))) then
    if v_req.status = 'pending' then
      update public.email_change_requests
      set attempts = attempts + 1,
          status = case when attempts + 1 >= 5 then 'cancelled' else status end
      where id = v_req.id;
    end if;
    return jsonb_build_object('ok', false, 'code', 'codewrong',
      'message', 'Kode salah. Periksa email baru Anda dan coba lagi.');
  end if;
  if v_req.status = 'completed' then
    return jsonb_build_object('ok', true, 'code', 'ok',
      'already_completed', true, 'already_applied', true,
      'old_email', v_req.old_email, 'new_email', v_req.new_email);
  end if;
  select lower(email) into v_current from auth.users where id = p_user_id;
  if v_req.status = 'claimed' and v_current = v_req.new_email then
    update public.email_change_requests set claimed_at = now() where id = v_req.id;
    return jsonb_build_object('ok', true, 'code', 'ok',
      'already_applied', true,
      'old_email', v_req.old_email, 'new_email', v_req.new_email);
  end if;
  if v_req.expires_at <= now() then
    update public.email_change_requests set status = 'cancelled' where id = v_req.id;
    return jsonb_build_object('ok', false, 'code', 'codeexpired',
      'message', 'Kode kedaluwarsa. Ambil kode baru.');
  end if;
  if v_req.status = 'claimed'
     and v_req.claimed_at > now() - interval '2 minutes' then
    return jsonb_build_object('ok', false, 'code', 'busy',
      'message', 'Perubahan email sedang diproses. Coba lagi sebentar.');
  end if;
  if v_current is distinct from v_req.old_email
     or exists (select 1 from auth.users
                where lower(email) = v_req.new_email and id <> p_user_id) then
    update public.email_change_requests set status = 'cancelled' where id = v_req.id;
    return jsonb_build_object('ok', false, 'code', 'unavailable',
      'message', 'Email baru tidak bisa dipakai.');
  end if;
  update public.email_change_requests
  set status = 'claimed', claimed_at = now()
  where id = v_req.id;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'already_applied', false,
    'old_email', v_req.old_email, 'new_email', v_req.new_email);
end;
$func$;
revoke execute on function public.claim_email_change_request(uuid, uuid, text) from public;
grant execute on function public.claim_email_change_request(uuid, uuid, text) to service_role;

-- Lepas klaim bila Admin API gagal dan email Auth belum berubah.
create or replace function public.release_email_change_claim(
  p_user_id uuid,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
begin
  update public.email_change_requests r
  set status = 'pending', claimed_at = null
  where r.id = p_request_id and r.user_id = p_user_id and r.status = 'claimed'
    and exists (select 1 from auth.users u
                where u.id = p_user_id and lower(u.email) = r.old_email);
  return jsonb_build_object('ok', true, 'code', 'ok');
end;
$func$;
revoke execute on function public.release_email_change_claim(uuid, uuid) from public;
grant execute on function public.release_email_change_claim(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Finalisasi sesudah email Auth berubah. Idempoten: kunci
--    penarikan 24 jam + notifikasi aplikasi sekali saja.
-- ---------------------------------------------------------------------------
create or replace function public.finalize_email_change_request(
  p_user_id uuid,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_req public.email_change_requests;
  v_current text;
  v_lock timestamptz;
begin
  select * into v_req from public.email_change_requests
  where id = p_request_id and user_id = p_user_id
  for update;
  if not found or v_req.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'code', 'requestgone',
      'message', 'Permintaan tidak ditemukan atau sudah dipakai. Ambil kode baru.');
  end if;
  perform public.wallet_security_row(p_user_id);
  select withdraw_locked_until into v_lock
  from public.wallet_security where user_id = p_user_id;
  if v_req.status = 'completed' then
    return jsonb_build_object('ok', true, 'code', 'ok',
      'already_completed', true,
      'old_email', v_req.old_email, 'new_email', v_req.new_email,
      'withdraw_locked_until', v_lock);
  end if;
  select lower(email) into v_current from auth.users where id = p_user_id;
  if v_req.status <> 'claimed' or v_current is distinct from v_req.new_email then
    return jsonb_build_object('ok', false, 'code', 'not_applied',
      'message', 'Perubahan email belum diterapkan. Coba lagi.');
  end if;
  update public.email_change_requests
  set status = 'completed', completed_at = now()
  where id = v_req.id;
  update public.email_change_requests
  set status = 'cancelled'
  where user_id = p_user_id and id <> v_req.id and status in ('pending', 'claimed');
  v_lock := greatest(coalesce(v_lock, now()), now() + interval '24 hours');
  update public.wallet_security
  set withdraw_locked_until = v_lock, updated_at = now()
  where user_id = p_user_id;
  if not exists (select 1 from public.notifications
                 where user_id = p_user_id and type = 'email_changed'
                   and payload ->> 'change_id' = v_req.id::text) then
    insert into public.notifications (user_id, type, title, message, payload)
    values (p_user_id, 'email_changed', 'Email akun berubah',
      'Email akun Anda berubah dari ' || v_req.old_email || ' ke ' || v_req.new_email
        || '. Penarikan terkunci 24 jam. Bila ini bukan Anda, tekan tombol Ini bukan saya.',
      jsonb_build_object('change_id', v_req.id, 'action', 'email_change'));
  end if;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'already_completed', false,
    'old_email', v_req.old_email, 'new_email', v_req.new_email,
    'withdraw_locked_until', v_lock);
end;
$func$;
revoke execute on function public.finalize_email_change_request(uuid, uuid) from public;
grant execute on function public.finalize_email_change_request(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Ini bukan saya juga membatalkan permintaan ubah email tertunda.
--    Isi sama dengan sql/69 ditambah satu update itu; sql/75 adalah
--    versi kanonis wallet_apply_not_me sesudah ronde ini.
-- ---------------------------------------------------------------------------
create or replace function public.wallet_apply_not_me(
  p_user_id uuid,
  p_wallet_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_deleted text := null;
  v_session text := null;
begin
  perform public.wallet_security_row(p_user_id);
  if p_wallet_id is not null then
    delete from public.user_wallets
    where id = p_wallet_id and user_id = p_user_id
    returning address_display into v_deleted;
    if v_deleted is not null
       and not exists (select 1 from public.user_wallets
                       where user_id = p_user_id and is_main) then
      update public.user_wallets set is_main = true
      where id = (select id from public.user_wallets
                  where user_id = p_user_id order by created_at limit 1);
    end if;
  end if;
  update public.wallet_security
  set frozen_at = coalesce(frozen_at, now()),
      freeze_wallet_id = p_wallet_id,
      pw_fingerprint = public.wallet_pw_fingerprint(p_user_id),
      unfreeze_scheduled_at = null,
      updated_at = now()
  where user_id = p_user_id;
  update public.wallet_change_requests
  set consumed_at = now()
  where user_id = p_user_id and consumed_at is null and action <> 'notme';
  update public.email_change_requests
  set status = 'cancelled'
  where user_id = p_user_id and status in ('pending', 'claimed');
  begin
    v_session := auth.jwt() ->> 'session_id';
  exception when others then
    v_session := null;
  end;
  begin
    delete from auth.sessions
    where user_id = p_user_id
      and (v_session is null or id::text <> v_session);
  exception when others then
    null;
  end;
  insert into public.notifications (user_id, type, title, message, payload)
  values (p_user_id, 'wallet_frozen', 'Penarikan dibekukan',
    'Laporan "Ini bukan saya" diterima. Semua penarikan dibekukan, sesi lain dikeluarkan, dan Anda wajib ganti kata sandi sebelum mengajukan buka beku.',
    jsonb_build_object('wallet_id', p_wallet_id, 'deleted_address', v_deleted));
  return jsonb_build_object('ok', true, 'code', 'ok',
    'deleted_address', v_deleted, 'frozen', true);
end;
$func$;
revoke execute on function public.wallet_apply_not_me(uuid, uuid) from public;

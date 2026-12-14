-- ============================================================================
-- OLE Signals: 78_r150_withdrawals.sql
-- R150 fase pembayaran ronde 5: PENARIKAN testnet.
--
-- ATURAN (keputusan user, jangan diubah):
--   Min $5, maks 1x/bulan per pengguna (bulan Asia/Jakarta; pengajuan
--   yang tidak ditolak menghabiskan jatah, ditolak tidak), tujuan
--   wallet utama terdaftar yang di-snapshot saat kode diminta,
--   konfirmasi kode email, saldo dikunci saat antre, admin
--   Setujui/Tolak sekali klik, tolak saldo bebas kembali, setujui
--   sistem kirim USDT BEP20 testnet gas platform penerima persis,
--   tx hash tercatat + notifikasi aplikasi.
--   Kunci 24 jam tambah/hapus wallet, ubah email, ubah kata sandi dan
--   akun beku lewat wallet_withdrawal_block existing (sql/69+75+76).
--   KYC per mode (keputusan user 2026-12-14): testnet tanpa KYC,
--   mainnet wajib KYC terverifikasi; akun demo dibebaskan.
--   Trader: penghasilan earned harian 1/30 s.d. akhir bulan lalu,
--   dikurangi prorata (sql/77) dan penarikan sebelumnya. Follower:
--   saldo dompet. Satu pengajuan boleh gabung dua sumber, alokasi
--   penghasilan dulu lalu dompet, dikunci atomik: bagian dompet
--   didebit ledger kind withdrawal saat antre (tolak = kredit balik
--   kind yang sama), bagian penghasilan baris alokasi FIFO per
--   trader_earnings. Hot wallet di atas $1.000: notifikasi admin
--   sweep, tidak memblokir kirim.
--   Status pending/approved/sending/sent/failed/rejected. Kirim
--   berlease + riwayat attempt (nonce + tx hash) supaya retry sesudah
--   gagal tidak dobel: Edge Function withdrawal-send wajib mengecek
--   receipt tx hash tercatat sebelum kirim ulang.
--
-- TERAPKAN SETELAH 77. Idempotent. Tidak ada rahasia di file ini.
-- Kunci hot wallet hanya secret PLATFORM_WALLET_PRIVATE_KEY di
-- dashboard Supabase, diisi user sendiri.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Pengajuan penarikan + alokasi penghasilan + attempt kirim.
--    Tanpa kebijakan/grant klien: hanya RPC SECURITY DEFINER +
--    service_role. Klien membaca lewat get_my_withdrawal_state dan
--    get_admin_withdrawals.
-- ---------------------------------------------------------------------------
create table if not exists public.withdrawal_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  amount_usdt numeric(20, 6) not null check (amount_usdt >= 5),
  earnings_amount_usdt numeric(20, 6) not null default 0
    check (earnings_amount_usdt >= 0),
  dompet_amount_usdt numeric(20, 6) not null default 0
    check (dompet_amount_usdt >= 0),
  destination_address text not null
    check (destination_address ~ '^0x[0-9a-f]{40}$'),
  destination_display text not null
    check (destination_display ~ '^0x[0-9a-fA-F]{40}$'),
  wallet_id uuid references public.user_wallets (id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'sending', 'sent',
                      'failed', 'rejected')),
  quota_month date not null,
  reviewed_by uuid references public.profiles (id) on delete set null,
  reviewed_at timestamptz,
  reject_reason text,
  send_lease_until timestamptz,
  send_attempts integer not null default 0,
  nonce bigint,
  tx_hash text check (tx_hash is null or tx_hash ~ '^0x[0-9a-f]{64}$'),
  failure_kind text,
  failure_detail text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint withdrawal_requests_split
    check (earnings_amount_usdt + dompet_amount_usdt = amount_usdt)
);
comment on table public.withdrawal_requests is
  'Pengajuan penarikan USDT (R150): jumlah + rincian sumber penghasilan/dompet, snapshot wallet utama, status antre sampai terkirim/ditolak, nonce + tx hash attempt terakhir. Ditulis hanya RPC sistem.';
create index if not exists withdrawal_requests_user_idx
  on public.withdrawal_requests (user_id, created_at desc);
create index if not exists withdrawal_requests_status_idx
  on public.withdrawal_requests (status, created_at);
create unique index if not exists withdrawal_requests_one_active_idx
  on public.withdrawal_requests (user_id)
  where status in ('pending', 'approved', 'sending', 'failed');
create unique index if not exists withdrawal_requests_tx_hash_idx
  on public.withdrawal_requests (tx_hash) where tx_hash is not null;
alter table public.withdrawal_requests enable row level security;
grant select, insert, update, delete on public.withdrawal_requests
  to service_role;

create table if not exists public.withdrawal_earning_allocations (
  id uuid primary key default gen_random_uuid(),
  withdrawal_id uuid not null
    references public.withdrawal_requests (id) on delete cascade,
  earning_id uuid not null
    references public.trader_earnings (id) on delete cascade,
  amount_usdt numeric(20, 6) not null check (amount_usdt > 0),
  created_at timestamptz not null default now(),
  unique (withdrawal_id, earning_id)
);
comment on table public.withdrawal_earning_allocations is
  'Kunci bagian penghasilan penarikan per baris trader_earnings FIFO (R150). Alokasi pengajuan ditolak berhenti dihitung, jadi penghasilan bebas lagi tanpa menghapus riwayat.';
create index if not exists withdrawal_alloc_earning_idx
  on public.withdrawal_earning_allocations (earning_id);
alter table public.withdrawal_earning_allocations enable row level security;
grant select, insert, update, delete
  on public.withdrawal_earning_allocations to service_role;

create table if not exists public.withdrawal_attempts (
  id uuid primary key default gen_random_uuid(),
  withdrawal_id uuid not null
    references public.withdrawal_requests (id) on delete cascade,
  nonce bigint not null check (nonce >= 0),
  tx_hash text not null unique check (tx_hash ~ '^0x[0-9a-f]{64}$'),
  status text not null default 'recorded'
    check (status in ('recorded', 'broadcast', 'sent', 'failed', 'unknown')),
  failure_kind text,
  failure_detail text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
comment on table public.withdrawal_attempts is
  'Riwayat percobaan kirim penarikan (R150): nonce + tx hash dicatat sebelum broadcast, retry wajib mengecek receipt hash ini dulu supaya tidak dobel bayar.';
create index if not exists withdrawal_attempts_req_idx
  on public.withdrawal_attempts (withdrawal_id, created_at desc);
alter table public.withdrawal_attempts enable row level security;
grant select, insert, update, delete on public.withdrawal_attempts
  to service_role;

-- ---------------------------------------------------------------------------
-- 2. Kode konfirmasi email + batas laju, pola ubah kata sandi R146.
--    Jumlah dan wallet tujuan ikut di-snapshot di permintaan kode,
--    hash kode berkait pengguna + jumlah.
-- ---------------------------------------------------------------------------
create table if not exists public.withdrawal_code_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  amount_usdt numeric(20, 6) not null check (amount_usdt >= 5),
  destination_address text not null
    check (destination_address ~ '^0x[0-9a-f]{40}$'),
  destination_display text not null,
  wallet_id uuid references public.user_wallets (id) on delete set null,
  code_hash text not null,
  status text not null default 'pending'
    check (status in ('pending', 'consumed', 'cancelled')),
  attempts integer not null default 0,
  expires_at timestamptz not null,
  withdrawal_id uuid references public.withdrawal_requests (id)
    on delete set null,
  created_at timestamptz not null default now()
);
comment on table public.withdrawal_code_requests is
  'Konfirmasi email penarikan R150: kode hash sekali pakai 15 menit maks 5 percobaan, jumlah + wallet tujuan snapshot. Hanya RPC service_role.';
create index if not exists withdrawal_code_requests_user_idx
  on public.withdrawal_code_requests (user_id, created_at desc);
alter table public.withdrawal_code_requests enable row level security;
grant select, insert, update, delete on public.withdrawal_code_requests
  to service_role;

create table if not exists public.withdrawal_rate_limits (
  user_id uuid not null references public.profiles (id) on delete cascade,
  action text not null check (action in ('request', 'confirm')),
  window_started_at timestamptz not null default now(),
  attempt_count integer not null default 0,
  primary key (user_id, action)
);
comment on table public.withdrawal_rate_limits is
  'Batas laju penarikan R150 per pengguna per jam. Hanya RPC service_role.';
alter table public.withdrawal_rate_limits enable row level security;
grant select, insert, update, delete on public.withdrawal_rate_limits
  to service_role;

create or replace function public.consume_withdrawal_attempt(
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
  insert into public.withdrawal_rate_limits (user_id, action, window_started_at, attempt_count)
  values (p_user_id, p_action, now(), 1)
  on conflict (user_id, action) do update
  set attempt_count = case
        when public.withdrawal_rate_limits.window_started_at <= now() - interval '1 hour'
        then 1
        else public.withdrawal_rate_limits.attempt_count + 1 end,
      window_started_at = case
        when public.withdrawal_rate_limits.window_started_at <= now() - interval '1 hour'
        then now()
        else public.withdrawal_rate_limits.window_started_at end
  returning attempt_count, window_started_at into v_count, v_window;
  if v_count > v_limit then
    return jsonb_build_object('ok', false, 'code', 'rate_limited',
      'message', 'Terlalu banyak percobaan. Coba lagi nanti.',
      'retry_after', v_window + interval '1 hour');
  end if;
  return jsonb_build_object('ok', true, 'code', 'ok');
end;
$func$;
revoke execute on function public.consume_withdrawal_attempt(uuid, text) from public;
grant execute on function public.consume_withdrawal_attempt(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. Pembantu hitung. Bulan dan cutoff earned memakai Asia/Jakarta.
-- ---------------------------------------------------------------------------
create or replace function public.withdrawal_quota_month(p_at timestamptz)
returns date
language sql
stable
as $$ select date_trunc('month', p_at at time zone 'Asia/Jakarta')::date $$;
revoke execute on function public.withdrawal_quota_month(timestamptz) from public;
grant execute on function public.withdrawal_quota_month(timestamptz) to service_role;

-- Earned s.d. akhir bulan lalu = earned sebelum awal bulan ini WIB.
create or replace function public.withdrawal_earned_cutoff()
returns timestamptz
language sql
stable
as $$
  select date_trunc('month', now() at time zone 'Asia/Jakarta')
           at time zone 'Asia/Jakarta'
$$;
revoke execute on function public.withdrawal_earned_cutoff() from public;
grant execute on function public.withdrawal_earned_cutoff() to service_role;

-- Tersedia satu baris earnings: min(earned 1/30 harian s.d. cutoff,
-- bagian trader dikurangi bagian prorata R149), dikurangi alokasi
-- penarikan yang tidak ditolak. Min menjaga baris yang diprorata di
-- tengah periode: yang bisa ditarik tidak melebihi yang benar-benar
-- earned dan tidak ikut dikembalikan ke follower.
create or replace function public.withdrawal_earning_available(
  p_earning public.trader_earnings,
  p_cutoff timestamptz
)
returns numeric
language sql
stable
security definer
set search_path = public
as $func$
  select greatest(0,
    least(
      p_earning.trader_share_usdt * least(1, greatest(0,
        extract(epoch from (
          least(p_earning.earned_until, p_cutoff) - p_earning.earned_from))
        / 2592000.0)),
      p_earning.trader_share_usdt - case
        when p_earning.gross_usdt > 0
        then coalesce(p_earning.prorata_refund_usdt, 0)
             * p_earning.trader_share_usdt / p_earning.gross_usdt
        else 0 end)
    - coalesce((
        select sum(a.amount_usdt)
        from public.withdrawal_earning_allocations a
        join public.withdrawal_requests w on w.id = a.withdrawal_id
        where a.earning_id = p_earning.id and w.status <> 'rejected'), 0))
$func$;
revoke execute on function public.withdrawal_earning_available(public.trader_earnings, timestamptz) from public;
grant execute on function public.withdrawal_earning_available(public.trader_earnings, timestamptz) to service_role;

create or replace function public.withdrawal_earnings_available(p_user_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $func$
  select coalesce(sum(public.withdrawal_earning_available(
           e, public.withdrawal_earned_cutoff())), 0)
  from public.trader_earnings e
  where e.trader_id = p_user_id
$func$;
revoke execute on function public.withdrawal_earnings_available(uuid) from public;
grant execute on function public.withdrawal_earnings_available(uuid) to service_role;

-- Gerbang KYC penarikan, satu sumber aturan: mode testnet bebas KYC
-- (keputusan user 2026-12-14), mode mainnet wajib KYC terverifikasi.
-- Akun demo dibebaskan. Konfigurasi hilang atau mode tidak dikenal
-- diperlakukan sebagai mainnet, jadi gagal tertutup.
create or replace function public.withdrawal_kyc_required(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $func$
  select coalesce(
           (select mode from public.payment_config where id = 1), '')
           <> 'testnet'
     and not exists (
           select 1 from public.profiles
           where id = p_user_id and kyc_status = 'verified')
     and not exists (
           select 1 from public.traders
           where profile_id = p_user_id and is_demo)
$func$;
revoke execute on function public.withdrawal_kyc_required(uuid) from public;
grant execute on function public.withdrawal_kyc_required(uuid) to service_role;

-- Pemeriksa syarat penarikan, satu tempat untuk minta kode dan
-- konfirmasi. Mengembalikan rincian alokasi penghasilan dulu lalu
-- dompet, atau ok=false + code + message jujur.
create or replace function public.withdrawal_check(
  p_user_id uuid,
  p_amount_usdt numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_block jsonb;
  v_wallet public.user_wallets;
  v_dompet numeric;
  v_earnings numeric;
  v_earn_part numeric;
begin
  if p_amount_usdt is null or p_amount_usdt = 'NaN'::numeric
     or p_amount_usdt <> round(p_amount_usdt, 6) then
    return jsonb_build_object('ok', false, 'code', 'invalid_amount',
      'message', 'Jumlah penarikan tidak valid.');
  end if;
  if p_amount_usdt < 5 then
    return jsonb_build_object('ok', false, 'code', 'below_min',
      'message', 'Penarikan minimal 5 USDT.');
  end if;
  v_block := public.wallet_withdrawal_block(p_user_id);
  if coalesce((v_block ->> 'blocked')::boolean, false) then
    if v_block ->> 'reason' = 'frozen' then
      return jsonb_build_object('ok', false, 'code', 'frozen',
        'message', 'Akun sedang dibekukan. Penarikan ditolak sampai beku dibuka.',
        'until', v_block -> 'until');
    end if;
    return jsonb_build_object('ok', false, 'code', 'cooldown',
      'message', 'Penarikan terkunci 24 jam sesudah tambah/hapus wallet, ubah email, atau ubah kata sandi.',
      'until', v_block -> 'until');
  end if;
  if public.withdrawal_kyc_required(p_user_id) then
    return jsonb_build_object('ok', false, 'code', 'kyc_required',
      'message', 'Penarikan mainnet wajib KYC terverifikasi. Verifikasi KYC di Profil dulu.');
  end if;
  select * into v_wallet from public.user_wallets
  where user_id = p_user_id and is_main
  limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_main_wallet',
      'message', 'Tambahkan wallet utama di Pengaturan > Akun Penarikan sebelum menarik.');
  end if;
  if exists (
    select 1 from public.withdrawal_requests
    where user_id = p_user_id
      and quota_month = public.withdrawal_quota_month(now())
      and status <> 'rejected') then
    return jsonb_build_object('ok', false, 'code', 'monthly_limit',
      'message', 'Penarikan maks 1x per bulan. Jatah bulan ini sudah dipakai.');
  end if;
  if exists (
    select 1 from public.withdrawal_requests
    where user_id = p_user_id
      and status in ('pending', 'approved', 'sending', 'failed')) then
    return jsonb_build_object('ok', false, 'code', 'active_exists',
      'message', 'Masih ada pengajuan penarikan yang belum selesai.');
  end if;
  select balance_usdt into v_dompet from public.dompet_accounts
  where user_id = p_user_id;
  v_dompet := coalesce(v_dompet, 0);
  v_earnings := round(public.withdrawal_earnings_available(p_user_id), 6);
  if v_dompet + v_earnings < p_amount_usdt then
    return jsonb_build_object('ok', false, 'code', 'insufficient',
      'message', 'Saldo yang bisa ditarik tidak cukup.',
      'dompet_available_usdt', v_dompet,
      'earnings_available_usdt', v_earnings,
      'total_available_usdt', v_dompet + v_earnings);
  end if;
  v_earn_part := least(p_amount_usdt, v_earnings);
  return jsonb_build_object('ok', true, 'code', 'ok',
    'amount_usdt', p_amount_usdt,
    'earnings_amount_usdt', v_earn_part,
    'dompet_amount_usdt', p_amount_usdt - v_earn_part,
    'dompet_available_usdt', v_dompet,
    'earnings_available_usdt', v_earnings,
    'total_available_usdt', v_dompet + v_earnings,
    'wallet_id', v_wallet.id,
    'destination_address', v_wallet.address,
    'destination_display', v_wallet.address_display);
end;
$func$;
revoke execute on function public.withdrawal_check(uuid, numeric) from public;
grant execute on function public.withdrawal_check(uuid, numeric) to service_role;

create or replace function public.withdrawal_json(p_w public.withdrawal_requests)
returns jsonb
language sql
immutable
as $func$
  select jsonb_build_object(
    'id', p_w.id,
    'user_id', p_w.user_id,
    'amount_usdt', p_w.amount_usdt,
    'earnings_amount_usdt', p_w.earnings_amount_usdt,
    'dompet_amount_usdt', p_w.dompet_amount_usdt,
    'destination_address', p_w.destination_address,
    'destination_display', p_w.destination_display,
    'status', p_w.status,
    'quota_month', p_w.quota_month,
    'reviewed_at', p_w.reviewed_at,
    'reject_reason', p_w.reject_reason,
    'send_attempts', p_w.send_attempts,
    'nonce', p_w.nonce,
    'tx_hash', p_w.tx_hash,
    'failure_kind', p_w.failure_kind,
    'failure_detail', p_w.failure_detail,
    'sent_at', p_w.sent_at,
    'created_at', p_w.created_at,
    'updated_at', p_w.updated_at)
$func$;
revoke execute on function public.withdrawal_json(public.withdrawal_requests) from public;
grant execute on function public.withdrawal_json(public.withdrawal_requests) to service_role;

create or replace function public.withdrawal_notify_admins(
  p_type text,
  p_title text,
  p_message text,
  p_payload jsonb default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_count integer;
begin
  insert into public.notifications (user_id, type, title, message, payload)
  select id, p_type, p_title, p_message, p_payload
  from public.profiles where is_admin;
  get diagnostics v_count = row_count;
  return v_count;
end;
$func$;
revoke execute on function public.withdrawal_notify_admins(text, text, text, jsonb) from public;
grant execute on function public.withdrawal_notify_admins(text, text, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Keadaan penarikan pemilik untuk subtab Saldo.
-- ---------------------------------------------------------------------------
create or replace function public.get_my_withdrawal_state()
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_dompet numeric;
  v_earnings numeric;
  v_wallet public.user_wallets;
  v_mode text;
  v_rows jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'notloggedin',
      'message', 'Anda harus masuk terlebih dahulu.');
  end if;
  select balance_usdt into v_dompet from public.dompet_accounts
  where user_id = v_actor;
  v_dompet := coalesce(v_dompet, 0);
  v_earnings := round(public.withdrawal_earnings_available(v_actor), 6);
  select * into v_wallet from public.user_wallets
  where user_id = v_actor and is_main
  limit 1;
  select mode into v_mode from public.payment_config where id = 1;
  select coalesce(jsonb_agg(public.withdrawal_json(w)
           order by w.created_at desc), '[]'::jsonb)
    into v_rows
  from (
    select * from public.withdrawal_requests
    where user_id = v_actor
    order by created_at desc
    limit 50
  ) w;
  return jsonb_build_object(
    'ok', true, 'code', 'ok',
    'mode', coalesce(v_mode, 'testnet'),
    'is_admin', exists (
      select 1 from public.profiles where id = v_actor and is_admin),
    'dompet_available_usdt', v_dompet,
    'earnings_available_usdt', v_earnings,
    'total_available_usdt', v_dompet + v_earnings,
    'kyc_verified', exists (
      select 1 from public.profiles
      where id = v_actor and kyc_status = 'verified')
      or exists (
      select 1 from public.traders
      where profile_id = v_actor and is_demo),
    'kyc_required', public.withdrawal_kyc_required(v_actor),
    'main_wallet_address_display', v_wallet.address_display,
    'withdrawal_block', public.wallet_withdrawal_block(v_actor),
    'monthly_used', exists (
      select 1 from public.withdrawal_requests
      where user_id = v_actor
        and quota_month = public.withdrawal_quota_month(now())
        and status <> 'rejected'),
    'active_withdrawal_id', (
      select id from public.withdrawal_requests
      where user_id = v_actor
        and status in ('pending', 'approved', 'sending', 'failed')
      order by created_at desc limit 1),
    'withdrawals', v_rows);
end;
$func$;
revoke execute on function public.get_my_withdrawal_state() from public;
revoke execute on function public.get_my_withdrawal_state() from anon;
grant execute on function public.get_my_withdrawal_state() to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Minta kode + konfirmasi. service_role SAJA lewat wallet-email
--    sesudah JWT diverifikasi; klien tidak pernah menerima kode.
-- ---------------------------------------------------------------------------
create or replace function public.create_withdrawal_code_request(
  p_user_id uuid,
  p_amount_usdt numeric
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_check jsonb := public.withdrawal_check(p_user_id, p_amount_usdt);
  v_code text;
  v_id uuid;
begin
  if not coalesce((v_check ->> 'ok')::boolean, false) then
    return v_check;
  end if;
  update public.withdrawal_code_requests
  set status = 'cancelled'
  where user_id = p_user_id and status = 'pending';
  v_code := lpad((100000 + (abs(hashtext(gen_random_uuid()::text)) % 900000))::text, 6, '0');
  insert into public.withdrawal_code_requests
    (user_id, amount_usdt, destination_address, destination_display,
     wallet_id, code_hash, expires_at)
  values (p_user_id, p_amount_usdt,
    v_check ->> 'destination_address',
    v_check ->> 'destination_display',
    (v_check ->> 'wallet_id')::uuid,
    public.wallet_code_hash(
      p_user_id::text || ':withdrawal:' || round(p_amount_usdt, 6)::text
      || ':' || v_code),
    now() + interval '15 minutes')
  returning id into v_id;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'request_id', v_id, 'confirm_code', v_code,
    'amount_usdt', p_amount_usdt,
    'destination_display', v_check ->> 'destination_display',
    'expires_at', now() + interval '15 minutes');
end;
$func$;
revoke execute on function public.create_withdrawal_code_request(uuid, numeric) from public;
grant execute on function public.create_withdrawal_code_request(uuid, numeric) to service_role;

create or replace function public.cancel_withdrawal_code_request(p_request_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
begin
  update public.withdrawal_code_requests
  set status = 'cancelled'
  where id = p_request_id and status = 'pending';
  return jsonb_build_object('ok', true, 'code', 'ok');
end;
$func$;
revoke execute on function public.cancel_withdrawal_code_request(uuid) from public;
grant execute on function public.cancel_withdrawal_code_request(uuid) to service_role;

-- Konfirmasi kode: kunci dua sumber atomik dalam transaksi ini.
-- Advisory lock per pengguna menutup balapan jatah bulan; baris dompet
-- dan earnings dikunci FOR UPDATE sebelum syarat dinilai ulang.
create or replace function public.confirm_withdrawal_request(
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
  v_req public.withdrawal_code_requests;
  v_check jsonb;
  v_w public.withdrawal_requests;
  v_earn public.trader_earnings;
  v_cutoff timestamptz := public.withdrawal_earned_cutoff();
  v_remaining numeric;
  v_part numeric;
  v_name text;
begin
  perform pg_advisory_xact_lock(hashtext('ole_withdrawal_' || p_user_id::text));
  select * into v_req from public.withdrawal_code_requests
  where id = p_request_id and user_id = p_user_id
  for update;
  if not found or v_req.status <> 'pending' then
    return jsonb_build_object('ok', false, 'code', 'requestgone',
      'message', 'Permintaan tidak ditemukan atau sudah dipakai. Ambil kode baru.');
  end if;
  if v_req.expires_at <= now() then
    update public.withdrawal_code_requests
    set status = 'cancelled' where id = v_req.id;
    return jsonb_build_object('ok', false, 'code', 'codeexpired',
      'message', 'Kode kedaluwarsa. Ambil kode baru.');
  end if;
  if v_req.code_hash <> public.wallet_code_hash(
       p_user_id::text || ':withdrawal:' || v_req.amount_usdt::text
       || ':' || trim(coalesce(p_code, ''))) then
    update public.withdrawal_code_requests
    set attempts = attempts + 1,
        status = case when attempts + 1 >= 5 then 'cancelled' else status end
    where id = v_req.id;
    return jsonb_build_object('ok', false, 'code', 'codewrong',
      'message', 'Kode salah. Periksa email Anda dan coba lagi.');
  end if;

  perform public.dompet_account_row(p_user_id);
  perform 1 from public.trader_earnings
  where trader_id = p_user_id
  order by earned_from, id
  for update;
  v_check := public.withdrawal_check(p_user_id, v_req.amount_usdt);
  if not coalesce((v_check ->> 'ok')::boolean, false) then
    return v_check;
  end if;

  insert into public.withdrawal_requests
    (user_id, amount_usdt, earnings_amount_usdt, dompet_amount_usdt,
     destination_address, destination_display, wallet_id, quota_month)
  values (p_user_id, v_req.amount_usdt,
    (v_check ->> 'earnings_amount_usdt')::numeric,
    (v_check ->> 'dompet_amount_usdt')::numeric,
    v_req.destination_address, v_req.destination_display,
    v_req.wallet_id, public.withdrawal_quota_month(now()))
  returning * into v_w;

  v_remaining := v_w.earnings_amount_usdt;
  if v_remaining > 0 then
    for v_earn in
      select * from public.trader_earnings
      where trader_id = p_user_id
      order by earned_from, id
    loop
      exit when v_remaining <= 0;
      v_part := least(v_remaining,
        round(public.withdrawal_earning_available(v_earn, v_cutoff), 6));
      if v_part > 0 then
        insert into public.withdrawal_earning_allocations
          (withdrawal_id, earning_id, amount_usdt)
        values (v_w.id, v_earn.id, v_part);
        v_remaining := v_remaining - v_part;
      end if;
    end loop;
    if v_remaining > 0 then
      raise exception 'withdrawal_earnings_race';
    end if;
  end if;

  if v_w.dompet_amount_usdt > 0 then
    perform public.dompet_apply(
      p_user_id, 'withdrawal', -v_w.dompet_amount_usdt,
      null, null, null, null,
      'Penarikan antre ' || v_w.id::text);
  end if;

  update public.withdrawal_code_requests
  set status = 'consumed', withdrawal_id = v_w.id
  where id = v_req.id;

  select coalesce(
    (select '@' || username from public.traders where profile_id = p_user_id),
    (select '@' || username from public.profiles where id = p_user_id),
    p_user_id::text)
    into v_name;
  perform public.withdrawal_notify_admins(
    'withdrawal_requested', 'Pengajuan penarikan baru',
    v_name || ' mengajukan penarikan ' || v_w.amount_usdt::text
      || ' USDT ke ' || v_w.destination_display
      || '. Periksa di Dompet > Admin.',
    jsonb_build_object('withdrawal_id', v_w.id));
  insert into public.notifications (user_id, type, title, message, payload)
  values (p_user_id, 'withdrawal_pending', 'Penarikan diajukan',
    'Pengajuan penarikan ' || v_w.amount_usdt::text
      || ' USDT ke ' || v_w.destination_display
      || ' menunggu persetujuan admin. Saldo terkait terkunci selama antre.',
    jsonb_build_object('withdrawal_id', v_w.id));

  return jsonb_build_object('ok', true, 'code', 'ok',
    'withdrawal', public.withdrawal_json(v_w));
end;
$func$;
revoke execute on function public.confirm_withdrawal_request(uuid, uuid, text) from public;
grant execute on function public.confirm_withdrawal_request(uuid, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Admin: antrean + riwayat, setujui, tolak. Sekali klik, idempoten.
-- ---------------------------------------------------------------------------
create or replace function public.withdrawal_admin_json(p_w public.withdrawal_requests)
returns jsonb
language sql
stable
security definer
set search_path = public
as $func$
  select public.withdrawal_json(p_w) || jsonb_build_object(
    'follower_username',
      (select username from public.profiles where id = p_w.user_id),
    'trader_username',
      (select username from public.traders where profile_id = p_w.user_id))
$func$;
revoke execute on function public.withdrawal_admin_json(public.withdrawal_requests) from public;
grant execute on function public.withdrawal_admin_json(public.withdrawal_requests) to service_role;

create or replace function public.get_admin_withdrawals()
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_queue jsonb;
  v_history jsonb;
  v_mode text;
begin
  if v_actor is null or not exists (
    select 1 from public.profiles where id = v_actor and is_admin) then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Hanya admin yang bisa melihat antrean penarikan.');
  end if;
  select coalesce(jsonb_agg(public.withdrawal_admin_json(w)
           order by w.created_at), '[]'::jsonb)
    into v_queue
  from public.withdrawal_requests w
  where w.status in ('pending', 'approved', 'sending', 'failed');
  select coalesce(jsonb_agg(public.withdrawal_admin_json(w)
           order by w.created_at desc), '[]'::jsonb)
    into v_history
  from (
    select * from public.withdrawal_requests
    where status in ('sent', 'rejected')
    order by created_at desc
    limit 50
  ) w;
  select mode into v_mode from public.payment_config where id = 1;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'mode', coalesce(v_mode, 'testnet'),
    'queue', v_queue, 'history', v_history);
end;
$func$;
revoke execute on function public.get_admin_withdrawals() from public;
revoke execute on function public.get_admin_withdrawals() from anon;
grant execute on function public.get_admin_withdrawals() to authenticated;

create or replace function public.approve_withdrawal(p_withdrawal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_w public.withdrawal_requests;
begin
  if v_actor is null or not exists (
    select 1 from public.profiles where id = v_actor and is_admin) then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Hanya admin yang bisa menyetujui penarikan.');
  end if;
  select * into v_w from public.withdrawal_requests
  where id = p_withdrawal_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'notfound',
      'message', 'Pengajuan penarikan tidak ditemukan.');
  end if;
  if v_w.status = 'rejected' then
    return jsonb_build_object('ok', false, 'code', 'rejected',
      'message', 'Pengajuan ini sudah ditolak.',
      'withdrawal', public.withdrawal_admin_json(v_w));
  end if;
  if v_w.status = 'pending' then
    update public.withdrawal_requests
    set status = 'approved', reviewed_by = v_actor,
        reviewed_at = now(), updated_at = now()
    where id = v_w.id
    returning * into v_w;
  end if;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'existing', v_w.status <> 'approved',
    'withdrawal', public.withdrawal_admin_json(v_w));
end;
$func$;
revoke execute on function public.approve_withdrawal(uuid) from public;
revoke execute on function public.approve_withdrawal(uuid) from anon;
grant execute on function public.approve_withdrawal(uuid) to authenticated;

create or replace function public.reject_withdrawal(
  p_withdrawal_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_w public.withdrawal_requests;
begin
  if v_actor is null or not exists (
    select 1 from public.profiles where id = v_actor and is_admin) then
    return jsonb_build_object('ok', false, 'code', 'forbidden',
      'message', 'Hanya admin yang bisa menolak penarikan.');
  end if;
  select * into v_w from public.withdrawal_requests
  where id = p_withdrawal_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'notfound',
      'message', 'Pengajuan penarikan tidak ditemukan.');
  end if;
  if v_w.status = 'rejected' then
    return jsonb_build_object('ok', true, 'code', 'ok', 'existing', true,
      'withdrawal', public.withdrawal_admin_json(v_w));
  end if;
  if v_w.status = 'sent' then
    return jsonb_build_object('ok', false, 'code', 'sent',
      'message', 'Penarikan sudah terkirim, tidak bisa ditolak.',
      'withdrawal', public.withdrawal_admin_json(v_w));
  end if;
  if v_w.status = 'sending' then
    return jsonb_build_object('ok', false, 'code', 'sending',
      'message', 'Penarikan sedang dikirim, tunggu hasilnya dulu.',
      'withdrawal', public.withdrawal_admin_json(v_w));
  end if;
  if v_w.status = 'failed' and v_w.failure_kind = 'unknown' then
    return jsonb_build_object('ok', false, 'code', 'unknown',
      'message', 'Hasil kirim belum pasti. Periksa tx hash di explorer dulu, jangan tolak supaya tidak dobel.',
      'withdrawal', public.withdrawal_admin_json(v_w));
  end if;
  update public.withdrawal_requests
  set status = 'rejected', reviewed_by = v_actor, reviewed_at = now(),
      reject_reason = nullif(trim(coalesce(p_reason, '')), ''),
      send_lease_until = null, updated_at = now()
  where id = v_w.id
  returning * into v_w;
  if v_w.dompet_amount_usdt > 0 then
    perform public.dompet_apply(
      v_w.user_id, 'withdrawal', v_w.dompet_amount_usdt,
      null, null, null, null,
      'Penarikan ditolak, saldo kembali ' || v_w.id::text);
  end if;
  insert into public.notifications (user_id, type, title, message, payload)
  values (v_w.user_id, 'withdrawal_rejected', 'Penarikan ditolak',
    'Pengajuan penarikan ' || v_w.amount_usdt::text
      || ' USDT ditolak admin. Saldo terkait bebas kembali dan jatah bulan ini tidak terpakai.',
    jsonb_build_object('withdrawal_id', v_w.id));
  return jsonb_build_object('ok', true, 'code', 'ok', 'existing', false,
    'withdrawal', public.withdrawal_admin_json(v_w));
end;
$func$;
revoke execute on function public.reject_withdrawal(uuid, text) from public;
revoke execute on function public.reject_withdrawal(uuid, text) from anon;
grant execute on function public.reject_withdrawal(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Kirim oleh Edge Function withdrawal-send. service_role SAJA.
-- ---------------------------------------------------------------------------
create or replace function public.get_withdrawal_send_config()
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_cfg public.payment_config;
begin
  select * into v_cfg from public.payment_config where id = 1;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'mode', v_cfg.mode, 'chain_id', v_cfg.chain_id,
    'token_contract', v_cfg.token_contract,
    'token_decimals', v_cfg.token_decimals,
    'platform_address', v_cfg.platform_wallet_address);
end;
$func$;
revoke execute on function public.get_withdrawal_send_config() from public;
grant execute on function public.get_withdrawal_send_config() to service_role;

create or replace function public.get_withdrawal_for_send(p_withdrawal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_w public.withdrawal_requests;
begin
  select * into v_w from public.withdrawal_requests
  where id = p_withdrawal_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'notfound',
      'message', 'Pengajuan penarikan tidak ditemukan.');
  end if;
  -- amount_usdt_text: jumlah persis sebagai teks untuk Edge Function,
  -- supaya konversi ke wei 18 desimal tidak lewat float JSON.
  return jsonb_build_object('ok', true, 'code', 'ok',
    'amount_usdt_text', v_w.amount_usdt::text,
    'withdrawal', public.withdrawal_json(v_w));
end;
$func$;
revoke execute on function public.get_withdrawal_for_send(uuid) from public;
grant execute on function public.get_withdrawal_for_send(uuid) to service_role;

-- Klaim lease kirim: approved/failed, atau sending yang lease-nya
-- kedaluwarsa (pengirim sebelumnya mati di tengah). Dua pengirim
-- bersamaan tidak bisa sama-sama memegang lease.
create or replace function public.claim_withdrawal_send(p_withdrawal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_w public.withdrawal_requests;
begin
  select * into v_w from public.withdrawal_requests
  where id = p_withdrawal_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'notfound',
      'message', 'Pengajuan penarikan tidak ditemukan.');
  end if;
  if v_w.status = 'sent' then
    return jsonb_build_object('ok', true, 'code', 'already_sent',
      'withdrawal', public.withdrawal_json(v_w));
  end if;
  if v_w.status in ('pending', 'rejected') then
    return jsonb_build_object('ok', false, 'code', v_w.status,
      'message', 'Pengajuan belum disetujui atau sudah ditolak.',
      'withdrawal', public.withdrawal_json(v_w));
  end if;
  if v_w.status = 'sending'
     and v_w.send_lease_until is not null
     and v_w.send_lease_until > now() then
    return jsonb_build_object('ok', false, 'code', 'busy',
      'message', 'Penarikan sedang dikirim proses lain.',
      'withdrawal', public.withdrawal_json(v_w));
  end if;
  update public.withdrawal_requests
  set status = 'sending', send_lease_until = now() + interval '2 minutes',
      send_attempts = send_attempts + 1, updated_at = now()
  where id = v_w.id
  returning * into v_w;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'withdrawal', public.withdrawal_json(v_w));
end;
$func$;
revoke execute on function public.claim_withdrawal_send(uuid) from public;
grant execute on function public.claim_withdrawal_send(uuid) to service_role;

-- Catat nonce + tx hash SEBELUM broadcast, supaya proses yang mati
-- sesudah broadcast tetap meninggalkan jejak untuk dicek receipt-nya.
create or replace function public.record_withdrawal_attempt(
  p_withdrawal_id uuid,
  p_nonce bigint,
  p_tx_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_w public.withdrawal_requests;
  v_hash text := lower(coalesce(p_tx_hash, ''));
begin
  if v_hash !~ '^0x[0-9a-f]{64}$' or p_nonce is null or p_nonce < 0 then
    return jsonb_build_object('ok', false, 'code', 'invalid',
      'message', 'Nonce atau tx hash tidak valid.');
  end if;
  select * into v_w from public.withdrawal_requests
  where id = p_withdrawal_id for update;
  if not found or v_w.status <> 'sending' then
    return jsonb_build_object('ok', false, 'code', 'not_sending',
      'message', 'Pengajuan tidak dalam keadaan mengirim.');
  end if;
  insert into public.withdrawal_attempts (withdrawal_id, nonce, tx_hash)
  values (p_withdrawal_id, p_nonce, v_hash)
  on conflict (tx_hash) do nothing;
  if not exists (
    select 1 from public.withdrawal_attempts
    where tx_hash = v_hash and withdrawal_id = p_withdrawal_id) then
    return jsonb_build_object('ok', false, 'code', 'hash_taken',
      'message', 'Tx hash sudah tercatat untuk pengajuan lain.');
  end if;
  update public.withdrawal_requests
  set nonce = p_nonce, tx_hash = v_hash,
      failure_kind = null, failure_detail = null, updated_at = now()
  where id = v_w.id
  returning * into v_w;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'withdrawal', public.withdrawal_json(v_w));
end;
$func$;
revoke execute on function public.record_withdrawal_attempt(uuid, bigint, text) from public;
grant execute on function public.record_withdrawal_attempt(uuid, bigint, text) to service_role;

-- Lepas klaim tanpa attempt tercatat (mis. konfigurasi belum siap):
-- kembali approved, bukan failed permanen.
create or replace function public.release_withdrawal_send(p_withdrawal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_w public.withdrawal_requests;
begin
  select * into v_w from public.withdrawal_requests
  where id = p_withdrawal_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'notfound',
      'message', 'Pengajuan penarikan tidak ditemukan.');
  end if;
  if v_w.status = 'sending' and v_w.tx_hash is null then
    update public.withdrawal_requests
    set status = 'approved', send_lease_until = null, updated_at = now()
    where id = v_w.id
    returning * into v_w;
  end if;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'withdrawal', public.withdrawal_json(v_w));
end;
$func$;
revoke execute on function public.release_withdrawal_send(uuid) from public;
grant execute on function public.release_withdrawal_send(uuid) to service_role;

create or replace function public.mark_withdrawal_sent(
  p_withdrawal_id uuid,
  p_tx_hash text,
  p_nonce bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_w public.withdrawal_requests;
  v_hash text := lower(coalesce(p_tx_hash, ''));
begin
  select * into v_w from public.withdrawal_requests
  where id = p_withdrawal_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'notfound',
      'message', 'Pengajuan penarikan tidak ditemukan.');
  end if;
  if v_w.status = 'sent' then
    if v_w.tx_hash = v_hash then
      return jsonb_build_object('ok', true, 'code', 'already_sent',
        'withdrawal', public.withdrawal_json(v_w));
    end if;
    return jsonb_build_object('ok', false, 'code', 'hash_mismatch',
      'message', 'Penarikan sudah terkirim dengan tx hash lain.',
      'withdrawal', public.withdrawal_json(v_w));
  end if;
  if v_w.status in ('pending', 'rejected') then
    return jsonb_build_object('ok', false, 'code', v_w.status,
      'message', 'Pengajuan belum disetujui atau sudah ditolak.',
      'withdrawal', public.withdrawal_json(v_w));
  end if;
  update public.withdrawal_requests
  set status = 'sent', tx_hash = v_hash,
      nonce = coalesce(p_nonce, nonce), sent_at = now(),
      send_lease_until = null, failure_kind = null,
      failure_detail = null, updated_at = now()
  where id = v_w.id
  returning * into v_w;
  update public.withdrawal_attempts
  set status = 'sent', resolved_at = now()
  where tx_hash = v_hash;
  insert into public.notifications (user_id, type, title, message, payload)
  values (v_w.user_id, 'withdrawal_sent', 'Penarikan terkirim',
    'Penarikan ' || v_w.amount_usdt::text || ' USDT terkirim ke '
      || v_w.destination_display || '. Tx hash ' || v_hash || '.',
    jsonb_build_object('withdrawal_id', v_w.id, 'tx_hash', v_hash));
  return jsonb_build_object('ok', true, 'code', 'ok',
    'withdrawal', public.withdrawal_json(v_w));
end;
$func$;
revoke execute on function public.mark_withdrawal_sent(uuid, text, bigint) from public;
grant execute on function public.mark_withdrawal_sent(uuid, text, bigint) to service_role;

create or replace function public.mark_withdrawal_failed(
  p_withdrawal_id uuid,
  p_failure_kind text,
  p_failure_detail text default null,
  p_tx_hash text default null,
  p_nonce bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_w public.withdrawal_requests;
  v_was text;
  v_hash text := lower(nullif(coalesce(p_tx_hash, ''), ''));
begin
  if p_failure_kind not in ('reverted', 'not_broadcast', 'unknown',
                            'config', 'insufficient_platform') then
    return jsonb_build_object('ok', false, 'code', 'invalid',
      'message', 'Jenis kegagalan tidak dikenal.');
  end if;
  select * into v_w from public.withdrawal_requests
  where id = p_withdrawal_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'notfound',
      'message', 'Pengajuan penarikan tidak ditemukan.');
  end if;
  if v_w.status = 'sent' then
    return jsonb_build_object('ok', true, 'code', 'already_sent',
      'withdrawal', public.withdrawal_json(v_w));
  end if;
  if v_w.status in ('pending', 'rejected') then
    return jsonb_build_object('ok', false, 'code', v_w.status,
      'message', 'Pengajuan belum disetujui atau sudah ditolak.',
      'withdrawal', public.withdrawal_json(v_w));
  end if;
  v_was := v_w.status;
  update public.withdrawal_requests
  set status = 'failed', failure_kind = p_failure_kind,
      failure_detail = left(coalesce(p_failure_detail, ''), 300),
      tx_hash = coalesce(v_hash, tx_hash),
      nonce = coalesce(p_nonce, nonce),
      send_lease_until = null, updated_at = now()
  where id = v_w.id
  returning * into v_w;
  if v_w.tx_hash is not null then
    update public.withdrawal_attempts
    set status = case when p_failure_kind = 'unknown'
                      then 'unknown' else 'failed' end,
        failure_kind = p_failure_kind,
        failure_detail = left(coalesce(p_failure_detail, ''), 300),
        resolved_at = case when p_failure_kind = 'unknown'
                           then null else now() end
    where tx_hash = v_w.tx_hash;
  end if;
  if v_was = 'sending' then
    perform public.withdrawal_notify_admins(
      'withdrawal_failed', 'Penarikan gagal dikirim',
      'Penarikan ' || v_w.amount_usdt::text || ' USDT gagal ('
        || p_failure_kind || '). Periksa Dompet > Admin untuk kirim ulang.',
      jsonb_build_object('withdrawal_id', v_w.id,
        'failure_kind', p_failure_kind));
  end if;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'withdrawal', public.withdrawal_json(v_w));
end;
$func$;
revoke execute on function public.mark_withdrawal_failed(uuid, text, text, text, bigint) from public;
grant execute on function public.mark_withdrawal_failed(uuid, text, text, text, bigint) to service_role;

-- Hot wallet di atas $1.000: notifikasi admin sweep sekali per hari
-- WIB. Dipanggil Edge Function saat kirim dan saat Admin dibuka.
create or replace function public.notify_hot_wallet_sweep(p_balance_usdt numeric)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_count integer := 0;
begin
  if p_balance_usdt is null or p_balance_usdt <= 1000 then
    return jsonb_build_object('ok', true, 'code', 'ok',
      'notified', false, 'balance_usdt', p_balance_usdt);
  end if;
  if exists (
    select 1 from public.notifications
    where type = 'hot_wallet_sweep'
      and created_at >= (date_trunc('day', now() at time zone 'Asia/Jakarta')
                           at time zone 'Asia/Jakarta')) then
    return jsonb_build_object('ok', true, 'code', 'ok',
      'notified', false, 'balance_usdt', p_balance_usdt);
  end if;
  v_count := public.withdrawal_notify_admins(
    'hot_wallet_sweep', 'Hot wallet di atas $1.000',
    'Saldo USDT hot wallet platform ' || p_balance_usdt::text
      || ' USDT, di atas batas $1.000. Pindahkan kelebihan ke wallet dingin.',
    jsonb_build_object('balance_usdt', p_balance_usdt));
  return jsonb_build_object('ok', true, 'code', 'ok',
    'notified', v_count > 0, 'balance_usdt', p_balance_usdt);
end;
$func$;
revoke execute on function public.notify_hot_wallet_sweep(numeric) from public;
grant execute on function public.notify_hot_wallet_sweep(numeric) to service_role;

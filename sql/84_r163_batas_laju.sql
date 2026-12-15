-- R163 batas laju wallet + Binance (audit Fase 7 temuan E6).
-- OLE Signals: 84_r163_batas_laju.sql
--
-- wallet-email request/confirm (tambah/hapus wallet + buka beku)
-- dan binance-connect belum punya rem: spam kode menghabiskan
-- kuota SMTP bersama, connect jadi oracle key + risiko ban IP
-- egress. Batas disetujui user 2026-12-15: 5 kali per jam per
-- akun, sama seperti ambil kode email/kata sandi/penarikan.
--
-- Satu tabel + satu fungsi generik untuk permukaan baru ini,
-- pola jendela sama dengan consume_*_attempt R141/R146/R150
-- (jendela tetap 1 jam dari percobaan pertama, hitungan naik
-- walau ditolak, reset sesudah jendela lewat). Tiga tabel lama
-- tidak disentuh ronde ini.
--
-- binance-account dan binance-send-order SENGAJA tidak dibatasi
-- 5/jam: account dibaca dialog posting/salin untuk estimasi
-- likuidasi dan salinan sah bisa lebih dari 5 per jam, batas
-- itu memutus produk. Rem untuk keduanya butuh angka sendiri.
--
-- Idempoten: aman dijalankan ulang.

create table if not exists public.rate_limits (
  user_id uuid not null references public.profiles (id) on delete cascade,
  action text not null check (action in (
    'wallet_request', 'wallet_confirm', 'binance_connect')),
  window_started_at timestamptz not null default now(),
  attempt_count integer not null default 0,
  primary key (user_id, action)
);
comment on table public.rate_limits is
  'Batas laju R163 per pengguna per jam (wallet + binance-connect, 5/jam). Hanya RPC service_role.';
alter table public.rate_limits enable row level security;
grant select, insert, update, delete on public.rate_limits to service_role;

create or replace function public.consume_rate_attempt(
  p_user_id uuid,
  p_action text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_limit integer := 5;
  v_count integer;
  v_window timestamptz;
begin
  if p_action not in ('wallet_request', 'wallet_confirm', 'binance_connect') then
    return jsonb_build_object('ok', false, 'code', 'invalid',
      'message', 'Jenis permintaan tidak dikenal.');
  end if;
  insert into public.rate_limits (user_id, action, window_started_at, attempt_count)
  values (p_user_id, p_action, now(), 1)
  on conflict (user_id, action) do update
  set attempt_count = case
        when public.rate_limits.window_started_at <= now() - interval '1 hour'
        then 1
        else public.rate_limits.attempt_count + 1 end,
      window_started_at = case
        when public.rate_limits.window_started_at <= now() - interval '1 hour'
        then now()
        else public.rate_limits.window_started_at end
  returning attempt_count, window_started_at into v_count, v_window;
  if v_count > v_limit then
    return jsonb_build_object('ok', false, 'code', 'rate_limited',
      'message', 'Terlalu banyak percobaan. Coba lagi nanti.',
      'retry_after', v_window + interval '1 hour');
  end if;
  return jsonb_build_object('ok', true, 'code', 'ok');
end;
$func$;
revoke execute on function public.consume_rate_attempt(uuid, text)
  from public, anon, authenticated;
grant execute on function public.consume_rate_attempt(uuid, text)
  to service_role;

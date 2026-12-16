-- R181 batas laju Binance account + send-order (audit Fase 7 E6).
-- OLE Signals: 92_r181_batas_laju_binance.sql
--
-- Lanjutan R163/sql/84: binance-account (cek saldo) dan
-- binance-send-order (kirim/batal/ganti order) belum punya rem.
-- Angka disetujui user 2026-12-16: account 30 kali per menit
-- per akun, send-order 60 kali per menit per akun. Pemakaian
-- normal tidak kena, panggilan berulang ditolak sementara.
--
-- Tabel + fungsi generik R163 dipakai ulang: consume_rate_attempt
-- kini memilih batas + jendela per action. Tiga action lama
-- tetap 5 per jam persis seperti sql/84.
--
-- Idempoten: aman dijalankan ulang. JANGAN terapkan ulang
-- sql/84 sesudah file ini (constraint + fungsi akan mundur).

alter table public.rate_limits
  drop constraint if exists rate_limits_action_check;
alter table public.rate_limits
  add constraint rate_limits_action_check check (action in (
    'wallet_request', 'wallet_confirm', 'binance_connect',
    'binance_account', 'binance_send_order'));
comment on table public.rate_limits is
  'Batas laju per pengguna: wallet + binance-connect 5/jam (R163), binance-account 30/menit + binance-send-order 60/menit (R181). Hanya RPC service_role.';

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
  v_limit integer;
  v_window_len interval;
  v_count integer;
  v_window timestamptz;
begin
  case p_action
    when 'wallet_request', 'wallet_confirm', 'binance_connect' then
      v_limit := 5;
      v_window_len := interval '1 hour';
    when 'binance_account' then
      v_limit := 30;
      v_window_len := interval '1 minute';
    when 'binance_send_order' then
      v_limit := 60;
      v_window_len := interval '1 minute';
    else
      return jsonb_build_object('ok', false, 'code', 'invalid',
        'message', 'Jenis permintaan tidak dikenal.');
  end case;
  insert into public.rate_limits (user_id, action, window_started_at, attempt_count)
  values (p_user_id, p_action, now(), 1)
  on conflict (user_id, action) do update
  set attempt_count = case
        when public.rate_limits.window_started_at <= now() - v_window_len
        then 1
        else public.rate_limits.attempt_count + 1 end,
      window_started_at = case
        when public.rate_limits.window_started_at <= now() - v_window_len
        then now()
        else public.rate_limits.window_started_at end
  returning attempt_count, window_started_at into v_count, v_window;
  if v_count > v_limit then
    return jsonb_build_object('ok', false, 'code', 'rate_limited',
      'message', 'Terlalu banyak percobaan. Coba lagi nanti.',
      'retry_after', v_window + v_window_len);
  end if;
  return jsonb_build_object('ok', true, 'code', 'ok');
end;
$func$;
revoke execute on function public.consume_rate_attempt(uuid, text)
  from public, anon, authenticated;
grant execute on function public.consume_rate_attempt(uuid, text)
  to service_role;

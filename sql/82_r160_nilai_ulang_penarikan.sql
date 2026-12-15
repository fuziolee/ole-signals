-- R160 nilai ulang penarikan (Fase 7 F3)
-- OLE Signals: 82_r160_nilai_ulang_penarikan.sql
-- Pengajuan antre dinilai ulang saat admin menyetujui dan tepat
-- sebelum kirim diklaim: beku, kunci 24 jam, dan KYC mode saat ini.
-- Gagal cek = status tidak berubah dan tidak terkirim. Satu helper
-- withdrawal_recheck dipakai minta kode, konfirmasi, setujui, kirim.
-- Rekonsiliasi tx yang sudah broadcast tidak terhalang: sender.ts
-- memeriksa receipt attempt lama sebelum claim_withdrawal_send.

create or replace function public.withdrawal_recheck(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_block jsonb;
begin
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
  return jsonb_build_object('ok', true, 'code', 'ok');
end;
$func$;
revoke execute on function public.withdrawal_recheck(uuid) from public;
revoke execute on function public.withdrawal_recheck(uuid) from anon, authenticated;
grant execute on function public.withdrawal_recheck(uuid) to service_role;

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
  v_block := public.withdrawal_recheck(p_user_id);
  if not coalesce((v_block ->> 'ok')::boolean, false) then
    return v_block;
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

create or replace function public.approve_withdrawal(p_withdrawal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_w public.withdrawal_requests;
  v_recheck jsonb;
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
  if v_w.status in ('pending', 'approved', 'failed') then
    v_recheck := public.withdrawal_recheck(v_w.user_id);
    if not coalesce((v_recheck ->> 'ok')::boolean, false) then
      return v_recheck || jsonb_build_object(
        'withdrawal', public.withdrawal_admin_json(v_w));
    end if;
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

create or replace function public.claim_withdrawal_send(p_withdrawal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_w public.withdrawal_requests;
  v_recheck jsonb;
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
  v_recheck := public.withdrawal_recheck(v_w.user_id);
  if not coalesce((v_recheck ->> 'ok')::boolean, false) then
    return v_recheck || jsonb_build_object(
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

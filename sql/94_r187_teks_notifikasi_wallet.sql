-- OLE Signals: 94_r187_teks_notifikasi_wallet.sql
-- R187: teks notifikasi jadwal buka beku masih menyebut
-- "menu Wallet di Profil"; tempat benarnya Pengaturan >
-- Akun Penarikan (Settings > Withdrawal Account) sejak R118.
-- Badan confirm_wallet_change persis sql/69, delta satu baris
-- teks notifikasi. Notifikasi lama yang sudah terkirim ikut
-- dibetulkan. Idempoten: aman dijalankan ulang.
-- JANGAN terapkan ulang sql/69 sesudah file ini.

create or replace function public.confirm_wallet_change(
  p_request_id uuid,
  p_code text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_req public.wallet_change_requests;
  v_wallet public.user_wallets;
  v_count integer;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'notloggedin',
      'message', 'Anda harus masuk terlebih dahulu.');
  end if;
  select * into v_req from public.wallet_change_requests
  where id = p_request_id and user_id = v_actor
  for update;
  if not found or v_req.consumed_at is not null then
    return jsonb_build_object('ok', false, 'code', 'requestgone',
      'message', 'Permintaan tidak ditemukan atau sudah dipakai. Buat permintaan baru.');
  end if;
  if v_req.expires_at <= now() then
    update public.wallet_change_requests set consumed_at = now()
    where id = v_req.id;
    return jsonb_build_object('ok', false, 'code', 'codeexpired',
      'message', 'Kode kedaluwarsa. Buat permintaan baru.');
  end if;
  if v_req.code_hash <> public.wallet_code_hash(trim(coalesce(p_code, ''))) then
    update public.wallet_change_requests
    set attempts = attempts + 1,
        consumed_at = case when attempts + 1 >= 5 then now() end
    where id = v_req.id;
    return jsonb_build_object('ok', false, 'code', 'codewrong',
      'message', 'Kode salah. Periksa email Anda dan coba lagi.');
  end if;
  update public.wallet_change_requests set consumed_at = now()
  where id = v_req.id;

  if v_req.action = 'notme' then
    return public.wallet_apply_not_me(v_actor, v_req.wallet_id);
  end if;

  perform public.wallet_security_row(v_actor);

  if v_req.action = 'add' then
    -- Validasi ulang saat berlaku: keadaan bisa berubah sejak minta kode.
    select count(*) into v_count from public.user_wallets
    where user_id = v_actor;
    if v_count >= 3 then
      return jsonb_build_object('ok', false, 'code', 'walletlimit',
        'message', 'Jatah wallet terdaftar maks 3. Hapus satu dulu.');
    end if;
    if exists (select 1 from public.user_wallets where address = v_req.address) then
      return jsonb_build_object('ok', false, 'code', 'duplicatetaken',
        'message', 'Alamat ini sudah terdaftar.');
    end if;
    insert into public.user_wallets (user_id, address, address_display, is_main)
    values (v_actor, v_req.address, v_req.address_display, v_count = 0)
    returning * into v_wallet;
    update public.wallet_security
    set withdraw_locked_until = now() + interval '24 hours', updated_at = now()
    where user_id = v_actor;
    insert into public.notifications (user_id, type, title, message, payload)
    values (v_actor, 'wallet_added', 'Wallet ditambahkan',
      'Wallet ' || v_wallet.address_display || ' ditambahkan dan langsung bisa dipakai membayar. Penarikan terkunci 24 jam. Bila ini bukan Anda, tekan tombol Ini bukan saya.',
      jsonb_build_object('wallet_id', v_wallet.id,
        'address_display', v_wallet.address_display, 'action', 'add'));
    return jsonb_build_object('ok', true, 'code', 'ok', 'action', 'add',
      'wallet_id', v_wallet.id, 'address_display', v_wallet.address_display,
      'is_main', v_wallet.is_main);
  end if;

  if v_req.action = 'remove' then
    delete from public.user_wallets
    where id = v_req.wallet_id and user_id = v_actor
    returning * into v_wallet;
    if not found then
      return jsonb_build_object('ok', false, 'code', 'notfound',
        'message', 'Wallet tidak ditemukan di akun Anda.');
    end if;
    if v_wallet.is_main then
      update public.user_wallets set is_main = true
      where id = (select id from public.user_wallets
                  where user_id = v_actor order by created_at limit 1);
    end if;
    update public.wallet_security
    set withdraw_locked_until = now() + interval '24 hours', updated_at = now()
    where user_id = v_actor;
    insert into public.notifications (user_id, type, title, message, payload)
    values (v_actor, 'wallet_removed', 'Wallet dihapus',
      'Wallet ' || v_wallet.address_display || ' dihapus. Penarikan terkunci 24 jam. Bila ini bukan Anda, tekan tombol Ini bukan saya.',
      jsonb_build_object('wallet_id', v_wallet.id,
        'address_display', v_wallet.address_display, 'action', 'remove'));
    return jsonb_build_object('ok', true, 'code', 'ok', 'action', 'remove',
      'wallet_id', v_wallet.id, 'address_display', v_wallet.address_display);
  end if;

  if v_req.action = 'unfreeze' then
    update public.wallet_security
    set unfreeze_scheduled_at = now() + interval '24 hours', updated_at = now()
    where user_id = v_actor and frozen_at is not null;
    insert into public.notifications (user_id, type, title, message)
    values (v_actor, 'wallet_unfreeze_scheduled', 'Buka beku terjadwal',
      'Penarikan akan dibuka kembali 24 jam dari sekarang. Bila ini bukan Anda, batalkan dari Pengaturan > Akun Penarikan.');
    return jsonb_build_object('ok', true, 'code', 'ok', 'action', 'unfreeze',
      'unfreeze_scheduled_at', now() + interval '24 hours');
  end if;

  return jsonb_build_object('ok', false, 'code', 'invalid',
    'message', 'Jenis permintaan tidak dikenal.');
end;
$func$;
revoke execute on function public.confirm_wallet_change(uuid, text) from public;
grant execute on function public.confirm_wallet_change(uuid, text) to authenticated;

-- Betulkan notifikasi lama yang sudah terkirim dengan teks lama.
update public.notifications
set message = replace(message,
  'batalkan dari menu Wallet di Profil.',
  'batalkan dari Pengaturan > Akun Penarikan.')
where message like '%batalkan dari menu Wallet di Profil.%';

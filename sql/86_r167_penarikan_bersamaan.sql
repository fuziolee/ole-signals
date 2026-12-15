-- R167 penarikan bersamaan (Fase 7 E3)
-- OLE Signals: 86_r167_penarikan_bersamaan.sql
-- Lease kirim lama hanya per baris: dua penarikan berbeda bisa
-- sama-sama klaim, membaca nonce pending yang sama, lalu satu
-- ditolak nonce too low dan macet unknown dengan saldo terkunci.
-- Sekarang klaim kirim diserialisasi global: advisory lock
-- transaksi membuat dua klaim bersamaan antre di database, dan
-- klaim ditolak send_busy selama penarikan LAIN berstatus sending
-- (lease aktif maupun kedaluwarsa, prosesnya bisa mati sesudah
-- broadcast) atau failed unknown dengan tx hash tercatat.
-- Penarikan yang menghalangi diselesaikan dulu lewat Kirim ulang
-- penarikan itu sendiri: rekonsiliasi receipt di sender.ts jalan
-- sebelum klaim, dan klaim dirinya sendiri tidak terhalang.
-- Status penarikan yang ditolak tidak berubah, attempts tidak naik.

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
  -- Serialisasi klaim antar penarikan: tanpa ini dua transaksi
  -- klaim bersamaan sama-sama tidak melihat sending lawan yang
  -- belum commit.
  perform pg_advisory_xact_lock(hashtext('ole_withdrawal_send_global'));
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
  if exists (
    select 1 from public.withdrawal_requests
    where id <> v_w.id
      and (status = 'sending'
        or (status = 'failed' and failure_kind = 'unknown'
            and tx_hash is not null))) then
    return jsonb_build_object('ok', false, 'code', 'send_busy',
      'message', 'Penarikan lain sedang dikirim atau belum jelas hasilnya. Selesaikan penarikan itu dulu lewat Kirim ulang, lalu coba lagi.',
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
revoke execute on function public.claim_withdrawal_send(uuid) from anon, authenticated;
grant execute on function public.claim_withdrawal_send(uuid) to service_role;

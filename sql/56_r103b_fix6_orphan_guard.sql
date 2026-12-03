-- ============================================================================
-- OLE Signals - sql/56_r103b_fix6_orphan_guard.sql
-- Ronde R103b-fix6 (D3, §6.5): hapus salinan TIDAK BOLEH yatim.
--
-- REDESAIN (bukan yang direncanakan semula): plan §2.2 R3 meminta
-- trigger guard_copy_delete_active diperluas dengan cek
-- `current_user = 'authenticated'` untuk membedakan hapus klien vs
-- hapus server (Edge Function cancel). Asumsi itu TERBUKTI SALAH di
-- scratch (tests/56, D3-8e): di dalam fungsi SECURITY DEFINER,
-- current_user adalah PEMILIK fungsi (postgres) untuk KEDUA pemanggil
-- (PostgREST authenticated maupun Edge Function service_role),
-- sehingga cek itu tidak pernah menyala dan trigger tidak pernah
-- menolak. Bukti perilaku: DELETE salinan ber-order sebagai
-- authenticated dengan trigger tiruan R3 tetap BERHASIL (DELETE 1).
-- Yang MEMBEDAKAN keduanya adalah klaim JWT
-- (request.jwt.claims -> role: 'authenticated' vs 'service_role'),
-- mekanisme yang sama dipakai auth.uid().
--
-- Maka, sesuai plan §6.5, pengaman server dibangun sebagai RPC,
-- bukan trigger:
--   1. RPC baru public.delete_copy(p_copy_id uuid), SECURITY DEFINER,
--      grant authenticated saja: SATU-SATUNYA jalur hapus salinan
--      untuk klien. Urutan cek cermin pola RPC lain (copy_signal,
--      save_binance_key): login (auth.uid()) -> salinan ada -> milik
--      sendiri -> sinyal AKTIF ditolak ('signal_active', cermin
--      guard_copy_delete_active) -> masih punya order Binance ditolak
--      ('has_order') -> DELETE + {ok:true}.
--   2. `revoke delete on public.copies from authenticated`: hapus
--      langsung via RLS (api.uncopy lama) TIDAK LAGI MUNGKIN dari
--      klien. Policy copies_delete_own dibiarkan (tidak terjangkau
--      klien tanpa grant DELETE; tidak ada perilaku yang bergantung
--      pada pencabutannya).
--
-- TIDAK BERUBAH:
--   - guard_copy_delete_active (sql/43): cek AKTIF-nya tetap sebagai
--     backstop untuk DELETE oleh service_role / dashboard. Jalur
--     cancel Edge Function (binance-send-order) memeriksa sinyal
--     AKTIF DULU dan menolak sebelum DELETE, jadi tidak terblokir.
--   - Grant service_role atas copies (SELECT/UPDATE/DELETE, sql/53)
--     tetap: cancel pass + sync + Edge Function cancel tetap jalan.
--   - update_signal / update_copy (sql/54) dan copy_signal (sql/50)
--     tidak disentuh.
--
-- Idempotent. Satu Run SQL Editor.
-- ============================================================================

create or replace function public.delete_copy(p_copy_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_follower uuid;
  v_signal uuid;
  v_order text;
  v_status text;
begin
  if v_uid is null then
    return public.api_error('notloggedin', 'Harus login.');
  end if;
  select c.follower_id, c.signal_id, c.binance_order_id
    into v_follower, v_signal, v_order
  from public.copies c where c.id = p_copy_id;
  if not found then
    return public.api_error('notfound', 'Salinan tidak ditemukan.');
  end if;
  if v_follower <> v_uid then
    return public.api_error('forbidden', 'Salinan ini bukan milik Anda.');
  end if;
  select s.status into v_status from public.signals s where s.id = v_signal;
  -- Sinyal tidak ada (sudah dihapus / signal_id NULL): biarkan, cermin
  -- guard_copy_delete_active.
  if v_status = 'AKTIF' then
    return public.api_error('signal_active', 'Salinan sinyal AKTIF tidak bisa dibatalkan dari sini. Tutup posisinya di akun Binance Anda.');
  end if;
  if v_order is not null then
    return public.api_error('has_order', 'Salinan ini masih punya order di Binance. Batalkan ordernya dulu dari aplikasi.');
  end if;
  delete from public.copies where id = p_copy_id;
  return jsonb_build_object('ok', true);
end;
$$;
comment on function public.delete_copy(uuid) is
  'R103b-fix6 (D3, §6.5): SATU-SATUNYA jalur hapus salinan untuk klien. Menolak hapus bila salinan masih punya order Binance (has_order) atau sinyalnya AKTIF (signal_active). Menggantikan trigger R3 plan yang TERBUKTI tidak bisa membedakan pemanggil (current_user di SECURITY DEFINER selalu pemilik fungsi; lihat tests/56 D3-8e).';

revoke execute on function public.delete_copy(uuid) from public;
grant execute on function public.delete_copy(uuid) to authenticated;

revoke delete on public.copies from authenticated;

-- ============================================================================
-- OLE Signals - sql/60_r103b_fix17_delete_filled_guard.sql
-- Ronde R103b-fix17 (lubang batal PENDING): salinan yang entry-nya
-- SUDAH TERISI tidak boleh dihapus, posisinya akan yatim tanpa SL/TP
-- dan tanpa yang mengelola.
--
-- Temuan: pengaman fix6 (sql/56) hanya menolak hapus bila
-- `binance_order_id IS NOT NULL` ('has_order'). Jalur klien untuk
-- salinan ber-order bukan RPC ini, melainkan aksi cancel Edge
-- (binance-send-order), yang tidak punya cek keterisian sama sekali:
-- entry terisi -> cancelEntryOrder no-op -> kaki SL/TP dibatalkan ->
-- baris dihapus -> posisi telanjang. Perbaikan UTAMA ada di sana
-- (pra-cek live + verifikasi-setelah-batal). File ini menambah guard
-- eksplisit di RPC sebagai defense-in-depth: hari ini 'has_order'
-- sudah menutupi kasus terisi secara tidak langsung (binance_order_id
-- tidak pernah di-null-kan sesudah kirim), tetapi invarian "salinan
-- terisi tidak boleh dihapus" harus tertulis sendiri sebagai predikat,
-- supaya tetap berdiri bila semantik 'has_order' berubah.
--
-- Guard baru (sesudah cek AKTIF, sebelum cek 'has_order'):
--   order_status IN ('partial','filled','tp_hit','sl_hit')
--   OR coalesce(binance_filled_qty, 0) > 0  -> 'entry_filled'.
-- Cek AKTIF tetap pertama; 'has_order' tetap untuk salinan 'sent'
-- yang belum terisi. Satu Run SQL Editor, idempotent.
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
  v_order_status text;
  v_filled numeric;
begin
  if v_uid is null then
    return public.api_error('notloggedin', 'Harus login.');
  end if;
  select c.follower_id, c.signal_id, c.binance_order_id, c.order_status, c.binance_filled_qty
    into v_follower, v_signal, v_order, v_order_status, v_filled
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
  -- R103b-fix17: salinan yang entry-nya sudah terisi TIDAK BOLEH
  -- dihapus. Predikat eksplisit atas status + qty terisi (lihat
  -- header file: 'has_order' di bawah sudah menutupinya secara
  -- tidak langsung, tetapi invarian ini harus tertulis sendiri).
  if v_order_status in ('partial', 'filled', 'tp_hit', 'sl_hit')
    or coalesce(v_filled, 0) > 0 then
    return public.api_error('entry_filled', 'Entry sudah terisi; tutup posisi di Binance.');
  end if;
  if v_order is not null then
    return public.api_error('has_order', 'Salinan ini masih punya order di Binance. Batalkan ordernya dulu dari aplikasi.');
  end if;
  delete from public.copies where id = p_copy_id;
  return jsonb_build_object('ok', true);
end;
$$;
comment on function public.delete_copy(uuid) is
  'R103b-fix17: + guard terisi (entry_filled): salinan partial/filled/tp_hit/sl_hit atau filled_qty > 0 tidak boleh dihapus (posisi akan yatim). Cek AKTIF + has_order dari sql/56 tetap. Perbaikan utama lubang ini ada di aksi cancel binance-send-order (pra-cek live + verifikasi-setelah-batal).';

revoke execute on function public.delete_copy(uuid) from public;
grant execute on function public.delete_copy(uuid) to authenticated;

revoke delete on public.copies from authenticated;

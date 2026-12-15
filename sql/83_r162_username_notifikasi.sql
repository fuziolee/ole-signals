-- R162: tutup celah username terlarang + payload notifikasi (audit F4/F5)
-- OLE Signals: 83_r162_username_notifikasi.sql
--
-- F4: check_username menolak substring reserved/banned, tetapi trigger
-- guard_profile_username/guard_trader_username hanya memeriksa
-- is_reserved_username (exact). PATCH langsung pemilik bisa memasang
-- support_team. Perbaikan: satu sumber aturan, trigger memakai fungsi
-- yang sama dengan check_username (username_banned + username_reserved
-- + is_reserved_username). Hanya saat username benar-benar berubah,
-- supaya baris lama tidak terkunci untuk update kolom lain.
--
-- F5: guard_notification_update belum memuat kolom payload (sql/69),
-- pemilik bisa mengubah payload notifikasinya sendiri. Perbaikan:
-- semua kolom selain is_read tidak boleh berubah.
-- Idempoten: aman dijalankan ulang.

create or replace function public.guard_profile_username()
returns trigger
language plpgsql
as $func$
begin
  if new.username is not null
     and (tg_op = 'INSERT' or new.username is distinct from old.username)
     and (public.username_banned(new.username)
          or public.username_reserved(new.username)
          or public.is_reserved_username(new.username)) then
    raise exception 'Username tidak boleh dipakai (nama yang dilindungi).'
      using errcode = '23514';
  end if;
  return new;
end;
$func$;

create or replace function public.guard_trader_username()
returns trigger
language plpgsql
as $func$
begin
  if new.username is not null
     and (tg_op = 'INSERT' or new.username is distinct from old.username)
     and (public.username_banned(new.username)
          or public.username_reserved(new.username)
          or public.is_reserved_username(new.username)) then
    raise exception 'Username tidak boleh dipakai (nama yang dilindungi).'
      using errcode = '23514';
  end if;
  return new;
end;
$func$;

create or replace function public.guard_notification_update()
returns trigger
language plpgsql
as $func$
begin
  if (new.id, new.user_id, new.type, new.title, new.message,
      new.signal_id, new.created_at, new.payload)
     is distinct from
     (old.id, old.user_id, old.type, old.title, old.message,
      old.signal_id, old.created_at, old.payload) then
    raise exception 'Notifikasi hanya boleh ditandai sudah dibaca.'
      using errcode = '42501';
  end if;
  return new;
end;
$func$;

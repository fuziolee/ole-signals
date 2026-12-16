-- ============================================================================
-- OLE Signals, 90_r178_bucket_avatars.sql
-- Kunci bucket avatars di server (audit Fase 7 NV3). Idempoten.
--
-- sql/08 sudah menetapkan allowed_mime_types + file_size_limit di repo,
-- tapi konfigurasi live bisa berbeda bila bucket dibuat/diubah lewat
-- dashboard. Migrasi ini menegaskan ulang konfigurasi itu, menambah
-- daftar ekstensi yang boleh pada policy tulis, dan menjaga kolom
-- avatar_url/trader_avatar_url supaya hanya menunjuk file bucket
-- avatars milik pengguna itu sendiri.
--
-- Catatan jujur: allowed_mime_types ditegakkan Storage API dari
-- content-type yang dikirim pengunggah, jadi isi file tetap bisa
-- menyamar. Ekstensi dibatasi gambar dan URL avatar dibatasi bucket
-- sendiri; file disajikan sebagai gambar dari domain Storage.
-- ============================================================================

-- 1. Konfigurasi bucket ditegaskan ulang persis sql/08.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars', 'avatars', true, 2097152,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 2. Policy tulis: folder sendiri DAN ekstensi gambar saja.
--    Nama file klien selalu <uid>/avatar-<ts>.<ext>.
drop policy if exists "avatars_insert_own" on storage.objects;
create policy "avatars_insert_own"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
    and name ~* ('^' || auth.uid()::text || '/[^/]+\.(jpg|jpeg|png|webp|gif)$')
  );

drop policy if exists "avatars_update_own" on storage.objects;
create policy "avatars_update_own"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
    and name ~* ('^' || auth.uid()::text || '/[^/]+\.(jpg|jpeg|png|webp|gif)$')
  );

-- 3. Guard URL avatar: hanya URL publik bucket avatars folder sendiri
--    di host project ini, ekstensi gambar. Nilai lain dinullkan, bukan
--    menggagalkan insert profil (metadata signup bisa membawa URL luar).
create or replace function public.guard_avatar_url()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_owner uuid;
  v_url text;
begin
  if tg_table_name = 'profiles' then
    v_owner := new.id;
    v_url := new.avatar_url;
  else
    v_owner := new.profile_id;
    v_url := new.trader_avatar_url;
  end if;

  if v_url is not null and v_url !~*
      ('^https://hhukbtpcsepjkszveejx\.supabase\.co/storage/v1/object/public/avatars/'
       || v_owner::text || '/[^/]+\.(jpg|jpeg|png|webp|gif)$') then
    v_url := null;
  end if;

  if tg_table_name = 'profiles' then
    new.avatar_url := v_url;
  else
    new.trader_avatar_url := v_url;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_profiles_avatar_url on public.profiles;
create trigger guard_profiles_avatar_url
  before insert or update of avatar_url on public.profiles
  for each row execute function public.guard_avatar_url();

drop trigger if exists guard_traders_avatar_url on public.traders;
create trigger guard_traders_avatar_url
  before insert or update of trader_avatar_url on public.traders
  for each row execute function public.guard_avatar_url();

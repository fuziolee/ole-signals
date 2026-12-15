-- R170: Wilayah pilihan saat daftar tersimpan ke profiles.region.
-- Klien mengirim kode negara ISO 3166-1 alpha-2 lewat metadata
-- pendaftaran (options.data.region); trigger handle_new_user
-- menyimpannya. Nilai tidak berbentuk kode dua huruf jatuh ke 'ID'.
-- Baris lama 'Indonesia' dinormalkan jadi 'ID', default jadi 'ID',
-- dan bentuk kode ditegakkan check constraint. Idempoten.

update public.profiles
set region = 'ID'
where region is null or region !~ '^[A-Z]{2}$';

alter table public.profiles
  alter column region set default 'ID';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'profiles_region_code'
      and conrelid = 'public.profiles'::regclass
  ) then
    alter table public.profiles
      add constraint profiles_region_code check (region ~ '^[A-Z]{2}$');
  end if;
end $$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $func$
begin
  insert into public.profiles (id, display_name, avatar_url, region)
  values (
    new.id,
    coalesce(
      new.raw_user_meta_data ->> 'display_name',
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      'trader'
    ),
    new.raw_user_meta_data ->> 'avatar_url',
    case
      when upper(coalesce(new.raw_user_meta_data ->> 'region', '')) ~ '^[A-Z]{2}$'
        then upper(new.raw_user_meta_data ->> 'region')
      else 'ID'
    end
  )
  on conflict (id) do nothing;
  return new;
end;
$func$;

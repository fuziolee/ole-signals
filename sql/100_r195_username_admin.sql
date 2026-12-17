-- R195 username admin buatan sendiri: tiap admin membuat username
-- khususnya sendiri satu kali di subtab Peran admin. Nama otomatis
-- bernomor R193 hanya nama sementara sampai username sendiri dibuat;
-- sesudah dibuat terkunci dan dipertahankan saat peran berubah.
-- Username admin tidak boleh sama dengan username follower, trader,
-- atau admin lain. Idempoten: aman dijalankan ulang sesudah sql/99.

alter table public.profiles
  add column if not exists admin_username_custom boolean not null default false;
alter table public.profiles
  drop constraint if exists profiles_admin_username_check;
alter table public.profiles
  add constraint profiles_admin_username_check
  check (admin_username is null
    or admin_username ~ '^[A-Za-z0-9_][A-Za-z0-9_.]{2,29}$');
create unique index if not exists profiles_admin_username_lower_uidx
  on public.profiles (lower(admin_username))
  where admin_username is not null;
grant select (admin_username_custom) on public.profiles to service_role;

-- Nama sementara berikutnya juga menghindari username pengguna lama.
create or replace function public.next_admin_username(p_role text, p_exclude uuid)
returns text language plpgsql stable security definer set search_path=public as $$
declare v_base text; v_n integer; v_name text;
begin
  v_base := case p_role when 'head' then 'admin_utama'
    when 'finance' then 'admin_keuangan'
    when 'moderation' then 'admin_moderasi' end;
  if v_base is null then return null; end if;
  v_n := case when p_role='head' then 0 else 1 end;
  loop
    v_name := v_base || case when v_n=0 then '' else v_n::text end;
    exit when not exists (
      select 1 from public.profiles
      where lower(admin_username)=lower(v_name)
        and id is distinct from p_exclude)
      and not exists (
        select 1 from public.profiles where lower(username)=lower(v_name))
      and not exists (
        select 1 from public.traders where lower(username)=lower(v_name));
    v_n := v_n + 1;
  end loop;
  return v_name;
end $$;
revoke all on function public.next_admin_username(text,uuid)
  from public, anon, authenticated;
grant execute on function public.next_admin_username(text,uuid) to service_role;

-- Jaga username admin + penanda buatannya dari PATCH langsung.
create or replace function public.guard_profile_kyc_columns()
returns trigger language plpgsql as $func$
begin
  if auth.uid() is not null
     and coalesce(current_setting('ole.role_change', true),'') <> '1'
     and (new.is_admin is distinct from old.is_admin
       or new.admin_role is distinct from old.admin_role
       or new.admin_username is distinct from old.admin_username
       or new.admin_username_custom is distinct from old.admin_username_custom) then
    raise exception 'Peran admin hanya boleh diubah kepala admin.' using errcode='42501';
  end if;
  if auth.uid() is not null
     and (new.kyc_status,new.kyc_full_name,new.kyc_provider,new.kyc_reference,
          new.kyc_submitted_at,new.kyc_verified_at,new.kyc_reject_reason)
         is distinct from
         (old.kyc_status,old.kyc_full_name,old.kyc_provider,old.kyc_reference,
          old.kyc_submitted_at,old.kyc_verified_at,old.kyc_reject_reason) then
    raise exception 'Kolom KYC hanya boleh diubah oleh sistem (Zyphe webhook).' using errcode='42501';
  end if;
  return new;
end $func$;

-- Username follower/trader tidak boleh mengambil username admin.
-- Kunci advisori yang sama dipakai set_my_admin_username supaya
-- perebutan nama yang sama terserialkan.
create or replace function public.guard_profile_username()
returns trigger language plpgsql as $func$
begin
  if new.username is not null
     and (tg_op = 'INSERT' or new.username is distinct from old.username) then
    perform pg_advisory_xact_lock(hashtext(lower(new.username)));
    if public.username_banned(new.username)
       or public.username_reserved(new.username)
       or public.is_reserved_username(new.username)
       or exists (select 1 from public.profiles
                  where lower(admin_username)=lower(new.username)) then
      raise exception 'Username tidak boleh dipakai (nama yang dilindungi).'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$func$;

create or replace function public.guard_trader_username()
returns trigger language plpgsql as $func$
begin
  if new.username is not null
     and (tg_op = 'INSERT' or new.username is distinct from old.username) then
    perform pg_advisory_xact_lock(hashtext(lower(new.username)));
    if public.username_banned(new.username)
       or public.username_reserved(new.username)
       or public.is_reserved_username(new.username)
       or exists (select 1 from public.profiles
                  where lower(admin_username)=lower(new.username)) then
      raise exception 'Username tidak boleh dipakai (nama yang dilindungi).'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$func$;

-- Buat username admin sendiri, satu kali. Kata support, moderator,
-- dan official tetap dilarang; kata admin boleh karena memang admin.
create or replace function public.set_my_admin_username(p_username text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_actor uuid := auth.uid();
  v_name text := regexp_replace(btrim(coalesce(p_username,'')), '^@+', '');
  v_profile public.profiles;
begin
  if v_actor is null then
    return jsonb_build_object('ok',false,'code','forbidden');
  end if;
  select * into v_profile from public.profiles
    where id=v_actor for update;
  if v_profile.admin_role is null then
    return jsonb_build_object('ok',false,'code','forbidden');
  end if;
  if v_profile.admin_username_custom then
    return jsonb_build_object('ok',false,'code','already_set',
      'admin_username',v_profile.admin_username);
  end if;
  if v_name !~ '^[A-Za-z0-9_][A-Za-z0-9_.]{2,29}$' then
    return jsonb_build_object('ok',false,'code','format');
  end if;
  if public.username_banned(v_name)
     or public.is_reserved_username(v_name)
     or replace(translate(lower(v_name), '0134578', 'oieastb'), '_', '')
        ~ '(support|moderator|official)' then
    return jsonb_build_object('ok',false,'code','reserved');
  end if;
  perform pg_advisory_xact_lock(hashtext(lower(v_name)));
  if exists (select 1 from public.profiles
             where lower(admin_username)=lower(v_name) and id<>v_actor)
     or exists (select 1 from public.profiles
                where lower(username)=lower(v_name))
     or exists (select 1 from public.traders
                where lower(username)=lower(v_name)) then
    return jsonb_build_object('ok',false,'code','taken');
  end if;
  perform set_config('ole.role_change','1',true);
  update public.profiles
    set admin_username=v_name, admin_username_custom=true
    where id=v_actor and admin_role is not null
      and not admin_username_custom;
  if not found then
    return jsonb_build_object('ok',false,'code','already_set');
  end if;
  return jsonb_build_object('ok',true,'code','ok','admin_username',v_name);
end $$;

-- Peran + username admin saya saat boot, termasuk sudah dibuat
-- sendiri atau masih nama sementara bernomor.
create or replace function public.get_my_admin_role() returns jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object(
    'admin_role', p.admin_role, 'admin_username', p.admin_username,
    'admin_username_custom', coalesce(p.admin_username_custom,false))
  from (select 1) s
  left join public.profiles p on p.id=auth.uid()
$$;

-- Tambah/edit peran: username buatan sendiri dipertahankan saat
-- peran berubah. Lepas peran melepas username admin; bila diangkat
-- lagi, admin membuat username sendiri satu kali lagi.
create or replace function public.set_admin_role(p_username text,p_role text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_target public.profiles; v_name text := ltrim(trim(coalesce(p_username,'')),'@');
  v_ids uuid[]; v_admin_name text; v_custom boolean;
begin
  if coalesce(public.admin_role_of(auth.uid()),'') <> 'head' then
    return jsonb_build_object('ok',false,'code','forbidden');
  end if;
  if p_role is not null and p_role not in ('head','finance','moderation') then
    return jsonb_build_object('ok',false,'code','bad_role');
  end if;
  select array_agg(distinct id) into v_ids from (
    select id from public.profiles where username=v_name or admin_username=v_name
    union all
    select profile_id from public.traders where username=v_name) s;
  if v_ids is null or cardinality(v_ids)=0 then
    return jsonb_build_object('ok',false,'code','not_found');
  end if;
  if cardinality(v_ids)>1 then
    return jsonb_build_object('ok',false,'code','ambiguous');
  end if;
  select * into v_target from public.profiles where id=v_ids[1];
  if v_target.id=auth.uid() and p_role is distinct from 'head' then
    return jsonb_build_object('ok',false,'code','self_demote');
  end if;
  if v_target.admin_role='head' and p_role is distinct from 'head'
     and (select count(*) from public.profiles where admin_role='head')<=1 then
    return jsonb_build_object('ok',false,'code','last_head');
  end if;
  v_custom := p_role is not null and v_target.admin_username_custom
    and v_target.admin_username is not null;
  v_admin_name := case
    when p_role is null then null
    when v_custom then v_target.admin_username
    when v_target.admin_role is not distinct from p_role
      and v_target.admin_username is not null then v_target.admin_username
    else public.next_admin_username(p_role, v_target.id) end;
  perform set_config('ole.role_change','1',true);
  update public.profiles
    set admin_role=p_role,is_admin=(p_role is not null),
        admin_username=v_admin_name, admin_username_custom=v_custom
    where id=v_target.id;
  return jsonb_build_object('ok',true,'code','ok','admin_username',v_admin_name);
end $$;

-- Catatan tindakan dan klaim tugas memakai username admin.
create or replace function public.log_admin_action(
  p_action text, p_target_type text, p_target_id text, p_detail jsonb)
returns void language plpgsql security definer set search_path=public as $$
declare v_actor uuid := auth.uid(); v_username text;
begin
  if v_actor is null or public.admin_role_of(v_actor) is null then
    return;
  end if;
  select coalesce(admin_username, username) into v_username
    from public.profiles where id=v_actor;
  insert into public.admin_audit_log
    (actor_id, actor_username, action, target_type, target_id, detail)
  values (v_actor, v_username, p_action, p_target_type, p_target_id,
          coalesce(p_detail, '{}'::jsonb));
end $$;
revoke all on function public.log_admin_action(text,text,text,jsonb)
  from public, anon, authenticated;

create or replace function public.admin_claim_json(p_type text,p_id uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object('claimed_by',c.claimed_by,
    'claimed_by_username',coalesce(p.admin_username,p.username),
    'claimed_at',c.claimed_at,
    'claimed_by_me',c.claimed_by=auth.uid())
  from public.admin_task_claims c join public.profiles p on p.id=c.claimed_by
  where c.task_type=p_type and c.task_id=p_id
$$;
revoke all on function public.admin_claim_json(text,uuid)
  from public, anon, authenticated;

revoke all on function public.set_my_admin_username(text),
  public.get_my_admin_role(), public.set_admin_role(text,text)
  from public, anon;
grant execute on function public.set_my_admin_username(text),
  public.get_my_admin_role(), public.set_admin_role(text,text)
  to authenticated;

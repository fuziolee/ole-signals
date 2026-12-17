-- R193 batasi akun admin: username admin tersendiri bernomor
-- (admin_utama, admin_keuangan1, admin_moderasi1, dst) dan akun
-- admin dilarang aktivitas trader/follower sebagai pengguna:
-- posting, ikuti, langganan, salin, auto salin, tarik dana.
-- Penegakan satu pintu lewat trigger guard_admin_user_activity.
-- Idempoten: aman dijalankan ulang sesudah sql/96-98.

alter table public.profiles add column if not exists admin_username text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname='profiles_admin_username_check') then
    alter table public.profiles add constraint profiles_admin_username_check
      check (admin_username is null
        or admin_username ~ '^admin_(utama|keuangan|moderasi)[0-9]*$');
  end if;
end $$;
create unique index if not exists profiles_admin_username_uidx
  on public.profiles (admin_username) where admin_username is not null;
grant select (admin_username) on public.profiles to service_role;

-- Nomor bebas berikutnya untuk peran. Kepala pertama admin_utama
-- tanpa nomor, kepala berikutnya admin_utama1, dst. Keuangan dan
-- moderasi selalu bernomor mulai 1.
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
      where admin_username=v_name and id is distinct from p_exclude);
    v_n := v_n + 1;
  end loop;
  return v_name;
end $$;
revoke all on function public.next_admin_username(text,uuid)
  from public, anon, authenticated;
grant execute on function public.next_admin_username(text,uuid) to service_role;

-- Admin lama yang belum punya username admin diberi nomor urut
-- menurut umur akun. Yang sudah punya tidak diubah.
do $$
declare r record;
begin
  for r in select id, admin_role from public.profiles
    where admin_role is not null and admin_username is null
    order by created_at, id
  loop
    update public.profiles
      set admin_username=public.next_admin_username(r.admin_role, r.id)
      where id=r.id;
  end loop;
end $$;
-- Bukan admin tidak boleh menyimpan username admin.
update public.profiles set admin_username=null
  where admin_role is null and admin_username is not null;

-- Jaga admin_username dari PATCH langsung, sama seperti peran.
create or replace function public.guard_profile_kyc_columns()
returns trigger language plpgsql as $func$
begin
  if auth.uid() is not null
     and coalesce(current_setting('ole.role_change', true),'') <> '1'
     and (new.is_admin is distinct from old.is_admin
       or new.admin_role is distinct from old.admin_role
       or new.admin_username is distinct from old.admin_username) then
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

-- Daftar admin menampilkan username admin, bukan username pengguna.
create or replace function public.get_admin_roles() returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') <> 'head' then
    return jsonb_build_object('is_head',false,'admins','[]'::jsonb);
  end if;
  return jsonb_build_object('is_head',true,'admins',coalesce((
    select jsonb_agg(jsonb_build_object(
        'username',coalesce(p.admin_username,p.username,t.username),
        'admin_username',p.admin_username,'admin_role',p.admin_role)
      order by p.admin_role,coalesce(p.admin_username,p.username,t.username))
    from public.profiles p
    left join public.traders t on t.profile_id=p.id
    where p.admin_role is not null),'[]'::jsonb));
end $$;

-- Tambah/edit peran: target dicari dari username pengguna, username
-- trader, atau username admin. Peran baru mendapat username admin
-- bernomor; peran sama mempertahankan nomor; lepas peran melepas
-- username admin.
create or replace function public.set_admin_role(p_username text,p_role text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_target public.profiles; v_name text := ltrim(trim(coalesce(p_username,'')),'@');
  v_ids uuid[]; v_admin_name text;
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
  v_admin_name := case
    when p_role is null then null
    when v_target.admin_role is not distinct from p_role
      and v_target.admin_username is not null then v_target.admin_username
    else public.next_admin_username(p_role, v_target.id) end;
  perform set_config('ole.role_change','1',true);
  update public.profiles
    set admin_role=p_role,is_admin=(p_role is not null),
        admin_username=v_admin_name
    where id=v_target.id;
  return jsonb_build_object('ok',true,'code','ok','admin_username',v_admin_name);
end $$;

-- Peran + username admin saya saat boot.
create or replace function public.get_my_admin_role() returns jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object(
    'admin_role', p.admin_role, 'admin_username', p.admin_username)
  from (select 1) s
  left join public.profiles p on p.id=auth.uid()
$$;

-- Satu penjaga aktivitas pengguna untuk akun admin. Berlaku juga
-- jalur server (fan-out auto salin, pemindai pembayaran) supaya
-- pengaturan lama tidak bisa menghasilkan salinan/langganan baru.
-- Update yang bukan aktivitas baru (status sinyal, jeda langganan,
-- penanda notifikasi auto salin) tetap lolos.
create or replace function public.guard_admin_user_activity()
returns trigger language plpgsql security definer set search_path=public as $$
declare v_owner uuid; v_new jsonb := to_jsonb(new); v_old jsonb;
begin
  if tg_op='UPDATE' then
    v_old := to_jsonb(old);
    if tg_table_name='subscriptions'
       and (v_new->>'ends_at')::timestamptz <= (v_old->>'ends_at')::timestamptz then
      return new;
    end if;
    if tg_table_name='auto_copy_settings'
       and (v_new->>'enabled') is not distinct from (v_old->>'enabled')
       and (v_new->>'risk_pct') is not distinct from (v_old->>'risk_pct')
       and (v_new->>'ref_balance_usd') is not distinct from (v_old->>'ref_balance_usd') then
      return new;
    end if;
  end if;
  v_owner := (v_new->>case tg_table_name
    when 'signals' then 'trader_id'
    when 'traders' then 'profile_id'
    when 'withdrawal_requests' then 'user_id'
    else 'follower_id' end)::uuid;
  if v_owner is not null and public.admin_role_of(v_owner) is not null then
    raise exception 'Akun admin hanya untuk kerja admin, bukan aktivitas pengguna.'
      using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_admin_user_activity()
  from public, anon, authenticated;

do $$
declare r record;
begin
  for r in select * from (values
    ('signals','insert'),('traders','insert'),('follows','insert'),
    ('subscriptions','insert or update of ends_at'),
    ('copies','insert'),
    ('auto_copy_settings','insert or update'),
    ('payment_tickets','insert'),('withdrawal_requests','insert'),
    ('binance_connections','insert or update')
  ) as t(tbl,events) loop
    if to_regclass('public.'||r.tbl) is not null then
      execute format('drop trigger if exists trg_guard_admin_user_activity on public.%I', r.tbl);
      execute format(
        'create trigger trg_guard_admin_user_activity before %s on public.%I '
        'for each row execute function public.guard_admin_user_activity()',
        r.events, r.tbl);
    end if;
  end loop;
end $$;

revoke all on function public.get_admin_roles(),
  public.set_admin_role(text,text), public.get_my_admin_role()
  from public, anon;
grant execute on function public.get_admin_roles(),
  public.set_admin_role(text,text), public.get_my_admin_role()
  to authenticated;

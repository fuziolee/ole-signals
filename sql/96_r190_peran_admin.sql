-- R190 peran admin: head semua, finance penarikan, moderation laporan/sanksi.
alter table public.profiles add column if not exists admin_role text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname='profiles_admin_role_check') then
    alter table public.profiles add constraint profiles_admin_role_check
      check (admin_role is null or admin_role in ('head','finance','moderation'));
  end if;
end $$;
update public.profiles set admin_role='head' where is_admin and admin_role is null;
update public.profiles set is_admin=(admin_role is not null)
 where is_admin is distinct from (admin_role is not null);

create or replace function public.admin_role_of(p_uid uuid)
returns text language sql stable security definer set search_path=public as $$
  select admin_role from public.profiles where id=p_uid
$$;
revoke all on function public.admin_role_of(uuid) from public, anon, authenticated;
grant execute on function public.admin_role_of(uuid) to service_role;
grant select (admin_role) on public.profiles to service_role;

-- Jaga admin_role/is_admin dari PATCH langsung; RPC kepala memakai GUC lokal.
create or replace function public.guard_profile_kyc_columns()
returns trigger language plpgsql as $func$
begin
  if auth.uid() is not null
     and coalesce(current_setting('ole.role_change', true),'') <> '1'
     and (new.is_admin is distinct from old.is_admin
       or new.admin_role is distinct from old.admin_role) then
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

drop trigger if exists trg_guard_profile_kyc_columns on public.profiles;
create trigger trg_guard_profile_kyc_columns before update on public.profiles
  for each row execute function public.guard_profile_kyc_columns();

-- Bungkus RPC lama: rename sekali, wrapper cek peran lalu panggil impl.
do $$
declare r record;
begin
  for r in select * from (values
    ('get_admin_withdrawals',''),('approve_withdrawal','uuid'),
    ('reject_withdrawal','uuid, text'),('get_my_withdrawal_state',''),
    ('grant_subscription','uuid, uuid, numeric, timestamptz'),
    ('admin_unfreeze_wallet','uuid'),('get_admin_reports',''),
    ('admin_update_report_status','uuid, text'),
    ('admin_reply_report','uuid, text'),
    ('admin_edit_last_report_reply','uuid, text'),
    ('admin_sanction_trader','uuid, text, integer'),
    ('admin_sanction_trader_direct','uuid, text, integer')
  ) as t(name,args) loop
    if to_regprocedure(format('public.%I(%s)',r.name,r.args)) is not null
       and to_regprocedure(format('public.%I(%s)',r.name||'_r190_impl',r.args)) is null then
      execute format('alter function public.%I(%s) rename to %I',r.name,r.args,r.name||'_r190_impl');
    end if;
  end loop;
end $$;

create or replace function public.get_admin_withdrawals() returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','finance') then
    return jsonb_build_object('ok',false,'code','forbidden','queue','[]'::jsonb,'history','[]'::jsonb);
  end if;
  return public.get_admin_withdrawals_r190_impl();
end $$;
create or replace function public.approve_withdrawal(p_withdrawal_id uuid) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','finance') then
    return jsonb_build_object('ok',false,'code','forbidden','message','Hanya Admin Keuangan yang bisa menyetujui penarikan.');
  end if;
  return public.approve_withdrawal_r190_impl(p_withdrawal_id);
end $$;
create or replace function public.reject_withdrawal(p_withdrawal_id uuid,p_reason text default null) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','finance') then
    return jsonb_build_object('ok',false,'code','forbidden','message','Hanya Admin Keuangan yang bisa menolak penarikan.');
  end if;
  return public.reject_withdrawal_r190_impl(p_withdrawal_id,p_reason);
end $$;
create or replace function public.get_my_withdrawal_state() returns jsonb
language plpgsql security definer set search_path=public as $$
declare v jsonb := public.get_my_withdrawal_state_r190_impl(); v_role text := public.admin_role_of(auth.uid());
begin
  return v || jsonb_build_object('admin_role',v_role,'is_admin',v_role in ('head','finance'));
end $$;
create or replace function public.grant_subscription(p_follower_id uuid,p_trader_id uuid,p_price_usd numeric,p_ends_at timestamptz) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') <> 'head' then
    return jsonb_build_object('ok',false,'code','forbidden','message','Hanya kepala admin.');
  end if;
  return public.grant_subscription_r190_impl(p_follower_id,p_trader_id,p_price_usd,p_ends_at);
end $$;
create or replace function public.admin_unfreeze_wallet(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') <> 'head' then
    return jsonb_build_object('ok',false,'code','forbidden','message','Hanya kepala admin.');
  end if;
  return public.admin_unfreeze_wallet_r190_impl(p_user_id);
end $$;
create or replace function public.get_admin_reports() returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_role text := public.admin_role_of(auth.uid());
begin
  if coalesce(v_role,'') not in ('head','moderation') then
    return jsonb_build_object('is_admin',false,'admin_role',v_role,'reports','[]'::jsonb);
  end if;
  return public.get_admin_reports_r190_impl() || jsonb_build_object('admin_role',v_role);
end $$;
create or replace function public.admin_update_report_status(p_report_id uuid,p_status text) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','moderation') then
    return jsonb_build_object('ok',false,'code','forbidden');
  end if;
  return public.admin_update_report_status_r190_impl(p_report_id,p_status);
end $$;
create or replace function public.admin_reply_report(p_report_id uuid,p_message text) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','moderation') then
    return jsonb_build_object('ok',false,'code','forbidden');
  end if;
  return public.admin_reply_report_r190_impl(p_report_id,p_message);
end $$;
create or replace function public.admin_edit_last_report_reply(p_report_id uuid,p_message text) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','moderation') then
    return jsonb_build_object('ok',false,'code','forbidden');
  end if;
  return public.admin_edit_last_report_reply_r190_impl(p_report_id,p_message);
end $$;
create or replace function public.admin_sanction_trader(p_report_id uuid,p_kind text,p_days integer default null) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','moderation') then
    return jsonb_build_object('ok',false,'code','forbidden');
  end if;
  return public.admin_sanction_trader_r190_impl(p_report_id,p_kind,p_days);
end $$;
create or replace function public.admin_sanction_trader_direct(p_trader_id uuid,p_kind text,p_days integer default null) returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','moderation') then
    return jsonb_build_object('ok',false,'code','forbidden');
  end if;
  return public.admin_sanction_trader_direct_r190_impl(p_trader_id,p_kind,p_days);
end $$;

create or replace function public.get_admin_roles() returns jsonb
language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()),'') <> 'head' then
    return jsonb_build_object('is_head',false,'admins','[]'::jsonb);
  end if;
  return jsonb_build_object('is_head',true,'admins',coalesce((
    select jsonb_agg(jsonb_build_object(
        'username',coalesce(p.username,t.username),'admin_role',p.admin_role)
      order by p.admin_role,coalesce(p.username,t.username))
    from public.profiles p
    left join public.traders t on t.profile_id=p.id
    where p.admin_role is not null),'[]'::jsonb));
end $$;

create or replace function public.set_admin_role(p_username text,p_role text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_target public.profiles; v_name text := ltrim(trim(coalesce(p_username,'')),'@');
  v_ids uuid[];
begin
  if coalesce(public.admin_role_of(auth.uid()),'') <> 'head' then
    return jsonb_build_object('ok',false,'code','forbidden');
  end if;
  if p_role is not null and p_role not in ('head','finance','moderation') then
    return jsonb_build_object('ok',false,'code','bad_role');
  end if;
  -- Username saja: cocokkan username follower (profiles) maupun
  -- username trader (traders). Dua akun berbeda = ambigu, tolak.
  select array_agg(distinct id) into v_ids from (
    select id from public.profiles where username=v_name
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
  perform set_config('ole.role_change','1',true);
  update public.profiles set admin_role=p_role,is_admin=(p_role is not null) where id=v_target.id;
  return jsonb_build_object('ok',true,'code','ok');
end $$;

revoke all on function public.get_admin_withdrawals(),public.approve_withdrawal(uuid),
 public.reject_withdrawal(uuid,text),public.get_my_withdrawal_state(),
 public.grant_subscription(uuid,uuid,numeric,timestamptz),public.admin_unfreeze_wallet(uuid),
 public.get_admin_reports(),public.admin_update_report_status(uuid,text),
 public.admin_reply_report(uuid,text),public.admin_edit_last_report_reply(uuid,text),
 public.admin_sanction_trader(uuid,text,integer),public.admin_sanction_trader_direct(uuid,text,integer),
 public.get_admin_roles(),public.set_admin_role(text,text) from public,anon;
grant execute on function public.get_admin_withdrawals(),public.approve_withdrawal(uuid),
 public.reject_withdrawal(uuid,text),public.get_my_withdrawal_state(),
 public.grant_subscription(uuid,uuid,numeric,timestamptz),public.admin_unfreeze_wallet(uuid),
 public.get_admin_reports(),public.admin_update_report_status(uuid,text),
 public.admin_reply_report(uuid,text),public.admin_edit_last_report_reply(uuid,text),
 public.admin_sanction_trader(uuid,text,integer),public.admin_sanction_trader_direct(uuid,text,integer),
 public.get_admin_roles(),public.set_admin_role(text,text) to authenticated;
-- Impl tertutup dari klien.
revoke all on function public.get_admin_withdrawals_r190_impl(),public.approve_withdrawal_r190_impl(uuid),
 public.reject_withdrawal_r190_impl(uuid,text),public.get_my_withdrawal_state_r190_impl(),
 public.grant_subscription_r190_impl(uuid,uuid,numeric,timestamptz),public.admin_unfreeze_wallet_r190_impl(uuid),
 public.get_admin_reports_r190_impl(),public.admin_update_report_status_r190_impl(uuid,text),
 public.admin_reply_report_r190_impl(uuid,text),public.admin_edit_last_report_reply_r190_impl(uuid,text),
 public.admin_sanction_trader_r190_impl(uuid,text,integer),public.admin_sanction_trader_direct_r190_impl(uuid,text,integer)
 from public,anon,authenticated;

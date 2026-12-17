-- R191 revisi klaim tugas: satu admin menangani satu laporan/
-- penarikan, admin lain terkunci sampai dilepas atau selesai.
-- Kepala admin bisa melepas klaim siapa pun dan tetap bertindak.
-- Idempoten, jalan sesudah sql/96 dan sql/97.
create table if not exists public.admin_task_claims (
  task_type text not null check (task_type in ('report','withdrawal')),
  task_id uuid not null,
  claimed_by uuid not null references public.profiles(id) on delete cascade,
  claimed_at timestamptz not null default now(),
  primary key (task_type, task_id)
);
alter table public.admin_task_claims enable row level security;
revoke all on public.admin_task_claims from public, anon, authenticated;
grant select, insert, update, delete on public.admin_task_claims to service_role;

create or replace function public.admin_claim_json(p_type text,p_id uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object('claimed_by',c.claimed_by,
    'claimed_by_username',p.username,'claimed_at',c.claimed_at,
    'claimed_by_me',c.claimed_by=auth.uid())
  from public.admin_task_claims c join public.profiles p on p.id=c.claimed_by
  where c.task_type=p_type and c.task_id=p_id
$$;
revoke all on function public.admin_claim_json(text,uuid) from public,anon,authenticated;

create or replace function public.claim_admin_task(p_task_type text,p_task_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_role text:=public.admin_role_of(auth.uid()); v_open boolean; v_claim jsonb;
begin
  if p_task_type='report' then
    if coalesce(v_role,'') not in ('head','moderation') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
    select status not in ('closed','rejected') into v_open from public.user_reports where id=p_task_id;
  elsif p_task_type='withdrawal' then
    if coalesce(v_role,'') not in ('head','finance') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
    select status in ('pending','approved','failed') into v_open from public.withdrawal_requests where id=p_task_id;
  else return jsonb_build_object('ok',false,'code','bad_type'); end if;
  if not coalesce(v_open,false) then return jsonb_build_object('ok',false,'code','not_open'); end if;
  insert into public.admin_task_claims(task_type,task_id,claimed_by)
  values(p_task_type,p_task_id,auth.uid()) on conflict do nothing;
  v_claim:=public.admin_claim_json(p_task_type,p_task_id);
  if (v_claim->>'claimed_by')::uuid<>auth.uid() then
    return jsonb_build_object('ok',false,'code','claimed','claim',v_claim);
  end if;
  return jsonb_build_object('ok',true,'code','ok','claim',v_claim);
end $$;

create or replace function public.release_admin_task(p_task_type text,p_task_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_role text:=public.admin_role_of(auth.uid());
begin
  if v_role is null then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  delete from public.admin_task_claims where task_type=p_task_type and task_id=p_task_id
    and (claimed_by=auth.uid() or v_role='head');
  if not found then return jsonb_build_object('ok',false,'code','not_claimed_by_me'); end if;
  return jsonb_build_object('ok',true,'code','ok');
end $$;

-- Null berarti boleh bertindak: pengklaim atau kepala admin.
create or replace function public.admin_task_guard(p_type text,p_id uuid)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare v_claim jsonb:=public.admin_claim_json(p_type,p_id);
begin
  if public.admin_role_of(auth.uid())='head' then return null; end if;
  if v_claim is null then return jsonb_build_object('ok',false,'code','claim_required','message','Ambil tugas dulu.'); end if;
  if (v_claim->>'claimed_by')::uuid<>auth.uid() then
    return jsonb_build_object('ok',false,'code','claimed','claim',v_claim,
      'message','Tugas sedang dikerjakan admin lain.');
  end if;
  return null;
end $$;
revoke all on function public.admin_task_guard(text,uuid) from public,anon,authenticated;
revoke all on function public.claim_admin_task(text,uuid),public.release_admin_task(text,uuid) from public,anon;
grant execute on function public.claim_admin_task(text,uuid),public.release_admin_task(text,uuid) to authenticated;

-- Daftar membawa nama pengklaim.
create or replace function public.get_admin_withdrawals() returns jsonb
language plpgsql security definer set search_path=public as $$
declare v jsonb; v_key text; v_rows jsonb;
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','finance') then
    return jsonb_build_object('ok',false,'code','forbidden','queue','[]'::jsonb,'history','[]'::jsonb);
  end if;
  v:=public.get_admin_withdrawals_r190_impl();
  foreach v_key in array array['queue','history'] loop
    select coalesce(jsonb_agg(r || coalesce(public.admin_claim_json('withdrawal',(r->>'id')::uuid),'{}'::jsonb)),'[]'::jsonb)
      into v_rows from jsonb_array_elements(coalesce(v->v_key,'[]'::jsonb)) r;
    v:=jsonb_set(v,array[v_key],v_rows);
  end loop;
  return v;
end $$;
create or replace function public.get_admin_reports() returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_role text:=public.admin_role_of(auth.uid()); v jsonb; v_rows jsonb;
begin
  if coalesce(v_role,'') not in ('head','moderation') then
    return jsonb_build_object('is_admin',false,'admin_role',v_role,'reports','[]'::jsonb);
  end if;
  v:=public.get_admin_reports_r190_impl() || jsonb_build_object('admin_role',v_role);
  select coalesce(jsonb_agg(r || coalesce(public.admin_claim_json('report',(r->>'id')::uuid),'{}'::jsonb)),'[]'::jsonb)
    into v_rows from jsonb_array_elements(coalesce(v->'reports','[]'::jsonb)) r;
  return jsonb_set(v,array['reports'],v_rows);
end $$;

-- Aksi terkunci klaim. Selesai/ditolak melepas klaim sendiri.
create or replace function public.approve_withdrawal(p_withdrawal_id uuid) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_guard jsonb;
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','finance') then
    return jsonb_build_object('ok',false,'code','forbidden','message','Hanya Admin Keuangan yang bisa menyetujui penarikan.');
  end if;
  v_guard:=public.admin_task_guard('withdrawal',p_withdrawal_id);
  if v_guard is not null then return v_guard; end if;
  return public.approve_withdrawal_r190_impl(p_withdrawal_id);
end $$;
create or replace function public.reject_withdrawal(p_withdrawal_id uuid,p_reason text default null) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_guard jsonb; v jsonb;
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','finance') then
    return jsonb_build_object('ok',false,'code','forbidden','message','Hanya Admin Keuangan yang bisa menolak penarikan.');
  end if;
  v_guard:=public.admin_task_guard('withdrawal',p_withdrawal_id);
  if v_guard is not null then return v_guard; end if;
  v:=public.reject_withdrawal_r190_impl(p_withdrawal_id,p_reason);
  if coalesce((v->>'ok')::boolean,false) then
    delete from public.admin_task_claims where task_type='withdrawal' and task_id=p_withdrawal_id;
  end if;
  return v;
end $$;
create or replace function public.admin_update_report_status(p_report_id uuid,p_status text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_guard jsonb; v jsonb;
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','moderation') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  v_guard:=public.admin_task_guard('report',p_report_id);
  if v_guard is not null then return v_guard; end if;
  v:=public.admin_update_report_status_r190_impl(p_report_id,p_status);
  if coalesce((v->>'ok')::boolean,false) and p_status in ('closed','rejected') then
    delete from public.admin_task_claims where task_type='report' and task_id=p_report_id;
  end if;
  return v;
end $$;
create or replace function public.admin_reply_report(p_report_id uuid,p_message text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_guard jsonb;
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','moderation') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  v_guard:=public.admin_task_guard('report',p_report_id);
  if v_guard is not null then return v_guard; end if;
  return public.admin_reply_report_r190_impl(p_report_id,p_message);
end $$;
create or replace function public.admin_edit_last_report_reply(p_report_id uuid,p_message text) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_guard jsonb;
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','moderation') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  v_guard:=public.admin_task_guard('report',p_report_id);
  if v_guard is not null then return v_guard; end if;
  return public.admin_edit_last_report_reply_r190_impl(p_report_id,p_message);
end $$;
create or replace function public.admin_sanction_trader(p_report_id uuid,p_kind text,p_days integer default null) returns jsonb
language plpgsql security definer set search_path=public as $$
declare v_guard jsonb; v jsonb;
begin
  if coalesce(public.admin_role_of(auth.uid()),'') not in ('head','moderation') then return jsonb_build_object('ok',false,'code','forbidden'); end if;
  v_guard:=public.admin_task_guard('report',p_report_id);
  if v_guard is not null then return v_guard; end if;
  v:=public.admin_sanction_trader_r190_impl(p_report_id,p_kind,p_days);
  if coalesce((v->>'ok')::boolean,false) then
    delete from public.admin_task_claims where task_type='report' and task_id=p_report_id;
  end if;
  return v;
end $$;
revoke all on function public.get_admin_withdrawals(),public.get_admin_reports(),
 public.approve_withdrawal(uuid),public.reject_withdrawal(uuid,text),
 public.admin_update_report_status(uuid,text),public.admin_reply_report(uuid,text),
 public.admin_edit_last_report_reply(uuid,text),public.admin_sanction_trader(uuid,text,integer)
 from public,anon;
grant execute on function public.get_admin_withdrawals(),public.get_admin_reports(),
 public.approve_withdrawal(uuid),public.reject_withdrawal(uuid,text),
 public.admin_update_report_status(uuid,text),public.admin_reply_report(uuid,text),
 public.admin_edit_last_report_reply(uuid,text),public.admin_sanction_trader(uuid,text,integer)
 to authenticated;

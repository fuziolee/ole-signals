-- R191 catatan tindakan admin + peran saya untuk menu Admin.
-- Tabel audit tertutup klien; hanya kepala admin membaca lewat RPC.
-- Pencatatan lewat trigger tabel, bukan membungkus ulang RPC R190.
-- Aktor auth.uid() yang punya peran admin saja yang dicatat;
-- tindakan sistem tanpa aktor admin tidak masuk catatan.
-- Idempoten: aman dijalankan ulang.

create table if not exists public.admin_audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete set null,
  actor_username text,
  action text not null check (action in (
    'withdrawal_approved', 'withdrawal_rejected',
    'report_closed', 'report_rejected',
    'report_replied', 'report_reply_edited',
    'sanction_freeze', 'sanction_ban', 'role_changed')),
  target_type text not null,
  target_id text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists admin_audit_log_created_idx
  on public.admin_audit_log (created_at desc);
alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from public, anon, authenticated;
grant select, insert on public.admin_audit_log to service_role;

-- Satu pintu pencatatan. Tanpa aktor admin (sistem/cron/service)
-- tidak dicatat.
create or replace function public.log_admin_action(
  p_action text, p_target_type text, p_target_id text, p_detail jsonb)
returns void language plpgsql security definer set search_path=public as $$
declare v_actor uuid := auth.uid(); v_username text;
begin
  if v_actor is null or public.admin_role_of(v_actor) is null then
    return;
  end if;
  select username into v_username from public.profiles where id=v_actor;
  insert into public.admin_audit_log
    (actor_id, actor_username, action, target_type, target_id, detail)
  values (v_actor, v_username, p_action, p_target_type, p_target_id,
          coalesce(p_detail, '{}'::jsonb));
end $$;
revoke all on function public.log_admin_action(text,text,text,jsonb)
  from public, anon, authenticated;

create or replace function public.audit_withdrawal()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if old.status='pending' and new.status='approved' then
    perform public.log_admin_action('withdrawal_approved', 'withdrawal',
      new.id::text, jsonb_build_object('amount_usdt', new.amount_usdt,
        'target_username', (select username from public.profiles
                            where id=new.user_id)));
  elsif new.status='rejected' and old.status<>'rejected' then
    perform public.log_admin_action('withdrawal_rejected', 'withdrawal',
      new.id::text, jsonb_build_object('amount_usdt', new.amount_usdt,
        'target_username', (select username from public.profiles
                            where id=new.user_id)));
  end if;
  return new;
end $$;

create or replace function public.audit_report()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.status='closed' and old.status<>'closed' then
    perform public.log_admin_action('report_closed', 'report', new.id::text,
      jsonb_build_object('target_username',
        (select username from public.profiles where id=new.trader_id)));
  elsif new.status='rejected' and old.status<>'rejected' then
    perform public.log_admin_action('report_rejected', 'report', new.id::text,
      jsonb_build_object('target_username',
        (select username from public.profiles where id=new.trader_id)));
  end if;
  return new;
end $$;

create or replace function public.audit_report_reply()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op='INSERT' then
    perform public.log_admin_action('report_replied', 'report',
      new.report_id::text, '{}'::jsonb);
  elsif new.message is distinct from old.message then
    perform public.log_admin_action('report_reply_edited', 'report',
      new.report_id::text, '{}'::jsonb);
  end if;
  return new;
end $$;

create or replace function public.audit_sanction()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  perform public.log_admin_action(
    case when new.kind='ban' then 'sanction_ban' else 'sanction_freeze' end,
    'trader', new.trader_id::text,
    jsonb_build_object('until', new.until, 'report_id', new.report_id,
      'target_username', (select username from public.profiles
                          where id=new.trader_id)));
  return new;
end $$;

create or replace function public.audit_role_change()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.admin_role is distinct from old.admin_role then
    perform public.log_admin_action('role_changed', 'profile', new.id::text,
      jsonb_build_object('target_username', coalesce(new.username,
        (select username from public.traders where profile_id=new.id)),
        'from_role', old.admin_role, 'to_role', new.admin_role));
  end if;
  return new;
end $$;

revoke all on function public.audit_withdrawal(), public.audit_report(),
  public.audit_report_reply(), public.audit_sanction(),
  public.audit_role_change() from public, anon, authenticated;

drop trigger if exists trg_audit_withdrawal on public.withdrawal_requests;
create trigger trg_audit_withdrawal after update of status
  on public.withdrawal_requests
  for each row execute function public.audit_withdrawal();
drop trigger if exists trg_audit_report on public.user_reports;
create trigger trg_audit_report after update of status
  on public.user_reports
  for each row execute function public.audit_report();
drop trigger if exists trg_audit_report_reply on public.report_replies;
create trigger trg_audit_report_reply after insert or update of message
  on public.report_replies
  for each row execute function public.audit_report_reply();
drop trigger if exists trg_audit_sanction on public.trader_sanctions;
create trigger trg_audit_sanction after insert or update
  on public.trader_sanctions
  for each row execute function public.audit_sanction();
drop trigger if exists trg_audit_role_change on public.profiles;
create trigger trg_audit_role_change after update of admin_role
  on public.profiles
  for each row execute function public.audit_role_change();

-- Peran saya saat boot: tampil/sembunyi menu Admin di klien.
-- Penegakan tetap di RPC masing-masing (R190).
create or replace function public.get_my_admin_role() returns jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object('admin_role', public.admin_role_of(auth.uid()))
$$;

-- Catatan tindakan: kepala admin saja.
create or replace function public.get_admin_audit(p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if coalesce(public.admin_role_of(auth.uid()), '') <> 'head' then
    return jsonb_build_object('is_head', false, 'entries', '[]'::jsonb);
  end if;
  return jsonb_build_object('is_head', true, 'entries', coalesce((
    select jsonb_agg(e order by e.created_at desc) from (
      select id, actor_username, action, target_type, target_id,
             detail, created_at
      from public.admin_audit_log
      order by created_at desc
      limit least(greatest(coalesce(p_limit, 100), 1), 200)
    ) e), '[]'::jsonb));
end $$;

revoke all on function public.get_my_admin_role(),
  public.get_admin_audit(integer) from public, anon;
grant execute on function public.get_my_admin_role(),
  public.get_admin_audit(integer) to authenticated;

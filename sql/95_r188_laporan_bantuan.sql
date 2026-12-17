-- OLE Signals: 95_r188_laporan_bantuan.sql
-- R188: laporan Bantuan sungguhan ke server (mengganti simpanan lokal
-- perangkat). Pengguna mengirim laporan trader, melihat daftar
-- laporannya sendiri, admin melihat semua laporan masuk di halaman
-- Admin dan menandai selesai (closed); status pengguna jadi Selesai. Tabel tidak terbuka langsung ke klien; semua
-- akses lewat RPC SECURITY DEFINER di bawah.
-- Idempoten: aman dijalankan ulang.

create table if not exists public.user_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  trader_id uuid not null references public.traders(profile_id) on delete cascade,
  reason text not null check (reason in (
    'manipulated_signal', 'suspected_fraud', 'unrealistic_claims', 'other'
  )),
  description text not null check (char_length(description) between 10 and 500),
  status text not null default 'received' check (status in (
    'received', 'reviewed', 'closed', 'rejected'
  )),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Revisi8: tabel yang sudah terbuat sebelum status rejected ada
-- ikut diperbarui, tetap idempoten.
alter table public.user_reports
  drop constraint if exists user_reports_status_check;
alter table public.user_reports
  add constraint user_reports_status_check
  check (status in ('received', 'reviewed', 'closed', 'rejected'));

create index if not exists user_reports_reporter_idx
  on public.user_reports (reporter_id, created_at desc);
create index if not exists user_reports_status_idx
  on public.user_reports (status, created_at desc);

alter table public.user_reports enable row level security;
revoke all on public.user_reports from public, anon, authenticated;
grant select, insert, update on public.user_reports to service_role;

-- Revisi11+12: satu balasan admin nempel pada laporan yang sama.
-- Pelapor membaca balasan di detail laporannya dan menerima
-- notifikasi. Sesudah dibalas admin hanya bisa mengedit balasan
-- terakhir itu, bukan menambah balasan baru.
create table if not exists public.report_replies (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.user_reports(id) on delete cascade,
  admin_id uuid not null references public.profiles(id) on delete cascade,
  message text not null check (char_length(message) between 1 and 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.report_replies
  add column if not exists updated_at timestamptz not null default now();
create index if not exists report_replies_report_idx
  on public.report_replies (report_id, created_at);
alter table public.report_replies enable row level security;
revoke all on public.report_replies from public, anon, authenticated;
grant select, insert, update on public.report_replies to service_role;

create or replace function public.submit_report(
  p_trader_id uuid,
  p_reason text,
  p_description text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_desc text := btrim(coalesce(p_description, ''));
  v_id uuid;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'not_logged_in');
  end if;
  if p_trader_id is null or p_trader_id = v_uid
     or not exists (select 1 from public.traders where profile_id = p_trader_id) then
    return jsonb_build_object('ok', false, 'code', 'trader_not_found');
  end if;
  if p_reason not in ('manipulated_signal', 'suspected_fraud', 'unrealistic_claims', 'other') then
    return jsonb_build_object('ok', false, 'code', 'invalid_reason');
  end if;
  if char_length(v_desc) < 10 or char_length(v_desc) > 500 then
    return jsonb_build_object('ok', false, 'code', 'invalid_description');
  end if;
  -- Rem spam: maksimal 10 laporan per pengguna per hari.
  if (select count(*) from public.user_reports
      where reporter_id = v_uid and created_at > now() - interval '1 day') >= 10 then
    return jsonb_build_object('ok', false, 'code', 'rate_limited');
  end if;
  insert into public.user_reports (reporter_id, trader_id, reason, description)
  values (v_uid, p_trader_id, p_reason, v_desc)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

create or replace function public.get_my_reports()
returns jsonb
language sql
security definer
set search_path = public
stable
as $$
  select coalesce(jsonb_agg(row_to_json(r)::jsonb order by r.created_at desc), '[]'::jsonb)
  from (
    select ur.id, ur.trader_id, t.username as trader_username,
           ur.reason, ur.description, ur.status, ur.created_at,
           coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id', rr.id, 'message', rr.message,
                      'created_at', rr.created_at,
                      'updated_at', rr.updated_at)
                    order by rr.created_at)
             from public.report_replies rr
             where rr.report_id = ur.id
           ), '[]'::jsonb) as replies
    from public.user_reports ur
    join public.traders t on t.profile_id = ur.trader_id
    where ur.reporter_id = auth.uid()
    order by ur.created_at desc
    limit 100
  ) r;
$$;

create or replace function public.get_admin_reports()
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_admin boolean;
begin
  select coalesce(is_admin, false) into v_admin
  from public.profiles where id = auth.uid();
  if not coalesce(v_admin, false) then
    return jsonb_build_object('is_admin', false, 'reports', '[]'::jsonb);
  end if;
  return jsonb_build_object(
    'is_admin', true,
    'reports', coalesce((
      select jsonb_agg(row_to_json(r)::jsonb order by r.created_at desc)
      from (
        select ur.id, ur.reporter_id, p.username as reporter_username,
               ur.trader_id, t.username as trader_username,
               ur.reason, ur.description, ur.status, ur.created_at,
               coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'id', rr.id, 'message', rr.message,
                          'created_at', rr.created_at,
                          'updated_at', rr.updated_at)
                        order by rr.created_at)
                 from public.report_replies rr
                 where rr.report_id = ur.id
               ), '[]'::jsonb) as replies
        from public.user_reports ur
        join public.traders t on t.profile_id = ur.trader_id
        left join public.profiles p on p.id = ur.reporter_id
        order by ur.created_at desc
        limit 200
      ) r
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_update_report_status(
  p_report_id uuid,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_report public.user_reports%rowtype;
  v_trader_username text;
begin
  if not exists (select 1 from public.profiles
                 where id = auth.uid() and is_admin) then
    return jsonb_build_object('ok', false, 'code', 'not_admin');
  end if;
  if p_status not in ('received', 'reviewed', 'closed', 'rejected') then
    return jsonb_build_object('ok', false, 'code', 'invalid_status');
  end if;
  select * into v_report
  from public.user_reports where id = p_report_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  -- Laporan yang sudah selesai atau ditolak tidak bisa diubah lagi,
  -- supaya notifikasi penolakan tidak terkirim dua kali.
  if v_report.status in ('closed', 'rejected') then
    return jsonb_build_object('ok', false, 'code', 'already_handled');
  end if;
  update public.user_reports
  set status = p_status, updated_at = now()
  where id = p_report_id;
  if p_status = 'rejected' then
    select username into v_trader_username
    from public.traders where profile_id = v_report.trader_id;
    insert into public.notifications (user_id, type, title, message)
    values (
      v_report.reporter_id, 'report_rejected', 'Laporan ditolak',
      'Laporan Anda tentang @' || coalesce(v_trader_username, 'trader')
        || ' ditolak admin sesudah ditinjau. Terima kasih sudah melapor.');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.admin_reply_report(
  p_report_id uuid,
  p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_msg text := btrim(coalesce(p_message, ''));
  v_report public.user_reports%rowtype;
  v_trader_username text;
  v_reply public.report_replies%rowtype;
begin
  if not exists (select 1 from public.profiles
                 where id = v_uid and is_admin) then
    return jsonb_build_object('ok', false, 'code', 'not_admin');
  end if;
  if char_length(v_msg) < 1 or char_length(v_msg) > 500 then
    return jsonb_build_object('ok', false, 'code', 'invalid_message');
  end if;
  select * into v_report
  from public.user_reports where id = p_report_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if exists (select 1 from public.report_replies
             where report_id = p_report_id) then
    return jsonb_build_object('ok', false, 'code', 'already_replied');
  end if;
  insert into public.report_replies (report_id, admin_id, message)
  values (p_report_id, v_uid, v_msg)
  returning * into v_reply;
  update public.user_reports set updated_at = now() where id = p_report_id;
  select username into v_trader_username
  from public.traders where profile_id = v_report.trader_id;
  insert into public.notifications (user_id, type, title, message)
  values (
    v_report.reporter_id, 'report_reply', 'Balasan admin',
    'Admin membalas laporan Anda tentang @'
      || coalesce(v_trader_username, 'trader')
      || '. Buka Bantuan lalu detail laporan untuk membacanya.');
  return jsonb_build_object(
    'ok', true,
    'reply', jsonb_build_object(
      'id', v_reply.id, 'message', v_reply.message,
      'created_at', v_reply.created_at,
      'updated_at', v_reply.updated_at));
end;
$$;

-- Revisi12: sesudah dibalas, admin mengedit balasan terakhir.
-- Balasan yang sama tidak mengirim notifikasi ulang.
create or replace function public.admin_edit_last_report_reply(
  p_report_id uuid,
  p_message text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_msg text := btrim(coalesce(p_message, ''));
  v_report public.user_reports%rowtype;
  v_trader_username text;
  v_reply public.report_replies%rowtype;
begin
  if not exists (select 1 from public.profiles
                 where id = v_uid and is_admin) then
    return jsonb_build_object('ok', false, 'code', 'not_admin');
  end if;
  if char_length(v_msg) < 1 or char_length(v_msg) > 500 then
    return jsonb_build_object('ok', false, 'code', 'invalid_message');
  end if;
  select * into v_report
  from public.user_reports where id = p_report_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  select * into v_reply
  from public.report_replies
  where report_id = p_report_id
  order by created_at desc, id desc
  limit 1
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_reply');
  end if;
  if v_reply.message = v_msg then
    return jsonb_build_object(
      'ok', true, 'unchanged', true,
      'reply', jsonb_build_object(
        'id', v_reply.id, 'message', v_reply.message,
        'created_at', v_reply.created_at,
        'updated_at', v_reply.updated_at));
  end if;
  update public.report_replies
  set message = v_msg, admin_id = v_uid, updated_at = now()
  where id = v_reply.id
  returning * into v_reply;
  update public.user_reports set updated_at = now() where id = p_report_id;
  select username into v_trader_username
  from public.traders where profile_id = v_report.trader_id;
  insert into public.notifications (user_id, type, title, message)
  values (
    v_report.reporter_id, 'report_reply', 'Balasan admin diperbarui',
    'Admin memperbarui balasan laporan Anda tentang @'
      || coalesce(v_trader_username, 'trader')
      || '. Buka Bantuan lalu detail laporan untuk membacanya.');
  return jsonb_build_object(
    'ok', true,
    'reply', jsonb_build_object(
      'id', v_reply.id, 'message', v_reply.message,
      'created_at', v_reply.created_at,
      'updated_at', v_reply.updated_at));
end;
$$;

revoke all on function public.submit_report(uuid, text, text) from public, anon;
revoke all on function public.get_my_reports() from public, anon;
revoke all on function public.get_admin_reports() from public, anon;
revoke all on function public.admin_update_report_status(uuid, text) from public, anon;
revoke all on function public.admin_reply_report(uuid, text) from public, anon;
revoke all on function public.admin_edit_last_report_reply(uuid, text) from public, anon;
grant execute on function public.submit_report(uuid, text, text) to authenticated;
grant execute on function public.get_my_reports() to authenticated;
grant execute on function public.get_admin_reports() to authenticated;
grant execute on function public.admin_update_report_status(uuid, text) to authenticated;
grant execute on function public.admin_reply_report(uuid, text) to authenticated;
grant execute on function public.admin_edit_last_report_reply(uuid, text) to authenticated;

-- R188 revisi5+6: tindakan admin dari detail laporan dan profil
-- trader kunjungan. Admin bisa membekukan trader 1/7/30 hari atau
-- banned permanen. Selama sanksi
-- berjalan trader tidak bisa posting sinyal dan langganan baru ke
-- trader itu ditutup (gratis, tiket bayar, bayar dari Dompet).
-- Langganan yang sudah berjalan tidak diputus. Trader menerima
-- notifikasi berisi jenis sanksi dan sampai kapan.
create table if not exists public.trader_sanctions (
  trader_id uuid primary key references public.traders(profile_id) on delete cascade,
  kind text not null check (kind in ('freeze', 'ban')),
  until timestamptz,
  report_id uuid references public.user_reports(id) on delete set null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  check ((kind = 'ban' and until is null) or (kind = 'freeze' and until is not null))
);

alter table public.trader_sanctions enable row level security;
revoke all on public.trader_sanctions from public, anon, authenticated;
grant select, insert, update, delete on public.trader_sanctions to service_role;

create or replace function public.trader_sanctioned(p_trader_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.trader_sanctions
    where trader_id = p_trader_id
      and (kind = 'ban' or until > now())
  );
$$;

-- Penegakan satu pintu untuk semua jalur klien: insert sinyal
-- (posting), insert langganan (gratis/Dompet), dan insert tiket
-- pembayaran. Jalur server tanpa auth.uid() (penyelesaian tiket yang
-- sudah terbayar oleh pemindai) tidak diblokir, uang yang sudah
-- masuk tetap dihormati.
create or replace function public.guard_trader_sanction()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and public.trader_sanctioned(new.trader_id) then
    raise exception 'trader_sanctioned'
      using hint = 'Trader sedang dibekukan atau banned oleh admin.';
  end if;
  return new;
end;
$$;

drop trigger if exists signals_guard_sanction on public.signals;
create trigger signals_guard_sanction
  before insert on public.signals
  for each row execute function public.guard_trader_sanction();

drop trigger if exists subscriptions_guard_sanction on public.subscriptions;
create trigger subscriptions_guard_sanction
  before insert on public.subscriptions
  for each row execute function public.guard_trader_sanction();

drop trigger if exists payment_tickets_guard_sanction on public.payment_tickets;
create trigger payment_tickets_guard_sanction
  before insert on public.payment_tickets
  for each row execute function public.guard_trader_sanction();

-- Perpanjangan langganan yang sudah ada (update ends_at) juga
-- ditutup untuk jalur klien selama sanksi berjalan.
drop trigger if exists subscriptions_guard_sanction_extend on public.subscriptions;
create trigger subscriptions_guard_sanction_extend
  before update of ends_at on public.subscriptions
  for each row
  when (new.ends_at > old.ends_at)
  execute function public.guard_trader_sanction();

-- Satu pintu penerapan sanksi, dipakai jalur laporan dan jalur
-- langsung dari profil trader kunjungan (revisi6). Hanya wrapper
-- admin di bawah yang boleh memanggilnya dari klien.
create or replace function public.apply_trader_sanction(
  p_trader_id uuid,
  p_kind text,
  p_days integer,
  p_report_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_until timestamptz;
begin
  if not exists (select 1 from public.profiles
                 where id = auth.uid() and is_admin) then
    return jsonb_build_object('ok', false, 'code', 'not_admin');
  end if;
  if p_trader_id = auth.uid() then
    return jsonb_build_object('ok', false, 'code', 'self');
  end if;
  if not exists (select 1 from public.traders
                 where profile_id = p_trader_id) then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if p_kind = 'freeze' then
    if p_days not in (1, 7, 30) then
      return jsonb_build_object('ok', false, 'code', 'invalid_days');
    end if;
    v_until := now() + make_interval(days => p_days);
  elsif p_kind = 'ban' then
    v_until := null;
  else
    return jsonb_build_object('ok', false, 'code', 'invalid_kind');
  end if;
  -- Sanksi baru menggantikan sanksi lama trader yang sama.
  insert into public.trader_sanctions (trader_id, kind, until, report_id, created_by)
  values (p_trader_id, p_kind, v_until, p_report_id, auth.uid())
  on conflict (trader_id) do update
    set kind = excluded.kind, until = excluded.until,
        report_id = excluded.report_id, created_by = excluded.created_by,
        created_at = now();
  insert into public.notifications (user_id, type, title, message)
  values (
    p_trader_id, 'sanction',
    case when p_kind = 'ban' then 'Akun trader banned' else 'Akun trader dibekukan' end,
    case when p_kind = 'ban'
      then 'Akun trader Anda banned permanen oleh admin. Anda tidak bisa posting sinyal dan langganan baru ditutup.'
      else 'Akun trader Anda dibekukan ' || p_days || ' hari sampai '
        || to_char(v_until at time zone 'Asia/Jakarta', 'DD Mon YYYY HH24:MI')
        || ' WIB. Selama beku Anda tidak bisa posting sinyal dan langganan baru ditutup.'
    end);
  return jsonb_build_object('ok', true, 'kind', p_kind, 'until', v_until);
end;
$$;

create or replace function public.admin_sanction_trader(
  p_report_id uuid,
  p_kind text,
  p_days integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_trader_id uuid;
  v_res jsonb;
begin
  if not exists (select 1 from public.profiles
                 where id = auth.uid() and is_admin) then
    return jsonb_build_object('ok', false, 'code', 'not_admin');
  end if;
  select trader_id into v_trader_id
  from public.user_reports where id = p_report_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  v_res := public.apply_trader_sanction(v_trader_id, p_kind, p_days, p_report_id);
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    return v_res;
  end if;
  update public.user_reports
  set status = 'closed', updated_at = now()
  where id = p_report_id;
  return v_res;
end;
$$;

-- Revisi6: admin menindaki langsung dari profil trader kunjungan,
-- tanpa laporan. Penegakan dan notifikasi sama persis.
create or replace function public.admin_sanction_trader_direct(
  p_trader_id uuid,
  p_kind text,
  p_days integer default null
)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.apply_trader_sanction(p_trader_id, p_kind, p_days, null);
$$;

revoke all on function public.trader_sanctioned(uuid) from public, anon, authenticated;
revoke all on function public.guard_trader_sanction() from public, anon, authenticated;
revoke all on function public.apply_trader_sanction(uuid, text, integer, uuid) from public, anon, authenticated;
revoke all on function public.admin_sanction_trader(uuid, text, integer) from public, anon;
revoke all on function public.admin_sanction_trader_direct(uuid, text, integer) from public, anon;
grant execute on function public.admin_sanction_trader(uuid, text, integer) to authenticated;
grant execute on function public.admin_sanction_trader_direct(uuid, text, integer) to authenticated;

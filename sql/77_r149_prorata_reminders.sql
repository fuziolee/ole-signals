-- ============================================================================
-- OLE Signals: 77_r149_prorata_reminders.sql
-- R149 pelengkap: prorata refund saat reset + pengingat langganan +
-- reset otomatis trader tidak posting 30 hari (peringatan hari ke-23).
--
-- ATURAN (final user 2026-12-14):
--   Reset manual Model B total existing (sql/23) tetap. Reset otomatis
--   sama persis bila trader tidak posting 30 hari, peringatan hari 23.
--   Langganan berbayar aktif: sisa masa yang belum terpakai kembali
--   prorata ke dompet follower. Hitungan per periode pembayaran dari
--   trader_earnings: bruto x sisa detik periode / 30 hari, dibatasi
--   bruto periode itu. Perpanjangan menumpuk: periode masa depan
--   kembali penuh. Sumbernya bagian belum earned trader 80% dan
--   platform 20% dari periode yang sama. Gratis tanpa prorata.
--   Pelanggan dijeda dan diberi tahu jumlah prorata.
--   Pengingat langganan berbayar H-3 dan H-1, notifikasi aplikasi
--   sekali tiap ambang per tanggal habis. Perpanjangan menumpuk
--   mengubah tanggal habis, jadi ambang tanggal baru dinilai sendiri
--   dan tidak dobel untuk tanggal lama.
--
-- TERAPKAN SETELAH 76. Idempotent. Tidak ada rahasia di file ini.
-- reset_trader_stats kanonis pindah ke file ini; jangan rerun sql/23.
-- ============================================================================

alter table public.trader_earnings
  add column if not exists prorata_refund_usdt numeric(20, 6)
    not null default 0 check (prorata_refund_usdt >= 0),
  add column if not exists prorata_refunded_at timestamptz;
comment on column public.trader_earnings.prorata_refund_usdt is
  'Bruto periode ini yang dikembalikan prorata saat reset (R149). Bagian trader belum earned yang gugur = nilai ini x trader_share/gross; penarikan wajib menguranginya.';

alter table public.trader_progress
  add column if not exists inactivity_warned_for timestamptz;
comment on column public.trader_progress.inactivity_warned_for is
  'Dasar hitung tidak-aktif yang sudah diperingatkan hari ke-23 (R149), supaya peringatan sekali per episode.';

create table if not exists public.subscription_reminders (
  subscription_id uuid not null references public.subscriptions (id)
    on delete cascade,
  ends_at timestamptz not null,
  threshold_days integer not null check (threshold_days in (1, 3)),
  sent_at timestamptz not null default now(),
  primary key (subscription_id, ends_at, threshold_days)
);
comment on table public.subscription_reminders is
  'Dedup pengingat langganan H-3/H-1 per tanggal habis (R149). Tanpa grant klien.';
alter table public.subscription_reminders enable row level security;
grant select, insert on public.subscription_reminders to service_role;

-- ---------------------------------------------------------------------------
-- Prorata satu langganan. Dipanggil perform_trader_reset sebelum
-- langganan dijeda, dalam transaksi yang sama. Idempoten lewat
-- prorata_refunded_at per baris earnings dan status langganan.
-- ---------------------------------------------------------------------------
create or replace function public.prorata_refund_subscription(
  p_subscription_id uuid
)
returns numeric
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_sub public.subscriptions;
  v_earn public.trader_earnings;
  v_part numeric;
  v_total numeric := 0;
  v_has_earnings boolean := false;
begin
  select * into v_sub from public.subscriptions
  where id = p_subscription_id for update;
  if not found or v_sub.status <> 'active'
     or coalesce(v_sub.price_usd, 0) <= 0 or v_sub.ends_at <= now() then
    return 0;
  end if;

  for v_earn in
    select * from public.trader_earnings
    where subscription_id = v_sub.id
      and prorata_refunded_at is null
      and earned_until > now()
    order by earned_from
    for update
  loop
    v_has_earnings := true;
    v_part := round(
      v_earn.gross_usdt * least(1,
        extract(epoch from (v_earn.earned_until - now())) / 2592000.0),
      6);
    if v_part > 0 then
      update public.trader_earnings
      set prorata_refund_usdt = v_part,
          prorata_refunded_at = now()
      where id = v_earn.id;
      v_total := v_total + v_part;
    end if;
  end loop;

  -- Langganan berbayar lama tanpa baris earnings: sisa hari / 30 x harga.
  if not v_has_earnings
     and not exists (select 1 from public.trader_earnings
                     where subscription_id = v_sub.id) then
    v_total := round(v_sub.price_usd * least(1,
      extract(epoch from (v_sub.ends_at - now())) / 2592000.0), 6);
  end if;

  if v_total > 0 then
    perform public.dompet_apply(
      v_sub.follower_id, 'prorata_refund', v_total, null, v_sub.id,
      v_sub.trader_id, null,
      'Sisa langganan kembali karena trader reset');
  end if;
  return v_total;
end;
$func$;
revoke execute on function public.prorata_refund_subscription(uuid) from public;
grant execute on function public.prorata_refund_subscription(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Inti reset Model B total, satu jalur untuk manual dan otomatis.
-- Pemanggil wajib sudah memeriksa hak/cooldown dan mengunci progress.
-- ---------------------------------------------------------------------------
create or replace function public.perform_trader_reset(
  p_trader_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_trader public.traders%rowtype;
  v_is_demo boolean := false;
  v_deleted integer := 0;
  v_paused integer := 0;
  v_refund_total numeric := 0;
  v_refund numeric;
  v_sub record;
  v_follower_ids uuid[] := '{}';
  v_cd timestamptz;
begin
  select * into v_trader from public.traders where profile_id = p_trader_id;
  if not found then
    return public.api_error('notfound', 'Trader tidak ditemukan.');
  end if;
  v_is_demo := coalesce(v_trader.is_demo, false);

  select coalesce(array_agg(distinct c.follower_id), '{}')
    into v_follower_ids
  from public.copies c
  join public.signals s on s.id = c.signal_id
  where s.trader_id = p_trader_id;

  update public.copies c
  set signal_snapshot = public.signal_to_jsonb(s)
  from public.signals s
  where c.signal_id = s.id and s.trader_id = p_trader_id;

  delete from public.signals where trader_id = p_trader_id;
  get diagnostics v_deleted = row_count;

  -- Prorata dulu selagi aktif, lalu jeda. Notifikasi per pelanggan
  -- memuat jumlahnya sendiri.
  for v_sub in
    select id, follower_id, price_usd from public.subscriptions
    where trader_id = p_trader_id and status = 'active'
    order by created_at
    for update
  loop
    v_refund := public.prorata_refund_subscription(v_sub.id);
    v_refund_total := v_refund_total + v_refund;
    update public.subscriptions
    set status = 'paused', updated_at = now()
    where id = v_sub.id;
    v_paused := v_paused + 1;
    insert into public.notifications (user_id, type, title, message, signal_id)
    values (
      v_sub.follower_id, 'reset',
      'Trader yang Anda ikuti mereset statistik',
      case when v_refund > 0 then
        'Langganan Anda dijeda. Sisa langganan '
        || trim(to_char(v_refund, 'FM999999990.000000'))
        || ' USDT kembali ke Dompet Anda.'
      else
        'Langganan Anda dijeda.'
      end,
      null);
  end loop;

  v_cd := case when v_is_demo then null else now() + interval '1 month' end;
  update public.trader_progress set
    level = 1,
    balance_usd = 10000.00,
    level_ref_balance = 10000.00,
    r_since_level = 0,
    trades_since_level = 0,
    peak_balance_usd = 10000.00,
    max_drawdown_usd = 0,
    max_drawdown_pct = 0,
    last_reset_at = now(),
    reset_cooldown_until = v_cd,
    inactivity_warned_for = null,
    updated_at = now()
  where trader_id = p_trader_id;

  insert into public.notifications (user_id, type, title, message, signal_id)
  values (
    p_trader_id, 'reset', 'Statistik direset',
    case when p_reason = 'inactivity' then
      'Statistik Anda direset otomatis karena 30 hari tidak posting. '
    else
      'Statistik Anda direset. '
    end
    || v_deleted || ' sinyal dihapus, ' || v_paused
    || ' pelanggan dijeda. Masa jeda 1 bulan dimulai.',
    null);

  insert into public.notifications (user_id, type, title, message, signal_id)
  select unnest(v_follower_ids), 'reset', 'Trader mereset statistik',
    'Trader yang sinyalnya Anda salin mereset statistiknya. Salinan Anda tetap tersimpan di Jurnal.',
    null;

  insert into public.audit_log (actor_id, action, signal_id, before_data, after_data)
  values (
    p_trader_id, 'trader_reset', null,
    jsonb_build_object('deleted_signals', v_deleted,
      'paused_subscriptions', v_paused, 'reason', p_reason),
    jsonb_build_object('level', 1, 'balance_usd', 10000,
      'cooldown_until', v_cd, 'prorata_refund_usdt', v_refund_total)
  );

  return jsonb_build_object(
    'ok', true, 'code', 'ok',
    'deleted', v_deleted,
    'paused', v_paused,
    'cooldown_until', v_cd,
    'prorata_refund_usdt', v_refund_total,
    'refund_pending', false
  );
end;
$func$;
revoke execute on function public.perform_trader_reset(uuid, text) from public;
grant execute on function public.perform_trader_reset(uuid, text) to service_role;

-- Reset manual: pemeriksaan sql/23 utuh, eksekusi jalur bersama.
create or replace function public.reset_trader_stats()
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_trader public.traders%rowtype;
  v_progress public.trader_progress%rowtype;
  v_is_demo boolean := false;
begin
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;
  select * into v_trader from public.traders where profile_id = v_actor;
  if not found then
    return public.api_error(
      'needusername',
      'Buat username trader terlebih dahulu sebelum mereset statistik.');
  end if;
  select * into v_progress from public.lock_trader_progress(v_actor);
  v_is_demo := coalesce(v_trader.is_demo, false);
  if not v_is_demo then
    if v_progress.reset_cooldown_until is not null
       and v_progress.reset_cooldown_until > now() then
      return public.api_error(
        'resetcooldown',
        'Anda sedang dalam masa jeda reset sampai '
        || to_char(v_progress.reset_cooldown_until, 'DD Mon YYYY HH24:MI')
        || '.');
    end if;
    if v_progress.last_reset_at is not null
       and v_progress.last_reset_at > now() - interval '1 month' then
      return public.api_error(
        'resettoosoon',
        'Reset berikutnya tersedia '
        || to_char(v_progress.last_reset_at + interval '1 month',
                   'DD Mon YYYY HH24:MI')
        || '.');
    end if;
  end if;
  return public.perform_trader_reset(v_actor, 'manual');
end;
$func$;
revoke execute on function public.reset_trader_stats() from public;
grant execute on function public.reset_trader_stats() to authenticated;

-- ---------------------------------------------------------------------------
-- Tidak aktif: dasar hitung = posting terakhir, atau akhir jeda reset
-- bila lebih baru, atau trader dibuat. Demo dibebaskan.
-- ---------------------------------------------------------------------------
create or replace function public.process_trader_inactivity()
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_row record;
  v_warned integer := 0;
  v_reset integer := 0;
begin
  for v_row in
    select t.profile_id,
           greatest(
             coalesce((select max(s.created_at) from public.signals s
                       where s.trader_id = t.profile_id),
                      '-infinity'::timestamptz),
             coalesce(p.reset_cooldown_until, '-infinity'::timestamptz),
             t.created_at) as base_at
    from public.traders t
    join public.trader_progress p on p.trader_id = t.profile_id
    where not coalesce(t.is_demo, false)
  loop
    if v_row.base_at <= now() - interval '30 days' then
      perform public.lock_trader_progress(v_row.profile_id);
      -- Periksa ulang di bawah kunci: posting baru membatalkan reset.
      if not exists (select 1 from public.signals
                     where trader_id = v_row.profile_id
                       and created_at > now() - interval '30 days') then
        perform public.perform_trader_reset(v_row.profile_id, 'inactivity');
        v_reset := v_reset + 1;
      end if;
    elsif v_row.base_at <= now() - interval '23 days' then
      update public.trader_progress
      set inactivity_warned_for = v_row.base_at, updated_at = now()
      where trader_id = v_row.profile_id
        and inactivity_warned_for is distinct from v_row.base_at;
      if found then
        insert into public.notifications (user_id, type, title, message, signal_id)
        values (
          v_row.profile_id, 'reset', 'Statistik akan direset otomatis',
          'Anda belum posting sinyal. Bila sampai '
          || to_char((v_row.base_at + interval '30 days')
                       at time zone 'Asia/Jakarta', 'DD Mon YYYY')
          || ' WIB belum posting, statistik direset otomatis dan sisa langganan pelanggan kembali prorata.',
          null);
        v_warned := v_warned + 1;
      end if;
    end if;
  end loop;
  return jsonb_build_object('warned', v_warned, 'reset', v_reset);
end;
$func$;
revoke execute on function public.process_trader_inactivity() from public;
grant execute on function public.process_trader_inactivity() to service_role;

-- ---------------------------------------------------------------------------
-- Pengingat H-3 dan H-1. Jendela tangkap-susul: cron yang telat tetap
-- mengirim ambang yang berlaku, dedup mencegah pengulangan.
-- ---------------------------------------------------------------------------
create or replace function public.send_subscription_reminders()
returns integer
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_sub record;
  v_threshold integer;
  v_sent integer := 0;
begin
  for v_sub in
    select s.id, s.follower_id, s.ends_at, t.username
    from public.subscriptions s
    join public.traders t on t.profile_id = s.trader_id
    where s.status = 'active'
      and s.price_usd > 0
      and s.ends_at > now()
      and s.ends_at <= now() + interval '3 days'
    order by s.ends_at
  loop
    v_threshold := case
      when v_sub.ends_at <= now() + interval '1 day' then 1 else 3 end;
    insert into public.subscription_reminders
      (subscription_id, ends_at, threshold_days)
    values (v_sub.id, v_sub.ends_at, v_threshold)
    on conflict do nothing;
    if found then
      insert into public.notifications (user_id, type, title, message, signal_id)
      values (
        v_sub.follower_id, 'subscription', 'Langganan segera habis',
        'Langganan @' || coalesce(v_sub.username, 'trader')
        || ' habis '
        || to_char(v_sub.ends_at at time zone 'Asia/Jakarta',
                   'DD Mon YYYY HH24:MI')
        || ' WIB. Perpanjang supaya tidak terputus.',
        null);
      v_sent := v_sent + 1;
    end if;
  end loop;
  return v_sent;
end;
$func$;
revoke execute on function public.send_subscription_reminders() from public;
grant execute on function public.send_subscription_reminders() to service_role;

-- Cron harian 17:10 UTC = 00:10 WIB, pola guard ekstensi sql/68.
do $do$
declare
  has_cron boolean;
begin
  select exists (select 1 from pg_available_extensions
                 where name = 'pg_cron') into has_cron;
  if has_cron then
    execute 'create extension if not exists pg_cron';
    if exists (select 1 from cron.job
               where jobname = 'ole-daily-maintenance') then
      perform cron.unschedule('ole-daily-maintenance');
    end if;
    perform cron.schedule(
      'ole-daily-maintenance',
      '10 17 * * *',
      $$select public.process_trader_inactivity(),
               public.send_subscription_reminders();$$
    );
  else
    raise notice 'pg_cron tidak tersedia - job ole-daily-maintenance TIDAK dibuat (lingkungan scratch?)';
  end if;
end
$do$;

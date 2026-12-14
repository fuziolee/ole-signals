-- =====================================================================
-- OLE Signals: 80_r157_paywall_bekas_pelanggan.sql
-- Tutup F1 audit Fase 7: overload lama signal_locked_for(uuid, text)
-- dari sql/30 tidak pernah di-drop saat sql/62 membuat versi
-- 3-argumen dengan cek ends_at. View signals_public (sql/43)
-- memanggil 2 argumen, jadi Postgres memilih overload lama yang
-- hanya memeriksa status langganan 'active' tanpa ends_at. Bekas
-- pelanggan yang langganannya kedaluwarsa tetap membaca entry
-- sinyal berbayar PENDING/AKTIF.
--
-- Perbaikan:
-- 1. signals_public ditulis ulang dari sql/43 kata-per-kata dengan
--    delta saja: signal_locked_for dipanggil 3 argumen eksplisit
--    (pembaca auth.uid()); redaksi CANCELLED/EXPIRED memakai
--    helper yang sama dengan status dipaksa 'PENDING', jadi
--    ends_at diperiksa di sana juga dan tidak ada salinan
--    predikat langganan kedua di view.
-- 2. Overload 2-argumen di-drop sesudah view tidak lagi memakainya.
--    Pemanggil kanonis lain sudah 3 argumen: guard_copy_locked
--    (sql/62) dan copy_signal_internal (sql/63).
-- 3. Helper 3-argumen diberi penjaga pembaca: klaim JWT
--    anon/authenticated dipaksa auth.uid() sendiri supaya
--    parameter pembaca tidak jadi oracle langganan orang lain.
--    Execute tetap terbuka untuk peran itu karena view
--    memanggil helper dan Postgres memeriksa execute sebagai
--    pemanggil view (terbukti di scratch: revoke memutus view).
-- Idempoten, aman dijalankan ulang.
-- =====================================================================

-- Helper 3-argumen ditulis ulang dari sql/62 + penjaga pembaca:
-- execute harus tetap terbuka untuk anon/authenticated karena view
-- signals_public memanggilnya dan Postgres memeriksa execute
-- sebagai pemanggil view. Tanpa penjaga, parameter p_reader_id
-- jadi oracle langganan orang lain. Klaim JWT anon/authenticated
-- dipaksa membaca sebagai auth.uid() sendiri; service_role dan
-- pemanggil server-side lain (trigger fan-out, copy internal)
-- tetap boleh menyebut pembaca eksplisit.
create or replace function public.signal_locked_for(
  p_trader_id uuid,
  p_status text,
  p_reader_id uuid default null
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    p_status in ('PENDING', 'AKTIF')
    and coalesce(
      case
        when coalesce(current_setting('request.jwt.claim.role', true), '')
             in ('anon', 'authenticated')
          then auth.uid()
        else coalesce(p_reader_id, auth.uid())
      end,
      '00000000-0000-0000-0000-000000000000'::uuid) <> p_trader_id
    and coalesce((select t.subscription_price_usd from public.traders t where t.profile_id = p_trader_id), 0) > 0
    and coalesce((select tp.level from public.trader_progress tp where tp.trader_id = p_trader_id), 1) >= 5
    and not public.has_active_subscription(
      case
        when coalesce(current_setting('request.jwt.claim.role', true), '')
             in ('anon', 'authenticated')
          then auth.uid()
        else coalesce(p_reader_id, auth.uid())
      end,
      p_trader_id),
    false
  );
$$;
comment on function public.signal_locked_for(uuid, text, uuid) is
  'R61 + R104a + R157: predikat paywall L5+, langganan aktif termasuk ends_at > now(). R157: klaim anon/authenticated dipaksa pembaca auth.uid() sendiri (bukan oracle); service_role boleh pembaca eksplisit untuk trigger fan-out dan copy internal.';

create or replace view public.signals_public
with (security_invoker = false) as
select
  s.id,
  s.trader_id,
  s.pair,
  s.direction,
  case when coalesce(public.signal_locked_for(
      s.trader_id,
      case when s.status in ('CANCELLED', 'EXPIRED') then 'PENDING' else s.status end,
      auth.uid()), true)
    then null else s.entry end as entry,
  case when coalesce(public.signal_locked_for(
      s.trader_id,
      case when s.status in ('CANCELLED', 'EXPIRED') then 'PENDING' else s.status end,
      auth.uid()), true)
    then null else s.stop_loss end as stop_loss,
  case when coalesce(public.signal_locked_for(
      s.trader_id,
      case when s.status in ('CANCELLED', 'EXPIRED') then 'PENDING' else s.status end,
      auth.uid()), true)
    then null else s.take_profit end as take_profit,
  case when coalesce(public.signal_locked_for(
      s.trader_id,
      case when s.status in ('CANCELLED', 'EXPIRED') then 'PENDING' else s.status end,
      auth.uid()), true)
    then null else s.lot_size end as lot_size,
  s.status,
  s.version,
  s.idempotency_key,
  s.created_at,
  s.expires_at,
  s.activated_at,
  s.closed_at,
  s.close_price,
  s.profit_usd,
  s.profit_pips,
  s.r_value,
  s.holding_minutes,
  s.duplicate_of,
  s.duplicate_flagged,
  s.updated_at,
  s.shared_at,
  case when coalesce(public.signal_locked_for(
      s.trader_id,
      case when s.status in ('CANCELLED', 'EXPIRED') then 'PENDING' else s.status end,
      auth.uid()), true)
    then null else s.entry_type end as entry_type,
  ot.username as duplicate_of_username,
  case when coalesce(public.signal_locked_for(
      s.trader_id,
      case when s.status in ('CANCELLED', 'EXPIRED') then 'PENDING' else s.status end,
      auth.uid()), true)
    then null else s.notional_usdt end as notional_usdt,
  case when coalesce(public.signal_locked_for(
      s.trader_id,
      case when s.status in ('CANCELLED', 'EXPIRED') then 'PENDING' else s.status end,
      auth.uid()), true)
    then null else s.leverage end as leverage,
  case when coalesce(public.signal_locked_for(
      s.trader_id,
      case when s.status in ('CANCELLED', 'EXPIRED') then 'PENDING' else s.status end,
      auth.uid()), true)
    then null else s.margin_usd end as margin_usd
from public.signals s
left join public.signals osig on osig.id = s.duplicate_of
left join public.traders ot on ot.profile_id = osig.trader_id
where s.status not in ('CANCELLED', 'EXPIRED') or s.trader_id = auth.uid()
  or exists (select 1 from public.copies c where c.signal_id = s.id and c.follower_id = auth.uid());

comment on view public.signals_public is
  'R84 + R157: SATU-SATUNYA jalur baca sinyal untuk klien (anon + authenticated). Entry/SL/TP/lot/entry_type/notional/leverage/margin di-NULL-kan untuk sinyal terkunci L5+ PENDING/AKTIF via signal_locked_for 3 argumen (langganan aktif termasuk ends_at > now()); CANCELLED/EXPIRED redaksi yang sama. Bekas pelanggan kedaluwarsa tertutup.';

-- Overload lama sql/30: sumber kebocoran F1. Drop sesudah view di
-- atas tidak lagi memanggilnya.
drop function if exists public.signal_locked_for(uuid, text);

-- Execute helper: view membutuhkannya untuk anon/authenticated;
-- penjaga pembaca di badan fungsi yang menutup oracle-nya.
revoke execute on function public.signal_locked_for(uuid, text, uuid)
  from public;
grant execute on function public.signal_locked_for(uuid, text, uuid)
  to anon, authenticated, service_role;
revoke execute on function public.has_active_subscription(uuid, uuid)
  from anon, authenticated;

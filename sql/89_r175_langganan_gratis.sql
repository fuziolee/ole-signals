-- OLE Signals: 89_r175_langganan_gratis.sql
-- R175: langganan gratis trader gratis. Jalan masuk Auto Salin untuk
-- trader tanpa harga berbayar (harga kosong/0, atau di bawah Level 5
-- sehingga sinyalnya gratis walau harga lama masih terpasang).
-- Masa berlaku 30 hari seperti langganan berbayar; sesudah habis
-- follower menekan Langganan lagi untuk memperpanjang gratis.
-- Trader berbayar (Level 5+ berharga, atau akun demo berharga)
-- ditolak: jalurnya dialog pembayaran yang sudah ada.
-- Idempoten: aman dijalankan ulang.

create or replace function public.subscribe_free(p_trader_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid;
  v_trader public.traders;
  v_level integer;
  v_sub public.subscriptions%rowtype;
  v_ends timestamptz;
begin
  v_actor := auth.uid();
  if v_actor is null then
    return public.api_error('invalid', 'Anda harus masuk terlebih dahulu.');
  end if;
  if p_trader_id is null then
    return public.api_error('invalid', 'Trader wajib dipilih.');
  end if;
  if p_trader_id = v_actor then
    return public.api_error('self', 'Trader tidak bisa berlangganan ke diri sendiri.');
  end if;
  if not exists (
    select 1 from public.profiles
    where id = v_actor and username is not null
  ) then
    return public.api_error('username_required',
      'Buat username follower terlebih dahulu.');
  end if;
  select * into v_trader from public.traders where profile_id = p_trader_id;
  if not found then
    return public.api_error('notfound', 'Trader tidak ditemukan.');
  end if;
  if public.trader_in_reset_cooldown(p_trader_id) then
    return public.api_error('cooldown',
      'Trader sedang jeda reset, langganan baru ditutup sementara.');
  end if;
  v_level := coalesce(
    (select level from public.trader_progress where trader_id = p_trader_id), 1);
  if coalesce(v_trader.subscription_price_usd, 0) > 0
     and (v_level >= 5 or coalesce(v_trader.is_demo, false)) then
    return public.api_error('paid',
      'Trader ini berbayar, berlangganan lewat dialog pembayaran.');
  end if;

  -- Sudah berlangganan aktif (gratis maupun berbayar): tidak diubah,
  -- tidak diturunkan, tidak ditumpuk.
  select * into v_sub from public.subscriptions s
  where s.follower_id = v_actor
    and s.trader_id = p_trader_id
    and s.status = 'active'
    and s.ends_at > now()
  order by s.ends_at desc
  limit 1;
  if found then
    return jsonb_build_object(
      'ok', true, 'code', 'already',
      'subscription_id', v_sub.id,
      'price_usd', v_sub.price_usd,
      'ends_at', v_sub.ends_at);
  end if;

  v_ends := now() + interval '30 days';
  update public.subscriptions s
    set price_usd = 0,
        status = 'active',
        ends_at = v_ends,
        updated_at = now()
    where s.id = (
      select s2.id from public.subscriptions s2
      where s2.follower_id = v_actor
        and s2.trader_id = p_trader_id
        and s2.status = 'active'
      order by s2.ends_at desc
      limit 1)
    returning * into v_sub;
  if not found then
    insert into public.subscriptions
      (follower_id, trader_id, price_usd, status, ends_at)
    values (v_actor, p_trader_id, 0, 'active', v_ends)
    returning * into v_sub;
  end if;

  insert into public.notifications (user_id, type, title, message)
  values (v_actor, 'subscription', 'Langganan aktif',
    'Langganan gratis Anda ke @' || coalesce(v_trader.username, 'trader')
    || ' aktif sampai '
    || to_char(v_ends at time zone 'Asia/Jakarta', 'DD Mon YYYY HH24:MI')
    || ' WIB.');

  return jsonb_build_object(
    'ok', true, 'code', 'ok',
    'subscription_id', v_sub.id,
    'price_usd', v_sub.price_usd,
    'ends_at', v_sub.ends_at);
end;
$func$;
comment on function public.subscribe_free(uuid) is
  'R175: langganan gratis 30 hari ke trader gratis (harga kosong/0 atau di bawah Level 5 bukan demo). Syarat username follower, bukan diri sendiri, trader tidak jeda reset. Langganan aktif yang sudah ada tidak diubah.';
revoke execute on function public.subscribe_free(uuid) from public;
revoke execute on function public.subscribe_free(uuid) from anon;
grant execute on function public.subscribe_free(uuid) to authenticated;

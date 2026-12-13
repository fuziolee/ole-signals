-- R134: daftar pelanggan trader + detail transaksi dompet.
-- Idempotent. RPC pemilik saja: trader hanya melihat pelanggannya
-- sendiri (username publik follower), follower hanya dompetnya sendiri.

-- 1. Pelanggan saya (trader pemilik). Penghasilan dijumlah dari
-- trader_earnings per subscription_id, karena perpanjang menumpuk
-- di baris langganan yang sama.
create or replace function public.get_my_subscribers()
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_rows jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'notloggedin',
      'message', 'Anda harus masuk terlebih dahulu.');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'follower_username', p.username,
           'status', case
             when s.status = 'cancelled' then 'cancelled'
             when s.ends_at > now() then 'active'
             else 'expired' end,
           'price_usd', s.price_usd,
           'started_at', s.started_at,
           'ends_at', s.ends_at,
           'payments', coalesce(e.payments, 0),
           'trader_share_usdt', coalesce(e.share, 0))
         order by s.ends_at desc), '[]'::jsonb)
    into v_rows
  from (
    select * from public.subscriptions
    where trader_id = v_actor
    order by ends_at desc
    limit 100
  ) s
  left join public.profiles p on p.id = s.follower_id
  left join (
    select subscription_id, count(*) as payments,
           sum(trader_share_usdt) as share
    from public.trader_earnings
    where trader_id = v_actor and subscription_id is not null
    group by subscription_id
  ) e on e.subscription_id = s.id;
  return jsonb_build_object('ok', true, 'code', 'ok',
    'subscribers', v_rows);
end;
$func$;
revoke execute on function public.get_my_subscribers() from public;
revoke execute on function public.get_my_subscribers() from anon;
grant execute on function public.get_my_subscribers() to authenticated;

-- 2. get_my_dompet diperluas untuk detail transaksi: mode jaringan
-- (tautan explorer ledger), subscription_id + kode tiket pada ledger.
-- Tiket sudah membawa snapshot mode dari sql/71.
create or replace function public.get_my_dompet()
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_balance numeric;
  v_wallet public.user_wallets;
  v_mode text;
  v_ledger jsonb;
  v_tickets jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'notloggedin',
      'message', 'Anda harus masuk terlebih dahulu.');
  end if;
  perform public.expire_payment_tickets(v_actor);
  select balance_usdt into v_balance from public.dompet_accounts
  where user_id = v_actor;
  select * into v_wallet from public.user_wallets
  where user_id = v_actor and is_main
  limit 1;
  select mode into v_mode from public.payment_config where id = 1;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', l.id, 'kind', l.kind, 'amount_usdt', l.amount_usdt,
           'balance_after_usdt', l.balance_after_usdt,
           'ticket_id', l.ticket_id, 'ticket_code', tk.ticket_code,
           'subscription_id', l.subscription_id,
           'trader_id', l.trader_id,
           'trader_username', t.username,
           'tx_hash', l.tx_hash, 'note', l.note,
           'created_at', l.created_at)
         order by l.created_at desc), '[]'::jsonb)
    into v_ledger
  from (
    select * from public.dompet_ledger
    where user_id = v_actor
    order by created_at desc
    limit 50
  ) l
  left join public.traders t on t.profile_id = l.trader_id
  left join public.payment_tickets tk on tk.id = l.ticket_id;
  select coalesce(jsonb_agg(
           public.payment_ticket_json(x)
             || jsonb_build_object('trader_username', t.username)
         order by x.created_at desc), '[]'::jsonb)
    into v_tickets
  from (
    select * from public.payment_tickets
    where follower_id = v_actor
    order by created_at desc
    limit 50
  ) x
  left join public.traders t on t.profile_id = x.trader_id;
  return jsonb_build_object(
    'ok', true, 'code', 'ok',
    'mode', coalesce(v_mode, 'testnet'),
    'balance_usdt', coalesce(v_balance, 0),
    'main_wallet_address_display', v_wallet.address_display,
    'ledger', v_ledger,
    'tickets', v_tickets);
end;
$func$;
revoke execute on function public.get_my_dompet() from public;
revoke execute on function public.get_my_dompet() from anon;
grant execute on function public.get_my_dompet() to authenticated;

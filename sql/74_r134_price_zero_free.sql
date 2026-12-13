-- sql/74 R134 revisi form harga: tombol Jadikan gratis dihapus user.
-- Trader mengisi 0 untuk gratis, atau harga di dalam kisaran skor
-- untuk berbayar. RPC set_subscription_price menerima 0 sebagai
-- gratis (disimpan NULL). Aturan lain persis sql/68: gerbang L5,
-- kisaran skor, cooldown 1x/bulan untuk harga berbayar, gratiskan
-- bebas kapan saja dengan stempel cooldown dipertahankan trigger.
-- Idempotent: create or replace + grant ulang.
create or replace function public.set_subscription_price(p_price numeric)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_actor uuid := auth.uid();
  v_trader public.traders%rowtype;
  v_level integer;
  v_is_demo boolean;
  v_min numeric;
  v_max numeric;
  v_score integer;
begin
  -- R134 revisi: isi 0 = gratis, sama seperti NULL. Disimpan NULL
  -- supaya satu keadaan gratis saja di seluruh sistem.
  if p_price = 0 then
    p_price := null;
  end if;
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'notloggedin',
      'message', 'Anda harus masuk terlebih dahulu.');
  end if;
  select * into v_trader from public.traders where profile_id = v_actor;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'nottrader',
      'message', 'Buat username trader terlebih dahulu.');
  end if;
  v_is_demo := coalesce(v_trader.is_demo, false);
  v_level := coalesce(
    (select level from public.trader_progress where trader_id = v_actor), 1);

  if p_price is not null then
    if v_level < 5 and not v_is_demo then
      return jsonb_build_object('ok', false, 'code', 'levelgate',
        'message', 'Harga langganan hanya untuk trader Level 5+.');
    end if;
    -- Skor terakhir menentukan kisaran; L5+ tanpa baris skor dihitung
    -- dan dicatat dulu (mis. naik level sebelum migrasi ini).
    select score, price_min_usd, price_max_usd
      into v_score, v_min, v_max
    from public.trader_scores
    where trader_id = v_actor
    order by period_month desc
    limit 1;
    if v_score is null and v_level >= 5 then
      perform public.record_trader_score(v_actor, 'level5');
      select score, price_min_usd, price_max_usd
        into v_score, v_min, v_max
      from public.trader_scores
      where trader_id = v_actor
      order by period_month desc
      limit 1;
    end if;
    if v_min is null then
      v_min := 5;
      v_max := 50;
    end if;
    if p_price < v_min or p_price > v_max then
      return jsonb_build_object('ok', false, 'code', 'pricerange',
        'message', 'Harga langganan harus di dalam kisaran skor $'
          || trim(to_char(v_min, 'FM999990.00')) || '-$'
          || trim(to_char(v_max, 'FM999990.00')) || '.',
        'price_min_usd', v_min, 'price_max_usd', v_max, 'score', v_score);
    end if;
    if not v_is_demo
       and p_price is distinct from v_trader.subscription_price_usd
       and v_trader.subscription_price_changed_at is not null
       and v_trader.subscription_price_changed_at > now() - interval '1 month' then
      return jsonb_build_object('ok', false, 'code', 'pricecooldown',
        'message', 'Harga langganan hanya bisa diubah 1x sebulan. Bisa diubah lagi pada '
          || to_char((v_trader.subscription_price_changed_at + interval '1 month')::date, 'YYYY-MM-DD') || '.');
    end if;
  end if;

  update public.traders
  set subscription_price_usd = p_price
  where profile_id = v_actor;

  return jsonb_build_object('ok', true, 'code', 'ok',
    'price_usd', p_price, 'score', v_score,
    'price_min_usd', v_min, 'price_max_usd', v_max);
end;
$func$;
revoke execute on function public.set_subscription_price(numeric) from public;
grant execute on function public.set_subscription_price(numeric) to authenticated;

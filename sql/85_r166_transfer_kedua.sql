-- ============================================================================
-- OLE Signals: 85_r166_transfer_kedua.sql
-- R166 audit Fase 7 E4+E5: transfer kedua dalam satu tx tidak lagi
-- hilang, settle mencocokkan snapshot mode/chain/kontrak tiket.
-- Idempoten per log: kunci (tx_hash, log_index) di chain_transfers
-- dan dompet_ledger; tiket boleh berbagi tx_hash yang sama.
-- Baris lama log_index -1 (tidak diketahui), tetap idempoten.
-- TERAPKAN SETELAH 84, sebelum redeploy payment-scanner R166.
-- Idempotent. Tidak ada rahasia di file ini.
-- ============================================================================

alter table public.chain_transfers
  add column if not exists log_index integer not null default -1,
  add column if not exists mode text,
  add column if not exists chain_id integer;
alter table public.dompet_ledger
  add column if not exists log_index integer;

do $do$
begin
  if exists (select 1 from pg_constraint
             where conname = 'chain_transfers_pkey'
               and conrelid = 'public.chain_transfers'::regclass
               and pg_get_constraintdef(oid) = 'PRIMARY KEY (tx_hash)') then
    alter table public.chain_transfers drop constraint chain_transfers_pkey;
    alter table public.chain_transfers
      add primary key (tx_hash, log_index);
  end if;
  -- Satu tx bisa membayar dua tiket (dua log): tx_hash tiket tidak
  -- lagi unik, diganti indeks biasa untuk pencarian.
  if exists (select 1 from pg_constraint
             where conname = 'payment_tickets_tx_hash_key'
               and conrelid = 'public.payment_tickets'::regclass) then
    alter table public.payment_tickets
      drop constraint payment_tickets_tx_hash_key;
  end if;
end
$do$;
create index if not exists payment_tickets_tx_hash_idx
  on public.payment_tickets (tx_hash) where tx_hash is not null;
drop index if exists public.dompet_ledger_tx_hash_idx;
create unique index if not exists dompet_ledger_tx_log_idx
  on public.dompet_ledger (tx_hash, log_index)
  where tx_hash is not null;
comment on table public.chain_transfers is
  'Transfer USDT BEP20 yang diserahkan pemindai ke settle_verified_payment (R128, R166 per log). Satu (tx_hash, log_index) diproses sekali; pengulangan mengembalikan hasil lama.';

-- Tanda tangan lama dibuang supaya tidak ada overload ambigu;
-- pemanggil lama tetap cocok lewat default parameter baru.
drop function if exists public.dompet_apply(
  uuid, text, numeric, uuid, uuid, uuid, text, text);
drop function if exists public.settle_verified_payment(
  text, text, text, numeric, text, bigint);

create or replace function public.dompet_apply(
  p_user_id uuid,
  p_kind text,
  p_amount_usdt numeric,
  p_ticket_id uuid default null,
  p_subscription_id uuid default null,
  p_trader_id uuid default null,
  p_tx_hash text default null,
  p_note text default null,
  p_log_index integer default null
)
returns public.dompet_ledger
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_acct public.dompet_accounts;
  v_entry public.dompet_ledger;
begin
  if p_amount_usdt is null or p_amount_usdt = 0
     or p_amount_usdt = 'NaN'::numeric then
    raise exception 'dompet_amount_invalid';
  end if;
  v_acct := public.dompet_account_row(p_user_id);
  if v_acct.balance_usdt + p_amount_usdt < 0 then
    raise exception 'dompet_insufficient';
  end if;
  update public.dompet_accounts
  set balance_usdt = balance_usdt + p_amount_usdt,
      updated_at = now()
  where user_id = p_user_id
  returning * into v_acct;
  insert into public.dompet_ledger (
    user_id, kind, amount_usdt, balance_after_usdt,
    ticket_id, subscription_id, trader_id, tx_hash, note, log_index)
  values (
    p_user_id, p_kind, p_amount_usdt, v_acct.balance_usdt,
    p_ticket_id, p_subscription_id, p_trader_id, p_tx_hash, p_note, p_log_index)
  returning * into v_entry;
  return v_entry;
end;
$func$;
revoke execute on function public.dompet_apply(uuid, text, numeric, uuid, uuid, uuid, text, text, integer) from public;
grant execute on function public.dompet_apply(uuid, text, numeric, uuid, uuid, uuid, text, text, integer) to service_role;

create or replace function public.settle_verified_payment(
  p_tx_hash text,
  p_from_address text,
  p_to_address text,
  p_amount_usdt numeric,
  p_contract_address text,
  p_block_number bigint default null,
  p_log_index integer default -1,
  p_mode text default null,
  p_chain_id integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $func$
declare
  v_from text := lower(coalesce(p_from_address, ''));
  v_to text := lower(coalesce(p_to_address, ''));
  v_contract text := lower(coalesce(p_contract_address, ''));
  v_platform text;
  v_token_contract text;
  v_mode text;
  v_chain_id integer;
  v_cfg_mode text;
  v_cfg_chain_id integer;
  v_log_index integer := coalesce(p_log_index, -1);
  v_existing public.chain_transfers;
  v_ticket public.payment_tickets;
  v_owner uuid;
  v_acct public.dompet_accounts;
  v_entry public.dompet_ledger;
  v_activation jsonb;
  v_outcome text;
  v_reason text;
  v_user_id uuid;
  v_ticket_id uuid;
begin
  if p_tx_hash is null or p_tx_hash = ''
     or p_amount_usdt is null or p_amount_usdt <= 0
     or p_amount_usdt = 'NaN'::numeric
     or v_log_index < -1 then
    return jsonb_build_object('ok', false, 'code', 'invalid',
      'message', 'Bukti transfer tidak lengkap.');
  end if;
  -- R166: idempoten per log (tx_hash + log_index), diserialkan
  -- supaya dua penyerahan bersamaan tidak memproses log yang sama
  -- dua kali. Transfer kedua dalam satu tx adalah log berbeda dan
  -- wajib tercatat sendiri.
  perform pg_advisory_xact_lock(
    hashtext('ole_settle_' || p_tx_hash || ':' || v_log_index));
  select * into v_existing from public.chain_transfers
  where tx_hash = p_tx_hash and log_index = v_log_index;
  if found then
    return jsonb_build_object('ok', true, 'code', 'ok',
      'outcome', v_existing.outcome, 'reason', v_existing.reason,
      'ticket_id', v_existing.ticket_id, 'user_id', v_existing.user_id,
      'duplicate', true);
  end if;

  select platform_wallet_address, token_contract, mode, chain_id
    into v_platform, v_token_contract, v_cfg_mode, v_cfg_chain_id
  from public.payment_config where id = 1;
  -- Mode/chain transfer dari pemindai; pemanggil lama tanpa nilai
  -- ini memakai config aktif. Beda dari config = transfer chain
  -- lain, tidak boleh mengaktifkan tiket atau mengkredit dompet.
  v_mode := coalesce(p_mode, v_cfg_mode);
  v_chain_id := coalesce(p_chain_id, v_cfg_chain_id);

  if v_mode <> v_cfg_mode or v_chain_id <> v_cfg_chain_id then
    v_outcome := 'unmatched';
    v_reason := 'wrong_chain';
  elsif v_contract <> v_token_contract then
    v_outcome := 'unmatched';
    v_reason := 'wrong_contract';
  elsif v_platform is null or v_to <> v_platform then
    v_outcome := 'unmatched';
    v_reason := 'wrong_destination';
  else
    perform public.expire_payment_tickets(null);
    select * into v_ticket from public.payment_tickets
    where status = 'pending'
      and amount_due_usdt = p_amount_usdt
      and sender_address = v_from
      and platform_address = v_to
      and mode = v_mode
      and chain_id = v_chain_id
      and token_contract = v_contract
    limit 1
    for update;
    if found then
      v_ticket_id := v_ticket.id;
      v_user_id := v_ticket.follower_id;
      if v_ticket.dompet_applied_usdt > 0 then
        v_acct := public.dompet_account_row(v_ticket.follower_id);
      end if;
      if v_ticket.dompet_applied_usdt > 0
         and v_acct.balance_usdt < v_ticket.dompet_applied_usdt then
        -- Saldo dompet terpakai duluan: tidak diaktifkan, transfer
        -- masuk dompet utuh supaya uang follower tidak hilang.
        v_entry := public.dompet_apply(
          v_ticket.follower_id, 'wrong_amount_credit', p_amount_usdt,
          v_ticket.id, null, v_ticket.trader_id, p_tx_hash,
          'Saldo dompet tidak lagi menutup bagian tiket', v_log_index);
        update public.payment_tickets
        set status = 'cancelled', updated_at = now()
        where id = v_ticket.id;
        v_outcome := 'credited_dompet';
        v_reason := 'dompet_balance_changed';
      else
        if v_ticket.dompet_applied_usdt > 0 then
          v_entry := public.dompet_apply(
            v_ticket.follower_id, 'subscription_payment',
            -v_ticket.dompet_applied_usdt,
            v_ticket.id, null, v_ticket.trader_id, null,
            'Bagian dompet tiket ' || v_ticket.ticket_code);
        end if;
        v_activation := public.activate_paid_subscription(
          v_ticket.follower_id, v_ticket.trader_id, v_ticket.price_usd,
          v_ticket.id, v_entry.id);
        update public.payment_tickets
        set status = 'paid', paid_at = now(), tx_hash = p_tx_hash,
            subscription_id =
              (v_activation ->> 'subscription_id')::uuid,
            updated_at = now()
        where id = v_ticket.id;
        v_outcome := 'paid';
        v_reason := 'exact_match';
      end if;
    else
      -- Tidak ada tiket pending yang cocok persis. Pengirim wallet
      -- terdaftar ketahuan milik siapa: seluruh transfer masuk
      -- dompetnya (telat kedaluwarsa atau salah jumlah). Pengirim
      -- tidak dikenal tidak dikredit ke siapa pun.
      select user_id into v_owner from public.user_wallets
      where address = v_from
      limit 1;
      if v_owner is null then
        v_outcome := 'unmatched';
        v_reason := 'unknown_sender';
      else
        select * into v_ticket from public.payment_tickets
        where follower_id = v_owner
          and amount_due_usdt = p_amount_usdt
          and sender_address = v_from
          and mode = v_mode
          and chain_id = v_chain_id
          and token_contract = v_contract
          and status in ('expired', 'cancelled')
        order by created_at desc
        limit 1;
        if found then
          v_ticket_id := v_ticket.id;
          v_reason := 'late_payment';
          v_entry := public.dompet_apply(
            v_owner, 'late_payment_credit', p_amount_usdt,
            v_ticket.id, null, v_ticket.trader_id, p_tx_hash,
            'Pembayaran tiket kedaluwarsa masuk dompet', v_log_index);
        else
          v_reason := 'wrong_amount';
          v_entry := public.dompet_apply(
            v_owner, 'wrong_amount_credit', p_amount_usdt,
            null, null, null, p_tx_hash,
            'Jumlah tidak cocok tiket aktif, masuk dompet', v_log_index);
        end if;
        v_user_id := v_owner;
        v_outcome := 'credited_dompet';
      end if;
    end if;
  end if;

  insert into public.chain_transfers (
    tx_hash, log_index, mode, chain_id, from_address, to_address,
    amount_usdt, contract_address,
    block_number, outcome, reason, ticket_id, user_id)
  values (
    p_tx_hash, v_log_index, v_mode, v_chain_id, v_from, v_to,
    p_amount_usdt, v_contract,
    p_block_number, v_outcome, v_reason, v_ticket_id, v_user_id);
  return jsonb_build_object('ok', true, 'code', 'ok',
    'outcome', v_outcome, 'reason', v_reason,
    'ticket_id', v_ticket_id, 'user_id', v_user_id,
    'duplicate', false,
    'subscription_id', v_activation ->> 'subscription_id',
    'ends_at', v_activation ->> 'ends_at');
end;
$func$;
revoke execute on function public.settle_verified_payment(text, text, text, numeric, text, bigint, integer, text, integer) from public;
grant execute on function public.settle_verified_payment(text, text, text, numeric, text, bigint, integer, text, integer) to service_role;

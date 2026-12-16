-- OLE Signals: 93_r183_konfirmasi_reorg.sql
-- R183 anti-reorg: pembayaran mainnet diakui sesudah 15 blok,
-- testnet tetap 3 blok. Lantai yang sama ditegakkan kode scanner
-- dan withdrawal (_shared/chain-rpc.ts requiredConfirmations),
-- file ini menyelaraskan config dan mengunci constraint supaya
-- confirmations tidak bisa diturunkan di bawah lantai mode.
-- Idempoten. Tanpa rahasia.

update public.payment_config
set confirmations = greatest(
  confirmations,
  case when mode = 'mainnet' then 15 else 3 end)
where id = 1;

alter table public.payment_config
  drop constraint if exists payment_config_sane;
alter table public.payment_config
  add constraint payment_config_sane check (
    token_decimals = 18
    and confirmations between 3 and 100
    and (mode <> 'mainnet' or confirmations >= 15));

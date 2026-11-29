-- ============================================================================
-- OLE Signals - tests/41_r96_duplicate_tests.sql
-- Tes verifikasi Ronde 96 (deteksi duplikat sinyal dua lapis) di Postgres
-- SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- memanggil RPC create/update/copy/cancel. Pola mengikuti
-- tests/40_r84_tests.sql: user uji dibuat di auth.users, hasil dicatat ke
-- tabel temp test_results, satu tes gagal TIDAK menghentikan tes lain.
-- Jalankan ulang file ini untuk rerun - SETUP menghapus sisa run sebelumnya.
-- SETUP juga menghapus sinyal PENDING/AKTIF milik trader lain di DB scratch
-- yang sama (deteksi bersifat global; sinyal terbuka suite lain bisa
-- menjadi "asli") + notifikasi yang merujuk sinyal terbuka mana pun
-- (FK SET NULL + guard_notification_update, temuan R84). File ini
-- re-runnable berurutan di DB yang sama maupun sesudah suite 35/40.
--
-- Prasyarat: rantai migrasi kanonis + sql/41 sudah diterapkan (urutan
-- scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17, 21, 22,
-- 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41).
-- Harga: EURUSD 1.1000, XAUUSD 4000.00, GBPUSD 1.2650, AUDUSD 1.1000,
-- USDJPY 149.50 (semua trader L1, ref $10.000, risiko maks $100/trade;
-- semua level uji memakai risiko $25-$80 supaya tidak menyentuh batas).
--
-- Yang diuji (R96-D):
--   D-A1: identik + lot sama -> flagged lapis A, duplicate_of = asli,
--      notifikasi asli terkirim (generik).
--   D-A2: geser 2 pips + lot sama -> flagged lapis A.
--   D-A3: level identik + lot beda + jarak TP beda (RR 1,5 vs 2) ->
--      TIDAK flagged.
--   D-A4: level identik + lot beda + jarak/RR sama -> flagged lapis B.
--   D-B1: geser 8 pips XAUUSD + lot beda -> flagged lapis B.
--   D-B2: geser 8 pips + jarak TP beda (RR 1 vs 2) -> TIDAK flagged.
--   D-B3: asli > 24 jam (backdate) -> TIDAK flagged.
--   D-B4: beda arah (SELL cermin) + beda pair (AUDUSD) -> TIDAK flagged.
--   D-B5: duplikat diri sendiri -> flagged, TANPA notifikasi ke diri.
--   D-B6: asli CANCELLED -> TIDAK flagged.
--   D-E1: edit menciptakan kemiripan -> flagged + salinan lama DICABUT +
--      penyalin DIBERI TAHU + asli DIBERI TAHU + penyalin TIDAK dapat
--      notifikasi edit (AC-EDIT-08).
--   D-E2: edit sinyal flagged ke level tidak cocok -> flag CLEAR.
--   D-E3: edit sinyal bersih ke level tidak cocok -> tetap bersih,
--      0 notifikasi dupflag baru.
--   D-C1: copy sinyal flagged -> {ok:false, code:'duplicate'}, 0 baris.
--   D-C2: copy sinyal bersih -> ok.
--   D-C3: INSERT copies langsung atas sinyal flagged (sebagai owner) ->
--      42501 dari trigger guard_copy_duplicate.
--   D-C4: grant EXECUTE find_duplicate_original: anon + authenticated
--      TIDAK punya.
--   D-S1: recalc_trader_progress atas WIN flagged -> saldo/R/trade TIDAK
--      berubah, skipped_duplicate true; WIN bersih sesudahnya terhitung.
--   D-V1: view duplicate_of_username = username trader asli.
--   D-N1: semua notifikasi dupflag TIDAK memuat pair/arah.
--   D-N2: teks notifikasi asli + penyalin dicabut persis seperti plan.
--   D-G1: dua kandidat -> duplicate_of = asli PALING DULU.
-- Regresi: jalankan tests/35_fase5_copy_tests.sql + tests/40_r84_tests.sql
-- sesudah file ini (file terpisah, UUID sendiri).
-- ============================================================================

drop table if exists test_results;
create temp table test_results (
  test text primary key,
  status text not null,
  detail text not null default ''
);

create temp table test_state (
  k text primary key,
  v text not null
);

create or replace function pg_temp.check(p_test text, p_ok boolean, p_detail text)
returns void
language plpgsql
as $func$
begin
  insert into test_results values (p_test, case when p_ok then 'PASS' else 'FAIL' end, p_detail)
  on conflict (test) do update set status = excluded.status, detail = excluded.detail;
end;
$func$;

create or replace function pg_temp.as_user(p_uid uuid)
returns void
language sql
as $func$
  select set_config('request.jwt.claims',
    '{"sub":"' || p_uid::text || '","role":"authenticated","aud":"authenticated"}', false);
$func$;

create or replace function pg_temp.clear_user()
returns void
language sql
as $func$
  select set_config('request.jwt.claims', '', false);
$func$;

-- Post sinyal sebagai user uji; kembalikan jsonb RPC apa adanya.
create or replace function pg_temp.post(p_uid uuid, p_pair text, p_dir text,
  p_entry numeric, p_sl numeric, p_tp numeric, p_lot numeric)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user(p_uid);
  v_res := public.create_signal(p_pair, p_dir, p_entry, p_sl, p_tp, p_lot, gen_random_uuid()::text);
  perform pg_temp.clear_user();
  return v_res;
end;
$func$;

create or replace function pg_temp.sig_id(p_res jsonb)
returns uuid
language sql
as $func$
  select (p_res->'signal'->>'id')::uuid;
$func$;

create or replace function pg_temp.put(p_k text, p_v text)
returns void
language sql
as $func$
  insert into test_state values (p_k, p_v)
  on conflict (k) do update set v = excluded.v;
$func$;

create or replace function pg_temp.get(p_k text)
returns text
language sql
as $func$
  select v from test_state where k = p_k;
$func$;

-- ---------------------------------------------------------------------------
-- SETUP: 9 user uji (O/P/Q/R/S/T/U trader L1, B follower saja, W trader L1
-- untuk D-S1). Harga: EURUSD 1.1000, XAUUSD 4000, GBPUSD 1.2650,
-- AUDUSD 1.1000, USDJPY 149.50.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'd9600000-0000-0000-0000-000000000001', -- O
    'd9600000-0000-0000-0000-000000000002', -- P
    'd9600000-0000-0000-0000-000000000003', -- Q
    'd9600000-0000-0000-0000-000000000004', -- R
    'd9600000-0000-0000-0000-000000000005', -- S
    'd9600000-0000-0000-0000-000000000006', -- T
    'd9600000-0000-0000-0000-000000000007', -- U
    'd9600000-0000-0000-0000-000000000008', -- B (follower)
    'd9600000-0000-0000-0000-000000000009'  -- W (D-S1)
  ];
  v_id uuid;
begin
  perform pg_temp.clear_user();
  reset role;
  delete from public.audit_log where actor_id = any(v_ids);
  -- Notifikasi: hapus milik user uji DAN semua notifikasi yang merujuk
  -- sinyal uji atau sinyal terbuka mana pun. FK notifications.signal_id
  -- ON DELETE SET NULL akan UPDATE notifikasi saat sinyalnya dihapus,
  -- dan guard_notification_update menolak update itu (temuan R84),
  -- jadi notifikasi harus hilang SEBELUM sinyalnya. Ini mencakup
  -- notifikasi user LAIN atas sinyal uji (terjadi bila posting uji
  -- cocok dengan sinyal terbuka suite lain, lalu trader aslinya
  -- diberi tahu).
  delete from public.notifications
    where user_id = any(v_ids)
       or signal_id in (select id from public.signals
                        where trader_id = any(v_ids) or status in ('PENDING', 'AKTIF'));
  delete from public.copies where follower_id = any(v_ids);
  delete from public.subscriptions where follower_id = any(v_ids) or trader_id = any(v_ids);
  -- Deteksi bersifat global (semua trader): sinyal terbuka milik suite
  -- lain di DB scratch yang sama bisa menjadi "asli" (bentuk sama =
  -- lapis B) dan mengacaukan ekspektasi. Hapus semua sinyal terbuka
  -- BUKAN milik user uji. Suite lain membuat ulang fixture-nya di
  -- SETUP masing-masing; DB ini scratch saja.
  delete from public.signals where status in ('PENDING', 'AKTIF') and trader_id <> any(v_ids);
  delete from public.signals where trader_id = any(v_ids);
  delete from public.trader_progress where trader_id = any(v_ids);
  delete from public.traders where profile_id = any(v_ids);
  delete from public.profiles where id = any(v_ids);
  delete from auth.users where id = any(v_ids);

  foreach v_id in array v_ids loop
    insert into auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r96-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r96_' || substr(v_id::text, 33, 4), 'R96 ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values
    ('d9600000-0000-0000-0000-000000000001', 'r96_0001', 'R96 0001', null, false),
    ('d9600000-0000-0000-0000-000000000002', 'r96_0002', 'R96 0002', null, false),
    ('d9600000-0000-0000-0000-000000000003', 'r96_0003', 'R96 0003', null, false),
    ('d9600000-0000-0000-0000-000000000004', 'r96_0004', 'R96 0004', null, false),
    ('d9600000-0000-0000-0000-000000000005', 'r96_0005', 'R96 0005', null, false),
    ('d9600000-0000-0000-0000-000000000006', 'r96_0006', 'R96 0006', null, false),
    ('d9600000-0000-0000-0000-000000000007', 'r96_0007', 'R96 0007', null, false),
    ('d9600000-0000-0000-0000-000000000009', 'r96_0009', 'R96 0009', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  select x_id, 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0
  from unnest(array[
    'd9600000-0000-0000-0000-000000000001', 'd9600000-0000-0000-0000-000000000002',
    'd9600000-0000-0000-0000-000000000003', 'd9600000-0000-0000-0000-000000000004',
    'd9600000-0000-0000-0000-000000000005', 'd9600000-0000-0000-0000-000000000006',
    'd9600000-0000-0000-0000-000000000007', 'd9600000-0000-0000-0000-000000000009']::uuid[]) as x_id
  on conflict (trader_id) do update set level = excluded.level, balance_usd = excluded.balance_usd,
    level_ref_balance = excluded.level_ref_balance, r_since_level = excluded.r_since_level,
    trades_since_level = excluded.trades_since_level, peak_balance_usd = excluded.peak_balance_usd,
    max_drawdown_usd = excluded.max_drawdown_usd, max_drawdown_pct = excluded.max_drawdown_pct;

  insert into public.prices (pair, price, fetched_at)
  values
    ('EURUSD', 1.1000, now()),
    ('XAUUSD', 4000.00, now()),
    ('GBPUSD', 1.2650, now()),
    ('AUDUSD', 1.1000, now()),
    ('USDJPY', 149.50, now())
  on conflict (pair) do update set price = excluded.price, fetched_at = excluded.fetched_at;

  perform pg_temp.check('SETUP', true, '9 user + 8 trader L1 + 5 harga');
exception when others then
  perform pg_temp.check('SETUP', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-A1: O posting asli EURUSD BUY 1.1030/1.0930/1.1230 lot 0.05 (bersih),
-- lalu P posting IDENTIK + lot sama -> flagged lapis A, duplicate_of =
-- asli, notifikasi asli terkirim.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_orig uuid;
  v_copy uuid;
  v_flag boolean;
  v_of uuid;
  v_n int;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000001', 'EURUSD', 'BUY', 1.1030, 1.0930, 1.1230, 0.05);
  v_orig := pg_temp.sig_id(v_res);
  perform pg_temp.put('orig_eurusd', v_orig::text);
  -- Backdate 1 menit: semua posting dalam satu blok DO berbagi satu
  -- transaksi sehingga now() sama; tanpa ini, "paling dulu" diputuskan
  -- tie-break id acak (bukan urutan posting). Asli harus tegas paling dulu.
  update public.signals set created_at = created_at - interval '1 minute' where id = v_orig;
  perform pg_temp.check('R96-D-A1a', (v_res->>'ok') = 'true' and v_orig is not null,
    format('O posting asli res=%s (harap ok)', v_res));
  select duplicate_flagged into v_flag from public.signals where id = v_orig;
  perform pg_temp.check('R96-D-A1b', coalesce(v_flag, true) = false,
    format('asli flagged=%s (harap false)', v_flag));

  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000002', 'EURUSD', 'BUY', 1.1030, 1.0930, 1.1230, 0.05);
  v_copy := pg_temp.sig_id(v_res);
  perform pg_temp.put('copy_a1', v_copy::text);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_copy;
  perform pg_temp.check('R96-D-A1c', (v_res->>'ok') = 'true' and coalesce(v_flag, false) = true and v_of = v_orig,
    format('salinan identik flagged=%s duplicate_of=%s (harap true + %s)', v_flag, v_of, v_orig));

  select count(*) into v_n from public.notifications
    where user_id = 'd9600000-0000-0000-0000-000000000001' and type = 'dupflag'
      and title = 'Sinyal mirip dengan sinyal Anda'
      and message = '@r96_0002 memposting sinyal yang mirip dengan sinyal Anda.'
      and signal_id = v_copy;
  perform pg_temp.check('R96-D-A1d', v_n = 1,
    format('notif asli n=%s (harap 1, generik, tanpa pair/arah)', v_n));
exception when others then
  perform pg_temp.check('R96-D-A1', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-A2: Q geser 2 pips + lot sama -> flagged lapis A (asli = O).
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000003', 'EURUSD', 'BUY', 1.1032, 1.0932, 1.1232, 0.05);
  v_id := pg_temp.sig_id(v_res);
  perform pg_temp.put('copy_a2', v_id::text);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  perform pg_temp.check('R96-D-A2', (v_res->>'ok') = 'true' and coalesce(v_flag, false) = true
    and v_of = pg_temp.get('orig_eurusd')::uuid,
    format('geser 2 pips flagged=%s duplicate_of=%s (harap true + asli O)', v_flag, v_of));
exception when others then
  perform pg_temp.check('R96-D-A2', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-A3: R level identik + lot beda (0.08) + jarak TP beda (150 vs 200 pips,
-- RR 1,5 vs 2) -> TIDAK flagged.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000004', 'EURUSD', 'BUY', 1.1030, 1.0930, 1.1180, 0.08);
  v_id := pg_temp.sig_id(v_res);
  perform pg_temp.put('clean_a3', v_id::text);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  perform pg_temp.check('R96-D-A3', (v_res->>'ok') = 'true' and coalesce(v_flag, true) = false and v_of is null,
    format('lot beda + TP beda flagged=%s duplicate_of=%s (harap false + null)', v_flag, v_of));
exception when others then
  perform pg_temp.check('R96-D-A3', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-A4: S level identik + lot beda (0.08) + jarak/RR sama -> flagged
-- lapis B (asli = O).
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000005', 'EURUSD', 'BUY', 1.1030, 1.0930, 1.1230, 0.08);
  v_id := pg_temp.sig_id(v_res);
  perform pg_temp.put('copy_a4', v_id::text);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  perform pg_temp.check('R96-D-A4', (v_res->>'ok') = 'true' and coalesce(v_flag, false) = true
    and v_of = pg_temp.get('orig_eurusd')::uuid,
    format('lot beda + bentuk sama flagged=%s duplicate_of=%s (harap true + asli O)', v_flag, v_of));
exception when others then
  perform pg_temp.check('R96-D-A4', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-B1: O asli XAUUSD BUY 4020/4010/4040 lot 0.05; T geser $8 + lot beda
-- (4028/4018/4048 lot 0.08) -> lapis A lolos ($8 > $1), lapis B kena.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_orig uuid;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000001', 'XAUUSD', 'BUY', 4020, 4010, 4040, 0.05);
  v_orig := pg_temp.sig_id(v_res);
  perform pg_temp.put('orig_xau', v_orig::text);
  update public.signals set created_at = created_at - interval '1 minute' where id = v_orig;
  select duplicate_flagged into v_flag from public.signals where id = v_orig;
  perform pg_temp.check('R96-D-B1a', (v_res->>'ok') = 'true' and coalesce(v_flag, true) = false,
    format('asli XAU flagged=%s (harap false)', v_flag));

  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000006', 'XAUUSD', 'BUY', 4028, 4018, 4048, 0.08);
  v_id := pg_temp.sig_id(v_res);
  perform pg_temp.put('copy_b1', v_id::text);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  perform pg_temp.check('R96-D-B1b', (v_res->>'ok') = 'true' and coalesce(v_flag, false) = true and v_of = v_orig,
    format('geser $8 + lot beda flagged=%s duplicate_of=%s (harap true + asli XAU)', v_flag, v_of));
exception when others then
  perform pg_temp.check('R96-D-B1', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-B2: U geser $8 + jarak TP beda (10 vs 20, RR 1 vs 2) -> TIDAK flagged.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000007', 'XAUUSD', 'BUY', 4028, 4018, 4038, 0.08);
  v_id := pg_temp.sig_id(v_res);
  perform pg_temp.put('clean_b2', v_id::text);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  perform pg_temp.check('R96-D-B2', (v_res->>'ok') = 'true' and coalesce(v_flag, true) = false and v_of is null,
    format('geser $8 + TP beda flagged=%s duplicate_of=%s (harap false + null)', v_flag, v_of));
exception when others then
  perform pg_temp.check('R96-D-B2', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-B3: O asli GBPUSD, lalu created_at di-backdate 25 jam; Q posting
-- identik -> TIDAK flagged (di luar jendela 24 jam).
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_orig uuid;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000001', 'GBPUSD', 'BUY', 1.2700, 1.2600, 1.2900, 0.05);
  v_orig := pg_temp.sig_id(v_res);
  update public.signals set created_at = now() - interval '25 hours' where id = v_orig;
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000003', 'GBPUSD', 'BUY', 1.2700, 1.2600, 1.2900, 0.05);
  v_id := pg_temp.sig_id(v_res);
  perform pg_temp.put('clean_b3', v_id::text);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  perform pg_temp.check('R96-D-B3', (v_res->>'ok') = 'true' and coalesce(v_flag, true) = false and v_of is null,
    format('asli 25 jam lalu flagged=%s duplicate_of=%s (harap false + null)', v_flag, v_of));
exception when others then
  perform pg_temp.check('R96-D-B3', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-B4: (a) P EURUSD SELL cermin 1.1030/1.1130/1.0830 -> TIDAK flagged
-- (beda arah). (b) R AUDUSD BUY level sama seperti asli EURUSD ->
-- TIDAK flagged (beda pair).
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000002', 'EURUSD', 'SELL', 1.1030, 1.1130, 1.0830, 0.05);
  v_id := pg_temp.sig_id(v_res);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  perform pg_temp.check('R96-D-B4a', (v_res->>'ok') = 'true' and coalesce(v_flag, true) = false and v_of is null,
    format('SELL cermin flagged=%s duplicate_of=%s (harap false + null)', v_flag, v_of));

  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000004', 'AUDUSD', 'BUY', 1.1030, 1.0930, 1.1230, 0.05);
  v_id := pg_temp.sig_id(v_res);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  perform pg_temp.check('R96-D-B4b', (v_res->>'ok') = 'true' and coalesce(v_flag, true) = false and v_of is null,
    format('beda pair flagged=%s duplicate_of=%s (harap false + null)', v_flag, v_of));
exception when others then
  perform pg_temp.check('R96-D-B4', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-B5: duplikat diri sendiri , O posting lagi level identik dengan
-- aslinya sendiri -> flagged, duplicate_of = asli pertama, TANPA
-- notifikasi dupflag baru ke O (delta 0).
-- ---------------------------------------------------------------------------
do $$
declare
  v_before int;
  v_after int;
  v_res jsonb;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  select count(*) into v_before from public.notifications
    where user_id = 'd9600000-0000-0000-0000-000000000001' and type = 'dupflag';
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000001', 'EURUSD', 'BUY', 1.1030, 1.0930, 1.1230, 0.05);
  v_id := pg_temp.sig_id(v_res);
  perform pg_temp.put('self_b5', v_id::text);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  select count(*) into v_after from public.notifications
    where user_id = 'd9600000-0000-0000-0000-000000000001' and type = 'dupflag';
  perform pg_temp.check('R96-D-B5', (v_res->>'ok') = 'true' and coalesce(v_flag, false) = true
    and v_of = pg_temp.get('orig_eurusd')::uuid and v_after = v_before,
    format('duplikat diri flagged=%s duplicate_of=%s notif %s->%s (harap true + asli + delta 0)', v_flag, v_of, v_before, v_after));
exception when others then
  perform pg_temp.check('R96-D-B5', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-B6: Q posting asli 1.1060/1.1010/1.1110 lalu dibatalkan; R posting
-- identik -> TIDAK flagged (asli sudah CANCELLED).
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_orig uuid;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000003', 'EURUSD', 'BUY', 1.1060, 1.1010, 1.1110, 0.05);
  v_orig := pg_temp.sig_id(v_res);
  perform pg_temp.as_user('d9600000-0000-0000-0000-000000000003');
  v_res := public.cancel_signal(v_orig);
  perform pg_temp.clear_user();
  perform pg_temp.check('R96-D-B6a', (v_res->>'ok') = 'true',
    format('cancel asli res=%s (harap ok)', v_res));

  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000004', 'EURUSD', 'BUY', 1.1060, 1.1010, 1.1110, 0.05);
  v_id := pg_temp.sig_id(v_res);
  perform pg_temp.put('clean_b6', v_id::text);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  perform pg_temp.check('R96-D-B6b', (v_res->>'ok') = 'true' and coalesce(v_flag, true) = false and v_of is null,
    format('asli CANCELLED flagged=%s duplicate_of=%s (harap false + null)', v_flag, v_of));
exception when others then
  perform pg_temp.check('R96-D-B6', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-G1: dua kandidat -> asli PALING DULU. O asli USDJPY, P salinan identik
-- (flagged, asli = O), Q salinan identik -> duplicate_of tetap O.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_orig uuid;
  v_p uuid;
  v_q uuid;
  v_flag boolean;
  v_of uuid;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000001', 'USDJPY', 'BUY', 150.00, 149.00, 152.00, 0.05);
  v_orig := pg_temp.sig_id(v_res);
  perform pg_temp.put('orig_jpy', v_orig::text);
  update public.signals set created_at = created_at - interval '1 minute' where id = v_orig;
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000002', 'USDJPY', 'BUY', 150.00, 149.00, 152.00, 0.05);
  v_p := pg_temp.sig_id(v_res);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_p;
  perform pg_temp.check('R96-D-G1a', (v_res->>'ok') = 'true' and coalesce(v_flag, false) = true and v_of = v_orig,
    format('salinan ke-1 flagged=%s duplicate_of=%s (harap true + asli O)', v_flag, v_of));

  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000003', 'USDJPY', 'BUY', 150.00, 149.00, 152.00, 0.05);
  v_q := pg_temp.sig_id(v_res);
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_q;
  perform pg_temp.check('R96-D-G1b', (v_res->>'ok') = 'true' and coalesce(v_flag, false) = true and v_of = v_orig,
    format('salinan ke-2 flagged=%s duplicate_of=%s (harap true + asli O, bukan P)', v_flag, v_of));
exception when others then
  perform pg_temp.check('R96-D-G1', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-E1: S posting bersih 1.1080/1.1030/1.1180 (bentuk 50/100 RR 2, tidak
-- cocok dengan apa pun); B menyalin; S edit ke 1.1030/1.0930/1.1230
-- (identik asli O) -> flagged + salinan B DICABUT + B DIBERI TAHU +
-- O DIBERI TAHU + B TIDAK dapat notifikasi signal_edited.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_sig uuid;
  v_flag boolean;
  v_of uuid;
  v_copies int;
  v_revoke int;
  v_orig_notif int;
  v_edit_notif int;
begin
  v_res := pg_temp.post('d9600000-0000-0000-0000-000000000005', 'EURUSD', 'BUY', 1.1080, 1.1030, 1.1180, 0.05);
  v_sig := pg_temp.sig_id(v_res);
  perform pg_temp.put('sig_e1', v_sig::text);
  select duplicate_flagged into v_flag from public.signals where id = v_sig;
  perform pg_temp.check('R96-D-E1a', (v_res->>'ok') = 'true' and coalesce(v_flag, true) = false,
    format('setup bersih flagged=%s (harap false)', v_flag));

  perform pg_temp.as_user('d9600000-0000-0000-0000-000000000008');
  v_res := public.copy_signal(v_sig, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R96-D-E1b', (v_res->>'ok') = 'true',
    format('B menyalin res=%s (harap ok)', v_res));

  perform pg_temp.as_user('d9600000-0000-0000-0000-000000000005');
  v_res := public.update_signal(v_sig, 'EURUSD', 'BUY', 1.1030, 1.0930, 1.1230, 0.05, 1);
  perform pg_temp.clear_user();
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_sig;
  perform pg_temp.check('R96-D-E1c', (v_res->>'ok') = 'true' and coalesce(v_flag, false) = true
    and v_of = pg_temp.get('orig_eurusd')::uuid,
    format('sesudah edit flagged=%s duplicate_of=%s (harap true + asli O)', v_flag, v_of));

  select count(*) into v_copies from public.copies where signal_id = v_sig;
  perform pg_temp.check('R96-D-E1d', v_copies = 0,
    format('salinan sesudah edit=%s (harap 0, dicabut)', v_copies));

  select count(*) into v_revoke from public.notifications
    where user_id = 'd9600000-0000-0000-0000-000000000008' and type = 'dupflag'
      and title = 'Salinan Anda dicabut'
      and message = 'Salinan Anda dicabut karena sinyalnya ditandai duplikat.'
      and signal_id = v_sig;
  perform pg_temp.check('R96-D-E1e', v_revoke = 1,
    format('notif cabut ke B n=%s (harap 1)', v_revoke));

  select count(*) into v_orig_notif from public.notifications
    where user_id = 'd9600000-0000-0000-0000-000000000001' and type = 'dupflag'
      and title = 'Sinyal mirip dengan sinyal Anda'
      and message = '@r96_0005 memposting sinyal yang mirip dengan sinyal Anda.'
      and signal_id = v_sig;
  perform pg_temp.check('R96-D-E1f', v_orig_notif = 1,
    format('notif asli ke O n=%s (harap 1)', v_orig_notif));

  select count(*) into v_edit_notif from public.notifications
    where user_id = 'd9600000-0000-0000-0000-000000000008' and type = 'signal_edited'
      and signal_id = v_sig;
  perform pg_temp.check('R96-D-E1g', v_edit_notif = 0,
    format('notif edit ke B (dicabut) n=%s (harap 0, tidak ganda)', v_edit_notif));
exception when others then
  perform pg_temp.check('R96-D-E1', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-E2: P edit salinan flagged D-A1 ke 1.1090/1.1040/1.1190 (bentuk 50/100
-- RR 2, tidak cocok dengan apa pun) -> flag CLEAR.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  v_id := pg_temp.get('copy_a1')::uuid;
  perform pg_temp.as_user('d9600000-0000-0000-0000-000000000002');
  v_res := public.update_signal(v_id, 'EURUSD', 'BUY', 1.1090, 1.1040, 1.1190, 0.05, 1);
  perform pg_temp.clear_user();
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  perform pg_temp.check('R96-D-E2', (v_res->>'ok') = 'true' and coalesce(v_flag, true) = false and v_of is null,
    format('sesudah edit menjauh flagged=%s duplicate_of=%s (harap false + null)', v_flag, v_of));
exception when others then
  perform pg_temp.check('R96-D-E2', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-E3: R edit sinyal bersih D-A3 ke 1.1040/1.0940/1.1190 -> tetap bersih,
-- 0 notifikasi dupflag BARU dari edit ini.
-- ---------------------------------------------------------------------------
do $$
declare
  v_before int;
  v_after int;
  v_res jsonb;
  v_id uuid;
  v_flag boolean;
  v_of uuid;
begin
  select count(*) into v_before from public.notifications where type = 'dupflag';
  v_id := pg_temp.get('clean_a3')::uuid;
  perform pg_temp.as_user('d9600000-0000-0000-0000-000000000004');
  v_res := public.update_signal(v_id, 'EURUSD', 'BUY', 1.1040, 1.0940, 1.1190, 0.08, 1);
  perform pg_temp.clear_user();
  select duplicate_flagged, duplicate_of into v_flag, v_of from public.signals where id = v_id;
  select count(*) into v_after from public.notifications where type = 'dupflag';
  perform pg_temp.check('R96-D-E3', (v_res->>'ok') = 'true' and coalesce(v_flag, true) = false
    and v_of is null and v_after = v_before,
    format('edit bersih flagged=%s dupflag %s->%s (harap false + delta 0)', v_flag, v_before, v_after));
exception when others then
  perform pg_temp.check('R96-D-E3', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-C1: B menyalin sinyal flagged D-E1 -> {ok:false, code:'duplicate'},
-- 0 baris copies.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
  v_n int;
begin
  perform pg_temp.as_user('d9600000-0000-0000-0000-000000000008');
  v_res := public.copy_signal(pg_temp.get('sig_e1')::uuid, null);
  perform pg_temp.clear_user();
  select count(*) into v_n from public.copies
    where follower_id = 'd9600000-0000-0000-0000-000000000008'
      and signal_id = pg_temp.get('sig_e1')::uuid;
  perform pg_temp.check('R96-D-C1', (v_res->>'ok') = 'false' and (v_res->>'code') = 'duplicate' and v_n = 0,
    format('copy flagged res=%s rows=%s (harap duplicate + 0)', v_res, v_n));
exception when others then
  perform pg_temp.check('R96-D-C1', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-C2: B menyalin sinyal bersih D-A3 (sesudah edit D-E3) -> ok.
-- ---------------------------------------------------------------------------
do $$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user('d9600000-0000-0000-0000-000000000008');
  v_res := public.copy_signal(pg_temp.get('clean_a3')::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R96-D-C2', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok',
    format('copy bersih res=%s (harap ok)', v_res));
  delete from public.copies
    where follower_id = 'd9600000-0000-0000-0000-000000000008'
      and signal_id = pg_temp.get('clean_a3')::uuid;
exception when others then
  perform pg_temp.check('R96-D-C2', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-C3: INSERT copies langsung atas sinyal flagged (sebagai owner DB,
-- bypass grant) -> trigger guard_copy_duplicate menolak 42501.
-- ---------------------------------------------------------------------------
do $$
declare
  v_ok boolean := false;
  v_msg text := '';
begin
  begin
    insert into public.copies (follower_id, signal_id, lot_size)
    values ('d9600000-0000-0000-0000-000000000008', pg_temp.get('sig_e1')::uuid, 0.05);
  exception when others then
    v_msg := sqlerrm;
    v_ok := sqlstate = '42501' and v_msg like '%duplikat%';
  end;
  perform pg_temp.check('R96-D-C3', v_ok,
    format('direct insert msg=%s (harap 42501 + duplikat)', v_msg));
exception when others then
  perform pg_temp.check('R96-D-C3', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-C4: grant EXECUTE find_duplicate_original: anon + authenticated TIDAK.
-- ---------------------------------------------------------------------------
do $$
declare
  v_anon boolean;
  v_auth boolean;
begin
  v_anon := has_function_privilege('anon', 'public.find_duplicate_original(text, text, numeric, numeric, numeric, numeric, uuid)', 'EXECUTE');
  v_auth := has_function_privilege('authenticated', 'public.find_duplicate_original(text, text, numeric, numeric, numeric, numeric, uuid)', 'EXECUTE');
  perform pg_temp.check('R96-D-C4', v_anon is false and v_auth is false,
    format('anon=%s auth=%s (harap false + false)', v_anon, v_auth));
exception when others then
  perform pg_temp.check('R96-D-C4', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-S1: recalc_trader_progress atas WIN flagged -> saldo/R/trade TIDAK
-- berubah, skipped_duplicate true; WIN bersih sesudahnya terhitung.
-- ---------------------------------------------------------------------------
do $$
declare
  v_sig_f uuid;
  v_sig_c uuid;
  v_res jsonb;
begin
  insert into public.signals (id, trader_id, pair, direction, entry, stop_loss, take_profit, lot_size, entry_type, status, profit_usd, profit_pips, r_value, created_at, expires_at, closed_at, version, duplicate_of, duplicate_flagged)
  values ('a9600000-0000-0000-0000-000000000001', 'd9600000-0000-0000-0000-000000000009', 'EURUSD', 'BUY', 1.1030, 1.0930, 1.1230, 0.05, 'limit', 'WIN', 100.00, 200.00, 2.0000, now(), now() + interval '3 days', now(), 1, pg_temp.get('orig_eurusd')::uuid, true)
  returning id into v_sig_f;
  v_res := public.recalc_trader_progress('d9600000-0000-0000-0000-000000000009', v_sig_f);
  perform pg_temp.check('R96-D-S1a', (v_res->>'ok') = 'true'
    and (v_res->>'skipped_duplicate') = 'true'
    and (v_res->>'balance_usd')::numeric = 10000
    and (v_res->>'r_since_level')::numeric = 0
    and (v_res->>'trades_since_level')::int = 0,
    format('recalc WIN flagged res=%s (harap skip + saldo 10000 R 0 trade 0)', v_res));

  insert into public.signals (id, trader_id, pair, direction, entry, stop_loss, take_profit, lot_size, entry_type, status, profit_usd, profit_pips, r_value, created_at, expires_at, closed_at, version, duplicate_flagged)
  values ('a9600000-0000-0000-0000-000000000002', 'd9600000-0000-0000-0000-000000000009', 'EURUSD', 'BUY', 1.1040, 1.0940, 1.1240, 0.05, 'limit', 'WIN', 100.00, 200.00, 2.0000, now(), now() + interval '3 days', now(), 1, false)
  returning id into v_sig_c;
  v_res := public.recalc_trader_progress('d9600000-0000-0000-0000-000000000009', v_sig_c);
  perform pg_temp.check('R96-D-S1b', (v_res->>'ok') = 'true'
    and (v_res->>'skipped_duplicate') = 'false'
    and (v_res->>'balance_usd')::numeric = 10100
    and (v_res->>'r_since_level')::numeric = 2
    and (v_res->>'trades_since_level')::int = 1,
    format('recalc WIN bersih res=%s (harap saldo 10100 R 2 trade 1)', v_res));
exception when others then
  perform pg_temp.check('R96-D-S1', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-V1: view duplicate_of_username = username trader asli (anon bisa baca).
-- ---------------------------------------------------------------------------
do $$
declare
  v_sig uuid;
  v_orig uuid;
  v_flag boolean;
  v_of uuid;
  v_name text;
  v_cols int;
begin
  -- Ambil id SEBELUM set role anon: pg_temp.get membaca tabel temp
  -- test_state, dan role anon tidak punya akses ke tabel temp sesi ini.
  v_sig := pg_temp.get('sig_e1')::uuid;
  v_orig := pg_temp.get('orig_eurusd')::uuid;
  reset role;
  perform pg_temp.clear_user();
  set role anon;
  select duplicate_flagged, duplicate_of, duplicate_of_username
    into v_flag, v_of, v_name
    from public.signals_public where id = v_sig;
  reset role;
  perform pg_temp.clear_user();
  select count(*) into v_cols from information_schema.columns
    where table_schema = 'public' and table_name = 'signals_public';
  perform pg_temp.check('R96-D-V1', coalesce(v_flag, false) = true
    and v_of = v_orig and v_name = 'r96_0001' and v_cols = 26,
    format('view flagged=%s of=%s username=%s cols=%s (harap true + asli + r96_0001 + 26)', v_flag, v_of, v_name, v_cols));
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R96-D-V1', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- D-N1/N2: (N1) TIDAK ADA notifikasi dupflag yang memuat pair/arah.
-- (N2) teks persis: asli + penyalin dicabut (dicek sebagian di D-A1/D-E1;
-- di sini cek global: kedua judul ada dengan pesan generik).
-- ---------------------------------------------------------------------------
do $$
declare
  v_leak int;
  v_titles int;
begin
  select count(*) into v_leak from public.notifications
    where type = 'dupflag'
      and (message like '%EURUSD%' or message like '%XAUUSD%' or message like '%GBPUSD%'
        or message like '%USDJPY%' or message like '%AUDUSD%'
        or message like '%BUY%' or message like '%SELL%'
        or title like '%EURUSD%' or title like '%XAUUSD%' or title like '%BUY%');
  perform pg_temp.check('R96-D-N1', v_leak = 0,
    format('notif dupflag bocor pair/arah=%s (harap 0)', v_leak));

  select count(distinct title) into v_titles from public.notifications
    where type = 'dupflag'
      and title in ('Sinyal mirip dengan sinyal Anda', 'Salinan Anda dicabut');
  perform pg_temp.check('R96-D-N2', v_titles = 2,
    format('judul dupflag berbeda=%s (harap 2: asli + dicabut)', v_titles));
exception when others then
  perform pg_temp.check('R96-D-N', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- Ringkasan.
-- ---------------------------------------------------------------------------
select test, status, detail from test_results order by test;
select k, v from test_state order by k;
select count(*) filter (where status = 'PASS') as pass,
       count(*) filter (where status = 'FAIL') as fail,
       count(*) as total
from test_results;

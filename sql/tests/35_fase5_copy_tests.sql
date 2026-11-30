-- ============================================================================
-- OLE Signals - tests/35_fase5_copy_tests.sql
-- Tes verifikasi Ronde 73 (Fase 5, iris 1: RPC copy_signal server-side +
-- uji perilaku S12 #7) di Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live): file ini memakai UUID uji dan
-- mereset akun uji. Pola mengikuti 31_r61_tests.sql: user uji dibuat di
-- auth.users, hasil dicatat ke tabel temp test_results, satu tes gagal
-- TIDAK menghentikan tes lain. Jalankan ulang file ini untuk rerun - SETUP
-- menghapus sisa run sebelumnya.
--
-- Prasyarat: rantai migrasi kanonis + sql/43 sudah diterapkan (urutan
-- scratch: bootstrap auth, 01, 02, 09, 12, 13, 14, 15, 16, 17, 21, 22,
-- 03, 18, 23, 25, 26, 28, 30, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41,
-- 42, 43). Ronde 99: copy_signal crypto (p_notional_usdt; leverage ikut
-- sumber; lot_size tidak dipakai lagi). Identitas user
-- disimulasikan lewat klaim JWT (teknik R27); baca/tulis sebagai klien
-- memakai `set role` (anon/authenticated).
--
-- Yang diuji (R73-C):
--   C-01..C-02: anon ditolak (tanpa grant EXECUTE); tanpa login -> invalid.
--   C-03: sinyal tidak ada -> invalid.
--   C-04..C-08: AKTIF/WIN/LOSS/EXPIRED/CANCELLED -> notpending.
--   C-09..C-10: terkunci (trader L5+ berharga, tanpa langganan aktif)
--      -> locked (orang asing + ex-pelanggan).
--   C-11..C-14: subscriber lolos; pemilik lolos (termasuk menyalin sinyal
--      terkunci sendiri); duplikat -> duplicate:true, id sama, tetap 1 baris.
--   C-15..C-19: notional 0 / negatif / NaN -> invalid; notional eksplisit
--      lolos; notional NULL -> notional sumber; notional di bawah min
--      Binance -> minnotional.
--   C-20..C-21: orang asing menyalin PENDING L1 lolos; salin sendiri lolos.
--   C-22..C-23: insert langsung ke copies sesudah revoke -> ditolak;
--      grant EXECUTE hanya authenticated.
--   C-24: bentuk JSON copy (id, signal_id, notional_usdt, leverage,
--      status, created_at).
--
-- Uji perilaku S12 #7 (R73-S):
--   S-01: insert subscriptions sebagai diri sendiri (follower_id =
--      trader_id, lengkap dengan ends_at karena NOT NULL tanpa default)
--      sebagai pemilik tabel -> CHECK subscriptions_not_self menolak.
--   S-02: insert yang sama sebagai authenticated (simulasi JWT, pola
--      R27/R61) -> ditolak. CATATAN JUJUR (temuan saat uji): penolakan
--      pertama yang ditemui BUKAN RLS, melainkan grant, 02_rls.sql
--      hanya memberi `grant select on subscriptions to authenticated`,
--      TANPA grant INSERT sama sekali, jadi Postgres menolak dengan
--      `permission denied for table subscriptions` SEBELUM RLS
--      dievaluasi. RLS tanpa policy tulis adalah lapis kedua yang tidak
--      pernah tercapai selama grant INSERT tidak ada. Kesimpulan tidak
--      berubah: tidak ada jalur tulis subscribe sama sekali di MVP.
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

-- ---------------------------------------------------------------------------
-- SETUP: user + trader uji R73 (UUID tetap supaya rerun membersihkan diri).
--   O  = pemilik, L5, harga $15.625 (Rp250.000) -> sinyalnya TERKUNCI.
--   F  = trader L5 GRATIS (harga NULL) -> sinyalnya TIDAK terkunci.
--   L  = trader L1, harga NULL -> sinyalnya TIDAK terkunci.
--   S  = pelanggan AKTIF O. X = ex-pelanggan O (dibatalkan).
--   R  = orang asing (bukan pelanggan, bukan pemilik).
-- ---------------------------------------------------------------------------
do $$
declare
  v_ids uuid[] := array[
    'd7300000-0000-0000-0000-000000000001', -- O
    'd7300000-0000-0000-0000-000000000002', -- F
    'd7300000-0000-0000-0000-000000000003', -- L
    'd7300000-0000-0000-0000-000000000004', -- S
    'd7300000-0000-0000-0000-000000000005', -- X
    'd7300000-0000-0000-0000-000000000006'  -- R
  ];
  v_sig uuid[] := array[
    'a7300000-0000-0000-0000-000000000001',
    'a7300000-0000-0000-0000-000000000002',
    'a7300000-0000-0000-0000-000000000003',
    'a7300000-0000-0000-0000-000000000004',
    'a7300000-0000-0000-0000-000000000005',
    'a7300000-0000-0000-0000-000000000006',
    'a7300000-0000-0000-0000-000000000007',
    'a7300000-0000-0000-0000-000000000008'
  ];
  v_id uuid;
begin
  perform pg_temp.clear_user();
  reset role;
  delete from public.audit_log where actor_id = any(v_ids);
  delete from public.notifications where user_id = any(v_ids);
  delete from public.copies where follower_id = any(v_ids);
  delete from public.subscriptions where follower_id = any(v_ids) or trader_id = any(v_ids);
  delete from public.signals where id = any(v_sig);
  delete from public.trader_progress where trader_id = any(v_ids);
  delete from public.traders where profile_id = any(v_ids);
  delete from public.profiles where id = any(v_ids);
  delete from auth.users where id = any(v_ids);

  foreach v_id in array v_ids loop
    insert into auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r73-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r73_' || substr(v_id::text, 33, 4), 'R73 ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  -- Trader: O (L5, harga 15.625), F (L5, gratis), L (L1).
  -- S/X/R bukan trader.
  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values
    ('d7300000-0000-0000-0000-000000000001', 'r73_0001', 'R73 0001', 15.625, false),
    ('d7300000-0000-0000-0000-000000000002', 'r73_0002', 'R73 0002', null, false),
    ('d7300000-0000-0000-0000-000000000003', 'r73_0003', 'R73 0003', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  -- Progress: ref(L5) = 10000 x 1,05^4 = 12155.06; ref(L1) = 10000.
  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values
    ('d7300000-0000-0000-0000-000000000001', 5, 12500.00, 12155.06, 0, 0, 12500.00, 0, 0),
    ('d7300000-0000-0000-0000-000000000002', 5, 12500.00, 12155.06, 0, 0, 12500.00, 0, 0),
    ('d7300000-0000-0000-0000-000000000003', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
  on conflict (trader_id) do update set level = excluded.level, balance_usd = excluded.balance_usd,
    level_ref_balance = excluded.level_ref_balance, r_since_level = excluded.r_since_level,
    trades_since_level = excluded.trades_since_level, peak_balance_usd = excluded.peak_balance_usd,
    max_drawdown_usd = excluded.max_drawdown_usd, max_drawdown_pct = excluded.max_drawdown_pct;

  -- Langganan: S aktif ke O; X dibatalkan (bukan pelanggan lagi).
  insert into public.subscriptions (follower_id, trader_id, price_usd, status, ends_at)
  values
    ('d7300000-0000-0000-0000-000000000004', 'd7300000-0000-0000-0000-000000000001', 15.625, 'active', now() + interval '1 month'),
    ('d7300000-0000-0000-0000-000000000005', 'd7300000-0000-0000-0000-000000000001', 15.625, 'cancelled', now() + interval '1 month');

  -- Sinyal (insert langsung, bypass RPC, hanya butuh baris valid):
  -- 001 O PENDING terkunci (BTCUSDT notional 1000),
  -- 002 O AKTIF XAUUSDT, 003 O WIN BTCUSDT, 004 O LOSS BTCUSDT,
  -- 005 O EXPIRED, 006 O CANCELLED,
  -- 007 F (L5 gratis) PENDING (BTCUSDT notional 1000),
  -- 008 L (L1) PENDING (BTCUSDT notional 700).
  insert into public.signals (id, trader_id, pair, direction, entry, stop_loss, take_profit, notional_usdt, leverage, margin_usd, entry_type, status, profit_usd, profit_pips, r_value, created_at, expires_at, closed_at, version)
  values
    ('a7300000-0000-0000-0000-000000000001', 'd7300000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 100, 'limit', 'PENDING', null, null, null, now(), now() + interval '3 days', null, 1),
    ('a7300000-0000-0000-0000-000000000002', 'd7300000-0000-0000-0000-000000000001', 'XAUUSDT', 'BUY', 3640, 3630, 3660, 500, 10, 50, 'limit', 'AKTIF', null, null, null, now(), now() + interval '3 days', null, 1),
    ('a7300000-0000-0000-0000-000000000003', 'd7300000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 100, 'limit', 'WIN', 45.00, 687.30, 1.5000, now(), now() + interval '3 days', now(), 1),
    ('a7300000-0000-0000-0000-000000000004', 'd7300000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 100, 'limit', 'LOSS', -10.00, -343.65, -1.0000, now(), now() + interval '3 days', now(), 1),
    ('a7300000-0000-0000-0000-000000000005', 'd7300000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 100, 'limit', 'EXPIRED', null, null, null, now(), now() + interval '3 days', null, 1),
    ('a7300000-0000-0000-0000-000000000006', 'd7300000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 100, 'limit', 'CANCELLED', null, null, null, now(), now() + interval '3 days', null, 1),
    ('a7300000-0000-0000-0000-000000000007', 'd7300000-0000-0000-0000-000000000002', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 1000, 10, 100, 'limit', 'PENDING', null, null, null, now(), now() + interval '3 days', null, 1),
    ('a7300000-0000-0000-0000-000000000008', 'd7300000-0000-0000-0000-000000000003', 'BTCUSDT', 'BUY', 59260, 58700, 60380, 700, 10, 70, 'limit', 'PENDING', null, null, null, now(), now() + interval '3 days', null, 1);

  perform pg_temp.check('SETUP', true, '6 user (O/F/L/S/X/R) + 8 sinyal + 2 langganan');
exception when others then
  perform pg_temp.check('SETUP', false, 'exception: ' || sqlerrm);
end $$;

-- ===========================================================================
-- C-A - penolakan: anon, tanpa login, sinyal tidak ada, bukan PENDING,
-- terkunci.
-- ===========================================================================
do $$
declare
  v_res jsonb;
  v_ok boolean; v_msg text;
begin
  -- C-01: anon memanggil copy_signal -> permission denied (tanpa grant).
  v_ok := false; v_msg := '';
  begin
    reset role; perform pg_temp.clear_user();
    set role anon;
    v_res := public.copy_signal('a7300000-0000-0000-0000-000000000001'::uuid, null);
    reset role;
  exception when others then
    reset role;
    v_msg := sqlerrm; v_ok := v_msg like '%permission denied for function%';
  end;
  perform pg_temp.check('R73-C-01', v_ok, format('anon copy_signal msg=%s', v_msg));

  -- C-02: tanpa login (tanpa klaim JWT) -> invalid.
  reset role; perform pg_temp.clear_user();
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000001'::uuid, null);
  perform pg_temp.check('R73-C-02', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('no-login res=%s (harap ok=false code=invalid)', v_res));

  -- C-03: sinyal tidak ada -> invalid.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000099'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-03', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('missing signal res=%s (harap ok=false code=invalid)', v_res));

  -- C-04: AKTIF -> notpending.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000002'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-04', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notpending',
    format('AKTIF res=%s (harap notpending)', v_res));

  -- C-05: WIN -> notpending.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000003'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-05', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notpending',
    format('WIN res=%s (harap notpending)', v_res));

  -- C-06: LOSS -> notpending.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000004'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-06', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notpending',
    format('LOSS res=%s (harap notpending)', v_res));

  -- C-07: EXPIRED -> notpending.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000005'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-07', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notpending',
    format('EXPIRED res=%s (harap notpending)', v_res));

  -- C-08: CANCELLED -> notpending.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000006'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-08', (v_res->>'ok') = 'false' and (v_res->>'code') = 'notpending',
    format('CANCELLED res=%s (harap notpending)', v_res));

  -- C-09: orang asing menyalin PENDING terkunci -> locked + pesan trigger.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000001'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-09', (v_res->>'ok') = 'false' and (v_res->>'code') = 'locked'
    and (v_res->>'message') = 'Sinyal terkunci (Level 5+ berbayar).',
    format('stranger locked PENDING res=%s (harap locked)', v_res));

  -- C-10: ex-pelanggan (langganan dibatalkan) menyalin PENDING terkunci
  -- -> locked.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000005');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000001'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-10', (v_res->>'ok') = 'false' and (v_res->>'code') = 'locked',
    format('ex-sub locked PENDING res=%s (harap locked)', v_res));
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-A', false, 'exception: ' || sqlerrm);
end $$;

-- ===========================================================================
-- C-B - sukses + duplikat idempoten: subscriber, pemilik (termasuk sinyal
-- terkunci sendiri).
-- ===========================================================================
do $$
declare
  v_res jsonb; v_n int;
  v_sub_id text; v_own_id text;
begin
  -- C-11: pelanggan aktif menyalin PENDING terkunci, notional NULL -> ok,
  -- notional = notional sumber (1000), leverage 10, status copied.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000004');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000001'::uuid, null);
  perform pg_temp.clear_user();
  v_sub_id := v_res->'copy'->>'id';
  insert into test_state values ('sub_copy_id', coalesce(v_sub_id, '')) on conflict (k) do update set v = excluded.v;
  perform pg_temp.check('R73-C-11', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'signal_id') = 'a7300000-0000-0000-0000-000000000001'
    and (v_res->'copy'->>'notional_usdt')::numeric = 1000
    and (v_res->'copy'->>'leverage')::numeric = 10
    and (v_res->'copy'->>'status') = 'copied' and v_sub_id is not null,
    format('subscriber locked PENDING res=%s (harap ok, notional 1000)', v_res));

  -- C-12: pemilik menyalin sinyal terkunci SENDIRI -> ok.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000001');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000001'::uuid, null);
  perform pg_temp.clear_user();
  v_own_id := v_res->'copy'->>'id';
  insert into test_state values ('own_copy_id', coalesce(v_own_id, '')) on conflict (k) do update set v = excluded.v;
  perform pg_temp.check('R73-C-12', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 1000 and v_own_id is not null,
    format('owner own locked PENDING res=%s (harap ok)', v_res));

  -- C-13: pemilik menyalin lagi -> duplicate:true, id SAMA, tetap 1 baris.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000001');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000001'::uuid, 0.09);
  perform pg_temp.clear_user();
  select count(*) into v_n from public.copies
    where follower_id = 'd7300000-0000-0000-0000-000000000001'
      and signal_id = 'a7300000-0000-0000-0000-000000000001';
  perform pg_temp.check('R73-C-13', (v_res->>'ok') = 'true' and (v_res->>'duplicate') = 'true'
    and (v_res->'copy'->>'id') = v_own_id and v_n = 1,
    format('owner dup res=%s rows=%s (harap duplicate:true, id sama, 1 baris)', v_res, v_n));

  -- C-14: pelanggan menyalin lagi -> duplicate:true, id SAMA dengan C-11,
  -- tetap 1 baris (notional 0.09 yang diminta diabaikan, baris lama menang;
  -- cek duplikat mendahului validasi min notional).
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000004');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000001'::uuid, 0.09);
  perform pg_temp.clear_user();
  select count(*) into v_n from public.copies
    where follower_id = 'd7300000-0000-0000-0000-000000000004'
      and signal_id = 'a7300000-0000-0000-0000-000000000001';
  perform pg_temp.check('R73-C-14', (v_res->>'ok') = 'true' and (v_res->>'duplicate') = 'true'
    and (v_res->'copy'->>'id') = v_sub_id
    and (v_res->'copy'->>'notional_usdt')::numeric = 1000 and v_n = 1,
    format('subscriber dup res=%s rows=%s (harap duplicate:true, notional tetap 1000, 1 baris)', v_res, v_n));
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-B', false, 'exception: ' || sqlerrm);
end $$;

-- ===========================================================================
-- C-C - matriks notional (atas sinyal 007 F PENDING notional 1000 +
-- 008 L PENDING notional 700).
-- ===========================================================================
do $$
declare
  v_res jsonb; v_n int;
begin
  -- C-15: notional 0 -> invalid, tidak ada baris baru.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000007'::uuid, 0);
  perform pg_temp.clear_user();
  select count(*) into v_n from public.copies
    where follower_id = 'd7300000-0000-0000-0000-000000000006'
      and signal_id = 'a7300000-0000-0000-0000-000000000007';
  perform pg_temp.check('R73-C-15', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid' and v_n = 0,
    format('notional 0 res=%s rows=%s (harap invalid, 0 baris)', v_res, v_n));

  -- C-16: notional negatif -> invalid.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000007'::uuid, -0.5);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-16', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('notional -0.5 res=%s (harap invalid)', v_res));

  -- C-17: notional NaN -> invalid (NaN lolos dari `<= 0`, harus diuji eksplisit).
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000007'::uuid, 'NaN'::numeric);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-17', (v_res->>'ok') = 'false' and (v_res->>'code') = 'invalid',
    format('notional NaN res=%s (harap invalid)', v_res));

  -- C-18: notional eksplisit 30 di bawah min BTCUSDT (50) -> minnotional,
  -- tidak ada baris baru.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000007'::uuid, 30);
  perform pg_temp.clear_user();
  select count(*) into v_n from public.copies
    where follower_id = 'd7300000-0000-0000-0000-000000000006'
      and signal_id = 'a7300000-0000-0000-0000-000000000007';
  perform pg_temp.check('R73-C-18', (v_res->>'ok') = 'false' and (v_res->>'code') = 'minnotional' and v_n = 0,
    format('notional 30 res=%s rows=%s (harap minnotional, 0 baris)', v_res, v_n));

  -- C-18b: notional eksplisit 100 -> ok, notional_usdt 100, leverage 10.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000007'::uuid, 100);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-18b', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 100
    and (v_res->'copy'->>'leverage')::numeric = 10,
    format('notional 100 res=%s (harap ok, notional 100)', v_res));

  -- C-19: notional NULL -> notional sumber (sinyal 008 notional 700).
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000008'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-19', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok'
    and (v_res->'copy'->>'notional_usdt')::numeric = 700,
    format('notional NULL res=%s (harap ok, notional 700 = notional sumber)', v_res));
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-C', false, 'exception: ' || sqlerrm);
end $$;

-- ===========================================================================
-- C-D - salin terbuka + salin sendiri; C-E - revoke insert + grant;
-- C-F - bentuk JSON copy.
-- ===========================================================================
do $$
declare
  v_res jsonb; v_ok boolean; v_msg text; v_n int;
  v_b boolean;
begin
  -- C-20: orang asing menyalin PENDING trader L1 -> ok.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000005');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000008'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-20', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok',
    format('stranger L1 PENDING res=%s (harap ok)', v_res));

  -- C-21: trader L menyalin sinyal PENDING SENDIRI -> ok.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000003');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000008'::uuid, null);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-21', (v_res->>'ok') = 'true' and (v_res->>'code') = 'ok',
    format('self-copy L1 PENDING res=%s (harap ok)', v_res));

  -- C-22: insert LANGSUNG ke copies sebagai authenticated sesudah revoke
  -- -> permission denied (RPC satu-satunya jalur tulis).
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.as_user('d7300000-0000-0000-0000-000000000006');
    set role authenticated;
    insert into public.copies (follower_id, signal_id, notional_usdt)
    values ('d7300000-0000-0000-0000-000000000006', 'a7300000-0000-0000-0000-000000000007', 1000);
    reset role; perform pg_temp.clear_user();
  exception when others then
    reset role; perform pg_temp.clear_user();
    v_msg := sqlerrm; v_ok := v_msg like '%permission denied%';
  end;
  perform pg_temp.check('R73-C-22', v_ok, format('direct insert copies msg=%s', v_msg));

  -- C-23: grant EXECUTE, authenticated PUNYA, anon TIDAK.
  v_b := has_function_privilege('authenticated', 'public.copy_signal(uuid, numeric)', 'EXECUTE');
  perform pg_temp.check('R73-C-23a', v_b is true, format('auth EXECUTE copy_signal=%s (harap true)', v_b));
  v_b := has_function_privilege('anon', 'public.copy_signal(uuid, numeric)', 'EXECUTE');
  perform pg_temp.check('R73-C-23b', v_b is false, format('anon EXECUTE copy_signal=%s (harap false)', v_b));

  -- C-24: bentuk JSON copy lengkap (id, signal_id, notional_usdt,
  -- leverage, status, created_at), X menyalin 007 yang belum ia salin.
  perform pg_temp.as_user('d7300000-0000-0000-0000-000000000005');
  v_res := public.copy_signal('a7300000-0000-0000-0000-000000000007'::uuid, 60);
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-24', (v_res->>'ok') = 'true'
    and (v_res->'copy'->>'id') is not null
    and (v_res->'copy'->>'signal_id') = 'a7300000-0000-0000-0000-000000000007'
    and (v_res->'copy'->>'notional_usdt')::numeric = 60
    and (v_res->'copy'->>'leverage')::numeric = 10
    and (v_res->'copy'->>'status') = 'copied'
    and (v_res->'copy'->>'created_at') is not null,
    format('copy JSON res=%s (harap 6 kunci terisi)', v_res));

  -- C-25: jumlah akhir salinan = 7 (S->001, O->001, R->007, R->008,
  -- X->008, L->008, X->007). Penolakan C-15..C-17 + C-09/C-10 tidak
  -- menulis baris; duplikat C-13/C-14 tidak menambah baris.
  select count(*) into v_n from public.copies where follower_id = any(array[
    'd7300000-0000-0000-0000-000000000001', 'd7300000-0000-0000-0000-000000000003',
    'd7300000-0000-0000-0000-000000000004', 'd7300000-0000-0000-0000-000000000005',
    'd7300000-0000-0000-0000-000000000006']::uuid[]);
  perform pg_temp.check('R73-C-25', v_n = 7, format('total copies=%s (harap 7)', v_n));
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-C-D', false, 'exception: ' || sqlerrm);
end $$;

-- ===========================================================================
-- S - uji perilaku S12 #7: langganan ke diri sendiri.
-- ===========================================================================
do $$
declare
  v_ok boolean; v_msg text;
begin
  -- S-01: sebagai pemilik tabel (superuser, RLS dilewati) insert
  -- subscriptions follower_id = trader_id -> CHECK menolak.
  v_ok := false; v_msg := '';
  begin
    reset role; perform pg_temp.clear_user();
    insert into public.subscriptions (follower_id, trader_id, price_usd, status, ends_at)
    values ('d7300000-0000-0000-0000-000000000001', 'd7300000-0000-0000-0000-000000000001', 15.625, 'active', now() + interval '1 month');
  exception when others then
    v_msg := sqlerrm; v_ok := v_msg like '%subscriptions_not_self%';
  end;
  perform pg_temp.check('R73-S-01', v_ok, format('self-sub as owner msg=%s', v_msg));

  -- S-02: sebagai authenticated (simulasi JWT) insert yang sama ->
  -- DITOLAK. Mekanisme aktual (bukan RLS): tidak ada grant INSERT ke
  -- subscriptions untuk authenticated (02_rls.sql hanya SELECT), jadi
  -- Postgres menolak `permission denied for table` sebelum RLS
  -- dievaluasi. RLS tanpa policy tulis adalah lapis kedua. Penegakan
  -- nyata hari ini: tidak ada jalur tulis subscribe sama sekali di MVP.
  v_ok := false; v_msg := '';
  begin
    perform pg_temp.as_user('d7300000-0000-0000-0000-000000000001');
    set role authenticated;
    insert into public.subscriptions (follower_id, trader_id, price_usd, status, ends_at)
    values ('d7300000-0000-0000-0000-000000000001', 'd7300000-0000-0000-0000-000000000001', 15.625, 'active', now() + interval '1 month');
    reset role; perform pg_temp.clear_user();
  exception when others then
    reset role; perform pg_temp.clear_user();
    v_msg := sqlerrm; v_ok := v_msg like '%permission denied for table subscriptions%';
  end;
  perform pg_temp.check('R73-S-02', v_ok, format('self-sub as auth msg=%s', v_msg));
exception when others then
  reset role;
  perform pg_temp.clear_user();
  perform pg_temp.check('R73-S', false, 'exception: ' || sqlerrm);
end $$;

-- ---------------------------------------------------------------------------
-- RINGKASAN
-- ---------------------------------------------------------------------------
select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
       count(*) filter (where status = 'FAIL') as fail,
       count(*) as total
from test_results;

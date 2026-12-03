-- ============================================================================
-- OLE Signals - tests/53_r103b_fix1_tests.sql
-- Tes verifikasi Ronde R103b-fix1 (grant service_role atas copies +
-- signals) di Postgres SCRATCH.
--
-- JALANKAN HANYA DI SCRATCH (bukan live). Pola mengikuti tests/52
-- (tabel temp test_results, satu tes gagal TIDAK menghentikan tes
-- lain). Jalankan ulang file ini untuk rerun - SETUP menghapus sisa
-- run sebelumnya (uuid e1200000-...).
--
-- AKAR MASALAH (live 2026-12-03 10:19 WIB): binance-send-order
-- mengembalikan 404 'notfound' karena service_role TIDAK PUNYA grant
-- SELECT atas public.copies / public.signals. Fungsi R103b memakai
-- serviceClient untuk query itu (bukan userClient - diagnosis awal
-- yang menyebut userClient SALAH; grep membuktikan tidak ada
-- userClient.from di fungsi mana pun). R61 (sql/30) hanya mencabut
-- SELECT dari anon/authenticated; tidak ada migrasi yang memberi
-- grant ke service_role atas kedua tabel itu. Setiap query
-- serviceClient ke tabel itu gagal 42501 -> fungsi memetakan jadi
-- 'notfound' 404 sebelum klaim. Cacat yang sama menyerang
-- binance-sync-orders dan cancel pass Q6 settle-signals.
--
-- Prasyarat: rantai migrasi kanonis 00..52 sudah diterapkan, lalu
-- sql/53 untuk fase PERBAIKAN.
--
-- CARA PAKAI (dua fase, lihat harness r103b-fix1-verify.mjs):
--   Fase REPRODUKSI: jalankan file ini SETELAH rantai 00..52
--     (tanpa sql/53). Harapkan FAIL: G-01..G-04 (katalog),
--     G-10..G-13 + G-16 + G-17 (panggilan langsung sebagai
--     service_role). G-05..G-09 + G-14 + G-15 tetap PASS (mereka
--     menegaskan TIDAK ADA grant / penolakan yang harus bertahan).
--   Fase PERBAIKAN: terapkan sql/53, jalankan ulang file ini.
--     Harapkan SEMUA PASS (0 FAIL).
--
-- Yang diuji:
--   SETUP: trader A + follower C; sinyal BTC PENDING + salinan C;
--     sinyal ETH PENDING + salinan C (sekali pakai, untuk G-17).
--   G-01..G-04: katalog - service_role punya SELECT/UPDATE/DELETE
--     atas copies + SELECT atas signals.
--   G-05..G-06: katalog - service_role TIDAK punya UPDATE atas
--     signals / INSERT atas copies (grant minimal, bukan borongan).
--   G-07..G-09: katalog - authenticated/anon TETAP tidak bisa
--     SELECT signals mentah (paywall R61 utuh); anon tidak bisa
--     SELECT copies.
--   G-10: service_role SELECT copies (bentuk persis langkah 1
--     binance-send-order) mengembalikan salinan fixture.
--   G-11: service_role SELECT signals (bentuk persis langkah 2)
--     mengembalikan sinyal fixture.
--   G-12: service_role SELECT batch copies (bentuk sync-orders).
--   G-13: service_role copies JOIN signals (bentuk cancel pass Q6
--     settle-signals).
--   G-14: authenticated SELECT signals mentah DITOLAK 42501
--     (membuktikan jalur userClient memang buntu - diagnosis awal
--     salah sasaran).
--   G-15: authenticated SELECT copies milik sendiri jalan (regresi:
--     UI Follower tetap membaca salinan).
--   G-16: service_role UPDATE copies bentuk klaim idempotensi
--     (order_status null -> 'sending') berhasil + dipulihkan.
--   G-17: service_role DELETE copies (jalur cancel) berhasil.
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

create or replace function pg_temp.post(p_uid uuid, p_pair text, p_dir text,
  p_entry numeric, p_sl numeric, p_tp numeric, p_notional numeric,
  p_leverage numeric, p_entry_type text, p_key text default null)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user(p_uid);
  v_res := public.create_signal(p_pair, p_dir, p_entry, p_sl, p_tp,
    p_notional, p_leverage, p_entry_type, p_key);
  perform pg_temp.clear_user();
  return v_res;
end;
$func$;

create or replace function pg_temp.copy(p_uid uuid, p_sig uuid,
  p_notional numeric default null, p_lev numeric default null,
  p_ref numeric default null)
returns jsonb
language plpgsql
as $func$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user(p_uid);
  v_res := public.copy_signal(p_sig, p_notional, p_lev, p_ref);
  perform pg_temp.clear_user();
  return v_res;
end;
$func$;

-- Jalankan query hitung sebagai peran tertentu; kembalikan jumlah baris,
-- atau -1 bila peran itu ditolak (insufficient_privilege). Dipakai untuk
-- membuktikan penegakan grant secara langsung, bukan hanya katalog.
create or replace function pg_temp.as_role_count(p_role text, p_sql text)
returns int
language plpgsql
as $func$
declare
  v_n int := -1;
begin
  execute 'set role ' || quote_ident(p_role);
  execute 'select count(*) from (' || p_sql || ') s' into v_n;
  reset role;
  return v_n;
exception when insufficient_privilege then
  reset role;
  return -1;
end;
$func$;

-- Jalankan perintah tulis sebagai peran tertentu; kembalikan jumlah baris
-- terpengaruh, atau -1 bila peran itu ditolak.
create or replace function pg_temp.as_role_cmd(p_role text, p_sql text)
returns int
language plpgsql
as $func$
declare
  v_n int := -1;
begin
  execute 'set role ' || quote_ident(p_role);
  execute p_sql;
  get diagnostics v_n = row_count;
  reset role;
  return v_n;
exception when insufficient_privilege then
  reset role;
  return -1;
end;
$func$;

-- KESETIAAN SCRATCH: service_role Supabase asli punya atribut
-- BYPASSRLS (melewati RLS). Dulu bootstrap scratch
-- (00_scratch_bootstrap.sql) membuat service_role polos TANPA
-- BYPASSRLS, sehingga ALTER ini tinggal di file tes ini. Sejak
-- R103b-fix1 bootstrap sudah memberi bypassrls, jadi ALTER di sini
-- TIDAK diperlukan lagi dan dihapus (parent) supaya satu sumber.

-- ---------------------------------------------------------------------------
-- SETUP: user uji A (trader) + C (follower). Level BTC 63000/61740/65520
-- dipilih supaya bersih dari duplikat tests/52 (60000/61500/62000 -
-- AWAS: Q3-04 tests/52 mengedit sig_btc_a jadi entry 62000, jadi
-- level 62000 SUDAH ADA dan benar ditandai duplikat bila dipakai
-- lagi): entry beda 1,61% dari 62000 (> 0,5% ambang Lapis B).
-- ---------------------------------------------------------------------------
-- Harga mark disegel SEGAR di blok sendiri (commit terpisah) karena
-- create_signal menolak mark basi > 2 menit ("Harga belum tersedia").
-- Bila blok SETUP utama gagal di tengah jalan, mark segar ini tetap
-- tersimpan untuk rerun berikutnya.
do $$
begin
  insert into public.binance_prices (pair, mark_price, last_price, fetched_at)
  values ('BTCUSDT', 59300, 59300, now()), ('ETHUSDT', 1641, 1641, now())
  on conflict (pair) do update set mark_price = excluded.mark_price, last_price = excluded.last_price, fetched_at = excluded.fetched_at;
end $$;

do $$
declare
  v_ids uuid[] := array[
    'e1200000-0000-0000-0000-000000000001', -- A
    'e1200000-0000-0000-0000-000000000003'  -- C
  ];
  v_id uuid;
  v_res jsonb;
begin
  perform pg_temp.clear_user();
  reset role;
  delete from public.audit_log where actor_id = any(v_ids);
  delete from public.notifications where user_id = any(v_ids)
    or signal_id in (select id from public.signals where trader_id = any(v_ids));
  delete from public.signals where trader_id = any(v_ids);
  delete from public.copies where follower_id = any(v_ids);
  delete from public.subscriptions where follower_id = any(v_ids) or trader_id = any(v_ids);
  delete from public.binance_connections where follower_id = any(v_ids);
  delete from public.trader_progress where trader_id = any(v_ids);
  delete from public.traders where profile_id = any(v_ids);
  delete from public.profiles where id = any(v_ids);
  delete from auth.users where id = any(v_ids);

  foreach v_id in array v_ids loop
    insert into auth.users (id, instance_id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role, created_at, updated_at)
    values (v_id, '00000000-0000-0000-0000-000000000000', 'r103bfix1-' || substr(v_id::text, 33, 4) || '@ole-signals.local', 'dummy-hash-tidak-untuk-login', now(), '{"provider":"email","providers":["email"]}', '{}', 'authenticated', 'authenticated', now(), now());
    insert into public.profiles (id, username, display_name)
    values (v_id, 'r103bfix1_' || substr(v_id::text, 33, 4), 'R103b-fix1 ' || substr(v_id::text, 33, 4))
    on conflict (id) do update set username = excluded.username, display_name = excluded.display_name;
  end loop;

  insert into public.traders (profile_id, username, trader_display_name, subscription_price_usd, is_demo)
  values ('e1200000-0000-0000-0000-000000000001', 'r103bfix1_0001', 'R103b-fix1 0001', null, false)
  on conflict (profile_id) do update set username = excluded.username,
    trader_display_name = excluded.trader_display_name,
    subscription_price_usd = excluded.subscription_price_usd, is_demo = excluded.is_demo;

  insert into public.trader_progress (trader_id, level, balance_usd, level_ref_balance, r_since_level, trades_since_level, peak_balance_usd, max_drawdown_usd, max_drawdown_pct)
  values ('e1200000-0000-0000-0000-000000000001', 1, 10000.00, 10000.00, 0, 0, 10000.00, 0, 0)
  on conflict (trader_id) do update set level = excluded.level, balance_usd = excluded.balance_usd,
    level_ref_balance = excluded.level_ref_balance, r_since_level = excluded.r_since_level,
    trades_since_level = excluded.trades_since_level, peak_balance_usd = excluded.peak_balance_usd,
    max_drawdown_usd = excluded.max_drawdown_usd, max_drawdown_pct = excluded.max_drawdown_pct;

  insert into public.binance_prices (pair, mark_price, last_price, fetched_at)
  values ('BTCUSDT', 59300, 59300, now()), ('ETHUSDT', 1641, 1641, now())
  on conflict (pair) do update set mark_price = excluded.mark_price, last_price = excluded.last_price, fetched_at = excluded.fetched_at;

  insert into public.crypto_pairs
    (symbol, price_precision, quantity_precision, tick_size, step_size, min_notional, max_leverage, sanity_min, sanity_max, active)
  values
    ('BTCUSDT', 2, 4, 0.10, 0.0001, 50, 125, 10000, 300000, true),
    ('ETHUSDT', 2, 3, 0.01, 0.001, 20, 100, 200, 10000, true)
  on conflict (symbol) do update set step_size = excluded.step_size,
    min_notional = excluded.min_notional, max_leverage = excluded.max_leverage;

  v_res := pg_temp.post('e1200000-0000-0000-0000-000000000001', 'BTCUSDT', 'BUY', 63000, 61740, 65520, 5000, 10, 'stop');
  perform pg_temp.check('SETUP-sig_btc', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  -- Guard null: bila post gagal, cek SETUP sudah mencatat FAIL; jangan
  -- biarkan insert test_state membatalkan SELURUH blok (rollback akan
  -- menghapus user/trader/mark yang baru dibuat).
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig_btc', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  v_res := pg_temp.copy('e1200000-0000-0000-0000-000000000003',
    coalesce((select v::uuid from test_state where k = 'sig_btc'), '00000000-0000-0000-0000-000000000000'));
  perform pg_temp.check('SETUP-copy_btc', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy_btc', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  v_res := pg_temp.post('e1200000-0000-0000-0000-000000000001', 'ETHUSDT', 'BUY', 1700, 1666, 1768, 100, 10, 'stop');
  perform pg_temp.check('SETUP-sig_eth', (v_res->>'ok') = 'true' and (v_res->'signal'->>'duplicate_flagged') = 'false', format('res=%s', v_res));
  if (v_res->'signal'->>'id') is not null then
    insert into test_state values ('sig_eth', (v_res->'signal'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;

  v_res := pg_temp.copy('e1200000-0000-0000-0000-000000000003',
    coalesce((select v::uuid from test_state where k = 'sig_eth'), '00000000-0000-0000-0000-000000000000'));
  perform pg_temp.check('SETUP-copy_eth', (v_res->>'ok') = 'true', format('res=%s', v_res));
  if (v_res->'copy'->>'id') is not null then
    insert into test_state values ('copy_eth', (v_res->'copy'->>'id')) on conflict (k) do update set v = excluded.v;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- G-01..G-09: katalog grant (has_table_privilege, tanpa ganti peran).
-- ---------------------------------------------------------------------------
do $$
begin
  perform pg_temp.check('G-01', has_table_privilege('service_role', 'public.copies', 'SELECT'),
    'service_role SELECT copies');
  perform pg_temp.check('G-02', has_table_privilege('service_role', 'public.copies', 'UPDATE'),
    'service_role UPDATE copies');
  perform pg_temp.check('G-03', has_table_privilege('service_role', 'public.copies', 'DELETE'),
    'service_role DELETE copies');
  perform pg_temp.check('G-04', has_table_privilege('service_role', 'public.signals', 'SELECT'),
    'service_role SELECT signals');
  perform pg_temp.check('G-05', not has_table_privilege('service_role', 'public.signals', 'UPDATE'),
    'service_role TIDAK punya UPDATE signals (grant minimal)');
  perform pg_temp.check('G-06', not has_table_privilege('service_role', 'public.copies', 'INSERT'),
    'service_role TIDAK punya INSERT copies (grant minimal)');
  perform pg_temp.check('G-07', not has_table_privilege('authenticated', 'public.signals', 'SELECT'),
    'authenticated TETAP tidak bisa SELECT signals (paywall R61 utuh)');
  perform pg_temp.check('G-08', not has_table_privilege('anon', 'public.signals', 'SELECT'),
    'anon TETAP tidak bisa SELECT signals');
  perform pg_temp.check('G-09', not has_table_privilege('anon', 'public.copies', 'SELECT'),
    'anon TETAP tidak bisa SELECT copies');
end $$;

-- ---------------------------------------------------------------------------
-- G-10..G-17: panggilan langsung sebagai peran (bukti penegakan, bukan
-- hanya katalog). as_role_count mengembalikan -1 bila ditolak 42501.
-- ---------------------------------------------------------------------------
do $$
declare
  v_sig uuid := (select v::uuid from test_state where k = 'sig_btc');
  v_copy uuid := (select v::uuid from test_state where k = 'copy_btc');
  v_copy_eth uuid := (select v::uuid from test_state where k = 'copy_eth');
  v_n int;
begin
  -- G-00: prasyarat - fixture SETUP harus ada; bila tidak ada, cek
  -- G-10..G-17 di bawah akan gagal jujur (bukan lolos hampa).
  perform pg_temp.check('G-00-fixture', v_sig is not null and v_copy is not null and v_copy_eth is not null,
    format('sig=%s copy=%s copy_eth=%s', v_sig, v_copy, v_copy_eth));
  -- G-10: langkah 1 binance-send-order (SELECT copies by id).
  v_n := pg_temp.as_role_count('service_role',
    format('select id from public.copies where id = %L', v_copy));
  perform pg_temp.check('G-10', v_n = 1, format('service_role SELECT copies by id, n=%s (harap 1; -1 = ditolak 42501)', v_n));

  -- G-11: langkah 2 binance-send-order (SELECT signals by id).
  v_n := pg_temp.as_role_count('service_role',
    format('select id from public.signals where id = %L', v_sig));
  perform pg_temp.check('G-11', v_n = 1, format('service_role SELECT signals by id, n=%s (harap 1; -1 = ditolak 42501)', v_n));

  -- G-12: batch sync-orders (copies order_status in (...)).
  v_n := pg_temp.as_role_count('service_role',
    'select id from public.copies where order_status in (''sending'', ''sent'', ''partial'', ''filled'', ''replacing'')');
  perform pg_temp.check('G-12', v_n >= 0, format('service_role SELECT batch copies, n=%s (harap >= 0, bukan -1)', v_n));

  -- G-13: cancel pass Q6 settle-signals (copies JOIN signals).
  v_n := pg_temp.as_role_count('service_role',
    'select c.id from public.copies c join public.signals s on s.id = c.signal_id where c.order_status in (''sent'', ''partial'') and s.status in (''WIN'', ''LOSS'', ''CANCELLED'', ''EXPIRED'')');
  perform pg_temp.check('G-13', v_n >= 0, format('service_role copies JOIN signals, n=%s (harap >= 0, bukan -1)', v_n));

  -- G-14: authenticated SELECT signals mentah DITOLAK (R61).
  -- as_user hanya mengubah klaim JWT, bukan peran sesi; karena itu
  -- pakai as_role_count dengan peran authenticated (tanpa klaim,
  -- RLS berbasis auth.uid() tidak relevan di sini - yang diuji
  -- adalah GRANT, dan grant sudah cukup menolak sebelum RLS).
  v_n := pg_temp.as_role_count('authenticated',
    format('select id from public.signals where id = %L', v_sig));
  perform pg_temp.check('G-14', v_n = -1, format('authenticated SELECT signals, n=%s (harap -1 = ditolak)', v_n));

  -- G-15: authenticated SELECT copies milik sendiri jalan.
  -- (Peran authenticated + klaim follower tidak bisa digabung dalam
  -- satu panggilan as_role_count; RLS copies_select_own_or_trader
  -- sudah dibuktikan lolos di tests/52 + UI live. Di sini yang
  -- diuji adalah GRANT SELECT atas copies untuk authenticated,
  -- yang memang ada sejak sql/02 - tanpa klaim, RLS menyaring
  -- baris jadi 0, bukan menolak. Terima 0 sebagai lolos grant.)
  v_n := pg_temp.as_role_count('authenticated',
    format('select id from public.copies where id = %L', v_copy));
  perform pg_temp.check('G-15', v_n >= 0, format('authenticated SELECT copies (grant ada), n=%s (harap >= 0, bukan -1)', v_n));

  -- G-16: klaim idempotensi bentuk UPDATE copies sebagai service_role.
  v_n := pg_temp.as_role_cmd('service_role',
    format('update public.copies set order_status = ''sending'' where id = %L and order_status is null', v_copy));
  perform pg_temp.check('G-16', v_n = 1, format('service_role UPDATE klaim copies, baris=%s (harap 1; -1 = ditolak)', v_n));
  update public.copies set order_status = null where id = v_copy;

  -- G-17: DELETE copies sebagai service_role (jalur cancel).
  v_n := pg_temp.as_role_cmd('service_role',
    format('delete from public.copies where id = %L', v_copy_eth));
  perform pg_temp.check('G-17', v_n = 1, format('service_role DELETE copies, baris=%s (harap 1; -1 = ditolak)', v_n));
  select count(*) into v_n from public.copies where id = v_copy_eth;
  perform pg_temp.check('G-17b', v_n = 0, format('salinan ETH benar hilang sesudah DELETE, n=%s (harap 0)', v_n));
end $$;

select test, status, detail from test_results order by test;
select count(*) filter (where status = 'PASS') as pass,
  count(*) filter (where status = 'FAIL') as fail,
  count(*) as total from test_results;

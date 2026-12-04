-- ============================================================================
-- OLE Signals - tests/58_r103b_fix10_tests.sql
-- Tes verifikasi Ronde 103b-fix10: kolom leverage_brackets + brackets_updated_at
-- di crypto_pairs, CHECK bentuk, grant update kolom ke service_role, SELECT
-- anon atas kolom baru, dan cron binance-brackets-1h. Dijalankan HANYA DI
-- SCRATCH (bukan live). Pola tests/56 (tabel temp test_results, satu tes
-- gagal TIDAK menghentikan tes lain; cek katalog tidak error bila kolom
-- belum ada; cek data dibungkus EXCEPTION undefined_column).
--
-- Prasyarat: rantai migrasi kanonis 00..54 sudah diterapkan, lalu sql/58
-- untuk fase PERBAIKAN.
--
-- CARA PAKAI (dua fase, lihat harness r103b-fix10-verify.mjs):
--   Fase REPRODUKSI: jalankan file ini SETELAH rantai 00..54 (tanpa
--     sql/58). Harapkan FAIL pada T1, T2, T3, T5, T6, T7, T10 (kolom
--     belum ada). T4, T8, T9 PASS di kedua fase (perilaku yang TIDAK
--     berubah / dilewati bila ekstensi tidak ada).
--   Fase PERBAIKAN: terapkan sql/58, jalankan ulang file ini.
--     Harapkan SEMUA PASS (0 FAIL).
-- ============================================================================

drop table if exists test_results;
create temp table test_results (
  test text primary key,
  status text not null,
  detail text not null default ''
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

-- Jalankan perintah tulis sebagai peran tertentu; kembalikan jumlah baris
-- terpengaruh, atau -1 bila peran itu ditolak (insufficient_privilege).
-- Pola tests/53.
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
exception
  when others then
    reset role;
    return -1;
end;
$func$;

-- Coba UPDATE leverage_brackets satu baris; kembalikan 'ok' bila berhasil,
-- 'check' bila CHECK menolak, 'missing' bila kolom belum ada, 'other:SQLSTATE'
-- bila galat lain. Dipakai T6/T7 (tidak menghentikan file bila kolom belum ada).
create or replace function pg_temp.try_set_brackets(p_symbol text, p_val jsonb)
returns text
language plpgsql
as $func$
begin
  update public.crypto_pairs
    set leverage_brackets = p_val, brackets_updated_at = now()
    where symbol = p_symbol;
  return 'ok';
exception
  when check_violation then return 'check';
  when undefined_column then return 'missing';
  when others then return 'other:' || sqlstate;
end;
$func$;

-- Baca leverage_brackets satu baris; NULL bila kolom belum ada / baris kosong.
create or replace function pg_temp.read_brackets(p_symbol text)
returns jsonb
language plpgsql
as $func$
declare
  v_val jsonb;
begin
  execute 'select leverage_brackets from public.crypto_pairs where symbol = $1'
    into v_val using p_symbol;
  return v_val;
exception
  when undefined_column then return null;
  when others then return null;
end;
$func$;

-- Hitung baris dengan leverage_brackets NOT NULL kecuali satu symbol;
-- -1 bila kolom belum ada (fase REPRO).
create or replace function pg_temp.count_nonnull_brackets(p_except text)
returns int
language plpgsql
as $func$
declare
  v_n int;
begin
  execute 'select count(*) from public.crypto_pairs where symbol <> $1 and leverage_brackets is not null'
    into v_n using p_except;
  return v_n;
exception
  when undefined_column then return -1;
  when others then return -1;
end;
$func$;

-- Apakah job pg_cron bernama p_name terdaftar; false bila skema cron
-- tidak ada (referensi dinamis supaya parse tidak gagal di scratch).
create or replace function pg_temp.cron_job_exists(p_name text)
returns boolean
language plpgsql
as $func$
declare
  v_n int := 0;
begin
  execute 'select count(*) from cron.job where jobname = $1' into v_n using p_name;
  return v_n > 0;
exception
  when others then return false;
end;
$func$;

-- T1: kolom baru ada dengan tipe yang benar.
select pg_temp.check('T1-kolom-ada',
  (select count(*) = 2 from information_schema.columns
    where table_schema = 'public' and table_name = 'crypto_pairs'
    and ((column_name = 'leverage_brackets' and data_type = 'jsonb')
      or (column_name = 'brackets_updated_at' and data_type = 'timestamp with time zone'))),
  'leverage_brackets jsonb + brackets_updated_at timestamptz');

-- T2: CHECK constraint bentuk ada.
select pg_temp.check('T2-check-ada',
  exists (select 1 from pg_constraint
    where conrelid = 'public.crypto_pairs'::regclass
    and conname = 'crypto_pairs_brackets_shape' and contype = 'c'),
  'crypto_pairs_brackets_shape');

-- T3: service_role punya UPDATE atas kedua kolom baru (column-scoped, cermin sql/49).
select pg_temp.check('T3-grant-service-role',
  (select count(*) = 2 from information_schema.column_privileges
    where table_schema = 'public' and table_name = 'crypto_pairs'
    and grantee = 'service_role' and privilege_type = 'UPDATE'
    and column_name in ('leverage_brackets', 'brackets_updated_at')),
  'grant update (leverage_brackets, brackets_updated_at) to service_role');

-- T4 (regresi, lolos di kedua fase): anon MASIH punya SELECT table-level atas crypto_pairs.
select pg_temp.check('T4-anon-select',
  exists (select 1 from information_schema.table_privileges
    where table_schema = 'public' and table_name = 'crypto_pairs'
    and grantee = 'anon' and privilege_type = 'SELECT'),
  'grant select on crypto_pairs to anon (sql/43)');

-- T5: anon bisa SELECT kolom baru (row_count = jumlah pair, >= 1).
select pg_temp.check('T5-anon-baca-kolom-baru',
  pg_temp.as_role_cmd('anon',
    'select leverage_brackets, brackets_updated_at from public.crypto_pairs') >= 1,
  'anon SELECT leverage_brackets + brackets_updated_at');

-- T6: CHECK menolak jsonb bukan-array ('{}' bukan array).
select pg_temp.check('T6-check-tolak-bukan-array',
  pg_temp.try_set_brackets('XAUUSDT', '{}'::jsonb) = 'check',
  'update {} ditolak check_violation');

-- T7: array valid round-trip (contoh XAUUSDT meniru observasi user:
-- tier 1 50x s.d. 50000, tier 2 25x, tier 3 10x untuk 36550).
select pg_temp.check('T7-roundtrip',
  pg_temp.try_set_brackets('XAUUSDT',
    '[{"bracket":1,"initialLeverage":50,"notionalFloor":0,"notionalCap":50000},
      {"bracket":2,"initialLeverage":25,"notionalFloor":50000,"notionalCap":250000},
      {"bracket":3,"initialLeverage":10,"notionalFloor":250000,"notionalCap":1000000}]'::jsonb) = 'ok'
  and jsonb_array_length(pg_temp.read_brackets('XAUUSDT')) = 3
  and (pg_temp.read_brackets('XAUUSDT')->0->>'initialLeverage') = '50',
  'array 3 tier tersimpan + terbaca');

-- T8: cron job binance-brackets-1h terdaftar; dilewati bila pg_cron tidak ada
-- di scratch (DO guard sql/58). Bukan bukti live  -  verifikasi live terpisah.
select pg_temp.check('T8-cron-job',
  case when exists (select 1 from pg_available_extensions where name = 'pg_cron')
    then pg_temp.cron_job_exists('binance-brackets-1h')
    else true end,
  case when exists (select 1 from pg_available_extensions where name = 'pg_cron')
    then 'job binance-brackets-1h ada'
    else 'dilewati (pg_cron tidak ada di scratch)' end);

-- T9 (regresi): max_leverage + grant-nya tidak berubah oleh sql/58.
select pg_temp.check('T9-max-leverage-utuh',
  exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'crypto_pairs'
    and column_name = 'max_leverage')
  and exists (select 1 from information_schema.column_privileges
    where table_schema = 'public' and table_name = 'crypto_pairs'
    and grantee = 'service_role' and privilege_type = 'UPDATE'
    and column_name = 'max_leverage'),
  'max_leverage + grant update (sql/49) tetap ada');

-- T10: tidak ada backfill liar  -  pair lain tetap NULL sesudah T7 (hanya
-- XAUUSDT yang diisi tes ini). Di fase REPRO: kolom belum ada -> -1 (FAIL).
select pg_temp.check('T10-tanpa-backfill',
  pg_temp.count_nonnull_brackets('XAUUSDT') = 0,
  '9 pair lain leverage_brackets NULL');

-- Ringkasan: tampilkan di akhir (psql hanya menampilkan result set terakhir).
select test, status, detail from test_results order by test;
select (select count(*) from test_results where status = 'FAIL') as fail_count,
       (select count(*) from test_results) as total_count;

-- =====================================================================
-- OLE Signals: 81_r158_cron_secret.sql
-- R158 (audit Fase 7 E1): fungsi cron HTTP wajib header x-cron-secret.
-- File ini menyuntikkan header itu ke perintah pg_cron yang SUDAH ada
-- (fetch-binance-1min, binance-sync-1min, binance-brackets-1h,
-- auto-copy-fanout-1min, payment-scanner-1min), dibaca dari Vault
-- secret bernama 'cron_secret' tiap tick berjalan. Header Authorization
-- yang sudah terpasang di live TIDAK disentuh (migrasi lama hanya
-- memuat placeholder <ANON_KEY>, nilai live tidak diketahui repo).
-- settle-signals tidak punya cron sendiri: dipanggil fetch-binance-
-- prices dengan header yang sama dari env CRON_SECRET.
--
-- Prasyarat deploy (urutan aman tanpa downtime cron):
--   1. User membuat secret acak >= 32 karakter, mengisinya sama persis
--      di dua tempat: Edge Functions secret CRON_SECRET dan Vault
--      secret 'cron_secret'. Nilai tidak pernah masuk repo/chat.
--   2. Jalankan file ini (cron mulai mengirim header; fungsi lama
--      mengabaikannya, tidak ada tick yang gagal).
--   3. Redeploy 6 fungsi cron (baru menolak tanpa header cocok).
-- Bila Vault secret belum ada file ini GAGAL total (transaksi batal,
-- cron lama utuh) supaya tidak ada tick mengirim header kosong.
-- Idempoten: job yang sudah memuat x-cron-secret dilewati.
-- =====================================================================

do $do$
declare
  has_cron boolean;
  has_vault boolean;
  job_names text[] := array[
    'fetch-binance-1min',
    'binance-sync-1min',
    'binance-brackets-1h',
    'auto-copy-fanout-1min',
    'payment-scanner-1min'
  ];
  j record;
  v_name text;
  new_command text;
  needle text := '''Content-Type'', ''application/json''';
  replacement text := '''Content-Type'', ''application/json'', '
    || '''x-cron-secret'', (select decrypted_secret '
    || 'from vault.decrypted_secrets where name = ''cron_secret'')';
begin
  select exists (select 1 from pg_namespace where nspname = 'cron')
    into has_cron;
  if not has_cron then
    raise notice 'schema cron tidak ada - sql/81 dilewati (lingkungan scratch?)';
    return;
  end if;

  select exists (select 1 from pg_namespace where nspname = 'vault')
    into has_vault;
  if not has_vault then
    raise exception 'sql/81: schema vault tidak ada, cron tidak diubah';
  end if;
  if not exists (select 1 from vault.decrypted_secrets
                 where name = 'cron_secret'
                   and length(decrypted_secret) >= 32) then
    raise exception 'sql/81: Vault secret cron_secret (>= 32 karakter) belum ada, cron tidak diubah';
  end if;

  foreach v_name in array job_names loop
    select jobname, schedule, command into j
      from cron.job where jobname = v_name;
    if not found then
      raise exception 'sql/81: job cron % tidak ditemukan, tidak ada yang diubah', v_name;
    end if;
    if position('x-cron-secret' in j.command) > 0 then
      raise notice 'sql/81: job % sudah memuat x-cron-secret, dilewati', j.jobname;
      continue;
    end if;
    if position(needle in j.command) = 0 then
      raise exception 'sql/81: pola header Content-Type tidak ditemukan di job %, tidak ada yang diubah', j.jobname;
    end if;
    new_command := replace(j.command, needle, replacement);
    perform cron.unschedule(j.jobname);
    perform cron.schedule(j.jobname, j.schedule, new_command);
    raise notice 'sql/81: job % kini mengirim x-cron-secret dari Vault', j.jobname;
  end loop;
end
$do$;

-- Verifikasi (jalankan terpisah sesudah apply):
-- select jobname, schedule, position('x-cron-secret' in command) > 0 as has_secret
--   from cron.job order by jobname;  -- 5 job HTTP has_secret = true

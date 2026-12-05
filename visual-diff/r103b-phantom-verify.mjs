// R103b-phantom verify: fantom WIN V8 (salinan 'failed' ikut WIN + notifikasi).
// E1 (0 em dash baru), S1 (statis: lingkup ronde + badan sql/59 identik
// sql/57 kecuali 2 blok bertanda + ?v=130), N (Node atas copyJournalOutcome
// + copyOrderStatusText asli dari js/app.js dan STR/t asli dari js/i18n.js),
// B (SQL scratch: REPRO rantai + sql/57 vs FIX rantai + sql/57 + sql/59).
// TIDAK ADA bagian browser: perubahan klien 5 baris di satu fungsi +
// 3 titik pakai di journalRowHtml; perilaku render dibuktikan N + S1;
// uji visual live menyusul pasca-deploy bila parent meminta.
// JALANKAN: node visual-diff/r103b-phantom-verify.mjs (dari repo root
// atau mana pun; ROOT absolut di bawah). Keluar 0 bila semua PASS.
// Prasyarat B: server scratch PostgreSQL 18.6 (PyPI
// postgresql-binaries) di 127.0.0.1:5433, data /dev/shm/pg18-r103b,
// superuser pgtest (pola r103b-fix13-verify.mjs). Bila server belum
// jalan, harness mencoba menyalakannya; bila cluster/binary belum ada,
// bangun dulu (lihat defect report phantom bagian B):
//   pip install --target /tmp/pgbin postgresql-binaries
//   (ekstrak tarball ke /tmp/pgbin/pg18), useradd pgtest,
//   su pgtest -c "<bin>/initdb -D /dev/shm/pg18-r103b -U pgtest"
//   su pgtest -c "<bin>/pg_ctl -D /dev/shm/pg18-r103b -o '-p 5433
//   -k /dev/shm -c listen_addresses=127.0.0.1' -l /dev/shm/pg18-r103b.log start"
import { execSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import * as vm from 'node:vm';

const ROOT = '/home/hatch/workspace/ole-signals';
const EM = String.fromCharCode(0x2014);
const KNOWN_UNTRACKED_SQL = ['sql/15_share_closed_only.sql', 'sql/21_fase3_prices_grant.sql', 'sql/25_drop_balance_check.sql'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
};
const sh = (cmd) => {
  try { return { ok: true, out: execSync(cmd, { encoding: 'utf8', stdio: 'pipe' }) }; }
  catch (e) { return { ok: false, out: String((e && e.stdout) || '') + String((e && e.stderr) || '') }; }
};

// File ronde phantom (satu-satunya yang boleh berubah oleh ronde ini).
const ROUND_FILES = [
  'sql/59_r103b_phantom_settle_guard.sql',
  'sql/tests/59_r103b_phantom_settle_guard_tests.sql',
  'js/app.js',
  'index.html',
  'visual-diff/r103b-phantom-plan.md',
  'visual-diff/r103b-phantom-verify.mjs',
  'visual-diff/r103b-phantom-defect-report.md',
];
// File fix14 (commit 36d7b25, sedang di-deploy): TIDAK BOLEH tersentuh.
const FIX14_FILES = [
  'supabase/functions/_shared/binance-orders.ts',
  'supabase/functions/binance-sync-orders/index.ts',
  'supabase/functions/settle-signals/index.ts',
  'visual-diff/r103b-fix14-defect-report.md',
  'visual-diff/r103b-fix14-plan.md',
  'visual-diff/r103b-fix14-verify.mjs',
];

// --- E1: NOL em dash baru di seluruh diff ronde --------------------------
async function emDashCheck() {
  const diff = sh(`git -C ${ROOT} diff HEAD -- ${ROUND_FILES.join(' ')}`);
  let total = 0;
  const perFile = [];
  // Baris ADDED dari git diff (file terlacak) + isi penuh file baru
  // (untracked, tidak muncul di git diff).
  const added = diff.out.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');
  total += added.split(EM).length - 1;
  perFile.push(`diff-added=${added.split(EM).length - 1}`);
  const untracked = sh(`git -C ${ROOT} ls-files --others --exclude-standard -- ${ROUND_FILES.join(' ')}`).out
    .split('\n').map((s) => s.trim()).filter(Boolean);
  for (const f of untracked) {
    const src = await fs.readFile(`${ROOT}/${f}`, 'utf8');
    const n = src.split(EM).length - 1;
    total += n;
    perFile.push(`${f}=${n}`);
  }
  check('E1', total === 0, `em dash baru di file ronde: ${total} (${perFile.join('; ')})`);
}

// --- S1: statis ------------------------------------------------------------
async function staticChecks() {
  const diffNames = sh(`git -C ${ROOT} diff --name-only HEAD`).out.split('\n').map((s) => s.trim()).filter(Boolean);
  const statusNames = sh(`git -C ${ROOT} ls-files --others --exclude-standard`).out.split('\n').map((s) => s.trim()).filter(Boolean);
  const changedFiles = [...new Set([...diffNames, ...statusNames])];
  const roundPresent = ROUND_FILES.every((f) => changedFiles.includes(f));
  const sqlTouched = changedFiles.filter((f) => f.startsWith('sql/') && !KNOWN_UNTRACKED_SQL.includes(f));
  const sqlOk = sqlTouched.length === 2 && sqlTouched.includes('sql/59_r103b_phantom_settle_guard.sql')
    && sqlTouched.includes('sql/tests/59_r103b_phantom_settle_guard_tests.sql');
  const jsTouched = changedFiles.filter((f) => f.startsWith('js/') || f.startsWith('css/'));
  const jsOk = jsTouched.length === 1 && jsTouched[0] === 'js/app.js';
  const frozenOk = !changedFiles.some((f) => f.startsWith('supabase/functions/'))
    && !changedFiles.some((f) => FIX14_FILES.includes(f))
    && !changedFiles.includes('sql/55_r103c_net_profit.sql')
    && !changedFiles.includes('sql/56_r103b_fix6_orphan_guard.sql')
    && !changedFiles.includes('sql/57_r103b_fix8_settle_guard.sql')
    && !changedFiles.includes('sql/58_r103b_fix10_leverage_brackets.sql');
  check('S1a', roundPresent && sqlOk && jsOk && frozenOk && changedFiles.includes('index.html'),
    `file ronde ada semua=${roundPresent}, sql tersentuh=${JSON.stringify(sqlTouched)} (harap [59, tests/59]), js/css tersentuh=${JSON.stringify(jsTouched)} (harap [js/app.js]), index.html tersentuh=${changedFiles.includes('index.html')}, fungsi + file fix14 + sql lain beku=${frozenOk} (harap true; perubahan visual-diff/ di luar 3 file ronde adalah sisa ronde lama, bukan ronde ini)`);
  let nodeOk = true;
  try { execSync(`node --check ${ROOT}/visual-diff/r103b-phantom-verify.mjs`, { stdio: 'pipe' }); }
  catch (e) { nodeOk = false; }
  const indexHtml = await fs.readFile(`${ROOT}/index.html`, 'utf8');
  const vMatch = indexHtml.match(/\?v=(\d+)/g);
  const vOk = !!vMatch && vMatch.every((v) => v === '?v=130');
  const sql59 = await fs.readFile(`${ROOT}/sql/59_r103b_phantom_settle_guard.sql`, 'utf8');
  const sql57 = await fs.readFile(`${ROOT}/sql/57_r103b_fix8_settle_guard.sql`, 'utf8');
  const predOk = sql59.includes("and (binance_order_id is null or order_status = 'failed');")
    && sql59.includes("and c.order_status <> 'failed';")
    && sql59.includes("grant execute on function public.settle_signals() to service_role;")
    && !/create table/i.test(sql59) && !/create index/i.test(sql59);
  // Badan fungsi sql/59 identik sql/57 kecuali 2 blok bertanda:
  // ambil dari 'create or replace function', buang baris komentar
  // bertanda ronde, samakan 2 baris yang diubah, lalu bandingkan.
  const bodyOf = (src) => {
    const i = src.indexOf('create or replace function public.settle_signals()');
    return i < 0 ? null : src.slice(i);
  };
  const norm = (src) => bodyOf(src).split('\n')
    .filter((l) => !l.includes('R103b-phantom') && !l.includes('R103b-fix13'))
    .join('\n')
    .replace("and (binance_order_id is null or order_status = 'failed');", "and binance_order_id is null;")
    .replace("and c.follower_id <> v_sig.trader_id\n          and c.order_status <> 'failed';", "and c.follower_id <> v_sig.trader_id;");
  const b59 = bodyOf(sql59);
  const b57 = bodyOf(sql57);
  const bodyOk = b59 !== null && b57 !== null && norm(sql59) === norm(sql57);
  check('S1b', nodeOk && vOk && predOk && bodyOk,
    `node --check harness=${nodeOk}, ?v=${JSON.stringify(vMatch)} (harap semua 130), predikat+grant sql/59 tanpa tabel/indeks baru=${predOk}, badan sql/59 identik sql/57 kecuali 2 blok=${bodyOk}`);
}

// --- N: tes Node atas copyJournalOutcome asli + STR/t asli -----------------
function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`fungsi ${name} tidak ditemukan`);
  let depth = 0;
  let i = src.indexOf('{', start);
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error(`fungsi ${name}: kurung tidak seimbang`);
}
async function nodeTests() {
  let bundle;
  try {
    const appJs = await fs.readFile(`${ROOT}/js/app.js`, 'utf8');
    const i18nJs = await fs.readFile(`${ROOT}/js/i18n.js`, 'utf8');
    // STR: dari 'const STR = {' sampai sebelum 'let lang = '.
    const strStart = i18nJs.indexOf('const STR = {');
    const strEnd = i18nJs.indexOf('\nlet lang = ', strStart);
    if (strStart < 0 || strEnd < 0) throw new Error('STR tidak ditemukan di i18n.js');
    const strSrc = i18nJs.slice(strStart, strEnd).trim();
    // t: sumber asli (tanpa 'export'), memakai STR + lang di lingkup ini.
    const tSrc = extractFn(i18nJs.replace('export function t(', 'function t('), 't');
    bundle = strSrc + '\nlet lang = "id";\n' + tSrc
      + '\nconst S = { binanceConnected: null };\n'
      + extractFn(appJs, 'copyDeliveryStatus') + '\n'
      + extractFn(appJs, 'copyOrderStatusText') + '\n'
      + extractFn(appJs, 'copyJournalOutcome') + '\n';
  } catch (e) {
    check('N1', false, `ekstrak sumber gagal: ${String(e.message || e).slice(0, 200)}`);
    return;
  }
  const testCode = bundle + `
const __out = [];
const __ck = (id, ok, detail) => __out.push([id, !!ok, detail]);
const __eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// N1: salinan gagal (cermin V8, ber-ID) -> override gagal, tanpa $/poin/R.
__ck('N1', __eq(copyJournalOutcome({ order_status: 'failed', binance_order_id: '1000000315821286', binance_tp_order_id: '1000000315821296', order_error: 'unknown' }), { res: 'Pengiriman gagal', resCls: '', closedLbl: null }), 'failed ber-ID -> ' + JSON.stringify(copyJournalOutcome({ order_status: 'failed' })));
// N2: gagal + dicabut -> teks dicabut menang (preseden copyOrderStatusText).
__ck('N2', __eq(copyJournalOutcome({ order_status: 'failed', status: 'revoked' }), { res: 'Dicabut karena duplikat', resCls: '', closedLbl: null }), 'failed+revoked -> ' + JSON.stringify(copyJournalOutcome({ order_status: 'failed', status: 'revoked' })));
// N3: gagal tanpa ID (never_sent) -> override yang sama.
__ck('N3', __eq(copyJournalOutcome({ order_status: 'failed', order_error: 'risk' }), { res: 'Pengiriman gagal', resCls: '', closedLbl: null }), 'failed tanpa ID -> ' + JSON.stringify(copyJournalOutcome({ order_status: 'failed', order_error: 'risk' })));
// N4-N7: bukan gagal -> null (pemanggil memakai hasil sinyal biasa).
__ck('N4', copyJournalOutcome({ order_status: 'sent', binance_order_id: '833331' }) === null, 'sent -> null');
__ck('N5', copyJournalOutcome({ order_status: 'tp_hit', binance_order_id: '844441' }) === null, 'tp_hit -> null');
__ck('N6', copyJournalOutcome(null) === null, 'null -> null');
__ck('N7', copyJournalOutcome({}) === null, 'tanpa order_status -> null');
// N8: pemetaan kunci yang dipakai helper (langsung, tanpa helper).
__ck('N8', copyOrderStatusText({ order_status: 'failed' }) === 'Pengiriman gagal' && copyOrderStatusText({ order_status: 'sent' }) === 'Order terkirim - menunggu entry', 'copyOrderStatusText failed/sent -> Pengiriman gagal / Order terkirim - menunggu entry');
__out;
`;
  let out;
  try {
    out = vm.runInNewContext(testCode, { console });
  } catch (e) {
    check('N1', false, `eval bundle gagal: ${String(e.message || e).slice(0, 200)}`);
    return;
  }
  for (const [id, ok, detail] of out) check(id, ok, detail);
  // N9 (statis): tiga titik pakai helper di journalRowHtml + overlay
  // detail tidak berubah (sudah benar sebelum ronde ini).
  const appJs = await fs.readFile(`${ROOT}/js/app.js`, 'utf8');
  const jStart = appJs.indexOf('function journalRowHtml(');
  const jEnd = appJs.indexOf('\n}\n', appJs.indexOf('const closedLbl', jStart));
  const journal = appJs.slice(jStart, jEnd);
  const sitesOk = journal.includes('copyJournalOutcome(opts.copy)')
    && journal.includes('failedOutcome ? failedOutcome.resCls')
    && journal.includes('if (failedOutcome) {')
    && journal.includes('failedOutcome ? failedOutcome.closedLbl');
  const overlayOk = appJs.includes("failed ? t('cpOrderFailed')")
    && appJs.includes('copyOrderStatusText(myCopy)');
  check('N9', sitesOk && overlayOk,
    `3 titik pakai di journalRowHtml=${sitesOk} (helper + resCls + res + closedLbl), overlay detail tetap pakai cpOrderFailed/copyOrderStatusText=${overlayOk}`);
}

// --- B: SQL scratch (REPRO rantai+57 vs FIX rantai+57+59) -----------------
// Server scratch: PostgreSQL 18.6 (PyPI) di 127.0.0.1:5433, data
// /dev/shm/pg18-r103b, superuser pgtest. VM ini tidak punya Postgres
// sistem; bila binary/user/cluster hilang (ganti VM), ensurePg()
// membangun ulang dari PyPI sebelum menjalankan rantai.
const CHAIN_FILES = [
  '01_schema.sql', '02_rls.sql', '09_demo_traders_migration.sql',
  '12_traders_username_split.sql', '13_follower_username.sql',
  '14_shared_lock.sql', '15_share_closed_only.sql', '16_audit_guards.sql',
  '17_profiles_public_view.sql', '21_fase3_prices_grant.sql',
  '22_entry_type.sql', '03_functions.sql', '18_fase3_settlement.sql',
  '23_reset_stats.sql', '25_drop_balance_check.sql', '26_pending_entry_distance.sql',
  '28_r60_min_distance.sql', '30_r61_paywall.sql', '32_r69_follow_requires_username.sql',
  '33_r70_trader_display_name_username.sql',
  '34_r72_update_signal_needusername.sql', '35_fase5_copy_signal.sql',
  '36_r78_notif_generic.sql', '37_r77_hide_expired.sql',
  '38_r79_signal_edited_generic.sql', '39_r80_signal_cancelled_generic.sql',
  '40_r84_copier_history.sql', '41_r96_duplicate_detection.sql',
  '42_r98_binance_prices.sql', '43_r99_crypto_signals.sql',
  '44_r99_migrate_forex_to_crypto.sql', '45_r102_binance_connect.sql',
  '46_r102fix_maintenance_margin.sql', '47_r102fix7_vault_description.sql',
  '48_r102fix8_vault_delete.sql', '49_r102fix10_crypto_pairs_update_grant.sql',
  '50_r103a_copy_dialog.sql', '51_r103a_fix1_update_copy.sql',
  '52_r103b_send_order.sql', '53_r103b_fix1_service_role_grants.sql',
  '54_r103b_fix5_signal_edit_replace.sql', '56_r103b_fix6_orphan_guard.sql',
];
const PG_BIN = '/tmp/pgbin/pg18/postgresql-18.6.0-x86_64-unknown-linux-gnu/bin';
const PSQL = `${PG_BIN}/psql -h 127.0.0.1 -p 5433 -U pgtest`;
const CHAIN_DIR = '/dev/shm/ole_r103b_phantom_chain';
const CHAIN_DB = 'ole_r103b_phantom';
const RUN_CHAIN_SH = `#!/bin/bash
# Driver rantai scratch phantom: terapkan 00..56 (+ seed mark sebelum 44).
#   su pgtest -c "/dev/shm/ole_r103b_phantom_chain/run_chain.sh [57|59]"
# Argumen "57" = terapkan juga sql/57 (REPRO). Argumen "59" = terapkan
# sql/57 lalu sql/59 (FIX).
set -e
D=/dev/shm/ole_r103b_phantom_chain
DB=ole_r103b_phantom
PSQL="${PSQL}"
$PSQL -v ON_ERROR_STOP=1 -q -d postgres -c "drop database if exists $DB;" -c "create database $DB;"
for f in \\
  00_scratch_bootstrap.sql 01_schema.sql 02_rls.sql \\
  09_demo_traders_migration.sql 12_traders_username_split.sql \\
  13_follower_username.sql 14_shared_lock.sql 15_share_closed_only.sql \\
  16_audit_guards.sql 17_profiles_public_view.sql 21_fase3_prices_grant.sql \\
  22_entry_type.sql 03_functions.sql 18_fase3_settlement.sql \\
  23_reset_stats.sql 25_drop_balance_check.sql 26_pending_entry_distance.sql \\
  28_r60_min_distance.sql 30_r61_paywall.sql 32_r69_follow_requires_username.sql \\
  33_r70_trader_display_name_username.sql 34_r72_update_signal_needusername.sql \\
  35_fase5_copy_signal.sql 36_r78_notif_generic.sql 37_r77_hide_expired.sql \\
  38_r79_signal_edited_generic.sql 39_r80_signal_cancelled_generic.sql \\
  40_r84_copier_history.sql 41_r96_duplicate_detection.sql \\
  42_r98_binance_prices.sql 43_r99_crypto_signals.sql ; do
  echo "== $f"
  $PSQL -v ON_ERROR_STOP=1 -q -d $DB -f "$D/$f"
done
echo "== _seed_marks.sql (sebelum 44)"
$PSQL -v ON_ERROR_STOP=1 -q -d $DB -c "insert into public.binance_prices (pair, mark_price, last_price, fetched_at) values ('BTCUSDT', 59300, 59300, now()), ('ETHUSDT', 1641, 1641, now()), ('SOLUSDT', 150, 150, now()), ('BNBUSDT', 600, 600, now()), ('XRPUSDT', 0.5123, 0.5123, now()), ('DOGEUSDT', 0.1234, 0.1234, now()), ('XAUUSDT', 3640, 3640, now()), ('XAGUSDT', 45.1, 45.1, now()), ('ZECUSDT', 250, 250, now()), ('HYPEUSDT', 10.1, 10.1, now()) on conflict (pair) do update set mark_price = excluded.mark_price, last_price = excluded.last_price, fetched_at = excluded.fetched_at;"
for f in \\
  44_r99_migrate_forex_to_crypto.sql 45_r102_binance_connect.sql \\
  46_r102fix_maintenance_margin.sql 47_r102fix7_vault_description.sql \\
  48_r102fix8_vault_delete.sql 49_r102fix10_crypto_pairs_update_grant.sql \\
  50_r103a_copy_dialog.sql 51_r103a_fix1_update_copy.sql \\
  52_r103b_send_order.sql 53_r103b_fix1_service_role_grants.sql \\
  54_r103b_fix5_signal_edit_replace.sql 56_r103b_fix6_orphan_guard.sql ; do
  echo "== $f"
  $PSQL -v ON_ERROR_STOP=1 -q -d $DB -f "$D/$f"
done
if [ "$1" = "57" ] || [ "$1" = "59" ]; then
  echo "== 57_r103b_fix8_settle_guard.sql"
  $PSQL -v ON_ERROR_STOP=1 -q -d $DB -f "$D/57_r103b_fix8_settle_guard.sql"
fi
if [ "$1" = "59" ]; then
  echo "== 59_r103b_phantom_settle_guard.sql"
  $PSQL -v ON_ERROR_STOP=1 -q -d $DB -f "$D/59_r103b_phantom_settle_guard.sql"
fi
echo "RANTAI SELESAI"
`;
async function ensurePg() {
  // 1. Binary PyPI (bila /tmp/pgbin hilang saat ganti VM).
  let r = sh(`test -x ${PG_BIN}/psql && echo ok`);
  if (!r.ok || !r.out.includes('ok')) {
    r = sh('pip3 install --target /tmp/pgbin postgresql-binaries 2>&1 | tail -2');
    if (!r.ok) return `pip install postgresql-binaries gagal: ${r.out.slice(-300)}`;
    r = sh('TARBALL=$(find /tmp/pgbin -name "postgresql-*.tar.gz" | head -1); test -n "$TARBALL" && mkdir -p /tmp/pgbin/pg18 && tar -xzf "$TARBALL" -C /tmp/pgbin/pg18 && test -x ' + PG_BIN + '/psql && echo ok');
    if (!r.ok || !r.out.includes('ok')) return `ekstrak binary PG gagal: ${r.out.slice(-300)}`;
  }
  // 2. User pgtest (harus bisa membaca /tmp/pgbin: top dir pip 2770 root).
  sh('chmod 755 /tmp/pgbin; chmod -R a+rX /tmp/pgbin/pg18 2>/dev/null; true');
  r = sh('id pgtest');
  if (!r.ok) {
    r = sh('useradd -m pgtest');
    if (!r.ok) return `useradd pgtest gagal: ${r.out.slice(-200)}`;
  }
  // 3. Cluster scratch (bila /dev/shm kosong saat ganti VM).
  r = sh('test -d /dev/shm/pg18-r103b && echo ok');
  if (!r.ok || !r.out.includes('ok')) {
    r = sh(`su pgtest -c "${PG_BIN}/initdb -D /dev/shm/pg18-r103b -U pgtest --auth=trust"`);
    if (!r.ok) return `initdb gagal: ${r.out.slice(-300)}`;
  }
  // 4. Nyalakan server bila belum jalan.
  r = sh(`${PSQL} -d postgres -c "select 1"`);
  if (!r.ok) {
    r = sh(`su pgtest -c "${PG_BIN}/pg_ctl -D /dev/shm/pg18-r103b -o '-p 5433 -k /dev/shm -c listen_addresses=127.0.0.1' -l /dev/shm/pg18-r103b.log start"`);
    if (!r.ok) return `pg_ctl start gagal: ${r.out.slice(-300)}`;
    await sleep(2000);
  }
  r = sh(`${PSQL} -d postgres -c "select 1"`);
  if (!r.ok) return `server scratch tidak merespons: ${r.out.slice(-200)}`;
  return null;
}
async function setupChain() {
  await fs.mkdir(CHAIN_DIR, { recursive: true });
  await fs.copyFile(`${ROOT}/sql/tests/00_scratch_bootstrap.sql`, `${CHAIN_DIR}/00_scratch_bootstrap.sql`);
  for (const f of CHAIN_FILES) {
    await fs.copyFile(`${ROOT}/sql/${f}`, `${CHAIN_DIR}/${f}`);
  }
  await fs.copyFile(`${ROOT}/sql/57_r103b_fix8_settle_guard.sql`, `${CHAIN_DIR}/57_r103b_fix8_settle_guard.sql`);
  await fs.copyFile(`${ROOT}/sql/59_r103b_phantom_settle_guard.sql`, `${CHAIN_DIR}/59_r103b_phantom_settle_guard.sql`);
  await fs.copyFile(`${ROOT}/sql/tests/59_r103b_phantom_settle_guard_tests.sql`, `${CHAIN_DIR}/59_r103b_phantom_settle_guard_tests.sql`);
  await fs.writeFile(`${CHAIN_DIR}/run_chain.sh`, RUN_CHAIN_SH);
  execSync(`chmod 755 ${CHAIN_DIR} && chmod 644 ${CHAIN_DIR}/*`, { stdio: 'pipe' });
}
function runSqlSuite(arg) {
  execSync(`su pgtest -c "bash ${CHAIN_DIR}/run_chain.sh ${arg}" > /tmp/r103b-phantom-chain-${arg}.log 2>&1`, { stdio: 'pipe' });
  execSync(`su pgtest -c "${PSQL} -v ON_ERROR_STOP=0 -d ${CHAIN_DB} -f ${CHAIN_DIR}/59_r103b_phantom_settle_guard_tests.sql" > /tmp/r103b-phantom-tests-${arg}.log 2>&1`, { stdio: 'pipe' });
  const log = execSync(`cat /tmp/r103b-phantom-tests-${arg}.log`, { encoding: 'utf8' });
  const m = [...log.matchAll(/^\s*(\d+)\s*\|\s*(\d+)\s*\|\s*(\d+)\s*$/gm)].pop();
  const failIds = [...log.matchAll(/^\s*([A-Za-z0-9_-]+)\s*\|\s*FAIL\s*\|/gm)].map((x) => x[1]);
  if (!m) return { pass: -1, fail: -1, total: -1, failIds };
  return { pass: Number(m[1]), fail: Number(m[2]), total: Number(m[3]), failIds };
}
async function sqlTests() {
  const pgErr = await ensurePg();
  if (pgErr) { check('B1', false, pgErr); check('B2', false, 'server scratch tidak siap, FIX tidak dijalankan'); return; }
  try { await setupChain(); } catch (e) { check('B1', false, `setup rantai gagal: ${String(e).slice(0, 200)}`); return; }
  let repro, fix;
  try { repro = runSqlSuite('57'); } catch (e) { check('B1', false, `REPRO gagal jalan: ${String(e).slice(0, 200)} (lihat /tmp/r103b-phantom-chain-57.log)`); return; }
  check('B1', repro.fail === 2 && repro.pass === 26 && repro.total === 28
    && repro.failIds.length === 2 && repro.failIds.includes('P1-notif-copy') && repro.failIds.includes('P2-notif-copy'),
    `REPRO rantai+57: ${repro.pass} PASS / ${repro.fail} FAIL / ${repro.total} total, FAIL=${JSON.stringify(repro.failIds)} (harap 26/2/28, FAIL hanya P1-notif-copy + P2-notif-copy: bukti tes mendeteksi cacat)`);
  try { fix = runSqlSuite('59'); } catch (e) { check('B2', false, `FIX gagal jalan: ${String(e).slice(0, 200)} (lihat /tmp/r103b-phantom-chain-59.log)`); return; }
  check('B2', fix.fail === 0 && fix.pass === fix.total && fix.total === 28,
    `FIX rantai+57+59: ${fix.pass} PASS / ${fix.fail} FAIL / ${fix.total} total (harap 28/0/28)`);
}

// --- main -------------------------------------------------------------------
const t0 = Date.now();
await emDashCheck();
await staticChecks();
await nodeTests();
await sqlTests();
const failed = results.filter((r) => !r.ok);
console.log(`\nR103b-phantom verify: ${results.length - failed.length}/${results.length} PASS (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
if (failed.length) {
  console.log('FAIL: ' + failed.map((r) => r.id).join(', '));
  process.exit(1);
}

// Buat salinan uji ronde 77: repo + hook __r22test + stub API (store in-memory).
// HANYA salinan uji di /tmp, repo tidak disentuh.
// Pola sama seperti ronde 8b (make-r8b-testcopy.mjs) + stub baru ronde 15.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const REPO = process.env.R77_SRC || '/home/hatch/workspace/ole-signals';
const DEST = process.env.R77_DEST || '/tmp/r77-testcopy';
const REAL_API = process.env.R77_REAL_API === '1'; // testcopy klien asli: api.js TIDAK di-stub (seksi L).
// Ronde 77: 1 = KONTROL kode lama (view sql/30, API tanpa filter EXPIRED);
// 0/absen = kode baru (view sql/37, API + .neq EXPIRED). Dibakar ke stub.
const OLD = process.env.R77_OLD === '1';
const NEQ_EXPIRED = OLD ? '' : ` && s.status !== 'EXPIRED'`;

execSync(`rm -rf ${DEST} && mkdir -p ${DEST}/js ${DEST}/css ${DEST}/assets`);
for (const f of ['index.html']) fs.copyFileSync(path.join(REPO, f), path.join(DEST, f));
for (const f of fs.readdirSync(path.join(REPO, 'css'))) fs.copyFileSync(path.join(REPO, 'css', f), path.join(DEST, 'css', f));
for (const f of fs.readdirSync(path.join(REPO, 'js'))) fs.copyFileSync(path.join(REPO, 'js', f), path.join(DEST, 'js', f));
for (const f of fs.readdirSync(path.join(REPO, 'assets'))) fs.copyFileSync(path.join(REPO, 'assets', f), path.join(DEST, 'assets', f));

// Hook __r22test.
// R101-fix7: statsGridHtml dicabut dari hook (fungsi produknya dihapus
// ronde ini; identifier telanjang di literal ini melempar ReferenceError
// dan menggagalkan assignment window.__r22test seluruhnya).
const hook = `\n// ---- hook verifikasi ronde 77 (hanya salinan uji, bukan repo) ----\nwindow.__r22test = { S, api, fmtIdr, t, getLang, setLang, levelName, PAY_GATE_LEVEL, START_BALANCE_USD, fmtR, fmtRShort, fmtUsd, fmtUsd0, ds, priceOf, floatingUsd, paintTicker, paintNotifBadge, refreshPrices, startPricePolling, stopPricePolling, repaintVisibleSignalLists, PRICE_POLL_MS, getPriceTimer: () => __priceTimer, getLastPriceFetchAt: () => __lastPriceFetchAt, renderHomeFilters, renderHomeList, renderHome, renderSearch, renderSearchList, renderSearchControls, renderBoardList, renderTraderWork, renderFollowerWork, renderOfficeTrader, renderOfficeTraderTab, renderOfficeFollower, renderOfficeFollowerTab, renderProfile, renderSettings, renderSettingsAccount, renderSettingsAcctEdit, renderSettingsAcctNameEdit, renderSettingsAcctUsernameEdit, bindAcctUsernameEdit, openAcctEdit, addOneMonth, acctTitleKey, acctUsernameChangedAt, renderWallet, renderHelp, renderGuide, renderHelpGuide, guideSectionBody, renderTraderProfile, renderTraderProfileBody, openSignalDetail, openTraderProfile, openTraderFromHash, copySignalText, shareCardId, verifyCode, lockedDescFor, downloadShareCard, drawShareCard, downloadPortfolioCard, drawPortfolioCard, portfolioCardId, portfolioVerifyCode, portfolioVerifyUrl, shareCardText, traderShareText, isLockedForMe, isLockedOrHidden, isFollowing, traderOf, traderHandle, levelOfSignal, homeFilteredSignals, showView, showApp, handleSession, refreshIdentity, refreshTraders, signalCardHtml, signalFormHtml, bindSignalForm, startEditSignal, markSharedBestEffort, refreshAfterShare, statsForTrader, computeStats, traderCardHtml, boardCardHtml, notifTypeLabel, setNotifPanel, openOverlay, closeOverlay, confirmDialog, openKycFlow, journalRowHtml, paintFollowButtons, paintFollowerCount, paintAllFollowerCounts, refreshFollowerCounts, paintCopyButtons, ensureFollowerUsername, usernameFormHtml, bindUsernameForm, usernameStatusMsg, usernameCanSubmit, paintUsernameStatus, openGuideSection, doLogout, showAuthScreen, isRecoveryHash, readRecoveryParams, resetErrorMessage, enterRecovery, exitRecoveryToLogin, decodeJwtPayload, recoverySessionId, readRecoverySessions, markRecoverySession, unmarkRecoverySession, isRecoverySession, recoveryAmrHasPassword, RECOVERY_SESSIONS_KEY, RECOVERY_SESSIONS_MAX, goTrueStorageKey, storedRecoverySessionId, onRecoveryPagehide, armRecoveryPagehide, disarmRecoveryPagehide, RESEND_LADDER, LOGIN_LADDER, readBackoff, writeBackoff, clearBackoff, refreshResendLock, refreshLoginLock, refreshPwMeter, fmtBackoff, lockSeconds, fmtHoldMin, fmtDateShort, ...(typeof fmtIdrUsd !== 'undefined' ? { fmtIdrUsd, IDR_PER_USD } : {}), ...(typeof accumChartSVG !== 'undefined' ? { accumChartSVG, chartCardHtml, resolveChartYear, chartYearOf, bindChartYear } : {}) };\n`;

// Ronde 68: tangga PENDEK (diwarisi ronde 65) hanya di salinan uji supaya harness
// menguji eskalasi dalam hitungan detik. Nilai produksi diverifikasi dari
// teks sumber repo di script verify.
let appSrc = fs.readFileSync(path.join(DEST, 'js', 'app.js'), 'utf8');
appSrc = appSrc.replace('const RESEND_LADDER = [60, 120, 300, 600];', 'const RESEND_LADDER = [2, 4, 8, 16];');
appSrc = appSrc.replace('const LOGIN_LADDER = [5, 15, 30, 60, 120, 300];', 'const LOGIN_LADDER = [2, 4, 8, 16, 32, 64];');
if (!appSrc.includes('const RESEND_LADDER = [2, 4, 8, 16];')) throw new Error('gagal ganti RESEND_LADDER di testcopy');
if (!appSrc.includes('const LOGIN_LADDER = [2, 4, 8, 16, 32, 64];')) throw new Error('gagal ganti LOGIN_LADDER di testcopy');
// Ronde 68: expose S LEBIH AWAL (tepat sesudah deklarasi S) supaya harness
// bisa membaca flag recoveryExchangePending SELAMA penukaran boot.
// Hook __r22test (di akhir file) baru ada sesudah boot selesai, jadi
// polling flag lewat __r22test.S tidak pernah melihat flag=true.
appSrc = appSrc.replace('  reports: loadReports(),\n};', '  reports: loadReports(),\n};\nwindow.__r77S = S; // hook awal ronde 77 (hanya salinan uji)');
if (!appSrc.includes('window.__r77S = S;')) throw new Error('gagal pasang hook awal S di testcopy');
fs.writeFileSync(path.join(DEST, 'js', 'app.js'), appSrc);
fs.appendFileSync(path.join(DEST, 'js', 'app.js'), hook);

// ---- Patch api.js salinan uji: ganti fungsi data dengan stub in-memory ----
let api = fs.readFileSync(path.join(DEST, 'js', 'api.js'), 'utf8');

const storeCode = `
// ---- STUB UJI RONDE 9B (hanya salinan uji, bukan repo) ----
// Store in-memory yang diisi skrip verifikasi lewat window.__fakeDB.
function __F() {
  if (!window.__fakeDB) throw new Error('no-fake-db');
  return window.__fakeDB;
}
// ---- REDAKSI VIEW RONDE 61 (cermin signals_public, sql/30) ----
// Sama seperti server: sinyal terkunci (bukan milik sendiri, PENDING/AKTIF,
// level trader >= 5, harga > 0, pembaca bukan subscriber aktif) dibaca
// dengan entry/SL/TP/lot/entry_type = null. Dipakai semua stub daftar
// sinyal + listMyCopies (dua kueri) + copySignal, supaya harness menguji
// aplikasi terhadap data TER-REDAKSI seperti yang dikembalikan server.
function __redactView(rows) {
  const F = __F();
  const me = (window.__r22test && window.__r22test.S.user && window.__r22test.S.user.id) || (F.profile && F.profile.id) || null;
  const subbed = new Set((F.subs || []).filter((s) => s.status === 'active').map((s) => s.trader_id));
  return (rows || []).map((s) => {
    const tr = (F.traders || []).find((x) => x.profile_id === s.trader_id);
    const lvl = Number(tr && tr.trader_progress && tr.trader_progress.level) || 1;
    const price = Number(tr && tr.subscription_price_usd) || 0;
    const locked = s.trader_id !== me && (s.status === 'PENDING' || s.status === 'AKTIF') && lvl >= 5 && price > 0 && !subbed.has(s.trader_id);
    if (!locked) return { ...s };
    return { ...s, entry: null, stop_loss: null, take_profit: null, lot_size: null, entry_type: null };
  });
}
// ---- CERMIN VIEW signals_public RONDE 77 (sql/30 lama / sql/37 baru) ----
// View menyembunyikan CANCELLED (lama + baru) dan EXPIRED (baru saja)
// kecuali milik sendiri. Dipakai semua stub daftar sinyal + listMyCopies
// (dua kueri), supaya harness menguji aplikasi terhadap data yang
// (tidak) dikembalikan view seperti server sungguhan.
const __R77_OLD = ${OLD};
function __viewRows(rows) {
  const F = __F();
  const me = (window.__r22test && window.__r22test.S.user && window.__r22test.S.user.id) || (F.profile && F.profile.id) || null;
  return (rows || []).filter((s) => {
    if (s.trader_id === me) return true;
    if (__R77_OLD) return s.status !== 'CANCELLED';
    return s.status !== 'CANCELLED' && s.status !== 'EXPIRED';
  });
}
`;
// Ronde 99: api.js crypto (R99) tidak lagi punya getPrices (diganti
// getCryptoPrices/getCryptoPairs) dan risk.js tidak lagi mengekspor helper
// forex (calcRisk/inferEntryType/contractSize/quoteToUsd). Maker ini
// dual-mode: bila api.js sumber adalah crypto, stub forex diganti stub
// crypto (impor + getPrices/createSignal/updateSignal/copySignal).
// Kontrol (git archive HEAD, forex) tetap memakai jalur forex lama.
const IS_CRYPTO = api.includes('getCryptoPrices');
const CRYPTO_IMPORT = `import { calcCryptoRisk, calcCryptoMargin, calcCryptoLeverageGuard, cryptoPointSize, cryptoPendingDistancePoints, validateCryptoSignal, CRYPTO_PAIRS, CRYPTO_MIN_NOTIONAL } from './risk.js';`;
const FOREX_IMPORT = `import { calcRisk, inferEntryType, contractSize, quoteToUsd } from './risk.js';`;
if (!REAL_API) api = api.replace(`import { supabase } from './supabase.js';`, `import { supabase } from './supabase.js';\n${IS_CRYPTO ? CRYPTO_IMPORT : FOREX_IMPORT}\n${storeCode}`);

function findClose(src, start, open, close) {
  let depth = 0;
  let state = null;
  for (let j = start; j < src.length; j++) {
    const ch = src[j];
    const nx = src[j + 1] || '';
    if (state === '//') { if (ch === '\n') state = null; continue; }
    if (state === '/*') { if (ch === '*' && nx === '/') { state = null; j++; } continue; }
    if (state === "'" || state === '"') { if (ch === '\\') { j++; continue; } if (ch === state) state = null; continue; }
    if (ch === '/' && nx === '/') { state = '//'; continue; }
    if (ch === '/' && nx === '*') { state = '/*'; continue; }
    if (ch === "'" || ch === '"') { state = ch; continue; }
    if (ch === open) depth++;
    else if (ch === close) { depth--; if (depth === 0) return j; }
  }
  throw new Error('kurung tidak seimbang di ' + open + close);
}
function replaceFn(src, name, replacement) {
  const re = new RegExp(`export async function ${name}\\(`);
  const m = src.match(re);
  if (!m) throw new Error('fungsi tidak ditemukan: ' + name);
  const parenOpen = src.indexOf('(', m.index);
  const paramClose = findClose(src, parenOpen, '(', ')');
  const braceAt = src.indexOf('{', paramClose);
  const bodyClose = findClose(src, braceAt, '{', '}');
  return src.slice(0, m.index) + replacement.trim() + src.slice(bodyClose + 1);
}

const stubs = {
  getMyProfile: `export async function getMyProfile(userId) {
  const F = __F();
  if (!F.profile) throw new Error('no-fake-profile');
  const av = F.avatars && F.avatars[userId + ':profile'];
  return { ...F.profile, avatar_url: av !== undefined ? av : F.profile.avatar_url };
}`,
  getMyTrader: `export async function getMyTrader(userId) {
  const F = __F();
  if (!F.trader) return null; // Ronde 68: cermin .maybeSingle() asli (tanpa identitas -> null, bukan throw).
  const av = F.avatars && F.avatars[userId + ':trader'];
  return { ...F.trader, trader_avatar_url: av !== undefined ? av : F.trader.trader_avatar_url };
}`,
  listPublicSignals: `export async function listPublicSignals(limit = 50) {
  const F = __F();
  // Ronde 77: cermin api.js + view signals_public (sql/30 lama / sql/37
  // baru): daftar publik mengecualikan CANCELLED, dan (kode baru) EXPIRED;
  // view menyembunyikan keduanya kecuali milik sendiri.
  return __redactView(__viewRows((F.signals || []).filter((s) => s.status !== 'CANCELLED'${NEQ_EXPIRED})).slice(0, limit));
}`,
  listMySignals: `export async function listMySignals(userId) {
  const F = __F();
  // Ronde 77: cermin api.js asli (TIDAK ada filter .neq status): data
  // pemilik tetap memuat CANCELLED/EXPIRED, render yang memfilter.
  return __redactView(__viewRows((F.signals || []).filter((s) => s.trader_id === userId)));
}`,
  listTraderSignals: `export async function listTraderSignals(traderId, limit = 50) {
  const F = __F();
  // Ronde 77: cermin api.js + view (lihat listPublicSignals).
  return __redactView(__viewRows((F.signals || []).filter((s) => s.trader_id === traderId && s.status !== 'CANCELLED'${NEQ_EXPIRED})).slice(0, limit));
}`,
  listAllSignals: `export async function listAllSignals(limit = 500) {
  const F = __F();
  // Ronde 76: cermin api.js asli, sertakan embed traders (username +
  // level + harga langganan) seperti select listAllSignals asli.
  // Ronde 77: cermin api.js + view (lihat listPublicSignals).
  return __redactView(__viewRows((F.signals || []).filter((s) => s.status !== 'CANCELLED'${NEQ_EXPIRED})).slice(0, limit)).map((s) => {
    const tr = (F.traders || []).find((x) => x.profile_id === s.trader_id) || {};
    const prog = tr.trader_progress || {};
    return { ...s, traders: { username: tr.username, trader_display_name: tr.trader_display_name, trader_avatar_url: tr.trader_avatar_url, subscription_price_usd: tr.subscription_price_usd, trader_progress: { level: prog.level, balance_usd: prog.balance_usd } } };
  });
}`,
  listTraders: `export async function listTraders() {
  const F = __F();
  if (!F.traders) throw new Error('no-fake-traders');
  return F.traders.map((t) => {
    const av = F.avatars && F.avatars[t.profile_id + ':trader'];
    return av !== undefined ? { ...t, trader_avatar_url: av } : t;
  });
}`,
  countFollowers: `export async function countFollowers(traderId) {
  const F = __F();
  const ctl = window.__countCtl || {};
  if (ctl.delay) await new Promise((r) => setTimeout(r, ctl.delay));
  if (ctl.fail && ctl.fail > 0) { ctl.fail--; throw new Error('count-fail-probe'); }
  if (F.counts && traderId in F.counts) return F.counts[traderId];
  return F.follows.filter((x) => x.trader_id === traderId).length;
}`,
  listMyFollows: `export async function listMyFollows(userId) {
  const F = __F();
  return F.follows.filter((x) => x.follower_id === userId);
}`,
  // Ronde 69: cermin trigger guard_follow_requires_username (sql/32),
  // INSERT follows tanpa username follower ditolak 42501.
  followTrader: `export async function followTrader(userId, traderId) {
  const F = __F();
  if (!F.profile || !F.profile.username) {
    const e = new Error('Username follower wajib dibuat sebelum mengikuti.');
    e.code = '42501';
    throw e;
  }
  if (!F.follows.some((x) => x.follower_id === userId && x.trader_id === traderId)) {
    F.follows.unshift({ follower_id: userId, trader_id: traderId, created_at: new Date().toISOString(), traders: F.traders.find((t) => t.profile_id === traderId) || {} });
    if (F.counts && traderId in F.counts) F.counts[traderId] = F.counts[traderId] + 1;
  }
}`,
  unfollowTrader: `export async function unfollowTrader(userId, traderId) {
  const F = __F();
  const before = F.follows.length;
  F.follows = F.follows.filter((x) => !(x.follower_id === userId && x.trader_id === traderId));
  if (F.follows.length !== before && F.counts && traderId in F.counts) F.counts[traderId] = Math.max(0, F.counts[traderId] - 1);
}`,
  // R61: cermin api.js baru, salinan diambil dulu, lalu sinyalnya
  // diambil dari VIEW (ter-redaksi bila terkunci), bukan embed tabel.
  listMyCopies: `export async function listMyCopies(userId) {
  const F = __F();
  const rows = (F.copies || []).filter((c) => c.follower_id === userId);
  const byId = {};
  // Ronde 77: kueri kedua mengambil sinyal dari VIEW (cermin api.js asli);
  // sinyal EXPIRED non-pemilik tidak dikembalikan view baru, jadi
  // c.signals menjadi null dan jatuh ke signal_snapshot (pasal 5d plan).
  __redactView(__viewRows(F.signals || [])).forEach((s) => { byId[s.id] = s; });
  return rows.map((c) => ({ ...c, signals: (c.signal_id && byId[c.signal_id]) || null }));
}`,
  uncopy: `export async function uncopy(copyId) {
  const F = __F();
  F.copies = F.copies.filter((c) => c.id !== copyId);
}`,
  // Ronde 76: cermin RPC copy_signal (sql/35) + api.copySignal baru.
  // Kembalikan objek copy {id, ...} + ok/code/duplicate, BUKAN throw.
  // __copyCtl.locked memaksa jawaban locked (server menolak paywall)
  // walau penjaga lokal lolos, mis. langganan kedaluwarsa sesudah kartu
  // dirender. __copyCtl.fail memaksa kode lain (mis. notpending).
  // R75_OLD_STUB=1: KONTROL kode lama (insert langsung + throw):
  // terkunci = galat generik tanpa kode locked, duplikat = throw 23505.
  copySignal: (process.env.R75_OLD_STUB === '1' ? `export async function copySignal(userId, signalId, lotSize) {
  const F = __F();
  const ctl = window.__copyCtl || {};
  if (ctl.locked) throw new Error('new row violates row-level security policy');
  const ex = F.copies.find((c) => c.signal_id === signalId);
  if (ex) { const e = new Error('duplicate key value violates unique constraint'); e.code = '23505'; throw e; }
  const __raw = (F.signals || []).find((s) => s.id === signalId) || null;
  const row = { id: 'copy-' + Math.random().toString(36).slice(2, 10), signal_id: signalId, lot_size: lotSize, status: 'copied', created_at: new Date().toISOString(), signals: __raw ? __redactView([__raw])[0] : null };
  F.copies = [row, ...F.copies];
  return { id: row.id };
}` : `export async function copySignal(userId, signalId, lotSize) {
  const F = __F();
  const ctl = window.__copyCtl || {};
  if (ctl.locked) return { ok: false, code: 'locked', message: 'Sinyal terkunci (Level 5+ berbayar).' };
  if (ctl.fail) return { ok: false, code: ctl.fail, message: 'Gagal salin (uji).' };
  const ex = F.copies.find((c) => c.signal_id === signalId);
  if (ex) return { ok: true, code: 'ok', duplicate: true, copy: { id: ex.id, signal_id: signalId, lot_size: ex.lot_size, status: 'copied', created_at: ex.created_at } };
  const __raw = (F.signals || []).find((s) => s.id === signalId) || null;
  const row = { id: 'copy-' + Math.random().toString(36).slice(2, 10), signal_id: signalId, lot_size: lotSize, status: 'copied', created_at: new Date().toISOString(), signals: __raw ? __redactView([__raw])[0] : null };
  F.copies = [row, ...F.copies];
  return { ok: true, code: 'ok', duplicate: false, copy: { id: row.id, signal_id: signalId, lot_size: lotSize, status: 'copied', created_at: row.created_at } };
}`),
  uploadAvatar: `export async function uploadAvatar(file, userId, { target = 'profile', oldUrl = null } = {}) {
  const F = __F();
  if (!file || !userId) throw new Error('avatar-missing');
  const url = URL.createObjectURL(file);
  F.avatars = F.avatars || {};
  F.avatars[userId + ':' + target] = url;
  return url;
}`,
  deleteAvatar: `export async function deleteAvatar(userId, { target = 'profile' } = {}) {
  const F = __F();
  F.avatars = F.avatars || {};
  F.avatars[userId + ':' + target] = null;
}`,
  listMySubscriptions: `export async function listMySubscriptions(userId) {
  const F = __F();
  return F.subs || [];
}`,
  // ---- Stub baru ronde 15 ----
  getPrices: `export async function getPrices() {
  const F = __F();
  return new Map(Object.entries(F.prices || {}));
}`,
  listDemoTraderIds: `export async function listDemoTraderIds() {
  const F = __F();
  return F.demoIds || [];
}`,
  listMyNotifications: `export async function listMyNotifications(userId) {
  const F = __F();
  return F.notifs || [];
}`,
  // R27: cermin api.js asli, tandai SEMUA notif milik user sebagai dibaca,
  // kembalikan array {id} seperti SELECT id di RPC asli. Dipakai app.js
  // ~l.665 (tombol "Tandai semua dibaca" di panel lonceng).
  markAllNotificationsRead: `export async function markAllNotificationsRead(userId) {
  const F = __F();
  const unread = (F.notifs || []).filter((n) => !n.is_read && (!n.user_id || n.user_id === userId));
  unread.forEach((n) => { n.is_read = true; });
  return unread.map((n) => ({ id: n.id }));
}`,
  // R27: cermin api.js asli (B4-05), tandai SATU notif sebagai dibaca
  // saat diklik; galat diabaikan pemanggil (app.js ~l.681).
  markNotificationRead: `export async function markNotificationRead(notifId) {
  const F = __F();
  const n = (F.notifs || []).find((x) => String(x.id) === String(notifId));
  if (n) n.is_read = true;
}`,
  // R19: simulasi server mark_signal_shared, CERMIN migrasi
  // 15_share_closed_only: hanya sinyal selesai (WIN/LOSS) yang bisa
  // ditandai dibagikan; sinyal yang SUDAH dibagikan sebelumnya tetap ok
  // (idempotent + grandfathered, mis. PENDING yang dibagikan sebelum R19).
  markSignalShared: `export async function markSignalShared(signalId) {
  const F = __F();
  const sig = (F.signals || []).find((s) => s.id === signalId);
  if (!sig) throw new Error('signal-not-found');
  if (!sig.shared_at && sig.status !== 'WIN' && sig.status !== 'LOSS') return { ok: false, code: 'notclosed', message: 'Hanya sinyal yang sudah selesai (WIN/LOSS) yang bisa dibagikan.' };
  if (!sig.shared_at) sig.shared_at = new Date().toISOString();
  return { ok: true, code: 'ok' };
}`,
  // R10: simulasi server update_signal, tolak 'shared' bila sudah
  // dibagikan (seperti migrasi 14), 'notpending' bila bukan PENDING,
  // 'conflict' bila versi basi; sukses: perbarui field + version+1.
  updateSignal: `export async function updateSignal({ id, pair, direction, entry, sl, tp, lot, version }) {
  const F = __F();
  const prog = (F.trader && F.trader.trader_progress) || {};
  const ref = Number(prog.level_ref_balance) > 0 ? Number(prog.level_ref_balance) : 10000;
  // Ronde 36 blok 2b (cermin 23): jeda reset menolak ubah sinyal (demo bebas).
  if (!F.trader.is_demo && prog.reset_cooldown_until && new Date(prog.reset_cooldown_until).getTime() > Date.now()) {
    return { ok: false, code: 'resetcooldown', message: 'Anda sedang dalam masa jeda reset.' };
  }
  const sig = (F.signals || []).find((x) => x.id === id);
  if (!sig) return { ok: false, code: 'invalid', message: 'Sinyal tidak ditemukan.' };
  if (sig.status !== 'PENDING') return { ok: false, code: 'notpending', message: 'Sinyal sudah tidak dapat diubah.' };
  if (sig.shared_at) return { ok: false, code: 'shared', message: 'Sinyal ini sudah dibagikan, jadi tidak bisa diubah lagi.' };
  if (version === null || version === undefined || version !== sig.version) return { ok: false, code: 'conflict', message: 'Sinyal sudah berubah.' };
  const orderOk = direction === 'BUY' ? (sl < entry && entry < tp) : (tp < entry && entry < sl);
  if (!orderOk) return { ok: false, code: 'invalid', message: 'Urutan SL/entry/TP salah.' };
  const rr = Math.abs(tp - entry) / Math.abs(entry - sl);
  // D-R35-1: bulatkan seperti validateSignal (server numeric eksak). RR
  // tepat 1:1 di JS = 0,9999999999999556 dan akan ditolak keliru tanpa ini.
  if (Math.round(rr * 1e6) / 1e6 < 1) return { ok: false, code: 'rr', message: 'Rasio risk:reward minimal 1:1.' };
  const prices = new Map(Object.entries(F.prices || {}));
  const risk = calcRisk({ pair, entry, sl, lot, refBalanceUsd: ref, prices });
  if (!risk.error && (Math.round(risk.riskUsd * 100) / 100) / ref > 0.01) return { ok: false, code: 'risk', message: 'Risiko trade ini melebihi 1% saldo acuan level.' };
  // Ronde 61 (cermin 28): jarak entry MIN $2, lot acuan tetap 0,01.
  // Tanpa harga -> fail-closed 'invalid' (cermin server).
  const __price60 = prices.get(pair);
  if (__price60 === undefined) return { ok: false, code: 'invalid', message: 'Harga ' + pair + ' belum tersedia. Coba lagi sebentar.' };
  const __dist60 = Math.abs(entry - __price60) * 0.01 * contractSize(pair) * quoteToUsd(pair, prices);
  if (__dist60 === null || __dist60 === undefined || Number.isNaN(__dist60)) return { ok: false, code: 'invalid', message: 'Harga ' + pair + ' belum tersedia. Coba lagi sebentar.' };
  if (Math.round(__dist60 * 100) / 100 < 2) return { ok: false, code: 'distance', message: 'Entry terlalu dekat dengan harga sekarang (min $2). Jauhkan entry dari harga saat ini.' };
  const price = prices.get(pair);
  const et = inferEntryType(direction, entry, price === undefined ? null : price) || 'limit';
  sig.pair = pair; sig.direction = direction; sig.entry = entry; sig.stop_loss = sl; sig.take_profit = tp; sig.lot_size = lot; sig.entry_type = et; sig.version = (sig.version || 1) + 1;
  return { ok: true, code: 'ok', signal: sig };
}`,
  createSignal: `export async function createSignal({ pair, direction, entry, sl, tp, lot }) {
  const F = __F();
  const ME = (window.__r22test && window.__r22test.S.user) ? window.__r22test.S.user.id : 'me';
  const prog = (F.trader && F.trader.trader_progress) || {};
  const ref = Number(prog.level_ref_balance) > 0 ? Number(prog.level_ref_balance) : 10000;
  // Ronde 36 blok 2b (cermin 23_reset_stats): jeda reset menolak posting (demo bebas).
  if (!F.trader.is_demo && prog.reset_cooldown_until && new Date(prog.reset_cooldown_until).getTime() > Date.now()) {
    return { ok: false, code: 'resetcooldown', message: 'Anda sedang dalam masa jeda reset.' };
  }
  const PAIRS = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'GBPJPY', 'AUDUSD', 'USDCHF', 'NZDUSD', 'USDCAD', 'EURJPY', 'EURGBP'];
  if (!PAIRS.includes(pair)) return { ok: false, code: 'pair', message: 'Pair tidak dikenal.' };
  const orderOk = direction === 'BUY' ? (sl < entry && entry < tp) : (tp < entry && entry < sl);
  if (!orderOk) return { ok: false, code: 'invalid', message: 'Urutan SL/entry/TP salah.' };
  const rr = Math.abs(tp - entry) / Math.abs(entry - sl);
  // D-R35-1: bulatkan seperti validateSignal (server numeric eksak). RR
  // tepat 1:1 di JS = 0,9999999999999556 dan akan ditolak keliru tanpa ini.
  if (Math.round(rr * 1e6) / 1e6 < 1) return { ok: false, code: 'rr', message: 'Rasio risk:reward minimal 1:1.' };
  const open = (F.signals || []).filter((x) => x.trader_id === ME && x.pair === pair && (x.status === 'PENDING' || x.status === 'AKTIF')).length;
  if (open >= 2) return { ok: false, code: 'pairlimit', message: 'Pair sudah memiliki 2 sinyal terbuka.' };
  const prices = new Map(Object.entries(F.prices || {}));
  const risk = calcRisk({ pair, entry, sl, lot, refBalanceUsd: ref, prices });
  if (risk.error) return { ok: false, code: 'invalid', message: 'Harga konversi belum tersedia.' };
  if ((Math.round(risk.riskUsd * 100) / 100) / ref > 0.01) return { ok: false, code: 'risk', message: 'Risiko trade ini melebihi 1% saldo acuan level (maks. 1% per trade). Perkecil lot atau perketat stop loss.' };
  // Ronde 61 (cermin 28): jarak entry MIN $2, lot acuan tetap 0,01.
  // Tanpa harga -> fail-closed 'invalid' (cermin server).
  const __price60 = prices.get(pair);
  if (__price60 === undefined) return { ok: false, code: 'invalid', message: 'Harga ' + pair + ' belum tersedia. Coba lagi sebentar.' };
  const __dist60 = Math.abs(entry - __price60) * 0.01 * contractSize(pair) * quoteToUsd(pair, prices);
  if (__dist60 === null || __dist60 === undefined || Number.isNaN(__dist60)) return { ok: false, code: 'invalid', message: 'Harga ' + pair + ' belum tersedia. Coba lagi sebentar.' };
  if (Math.round(__dist60 * 100) / 100 < 2) return { ok: false, code: 'distance', message: 'Entry terlalu dekat dengan harga sekarang (min $2). Jauhkan entry dari harga saat ini.' };
  const price = prices.get(pair);
  const et = inferEntryType(direction, entry, price === undefined ? null : price) || 'limit';
  const row = { id: 's-' + Math.random().toString(36).slice(2, 10), trader_id: ME, pair, direction, entry, stop_loss: sl, take_profit: tp, lot_size: lot, entry_type: et, status: 'PENDING', version: 1, shared_at: null, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3 * 86400 * 1000).toISOString(), activated_at: null, closed_at: null, close_price: null, profit_usd: null, profit_pips: null, r_value: null, holding_minutes: null, duplicate_flagged: false, duplicate_of: null };
  F.signals = [row, ...(F.signals || [])];
  return { ok: true, code: 'ok', signal: row };
}`,
  // ---- Stub baru ronde 15 (F2): cancelSignal belum pernah di-stub (ronde
  // 11 tidak menguji cancel), tanpa ini api.cancelSignal asli memanggil
  // Supabase RPC dan gagal (toast "Tidak bisa terhubung ke server"). ----
  cancelSignal: `export async function cancelSignal(id) {
  const F = __F();
  const row = (F.signals || []).find((s) => s.id === id);
  if (!row) return { ok: false, code: 'notfound' };
  // R12/F2: GANTI baris dengan objek baru (jangan mutasi in-place), agar
  // salinan lama di S.allSignals tetap PENDING (basi), persis seperti
  // perilaku server live (DB diubah, cache lokal tidak). Mutasi in-place
  // akan menutupi cacat staleness (pelajaran harness r8b/avatar).
  const updated = Object.assign({}, row, { status: 'CANCELLED', closed_at: new Date().toISOString() });
  F.signals = (F.signals || []).map((s) => (s.id === id ? updated : s));
  return { ok: true, code: 'ok', signal: updated };
}`,
  // R41: cermin server (sql/13 check_username), cooldown dihitung dari
  // changed_at yang di-seed (username lama ada, berbeda, diubah <1 bln),
  // pesan menyertakan tanggal bisa-diubah-lagi (YYYY-MM-DD). Flag
  // F.cooldownTrader/F.cooldownFollower tetap sebagai override.
  checkUsername: `export async function checkUsername(kind, username) {
  const F = __F();
  const v = String(username || '').trim().replace(/^@+/, '');
  if (!v) return { ok: false, code: 'empty', value: v };
  if (!/^[a-z0-9_]{3,30}$/.test(v)) return { ok: false, code: 'format', value: v };
  const own = (kind === 'trader' ? (F.trader && F.trader.username) : (F.profile && F.profile.username)) || '';
  const changed = kind === 'trader' ? (F.trader && F.trader.username_changed_at) : (F.profile && F.profile.username_changed_at);
  const flagged = (kind === 'trader' && F.cooldownTrader) || (kind === 'follower' && F.cooldownFollower);
  const inCd = own && own !== v && (flagged || (changed && new Date(changed).getTime() > Date.now() - 30 * 86400 * 1000));
  if (inCd) {
    const base = changed ? new Date(changed) : new Date(Date.now() - 20 * 86400 * 1000);
    const next = new Date(base.getFullYear(), base.getMonth() + 1, base.getDate());
    const ymd = next.getFullYear() + '-' + String(next.getMonth() + 1).padStart(2, '0') + '-' + String(next.getDate()).padStart(2, '0');
    return { ok: false, code: 'cooldown', message: 'Username hanya bisa diubah 1× sebulan. Bisa diubah lagi pada ' + ymd + '.', value: v };
  }
  const taken = new Set(['demo_gamma', 'mayafx', 'kamu_follower']);
  // R12/F3: username sendiri BUKAN "taken", server live mengembalikan ok
  // untuk username saat ini (bukan milik orang lain). Abaikan milik sendiri.
  if (taken.has(v) && v !== own) return { ok: false, code: 'taken', value: v };
  return { ok: true, code: 'ok', value: v };
}`,
  setupTraderIdentity: `export async function setupTraderIdentity(username, displayName) {
  const F = __F();
  if (F.cooldownTrader && F.trader) return { ok: false, code: 'cooldown', message: 'Username trader baru bisa diubah lagi 1 bulan lagi.' };
  if (!F.trader) {
    const ME = (window.__r22test && window.__r22test.S.user) ? window.__r22test.S.user.id : 'me';
    F.trader = { profile_id: ME, username, trader_display_name: displayName || username, trader_avatar_url: null, subscription_price_usd: 0, is_demo: false, trader_progress: { level: 1, balance_usd: 10000, level_ref_balance: 10000, r_since_level: 0, trades_since_level: 0, peak_balance_usd: 10000, max_drawdown_usd: 0, max_drawdown_pct: 0 } };
    F.traders = [F.trader, ...(F.traders || [])];
  } else {
    const old = F.trader.username;
    F.trader.username = username;
    if (displayName) F.trader.trader_display_name = displayName;
    if (old && old !== username) F.trader.username_changed_at = new Date().toISOString();
  }
  return { ok: true, code: 'ok' };
}`,
  setFollowerUsername: `export async function setFollowerUsername(username) {
  const F = __F();
  if (F.cooldownFollower) return { ok: false, code: 'cooldown', message: 'Username follower baru bisa diubah lagi 1 bulan lagi.' };
  const old = F.profile.username;
  F.profile.username = username;
  if (old && old !== username) F.profile.username_changed_at = new Date().toISOString();
  return { ok: true, code: 'ok' };
}`,
  setProfileName: `export async function setProfileName(displayName) {
  const F = __F();
  const old = F.profile.display_name;
  F.profile.display_name = displayName;
  if (old && old !== displayName) F.profile.display_name_changed_at = new Date().toISOString();
  return { ok: true, code: 'ok' };
}`,

  // ---- Stub baru ronde 63 (lupa kata sandi) ----
  getSession: `export async function getSession() {
  if (sessionStorage.getItem('__ole_test_recovery') === '1') {
    return { user: { id: '00000000-0000-0000-0000-000000000001', email: 'kamu@test.local' }, access_token: 'fake-recovery', token_type: 'bearer' };
  }
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}`,
  signIn: `export async function signIn(email, password) {
  if (window.__signInFail === 'network') throw new Error('Failed to fetch');
  if (email === 'kamu@test.local' && password === 'Kamu1234') {
    const user = { id: '00000000-0000-0000-0000-000000000001', email };
    return { user, session: { user, access_token: 'fake-login', token_type: 'bearer' } };
  }
  throw new Error('Invalid login credentials');
}`,
  signOut: `export async function signOut() {
  window.__signOutCalls = (window.__signOutCalls || 0) + 1;
}`,
  updatePassword: `export async function updatePassword(password) {
  window.__pwCalls = window.__pwCalls || [];
  window.__pwCalls.push(password);
  return { user: { id: '00000000-0000-0000-0000-000000000001', email: 'kamu@test.local' } };
}`,
  requestPasswordReset: `export async function requestPasswordReset(email) {
  window.__resetCalls = window.__resetCalls || [];
  window.__resetCalls.push(email);
  const F = __F();
  if (F.resetFail === 'network') throw new Error('Failed to fetch');
  if (F.resetFail === 'generic') throw new Error('User not found');
  return {};
}`,
  // ---- Stub baru ronde 65 (tukar token recovery) ----
  setSession: `export async function setSession({ access_token, refresh_token }) {
  if (sessionStorage.getItem('__ole_test_recovery') === '1') {
    const user = { id: '00000000-0000-0000-0000-000000000001', email: 'kamu@test.local' };
    return { session: { access_token, refresh_token, user, token_type: 'bearer', expires_in: 3600, expires_at: Math.round(Date.now() / 1000) + 3600 }, user };
  }
  throw new Error('Invalid token');
}`,
  exchangeCodeForSession: `export async function exchangeCodeForSession(code) {
  if (sessionStorage.getItem('__ole_test_recovery') === '1') {
    const user = { id: '00000000-0000-0000-0000-000000000001', email: 'kamu@test.local' };
    return { session: { access_token: 'fake-pkce', refresh_token: 'fake-pkce-refresh', user, token_type: 'bearer', expires_in: 3600, expires_at: Math.round(Date.now() / 1000) + 3600 }, user };
  }
  throw new Error('Invalid code');
}`,
  resetTraderStats: `export async function resetTraderStats() {
  const F = __F();
  const ME = (window.__r22test && window.__r22test.S.user) ? window.__r22test.S.user.id : 'me';
  if (!F.trader) return { ok: false, code: 'needusername', message: 'Buat username trader terlebih dahulu.' };
  const prog = F.trader.trader_progress || {};
  const isDemo = !!F.trader.is_demo;
  const now = Date.now();
  const cdUntil = prog.reset_cooldown_until ? new Date(prog.reset_cooldown_until).getTime() : 0;
  if (!isDemo && cdUntil > now) return { ok: false, code: 'resetcooldown', message: 'Anda sedang dalam masa jeda reset.' };
  if (!isDemo && prog.last_reset_at && new Date(prog.last_reset_at).getTime() > now - 30 * 86400 * 1000) return { ok: false, code: 'resettoosoon', message: 'Reset berikutnya belum tersedia.' };
  const mine = (F.signals || []).filter((x) => x.trader_id === ME);
  const deleted = mine.length;
  const myIds = new Set(mine.map((x) => x.id));
  // Snapshot salinan (cermin 23): salinan bertahan, signal_id -> null.
  (F.copies || []).forEach((c) => {
    if (c.signal_id && myIds.has(c.signal_id)) {
      const sig = (F.signals || []).find((x) => x.id === c.signal_id);
      c.signal_snapshot = sig ? { ...sig } : null;
      c.signal_id = null;
      c.signals = null;
    }
  });
  F.signals = (F.signals || []).filter((x) => x.trader_id !== ME);
  let paused = 0;
  (F.subs || []).forEach((x) => { if (x.trader_id === ME && x.status === 'active') { x.status = 'paused'; paused++; } });
  const cd = isDemo ? null : new Date(now + 30 * 86400 * 1000).toISOString();
  F.trader.trader_progress = { ...prog, level: 1, balance_usd: 10000, level_ref_balance: 10000, r_since_level: 0, trades_since_level: 0, peak_balance_usd: 10000, max_drawdown_usd: 0, max_drawdown_pct: 0, last_reset_at: new Date(now).toISOString(), reset_cooldown_until: cd };
  F.notifs = F.notifs || [];
  F.notifs.unshift({ id: 'n-reset-' + now, user_id: ME, type: 'reset', title: 'Statistik direset', message: 'Statistik Anda direset: ' + deleted + ' sinyal dihapus, ' + paused + ' pelanggan dijeda. Masa jeda 1 bulan dimulai.', signal_id: null, is_read: false, created_at: new Date(now).toISOString() });
  return { ok: true, code: 'ok', deleted, paused, cooldown_until: cd, refund_pending: true };
}`,
};

// ---- Stub crypto ronde 99 (hanya bila api.js sumber adalah crypto) ----
// Cermin sql/43: create/update memakai validateCryptoSignal (urutan kode
// server), copy memakai notional USDT + leverage sumber + min notional
// Binance. getPrices forex diganti getCryptoPrices/getCryptoPairs.
const CRYPTO_STUBS = {
  getCryptoPrices: `export async function getCryptoPrices() {
  const F = __F();
  return new Map(Object.entries(F.cryptoPrices || {}));
}`,
  getCryptoPairs: `export async function getCryptoPairs() {
  const F = __F();
  return (F.cryptoPairs || []).filter((r) => r.active !== false);
}`,
  createSignal: `export async function createSignal({ pair, direction, entry, sl, tp, notional, leverage, entryType }) {
  const F = __F();
  const ME = (window.__r22test && window.__r22test.S.user) ? window.__r22test.S.user.id : 'me';
  const prog = (F.trader && F.trader.trader_progress) || {};
  const ref = Number(prog.level_ref_balance) > 0 ? Number(prog.level_ref_balance) : 10000;
  if (!F.trader.is_demo && prog.reset_cooldown_until && new Date(prog.reset_cooldown_until).getTime() > Date.now()) {
    return { ok: false, code: 'resetcooldown', message: 'Anda sedang dalam masa jeda reset.' };
  }
  const prices = new Map(Object.entries(F.cryptoPrices || {}));
  const __check = () => validateCryptoSignal({ pair, direction, entry, sl, tp, notional, leverage, entryType, refBalanceUsd: ref, prices });
  const __msg = (code) => ({ pair: 'Pair tidak dikenal.', 'invalid-order': 'Urutan SL/entry/TP salah.', rr: 'Rasio risk:reward minimal 1:1.', risk: 'Risiko trade ini melebihi 1% saldo acuan level.', minnotional: 'Ukuran posisi di bawah minimum Binance.', leverage: 'Leverage terlalu tinggi untuk jarak SL ini.', entrytype: 'Tipe entry tidak cocok dengan sisi harga.', distance: 'Entry terlalu dekat dengan harga sekarang (min 20 poin).' }[code] || 'Sinyal tidak valid.');
  // Urutan server: pair dulu, lalu pairlimit, lalu validasi lain.
  if (__check() === 'pair') return { ok: false, code: 'pair', message: __msg('pair') };
  const open = (F.signals || []).filter((x) => x.trader_id === ME && x.pair === pair && (x.status === 'PENDING' || x.status === 'AKTIF')).length;
  if (open >= 2) return { ok: false, code: 'pairlimit', message: 'Pair sudah memiliki 2 sinyal terbuka.' };
  const code = __check();
  if (code) return { ok: false, code, message: __msg(code) };
  const row = { id: 's-' + Math.random().toString(36).slice(2, 10), trader_id: ME, pair, direction, entry, stop_loss: sl, take_profit: tp, lot_size: null, notional_usdt: notional, leverage, margin_usd: calcCryptoMargin(notional, leverage), entry_type: entryType, status: 'PENDING', version: 1, shared_at: null, created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 3 * 86400 * 1000).toISOString(), activated_at: null, closed_at: null, close_price: null, profit_usd: null, profit_pips: null, r_value: null, holding_minutes: null, duplicate_flagged: false, duplicate_of: null };
  F.signals = [row, ...(F.signals || [])];
  return { ok: true, code: 'ok', signal: row };
}`,
  updateSignal: `export async function updateSignal({ id, pair, direction, entry, sl, tp, notional, leverage, entryType, version }) {
  const F = __F();
  const prog = (F.trader && F.trader.trader_progress) || {};
  const ref = Number(prog.level_ref_balance) > 0 ? Number(prog.level_ref_balance) : 10000;
  if (!F.trader.is_demo && prog.reset_cooldown_until && new Date(prog.reset_cooldown_until).getTime() > Date.now()) {
    return { ok: false, code: 'resetcooldown', message: 'Anda sedang dalam masa jeda reset.' };
  }
  const sig = (F.signals || []).find((x) => x.id === id);
  if (!sig) return { ok: false, code: 'invalid', message: 'Sinyal tidak ditemukan.' };
  if (sig.status !== 'PENDING') return { ok: false, code: 'notpending', message: 'Sinyal sudah tidak dapat diubah.' };
  if (sig.shared_at) return { ok: false, code: 'shared', message: 'Sinyal ini sudah dibagikan, jadi tidak bisa diubah lagi.' };
  if (version === null || version === undefined || version !== sig.version) return { ok: false, code: 'conflict', message: 'Sinyal sudah berubah.' };
  const prices = new Map(Object.entries(F.cryptoPrices || {}));
  const code = validateCryptoSignal({ pair, direction, entry, sl, tp, notional, leverage, entryType, refBalanceUsd: ref, prices });
  if (code) return { ok: false, code, message: 'Tidak valid (' + code + ').' };
  sig.pair = pair; sig.direction = direction; sig.entry = entry; sig.stop_loss = sl; sig.take_profit = tp; sig.lot_size = null; sig.notional_usdt = notional; sig.leverage = leverage; sig.margin_usd = calcCryptoMargin(notional, leverage); sig.entry_type = entryType; sig.version = (sig.version || 1) + 1;
  return { ok: true, code: 'ok', signal: sig };
}`,
  copySignal: `export async function copySignal(userId, signalId, notionalUsdt) {
  const F = __F();
  const ctl = window.__copyCtl || {};
  if (ctl.locked) return { ok: false, code: 'locked', message: 'Sinyal terkunci (Level 5+ berbayar).' };
  if (ctl.fail) return { ok: false, code: ctl.fail, message: 'Gagal salin (uji).' };
  const __raw = (F.signals || []).find((s) => s.id === signalId) || null;
  if (!__raw) return { ok: false, code: 'invalid', message: 'Sinyal tidak ditemukan.' };
  if (__raw.status !== 'PENDING') return { ok: false, code: 'notpending', message: 'Hanya sinyal PENDING yang bisa disalin.' };
  if (__raw.duplicate_flagged) return { ok: false, code: 'duplicate', message: 'Sinyal ini ditandai duplikat dan tidak bisa disalin.' };
  const ex = (F.copies || []).find((c) => c.signal_id === signalId && c.follower_id === userId);
  if (ex) return { ok: true, code: 'ok', duplicate: true, copy: { id: ex.id, signal_id: signalId, notional_usdt: ex.notional_usdt, leverage: ex.leverage, status: 'copied', created_at: ex.created_at } };
  const srcNotional = Number(__raw.notional_usdt);
  let n = notionalUsdt;
  if (n === null || n === undefined) n = srcNotional;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return { ok: false, code: 'invalid', message: 'Ukuran posisi (USDT) harus lebih dari 0.' };
  const minN = CRYPTO_MIN_NOTIONAL[__raw.pair] ?? 5;
  if (n < minN) return { ok: false, code: 'minnotional', message: 'Ukuran posisi minimal ' + minN + ' USDT untuk ' + __raw.pair + '.' };
  const row = { id: 'copy-' + Math.random().toString(36).slice(2, 10), follower_id: userId, signal_id: signalId, notional_usdt: n, leverage: Number(__raw.leverage), status: 'copied', created_at: new Date().toISOString(), signals: __redactView([__raw])[0] };
  F.copies = [row, ...F.copies];
  return { ok: true, code: 'ok', duplicate: false, copy: { id: row.id, signal_id: signalId, notional_usdt: n, leverage: row.leverage, status: 'copied', created_at: row.created_at } };
}`,
};

if (!REAL_API) {
  if (IS_CRYPTO) {
    delete stubs.getPrices;
    for (const [name, body] of Object.entries(CRYPTO_STUBS)) stubs[name] = body;
  }
  for (const [name, body] of Object.entries(stubs)) {
    // Ronde 103b-fix6: api.uncopy DIHAPUS dari repo (diganti RPC
    // delete_copy); lewati stub-nya bila fungsi sudah tidak ada.
    // Salinan KONTROL dari HEAD (masih punya uncopy) tetap dapat stub.
    if (name === 'uncopy' && !api.includes('export async function uncopy(')) continue;
    api = replaceFn(api, name, body);
  }
}
fs.writeFileSync(path.join(DEST, 'js', 'api.js'), api);
console.log('testcopy dibuat:', DEST);

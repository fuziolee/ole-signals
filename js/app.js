// OLE Signals — aplikasi web (Fase 1).
// Semua data dari database Supabase; tidak ada data seed, tidak ada
// localStorage sebagai sumber kebenaran (hanya preferensi tema/bahasa).
// Tulis sinyal HANYA lewat RPC (lihat js/api.js).

import { supabase } from './supabase.js';
import { SUPABASE_URL } from './config.js';
import { t, setLang, getLang } from './i18n.js';
import { levelName, levelRef, nextLevelRef, downLevelRef, PAY_GATE_LEVEL, START_BALANCE_USD } from './levels.js';
import { CRYPTO_PAIRS, calcRr, calcCryptoRisk, calcCryptoMargin, calcRoundTripFee, calcNetOutcome, calcCrossLiquidationEstimate, calcCryptoLeverageGuard, cryptoPendingDistancePoints, validateCryptoSignal, validateCopySignal, COPY_REF_MIN, COPY_REF_MAX, COPY_REF_DEFAULT, validateAutoCopyRisk, decimalsForPair, decimalsOf, CRYPTO_MIN_NOTIONAL, MIN_PENDING_POINTS, isBracketsFresh, maxLeverageForNotional } from './risk.js';
import { computeStats, rankedTraders, pointSize, pointsPnl } from './stats.js';
import * as api from './api.js';
import { validateWalletAddress, shortAddress } from './wallet-address.js';

// Pendaftaran DITUTUP (keputusan user 24 Nov 2026): jangan terima
// pendaftaran baru sampai web benar-benar jadi. Penegakan server-side
// ada di pengaturan Auth Supabase ("Allow new users to sign up" OFF);
// flag ini hanya menyembunyikan alur daftar di UI + memblokir submit.
const REGISTRATION_OPEN = false;

// Ikon SVG garis tipis, satu set (stroke currentColor, viewBox 24) —
// pengganti glyph Unicode/emoji (R-04). Satu set yang koheren, bukan
// campuran glyph. Ukuran diatur di CSS per konteks pemakaian.
const ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9 21v-6h6v6"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
  // R101-fix7: ikon silang untuk pill syarat Saldo yang belum terpenuhi
  // (pill kini ikon saja, tanpa teks; gaya feather seperti ikon lain).
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>',
  camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>',
  share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
  chevD: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  chevL: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
  chevR: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  // R24: ikon baris Profil (SVG dari file preview yang disetujui).
  sliders: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M4 7.5h9"/><path d="M17.5 7.5H20"/><circle cx="15" cy="7.5" r="2.2"/><path d="M4 16.5h3.5"/><path d="M12 16.5h8"/><circle cx="9.5" cy="16.5" r="2.2"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5Z"/><path d="M4 18V5.5"/><path d="M20 18H6.5A2.5 2.5 0 0 0 4 20.5"/></svg>',
  // R41: ikon baris Profil Tampilan + Bahasa (gaya feather, sama seperti ikon lain).
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>',
  globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
  logout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3"/><path d="m16 16.5 5-4.5-5-4.5"/><path d="M21 12H9.5"/></svg>',
  // R119: ikon tombol yang dipilih user jadi ikon saja (pratinjau
  // ikon-tombol, 10 kandidat aman). Gaya garis feather sama.
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 8 10 8a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>',
  autoTheme: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none"/></svg>',
  // R120: bintang Jadikan utama wallet (pilihan user sesudah pratinjau).
  // R154: ikon dompet yang sama dengan nav Dompet di index.html.
  wallet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12V8H6a2 2 0 0 1-2-2c0-1.1.9-2 2-2h12v4"/><path d="M4 6v12a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2H6"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01Z"/></svg>',
};

// R119: satu bentuk tombol ikon saja. Label lama hidup sebagai
// aria-label + title tooltip, isi tombol ikon saja. attrs memuat
// id/data-*/disabled persis seperti tombol teksnya; cls tambahan
// (mis. primary, backbtn) menyusul class iconbtn.
function iconBtnHtml(attrs, icon, label, cls = '') {
  return `<button class="iconbtn${cls ? ' ' + cls : ''}" type="button" ${attrs} aria-label="${esc(label)}" title="${esc(label)}">${icon}</button>`;
}

// R147: satu komponen ikon mata di dalam kolom kanan untuk semua
// kata sandi + secret API. Kode email dan alamat wallet tidak,
// keduanya bukan rahasia yang diketik panjang.
function secretInputHtml(inputHtml, showKey = 'pwShow', hideKey = 'pwHide') {
  return `<div class="secret-input">${inputHtml}`
    + `<button class="secret-eye" type="button" data-secret-eye data-show-key="${showKey}" data-hide-key="${hideKey}" aria-pressed="false" aria-label="${esc(t(showKey))}" title="${esc(t(showKey))}">${ICONS.eye}</button></div>`;
}
function refreshSecretEyes() {
  $$('[data-secret-eye]').forEach((btn) => {
    const input = btn.parentElement && btn.parentElement.querySelector('input');
    const shown = !!input && input.type === 'text';
    const label = t(shown ? (btn.dataset.hideKey || 'pwHide') : (btn.dataset.showKey || 'pwShow'));
    btn.innerHTML = shown ? ICONS.eyeOff : ICONS.eye;
    btn.setAttribute('aria-pressed', shown ? 'true' : 'false');
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  });
}
function resetSecretEye(input) {
  if (!input) return;
  input.type = 'password';
  refreshSecretEyes();
}
// R164: satu helper kosongkan semua kolom rahasia (kata sandi + secret
// API, termasuk yang sedang ditampilkan ikon mata sebagai teks).
// Dipanggil saat logout, kembali ke layar masuk, masuk aplikasi, dan
// sesudah kirim berhasil, supaya rahasia tidak menetap di DOM.
function clearSecrets(root = document) {
  $$('.secret-input input, input[type="password"]', root).forEach((input) => {
    input.value = '';
    input.type = 'password';
  });
  refreshSecretEyes();
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest && e.target.closest('[data-secret-eye]');
  if (!btn) return;
  const input = btn.parentElement && btn.parentElement.querySelector('input');
  if (!input) return;
  const start = input.selectionStart;
  const end = input.selectionEnd;
  input.type = input.type === 'password' ? 'text' : 'password';
  refreshSecretEyes();
  input.focus();
  try { input.setSelectionRange(start, end); } catch (err) { /* abaikan */ }
});

// ---------------------------------------------------------------- state ---
// R9-1: user id yang sudah diarahkan ke Beranda oleh handleSession. Dipakai
// membedakan login baru (arah ke Beranda) dari SIGNED_IN/INITIAL_SESSION
// ulang untuk user yang sama (jangan sentuh tampilan). Direset saat keluar.
let __oleHomeNavDoneFor = null;
// R83: penjaga pemuat latar boot. Satu run per pengguna; run baru untuk
// pengguna lain membatalkan run lama (cek seq + uid sebelum tulis state).
let __bootLoadRunning = false;
let __bootLoadSeq = 0;
let __bootLoadUid = null;
// Ronde 91: penjaga skeleton + stagger feed (sekali per muat halaman).
let __homeLoading = false;
let __feedEnterDone = false;
function invalidateBootLoad() { __bootLoadSeq += 1; __bootLoadRunning = false; __bootLoadUid = null; }
function bootLoadStillCurrent(seq, uid) {
  return seq === __bootLoadSeq && !!S.user && S.user.id === uid;
}
const S = {
  session: null,
  user: null,
  profile: null,
  trader: null, // baris traders + trader_progress (null bila belum ada)
  prices: new Map(),
  cryptoPairs: [], // R99: registry pair Binance (crypto_pairs), dimuat sekali saat boot
  binanceWalletBalance: null, // R103b-fix11: totalWalletBalance Binance pemanggil (estimasi likuidasi cross; null = tak diketahui)
  binanceWalletBalanceAt: 0, // R103b-fix11: stempel ms pengambilan saldo (cache 5 menit)
  prevPrices: new Map(), // R37b: harga SEBELUM gerakan terakhir per pair (sticky; pembanding panah ticker; kosong = tanpa panah)
  view: 'home',
  officeTab: 'ALL',
  officeTraderTab: 'sinyal', // R114: 'posting' | 'sinyal' | 'profil' | 'statistik'
  traderProfileTab: 'sinyal',
  traderProfileFilter: 'ALL',
  traderProfileId: null,
  traderProfileFrom: 'search',
  traderProfileRange: 'ALL',
  traderProfileCustom: { from: '', to: '' },
  monthYear: null, // R29: tahun terpilih tabel Profit Per Month (null = default: tahun terbaru berdata)
  chartYear: null, // R51: tahun terpilih grafik Akumulasi profit (null = default: tahun terbaru berdata)
  chartPoint: null, // R51/R93: indeks trade terpilih di grafik tahun berjalan (null = trade terakhir)
  officeRange: 'ALL',
  officeCustom: { from: '', to: '' },
  walletTab: 'tx',
  walletRange: 'ALL',
  walletCustom: { from: '', to: '' },
  secPage: null, // sub-halaman Kata sandi: null | 'pw' | 'email'
  acctPage: null, // R41: sub-halaman Akun: null | 'name' | 'follower' | 'trader'
  profileSub: null, // R25: sub-halaman Profil: null | 'kyc' | 'detail'
  walletState: null, // R117: keadaan wallet terdaftar dari server (null = belum dimuat)
  walletLoading: false,
  walletError: false,
  walletAddOpen: false,
  walletCodeAction: null, // R142: {kind:'add'|'remove'|'unfreeze', walletId} form kode fokus
  pay: null, // R128: dialog bayar {traderId, loading, error, state, useDompet, busy, expired}
  dompet: null, // R128: keadaan dompet dari get_my_dompet
  dompetLoading: false,
  dompetError: false,
  wdState: null, // R150: keadaan penarikan dari get_my_withdrawal_state
  wdAdmin: null, // R150: antrean + riwayat dari get_admin_withdrawals
  wdAdminLoading: false,
  wdAdminError: false,
  wdHot: null, // R150: saldo hot wallet dari withdrawal-send check
  followFilter: 'ALL',
  copyFilter: 'ACTIVE', // R116: chip subtab Salinan - 'ACTIVE' | 'HISTORY'
  followerTab: 'signals', // R114: sub-menu Follower - 'signals' | 'copies' | 'auto' (R104c) | 'binance'
  followerRange: 'ALL', // filter tanggal Riwayat salinan (subtab Salinan)
  followerCustom: { from: '', to: '' },
  dateFilterOpen: '',
  dateFilterDraft: null,
  searchQuery: '',
  searchSort: 'wr',
  searchTab: 'traders',
  searchFilters: { q: '', pair: 'ALL', topPair: 'ALL', sort: 'wr', wrMin: '0', rrMin: '0', pfMin: '0', levelMin: '1', price: 'all', rfMin: '0' },
  searchDraft: null,
  searchPfHidden: 0,
  feedFilter: { pair: 'ALL', status: 'ALL' },
  guideSub: null, // R30: sub-halaman Panduan: null = daftar, id = detail seksi
  helpGuideTab: 'guide', // sub-tab tampilan gabungan: 'guide' | 'help'
  editingId: null,
  editingVersion: null,
  homeSignals: [],
  mySignals: [],
  traderSignals: [],
  traders: [],
  allSignals: [],
  allSignalsLoaded: false,
  demoIds: new Set(),
  notifs: [],
  notifOpen: false,
  myFollows: [],
  myCopies: [],
  mySubs: [],
  boardPage: 1,
  boardPeriod: 'ALL', // R136 filter periode Peringkat
  settingsSub: null,
  // R41: wadah pemilik sub-halaman Pengaturan yang sedang terbuka:
  // 'settings' (daftar Pengaturan) atau 'profile' (menu Profil, tempat
  // Tampilan/Notifikasi/Bahasa pindah). Menentukan tujuan tombol kembali.
  settingsOrigin: 'settings',
  authMode: 'login',
  authScreen: 'login', // Ronde 63: layar auth ('login' | 'forgot' | 'sent' | 'reset' | 'resetDone')
  recoveryExchangePending: false,
  pendingRecovery: null, // R177: token recovery menunggu konfirmasi identitas; belum ditukar jadi sesi. // Ronde 67: boot sedang menukar token recovery jadi sesi (setSession/exchangeCodeForSession); handleSession menunda enterRecovery(null) selama flag ini true supaya layar reset tidak sempat dirender tidak valid.
  resetEmail: '', // Ronde 63 (amandemen): email yang dikirimi link reset (layar sent + backoff)
  followerCounts: {},
  copiedIds: new Set(),
  copiesLoaded: false, // R83 Q1(c): data salinan selesai dimuat (tombol Salin disembunyikan sampai true)
  binanceConnected: null, // R103a: status koneksi Binance (true/false; null = belum diketahui). Dipakai label status salinan ("menunggu pengiriman" vs "manual").
  followsLoaded: false, // R83 Q1(c): data ikutan selesai dimuat (tombol Ikuti disembunyikan sampai true)
  usernameUI: { trader: { draft: '', res: null, pending: null, timer: null }, follower: { draft: '', res: null, pending: null, timer: null } },
  photoDraft: { profile: false, trader: false },
  photoUploadDraft: { profile: null, trader: null }, // File foto yang di-stage (belum diunggah)
  photoUploadPreview: { profile: '', trader: '' }, // object URL pratinjau foto staged
  kycFlow: { step: 1, name: '', ktpAttached: false },
  reports: [],
  reportsLoading: false,
  adminReports: null,
  adminReportsLoading: false,
  adminRoles: null,
  adminRolesLoading: false,
  adminRoleForm: null, // R191 revisi5: null | { username, role, edit }
  adminRole: null, // R191: 'head' | 'finance' | 'moderation' | null
  adminUsername: null, // R193: username admin tersendiri
  adminUsernameCustom: false, // R195: sudah dibuat sendiri, terkunci
  adminRoleLoaded: false,
  adminTab: 'withdraw', // R191: 'withdraw' | 'reports' | 'roles' | 'audit'
  adminAudit: null,
  adminAuditLoading: false,
  adminAuditError: false,
};

// ---------------------------------------------------------------- util ---
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
// R110: Enter pada kartu/baris yang bisa diklik = klik (satu sumber
// untuk notifikasi, kartu sinyal, dan kartu trader).
function onEnterKey(el, fn) {
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') fn(); });
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const usdFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export function fmtUsd(n) { return usdFmt.format(Number(n) || 0); }
// R101-fix3: USD format Indonesia (koma desimal) untuk tabel Statistik Saya,
// mengikuti screenshot user ("-$381,28"). Hanya tanda minus, tanpa plus,
// mengikuti konvensi tanda fmtUsd. fmtUsd (en-US) tetap dipakai kartu
// saldo dan tempat lain.
function fmtUsdId(n) {
  const v = Number(n) || 0;
  return (v < 0 ? '-' : '') + '$' + Math.abs(v).toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function fmtNum(n, d = 2) {
  return (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtR(n) {
  // B1-15: buang nol di belakang koma + pemisah desimal sesuai bahasa
  // (prototipe): ID "+2R" / "+2,5R", EN "+2R" / "+2.5R".
  const v = Number(n) || 0;
  const s = v.toFixed(1).replace(/\.0$/, '');
  return (v > 0 ? '+' : '') + ds(s) + 'R';
}
export function fmtDate(iso) {
  try {
    return new Intl.DateTimeFormat(getLang() === 'en' ? 'en-US' : 'id-ID', {
      day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date(iso));
  } catch (e) { return String(iso || ''); }
}
export function fmtExpiry(expiresAt) {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return t('expired');
  const mins = Math.floor(ms / 60000);
  if (mins >= 1440) return t('expiresIn', { txt: t('days', { n: Math.floor(mins / 1440) }) });
  if (mins >= 60) return t('expiresIn', { txt: t('hours', { n: Math.floor(mins / 60) }) });
  return t('expiresIn', { txt: t('mins', { n: Math.max(1, mins) }) });
}
// Waktu relatif seperti prototipe ("9 mnt lalu" / "2 jam lalu" / "3 hari lalu").
export function fmtRel(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return '';
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return t('agoMin', { n: Math.max(1, mins) });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t('agoHour', { n: hours });
  return t('agoDay', { n: Math.floor(hours / 24) });
}
// R ringkas seperti prototipe: +2R, -1R, +2,5R (tanpa nol di belakang).
function fmtRShort(r) {
  const v = Number(r) || 0;
  const s = Math.abs(v).toFixed(2).replace(/\.?0+$/, '');
  return (v > 0 ? '+' : v < 0 ? '-' : '') + ds(s) + 'R';
}
// Pemisah desimal sesuai bahasa (D38): ID memakai koma, EN titik.
function ds(x) {
  const str = String(x);
  return getLang() === 'en' ? str : str.replace('.', ',');
}
// USD bulat bertanda seperti prototipe: +$31, -$31.
function fmtUsd0(n) {
  const v = Number(n) || 0;
  const s = '$' + Math.abs(Math.round(v)).toLocaleString('en-US');
  return (v > 0 ? '+' : v < 0 ? '-' : '') + s;
}
// USD tabel pangkat seperti prototipe: tanpa desimal, pemisah ribuan
// mengikuti bahasa — "$10.000" (ID) / "$10,000" (EN).
function fmtUsdTable(n) {
  return '$' + Math.round(Number(n) || 0).toLocaleString(getLang() === 'en' ? 'en-US' : 'id-ID');
}
// R113: harga langganan tampil USDT saja (keputusan user 2026-12-11),
// menggantikan tampilan IDR kurs tetap ronde 75. Nilai tersimpan di
// subscription_price_usd adalah jumlah USDT-nya langsung.
function fmtUsdtPrice(usd) {
  const v = Number(usd) || 0;
  const s = Number.isInteger(v) ? String(v) : ds(v.toFixed(2));
  return '$' + s + ' USDT';
}
// Poin bertanda seperti prototipe: +428 poin, -31 poin (R99: pips -> poin).
function fmtPointsSigned(n) {
  const v = Math.round(Number(n) || 0);
  return (v > 0 ? '+' : v < 0 ? '-' : '') + Math.abs(v) + ' ' + t('pointsUnit');
}
// ---- filter tanggal (Riwayat): preset + rentang kustom -----------------
function withinHistRange(ts, key, custom) {
  if (!key || key === 'ALL') return true;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  const startOf = (dt) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
  const endOf = (dt) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 23, 59, 59, 999);
  const today = startOf(now);
  let from = null, to = null;
  if (key === 'TODAY') { from = today; to = endOf(now); }
  else if (key === 'YESTERDAY') { from = new Date(today.getTime() - 86400000); to = new Date(today.getTime() - 1); }
  else if (key === 'LAST7') { from = new Date(today.getTime() - 6 * 86400000); to = endOf(now); }
  else if (key === 'LAST30') { from = new Date(today.getTime() - 29 * 86400000); to = endOf(now); }
  else if (key === 'THISMONTH') { from = new Date(now.getFullYear(), now.getMonth(), 1); to = endOf(now); }
  else if (key === 'LASTMONTH') { from = new Date(now.getFullYear(), now.getMonth() - 1, 1); to = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, -1); }
  else if (key === 'CUSTOM' && custom?.from && custom?.to) {
    from = startOf(new Date(custom.from + 'T00:00:00'));
    to = endOf(new Date(custom.to + 'T00:00:00'));
  } else return true;
  return d >= from && d <= to;
}
function rangeLabel(range, key) {
  const map = { TODAY: 'dfPresetToday', YESTERDAY: 'dfPresetYesterday', LAST7: 'dfPresetLast7', LAST30: 'dfPresetLast30', THISMONTH: 'dfPresetThisMonth', LASTMONTH: 'dfPresetLastMonth', CUSTOM: 'dfPresetCustom' };
  if (range === 'CUSTOM') {
    const c = key === 'office' ? S.officeCustom : key === 'wallet' ? S.walletCustom : key === 'follower' ? S.followerCustom : S.traderProfileCustom;
    return `${c.from || '…'} – ${c.to || '…'}`;
  }
  return t(map[range] || 'dfPresetAll');
}
function dateFilterBarHtml(key) {
  const range = key === 'office' ? S.officeRange : key === 'wallet' ? S.walletRange : key === 'follower' ? S.followerRange : S.traderProfileRange;
  const open = S.dateFilterOpen === key;
  const label = range === 'ALL' ? t('dateFilterBtn') : rangeLabel(range, key);
  return `<span class="df-wrap"><button class="date-filter-btn" type="button" data-df="${key}">${esc(label)} ${ICONS.chevD}</button>`
    + (open ? dateFilterPopupHtml(key) : '') + `</span>`;
}
function monthGridHtml(y, m, from, to) {
  const today = new Date();
  const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const first = new Date(y, m, 1);
  const offset = (first.getDay() + 6) % 7; // Senin pertama
  const daysIn = new Date(y, m + 1, 0).getDate();
  const wd = getLang() === 'id'
    ? ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min']
    : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const monthName = first.toLocaleDateString(getLang() === 'id' ? 'id-ID' : 'en-US', { month: 'long', year: 'numeric' });
  let cells = wd.map((w) => `<span class="df-wd">${w}</span>`).join('');
  for (let i = 0; i < offset; i++) cells += '<span class="df-day empty"></span>';
  for (let d = 1; d <= daysIn; d++) {
    const iso = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const future = iso > todayStr;
    const cls = ['df-day'];
    if (iso === from) cls.push('start');
    if (iso === to) cls.push('end');
    if (from && to && iso > from && iso < to) cls.push('inrange');
    if (iso === todayStr) cls.push('today');
    if (future) cls.push('future');
    cells += future
      ? `<span class="${cls.join(' ')}" aria-disabled="true">${d}</span>`
      : `<button class="${cls.join(' ')}" type="button" data-df-day="${iso}">${d}</button>`;
  }
  return `<div class="df-cal"><div class="df-cal-head"><button class="btn" type="button" data-df-nav="-1" aria-label="${esc(t('dfPrevMonth'))}">${ICONS.chevL}</button><span>${esc(monthName)}</span><button class="btn" type="button" data-df-nav="1" aria-label="${esc(t('dfNextMonth'))}">${ICONS.chevR}</button></div><div class="df-grid">${cells}</div></div>`;
}
function dateFilterPopupHtml(key) {
  const range = key === 'office' ? S.officeRange : key === 'wallet' ? S.walletRange : key === 'follower' ? S.followerRange : S.traderProfileRange;
  const custom = key === 'office' ? S.officeCustom : key === 'wallet' ? S.walletCustom : key === 'follower' ? S.followerCustom : S.traderProfileCustom;
  const draft = S.dateFilterDraft || { range, from: custom.from || '', to: custom.to || '' };
  const presets = ['ALL', 'TODAY', 'YESTERDAY', 'LAST7', 'LAST30', 'THISMONTH', 'LASTMONTH', 'CUSTOM'];
  const presetKey = { ALL: 'dfPresetAll', TODAY: 'dfPresetToday', YESTERDAY: 'dfPresetYesterday', LAST7: 'dfPresetLast7', LAST30: 'dfPresetLast30', THISMONTH: 'dfPresetThisMonth', LASTMONTH: 'dfPresetLastMonth', CUSTOM: 'dfPresetCustom' };
  const chips = presets.map((p) => `<button class="df-preset${draft.range === p ? ' on' : ''}" type="button" data-df-preset="${p}" data-df-key="${key}">${esc(t(presetKey[p]))}</button>`).join('');
  const cal = draft.range === 'CUSTOM'
    ? monthGridHtml(draft.viewY, draft.viewM, draft.from, draft.to) : '';
  return `<div class="df-popup"><div class="df-presets">${chips}</div>${cal}`
    + `<div class="df-foot"><button class="btn primary" type="button" data-df-apply="${key}">${esc(t('dateFilterApply'))}</button>`
    + `<button class="btn compact" type="button" data-df-cancel="${key}">${esc(t('dateFilterCancel'))}</button></div></div>`;
}
function bindDateFilter(root, key, onChange) {
  $$('[data-df]', root).forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (S.dateFilterOpen === key) { S.dateFilterOpen = ''; S.dateFilterDraft = null; }
      else {
        S.dateFilterOpen = key;
        const range = key === 'office' ? S.officeRange : key === 'wallet' ? S.walletRange : key === 'follower' ? S.followerRange : S.traderProfileRange;
        const custom = key === 'office' ? S.officeCustom : key === 'wallet' ? S.walletCustom : key === 'follower' ? S.followerCustom : S.traderProfileCustom;
        const base = custom.from ? new Date(custom.from + 'T00:00:00') : new Date();
        S.dateFilterDraft = { range, from: custom.from || '', to: custom.to || '', viewY: base.getFullYear(), viewM: base.getMonth() };
      }
      onChange();
    });
  });
  $$('[data-df-preset]', root).forEach((b) => {
    b.addEventListener('click', () => {
      if (S.dateFilterDraft) S.dateFilterDraft.range = b.dataset.dfPreset;
      onChange();
    });
  });
  $$('[data-df-day]', root).forEach((b) => {
    b.addEventListener('click', () => {
      const d = S.dateFilterDraft;
      if (!d) return;
      const iso = b.dataset.dfDay;
      if (!d.from || (d.from && d.to)) { d.from = iso; d.to = ''; }
      else if (iso >= d.from) { d.to = iso; }
      else { d.from = iso; }
      onChange();
    });
  });
  $$('[data-df-nav]', root).forEach((b) => {
    b.addEventListener('click', () => {
      const d = S.dateFilterDraft;
      if (!d) return;
      const n = new Date(d.viewY, d.viewM + Number(b.dataset.dfNav), 1);
      d.viewY = n.getFullYear();
      d.viewM = n.getMonth();
      onChange();
    });
  });
  $$('[data-df-apply]', root).forEach((b) => {
    b.addEventListener('click', () => {
      const d = S.dateFilterDraft;
      if (d) {
        if (key === 'office') { S.officeRange = d.range; if (d.range === 'CUSTOM') S.officeCustom = { from: d.from, to: d.to }; }
        else if (key === 'wallet') { S.walletRange = d.range; if (d.range === 'CUSTOM') S.walletCustom = { from: d.from, to: d.to }; }
        else if (key === 'follower') { S.followerRange = d.range; if (d.range === 'CUSTOM') S.followerCustom = { from: d.from, to: d.to }; }
        else { S.traderProfileRange = d.range; if (d.range === 'CUSTOM') S.traderProfileCustom = { from: d.from, to: d.to }; }
      }
      S.dateFilterOpen = ''; S.dateFilterDraft = null;
      onChange();
    });
  });
  $$('[data-df-cancel]', root).forEach((b) => {
    b.addEventListener('click', () => { S.dateFilterOpen = ''; S.dateFilterDraft = null; onChange(); });
  });
}

// Embed PostgREST bisa objek (relasi to-one) — normalisasi defensif.
// Bila sinyal datang tanpa embed traders (mis. dari listAllSignals),
// cari namanya di daftar trader yang sudah dimuat.
function one(x) { return Array.isArray(x) ? x[0] : x; }
function traderOf(sig) {
  // S.traders diutamakan: data segar (diperbarui refreshTraders() setelah
  // ganti foto/identitas) dan memuat trader_avatar_url. Embed dipakai
  // hanya bila trader belum ada di S.traders (mis. jalur /v/).
  const fromList = S.traders.find((x) => x.profile_id === sig.trader_id);
  if (fromList) return fromList;
  const emb = one(sig.traders);
  return emb || {};
}
function progressOf(trader) { return one(trader?.trader_progress) || null; }
// Aturan ronde 5: di permukaan PUBLIK hanya tampil @username, bukan nama
// profil/display name. Username TRADER diambil dari tr.username
// (kolom traders.username, ronde 6b) — BUKAN dari profiles.username
// (itu username follower). Fallback ke display name hanya bila data
// benar-benar tanpa username (tidak boleh terjadi — migrasi 12 membuat
// traders.username NOT NULL).
function traderHandle(tr) {
  const un = tr?.username;
  if (un) return '@' + un;
  return tr?.trader_display_name || t('noName');
}
// R110: level dari baris progress (satu sumber; dulu idiom yang sama
// ditempel di 10 tempat + levelOfSignal).
function levelOfProgress(p) {
  return p ? Number(p.level) || 1 : 1;
}
function levelOfSignal(sig) {
  return levelOfProgress(progressOf(traderOf(sig)));
}
// Harga langganan trader (USD; null/0 = gratis). Diambil dari daftar
// trader yang dimuat (bukan embed sinyal — embed tidak membawa harga).
function subPriceOfTrader(traderId) {
  const tr = S.traders.find((x) => x.profile_id === traderId);
  if (!tr) return null;
  const v = tr.subscription_price_usd;
  return (v === null || v === undefined) ? 0 : Number(v);
}
// R175: trader gratis = tanpa harga, atau di bawah Level 5 bukan demo
// (sinyalnya gratis walau harga lama terpasang). Cermin subscribe_free
// sql/89 dan gerbang berbayar paid_subscription_check sql/70.
function isFreeTrader(traderId) {
  const price = subPriceOfTrader(traderId);
  if (price === null) return false;
  if (!(price > 0)) return true;
  if (isDemo(traderId)) return false;
  const tr = S.traders.find((x) => x.profile_id === traderId);
  return levelOfProgress(progressOf(tr)) < PAY_GATE_LEVEL;
}
// R130: satu sumber langganan aktif, cermin has_active_subscription
// server: status active DAN ends_at belum lewat (status bisa basi).
// Label langganan diturunkan dari baris ini, bukan harga trader kini:
// harga bisa direstore kosong sesudah langganan berbayar aktif.
function isActiveSubscription(x) {
  return !!x && x.status === 'active' && !!x.ends_at
    && Date.parse(x.ends_at) > Date.now();
}
function activeSubscription(traderId) {
  return S.mySubs.find((x) => x.trader_id === traderId && isActiveSubscription(x)) || null;
}
function isSubscribedTo(traderId) {
  return !!activeSubscription(traderId);
}
// D02: hanya PENDING/AKTIF yang berbayar yang terkunci — WIN/LOSS selalu
// publik, trader gratis tidak pernah terkunci, pelanggan tidak terkunci.
function isLockedForMe(sig) {
  if (!sig) return false;
  if (S.user && sig.trader_id === S.user.id) return false; // sinyal sendiri
  if (sig.status !== 'PENDING' && sig.status !== 'AKTIF') return false; // Ronde 77: hanya PENDING/AKTIF yang bisa terkunci (cermin signal_locked_for sql/30)
  if (levelOfSignal(sig) < PAY_GATE_LEVEL) return false;
  const price = subPriceOfTrader(sig.trader_id);
  if (price === null) return false; // harga belum diketahui — jangan kunci
  if (!(price > 0)) return false;
  return !isSubscribedTo(sig.trader_id);
}
// R61: jaring pengaman server — view signals_public mengembalikan entry
// NULL untuk sinyal terkunci. Entry NULL pada sinyal terbuka = terkunci
// menurut server, jadi perlakukan sebagai terkunci walau isLockedForMe
// belum bisa memutuskan (mis. S.traders belum termuat saat feed pertama
// dirender — tanpa ini kartu sempat menampilkan "0.00" karena fmtNum(null)).
function isLockedOrHidden(sig) {
  if (isLockedForMe(sig)) return true;
  return !!sig && sig.entry == null
    && (sig.status === 'PENDING' || sig.status === 'AKTIF');
}
// Ronde 84: kunci riwayat: CANCELLED/EXPIRED bekas PENDING berbayar
// tetap terkunci bagi non-subscriber (bukan disembunyikan, keputusan
// user 2026-11-29). Memakai ulang syarat isLockedForMe (level + harga +
// langganan) tanpa gerbang status PENDING/AKTIF; hanya dipakai di
// journalRowHtml + openSignalDetail untuk status CANCELLED/EXPIRED.
// JANGAN ubah isLockedForMe/isLockedOrHidden global.
function isHistoryLockedForMe(sig) {
  if (!sig) return false;
  if (S.user && sig.trader_id === S.user.id) return false; // sinyal sendiri
  if (sig.status !== 'CANCELLED' && sig.status !== 'EXPIRED') return false;
  // Jaring pengaman (cermin isLockedOrHidden): entry NULL hanya dari
  // redaksi view, sinyal teredaksi = terkunci walau S.traders belum termuat.
  if (sig.entry == null) return true;
  if (levelOfSignal(sig) < PAY_GATE_LEVEL) return false;
  const price = subPriceOfTrader(sig.trader_id);
  if (price === null) return false; // harga belum diketahui, jangan kunci
  if (!(price > 0)) return false;
  return !isSubscribedTo(sig.trader_id);
}
function lockedDescFor(traderId, priceOverride) {
  // Ronde 76: priceOverride dipakai jalur /v/, karena S.traders tidak
  // dimuat di sana; harga diambil dari embed traders sinyal itu.
  const price = (priceOverride !== undefined && priceOverride !== null) ? priceOverride : subPriceOfTrader(traderId);
  return t('lockedSignalDesc', { price: price ? fmtUsdtPrice(price) + t('perMonth') : t('profFree') });
}
// D08: tombol Ikuti / Langganan (struktur prototipe). Ikuti = Fase 5 dan
// Langganan = fase pembayaran — keduanya menampilkan aksi jujur "menyusul",
// bukan fungsi palsu.
function isFollowing(traderId) {
  return S.myFollows.some((x) => x.trader_id === traderId);
}
function followBtnHtml(traderId) {
  if (S.adminRole) return ''; // R193: akun admin bukan follower
  if (S.user && traderId === S.user.id) return '';
  // R83 Q1(c): tombol Ikuti disembunyikan sampai data ikutan selesai dimuat.
  if (!S.followsLoaded) return '';
  const followed = isFollowing(traderId);
  return `<button class="btn${followed ? ' active' : ''}" type="button" data-follow="${esc(traderId)}" aria-pressed="${followed}">${esc(followed ? t('followed') : t('follow'))}</button>`;
}
function subscribeBtnHtml(traderId) {
  if (S.adminRole) return ''; // R193: akun admin tidak berlangganan
  if (S.user && traderId === S.user.id) return '';
  // R130: sudah berlangganan aktif (berbayar maupun gratis) labelnya
  // Berlangganan, bukan Langganan Gratis/harga kini. Klik tetap jalur
  // perpanjang yang ada untuk langganan berbayar.
  if (activeSubscription(traderId)) {
    return `<button class="btn active" type="button" data-subscribe="${esc(traderId)}" aria-pressed="true">${esc(t('subscribed'))}</button>`;
  }
  const price = subPriceOfTrader(traderId);
  const label = price > 0 && !isFreeTrader(traderId)
    ? `${esc(t('subscribe'))} · ${esc(fmtUsdtPrice(price))}${esc(t('perMonth'))}`
    : `${esc(t('subscribe'))} · ${esc(t('profFree'))}`;
  return `<button class="btn" type="button" data-subscribe="${esc(traderId)}">${label}</button>`;
}
function subBadgeHtml(traderId) {
  if (activeSubscription(traderId)) {
    return `<span class="subbadge">${esc(t('subscribed'))}</span>`;
  }
  const price = subPriceOfTrader(traderId);
  return price > 0 && !isFreeTrader(traderId)
    ? `<span class="subbadge">${esc(t('subscribe'))} ${esc(fmtUsdtPrice(price))}${esc(t('perMonth'))}</span>`
    : `<span class="subbadge free">${esc(t('profFree'))}</span>`;
}
// Ronde 8b (a): perbarui SEMUA tombol Ikuti untuk trader yang sama di
// seluruh tampilan (feed, Cari, Peringkat, profil trader, Diikuti) —
// bukan hanya tombol yang diklik — supaya label tidak basi.
// R175: perbarui semua tombol Langganan trader yang sama sesudah
// langganan gratis aktif, cermin paintFollowButtons.
function paintSubscribeButtons(traderId) {
  const subbed = !!activeSubscription(traderId);
  $$(`[data-subscribe="${CSS.escape(traderId)}"]`).forEach((b) => {
    if (!subbed) return;
    b.classList.add('active');
    b.textContent = t('subscribed');
    b.setAttribute('aria-pressed', 'true');
  });
}
function paintFollowButtons(traderId) {
  const followed = isFollowing(traderId);
  $$(`[data-follow="${CSS.escape(traderId)}"]`).forEach((b) => {
    b.classList.toggle('active', followed);
    b.textContent = followed ? t('followed') : t('follow');
    b.setAttribute('aria-pressed', String(followed));
  });
}
// Ronde 8b (b): muat ulang jumlah pengikut trader dari DB lalu perbarui
// semua tampilannya (kartu Cari .fol + halaman profil #tp-followers).
async function paintFollowerCount(traderId) {
  try { S.followerCounts[traderId] = await api.countFollowers(traderId); } catch (e) { return; }
  const txt = t('followersCount', { n: S.followerCounts[traderId] });
  $$(`.tcard[data-trader="${CSS.escape(traderId)}"] .fol`).forEach((el) => { el.textContent = txt; });
  const tp = $('#tp-followers');
  if (tp) tp.textContent = txt;
}

// Ronde 26: tulis ulang SEMUA angka pengikut yang sedang tampil dari
// S.followerCounts (tanpa query baru) — dipakai sesudah hitungan dimuat
// ulang, supaya kartu yang ter-paint dari cache lama ikut benar. Kunci yang
// tidak ada (gagal dimuat) tampil "—", bukan angka basi.
function paintAllFollowerCounts() {
  $$('.tcard[data-trader] .fol').forEach((el) => {
    const card = el.closest('.tcard');
    const id = card && card.dataset.trader;
    const n = id ? S.followerCounts[id] : undefined;
    el.textContent = n === undefined ? '—' : t('followersCount', { n });
  });
}

// Ronde 26: muat ulang hitungan dari DB lalu cat ulang tampilannya. Dipanggil
// otomatis bila daftar menampilkan "—" (hitungan belum diketahui) — mis.
// sesudah kegagalan sesaat — supaya angka pulih sendiri tanpa perlu
// buka-tutup menu. Dibatasi 1×/10 detik supaya tidak membanjiri DB saat
// filter sering berubah; paintAll hanya mengubah teks, bukan re-render.
let __folRefreshLast = 0;
let __folRefreshRunning = false;
async function refreshFollowerCounts() {
  if (__folRefreshRunning) return;
  const now = Date.now();
  if (now - __folRefreshLast < 10000) return;
  __folRefreshLast = now;
  __folRefreshRunning = true;
  try {
    const counts = await Promise.all(S.traders.map((tr) => api.countFollowers(tr.profile_id).catch(() => null)));
    S.traders.forEach((tr, i) => { if (counts[i] !== null && counts[i] !== undefined) S.followerCounts[tr.profile_id] = counts[i]; });
    paintAllFollowerCounts();
  } finally { __folRefreshRunning = false; }
}
// Ronde 8b (a): perbarui SEMUA tombol Salin untuk sinyal yang sama di
// seluruh tampilan (feed, Trader/Follower) — bukan hanya yang diklik.
function paintCopyButtons(signalId) {
  const copied = S.copiedIds.has(signalId);
  $$(`[data-act="copy"][data-sig="${CSS.escape(signalId)}"]`).forEach((b) => {
    b.innerHTML = (copied ? ICONS.check + ' ' : ICONS.copy + ' ') + t(copied ? 'copied' : 'copySignal');
  });
}
// Ronde 69: gerbang username follower sebelum follow.
// Membuka form buat username follower (komponen bersama) di overlay.
// Mengembalikan true bila username (baru) dibuat, follow boleh
// dilanjutkan pemanggil, atau false bila overlay ditutup tanpa
// username dibuat (batal, tidak ada follow).
// Tutup dari jalur mana pun (tombol Tutup / backdrop / Escape) terdeteksi
// lewat MutationObserver pada class #overlay, menutup lubang Promise
// menggantung seperti di confirmDialog (di sana tidak berbahaya karena
// tidak ada tombol yang menunggu; di sini tombol Follow menunggu, jadi
// lubang itu harus ditutup).
function ensureFollowerUsername() {
  return new Promise((resolve) => {
    if (S.profile?.username) { resolve(true); return; }
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      obs.disconnect();
      resolve(v);
    };
    const obs = new MutationObserver(() => {
      const ov = $('#overlay');
      if (ov && !ov.classList.contains('open')) finish(false);
    });
    obs.observe($('#overlay'), { attributes: true, attributeFilter: ['class'] });
    // Reset state form follower (seperti openAcctEdit) supaya draft basi
    // dari halaman Akun tidak bocor ke overlay.
    const ui = S.usernameUI.follower;
    clearTimeout(ui.timer);
    ui.draft = '';
    ui.res = null;
    ui.pending = null;
    const renderGate = () => {
      // Username sudah dibuat (sukses konfirmasi + refreshIdentity):
      // tutup gerbang, follow boleh dilanjutkan pemanggil.
      if (S.profile?.username) { closeOverlay(); finish(true); return; }
      openOverlay(`<div class="overlay-head"><h2>${esc(t('usernameFollowerLbl'))}</h2><span class="spacer"></span>${iconBtnHtml('id="ov-close2"', ICONS.x, t('close'))}</div>${usernameFormHtml('follower')}`);
      $('#ov-close2').onclick = closeOverlay;
      bindUsernameForm($('#overlay-sheet'), 'follower', renderGate);
      // Fokus ke input supaya pengguna bisa langsung mengetik
      // (openOverlay memfokus tombol Tutup dulu).
      const input = $('#overlay-sheet [data-username-input="follower"]');
      if (input) input.focus();
    };
    renderGate();
  });
}
function bindFollowSubscribe(root) {
  $$('[data-follow]', root).forEach((b) => {
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const traderId = b.dataset.follow;
      const followed = isFollowing(traderId);
      if (!setBtnBusy(b, true)) return;
      try {
        if (followed) {
          await api.unfollowTrader(S.user.id, traderId);
        } else {
          // Ronde 69: follow mensyaratkan username follower (seperti
          // posting mensyaratkan username trader). Tanpa username, buka
          // gerbang buat username (overlay, komponen bersama); follow
          // yang diminta diselesaikan sesudah username dibuat. Batal =
          // tidak ada follow.
          if (!S.profile?.username) {
            const ok = await ensureFollowerUsername();
            if (!ok) return;
          }
          await api.followTrader(S.user.id, traderId);
        }
        // Muat ulang daftar ikutan agar semua tampilan (tab Diikuti di
        // Cari, tombol) konsisten.
        try { S.myFollows = await api.listMyFollows(S.user.id); } catch (err) { /* abaikan */ }
        const nowFollowed = isFollowing(traderId);
        paintFollowButtons(traderId);
        await paintFollowerCount(traderId);
        const name = traderHandle(traderOf({ trader_id: traderId }));
        toast(t(nowFollowed ? 'toastFollowed' : 'toastUnfollowed', { name }));
        // R25: segarkan "Sinyal dari trader yang kamu ikuti" bila halaman
        // menu Follower sedang dibuka (tanpa reload).
        if (S.view === 'office-follower') renderOfficeFollowerTab();
      } catch (err) {
        // Ronde 69: penolakan server 42501 = gerbang username follower
        // (trigger guard_follow_requires_username), tampilkan alasan
        // yang sebenarnya, bukan galat jaringan generik.
        if (err && err.code === '42501') toast(t('usernameWarnFollower'), true);
        else toastNetwork();
      } finally {
        setBtnBusy(b, false);
      }
    });
  });
  $$('[data-subscribe]', root).forEach((b) => {
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const traderId = b.dataset.subscribe;
      // R128: langganan berbayar membuka dialog tiket/dompet.
      // R175: trader gratis langsung berlangganan gratis lewat
      // subscribe_free, jalan masuk Auto Salin.
      const sub = activeSubscription(traderId);
      // R130: langganan gratis aktif tidak perlu diperpanjang. Langganan
      // berbayar aktif tetap masuk dialog perpanjang walau harga kini
      // kosong; server yang menjelaskan keadaan penjualan saat ini.
      if (sub && !(Number(sub.price_usd) > 0)) { toast(t('subscribed')); return; }
      if (!S.user) { toast(t('errNetwork'), true); return; }
      if (!S.profile?.username) {
        if (!setBtnBusy(b, true)) return;
        const ok = await ensureFollowerUsername();
        setBtnBusy(b, false);
        if (!ok) return;
      }
      if (!sub && isFreeTrader(traderId)) {
        if (!setBtnBusy(b, true)) return;
        try {
          const res = await api.subscribeFree(traderId);
          if (res && res.ok) {
            try { S.mySubs = await api.listMySubscriptions(S.user.id); } catch (err) { /* abaikan */ }
            toast(t('toastSubscribedFree'));
            loadNotifications();
            paintSubscribeButtons(traderId);
          } else {
            toast((res && res.message) || t('errNetwork'), true);
          }
        } catch (err) {
          toastNetwork();
        } finally {
          setBtnBusy(b, false);
        }
        return;
      }
      openPayDialog(traderId);
    });
  });
}

// ------------------------------------------------------- avatar & demo ---
// Palet avatar prototipe — warna deterministik dari id (bukan data palsu).
const AVATAR_COLORS = ['#444f55', '#0c6e63', '#7c4dbd', '#b3541e', '#2b5ea7', '#8a6d1d', '#5b7a3a', '#c2185b'];
function avatarColor(id) {
  const s = String(id || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
}
function initialOf(name) {
  // Abaikan '@' di depan handle supaya avatar "@demo_gamma" berhuruf "D".
  const s = String(name || '?').trim().replace(/^@/, '');
  return (s.charAt(0) || '?').toUpperCase();
}
function avatarHtml(name, id, sizeCls = 'avatar-sm') {
  return `<span class="avatar ${sizeCls}" style="background:${avatarColor(id)}" aria-hidden="true">${esc(initialOf(name))}</span>`;
}
function isDemo(traderId) {
  return S.demoIds.has(traderId);
}
function demoBadge(traderId) {
  return isDemo(traderId) ? ` <span class="pill demo">${esc(t('demoBadge'))}</span>` : '';
}
// R109: lencana Terverifikasi = segel bergerigi sky di sebelah username,
// tanpa teks. Satu-satunya sumber kebenaran bentuk lencana (dipakai semua
// permukaan); path segel disalin dari preview (12 tonjolan, pusat 12,12).
function verifiedBadge(level) {
  if (level < PAY_GATE_LEVEL) return '';
  return `<svg class="vbadge" role="img" aria-label="Terverifikasi" viewBox="0 0 24 24"><path d="M21.70 12.00 Q22.72 14.87 20.40 16.85 Q19.85 19.85 16.85 20.40 Q14.87 22.72 12.00 21.70 Q9.13 22.72 7.15 20.40 Q4.15 19.85 3.60 16.85 Q1.28 14.87 2.30 12.00 Q1.28 9.13 3.60 7.15 Q4.15 4.15 7.15 3.60 Q9.13 1.28 12.00 2.30 Q14.87 1.28 16.85 3.60 Q19.85 4.15 20.40 7.15 Q22.72 9.13 21.70 12.00 Z" fill="#38BDF8"/><path d="M8.4 12.3 L10.9 14.8 L15.8 9.6" fill="none" stroke="#fff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
// R110: satu sumber label duplikat "Mirip sinyal @username" (dulu
// ditempel mentah di kartu, overlay detail, jurnal, dan /v/).
// Ronde 96: pakai duplicate_of_username dari view bila ada (asli bisa
// tidak ada di cache lokal); fallback lookup lama bila kolom kosong.
function dupFlagHtml(sig) {
  if (!sig.duplicate_flagged || !sig.duplicate_of) return '';
  const orig = findSignal(sig.duplicate_of);
  const origName = sig.duplicate_of_username ? '@' + sig.duplicate_of_username : (orig ? traderHandle(traderOf(orig)) : '');
  return `<div class="dup-flag">${esc(t('dupFlag', { name: origName }))}</div>`;
}

// ------------------------------------------------------------- statistik ---
// Cache sinyal ringan untuk semua perhitungan statistik client-side.
async function ensureAllSignals() {
  if (S.allSignalsLoaded) return S.allSignals;
  try {
    S.allSignals = await api.listAllSignals();
    S.allSignalsLoaded = true;
  } catch (e) {
    // R104g: gagal ambil = nilai lama dipertahankan (pola G18/R83),
    // bukan dikosongkan. Mengosongkan di sini menghapus statistik +
    // daftar sinyal diikuti sampai muat ulang berikutnya, dan poll
    // harga 1 menit yang kini memakai pasangan
    // invalidateAllSignals/ensureAllSignals akan mengosongkannya
    // berulang tiap gangguan jaringan sesaat.
  }
  return S.allSignals;
}
// R12/F2: cache S.allSignals hanya dimuat sekali (ensureAllSignals).
// Setelah sinyal dibuat/diubah/dibatalkan, daftar (S.mySignals) dimuat
// ulang tapi cache ini TIDAK — statistik profil (statsForTrader) jadi
// basi (pernah tampil "2 TERBUKA" padahal daftar tinggal 1). Panggil
// helper ini di semua jalur mutasi sinyal agar muatan berikutnya segar.
function invalidateAllSignals() {
  S.allSignalsLoaded = false;
}
function signalsOfTrader(traderId) {
  return S.allSignals.filter((s) => s.trader_id === traderId);
}
function statsForTrader(traderId) {
  return computeStats(signalsOfTrader(traderId));
}
function topPairOf(traderId) {
  const counts = {};
  // Ronde 76: sinyal terkunci tidak dihitung, supaya filter topPair
  // tidak mengungkapkan pair yang diperdagangkan trader L5 berbayar.
  // Ronde 96: sinyal tertandai duplikat juga tidak dihitung.
  for (const s of signalsOfTrader(traderId)) { if (isLockedOrHidden(s)) continue; if (s.duplicate_flagged) continue; counts[s.pair] = (counts[s.pair] || 0) + 1; }
  let best = null;
  let bestN = 0;
  for (const [pair, n] of Object.entries(counts)) {
    if (n > bestN) { best = pair; bestN = n; }
  }
  return best;
}
function fmtRf(v) {
  if (v === null || v === undefined) return '—';
  if (v === Infinity) return '∞';
  return Number(v).toFixed(1) + 'x';
}
function fmtPf(v) {
  if (v === null || v === undefined) return '—';
  if (v === Infinity) return '∞';
  return Number(v).toFixed(2);
}
// ---------------------------------------------------------- notifikasi ---
function getNotifPrefs() {
  try {
    const v = JSON.parse(localStorage.getItem('ole-notif-prefs') || '{}');
    return {
      newSignal: v.newSignal !== false,
      tpSl: v.tpSl !== false,
      edited: v.edited !== false,
      expired: v.expired !== false,
      dup: v.dup !== false,
      sub: v.sub !== false,
    };
  } catch (e) {
    return { newSignal: true, tpSl: true, edited: true, expired: true, dup: true, sub: true };
  }
}
function saveNotifPrefs(prefs) {
  try { localStorage.setItem('ole-notif-prefs', JSON.stringify(prefs)); } catch (e) { /* abaikan */ }
}
// R175: toggle jenis benar menyaring panel + badge. Jenis keamanan
// dan uang (wallet, email, kata sandi, penarikan, order, reset)
// selalu tampil, tidak punya toggle.
const NOTIF_PREF_TYPES = {
  newSignal: ['new_signal', 'newsig'],
  tpSl: ['tp_sl', 'tpsl'],
  edited: ['signal_edited', 'editsig', 'signal_cancelled'],
  dup: ['dupflag', 'dup'],
  sub: ['subscription', 'subs', 'sub', 'auto_copy_ended'],
};
function visibleNotifs() {
  const prefs = getNotifPrefs();
  const hidden = new Set();
  Object.entries(NOTIF_PREF_TYPES).forEach(([key, types]) => {
    if (!prefs[key]) types.forEach((type) => hidden.add(type));
  });
  return S.notifs.filter((n) => !hidden.has(n.type));
}
async function loadNotifications() {
  if (!S.user) { S.notifs = []; return; }
  const uid = S.user.id;
  try {
    const rows = await api.listMyNotifications(uid);
    // R83: jangan tulis notifikasi pengguna lama bila sesi berganti di tengah fetch.
    if (!S.user || S.user.id !== uid) return;
    S.notifs = rows;
  } catch (e) {
    if (!S.user || S.user.id !== uid) return; // R83: nilai lama dipertahankan bila sesi sudah berganti (G18).
    // R83: gagal ambil = notifikasi lama dipertahankan, bukan dikosongkan (§7).
  }
  paintNotifBadge();
}
function paintNotifBadge() {
  // R38: DUA lonceng (sidebar web + strip atas HP) — kedua badge memakai
  // angka unread yang sama; selector #notif-badge saja akan membuat badge
  // HP tertinggal.
  const unread = visibleNotifs().filter((n) => !n.is_read).length;
  $$('.bellbadge').forEach((badge) => {
    badge.hidden = unread === 0;
    badge.textContent = String(unread);
  });
}
function notifTypeLabel(type) {
  const map = {
    newsig: 'notifTypeNewsig', new_signal: 'notifTypeNewsig',
    tpsl: 'notifTypeTpsl', tp_sl: 'notifTypeTpsl',
    subs: 'notifTypeSubs', sub: 'notifTypeSubs',
    reset: 'notifTypeReset',
    editsig: 'notifTypeEditsig', edited: 'notifTypeEditsig',
    signal_edited: 'notifTypeEditsig',
    signal_cancelled: 'notifTypeCancelled',
    dupflag: 'notifTypeDupflag', dup: 'notifTypeDupflag',
    expiry: 'notifTypeExpiry', expired: 'notifTypeExpiry',
    // R103c (Q17): label tag notifikasi order.
    order_sent: 'notifTypeOrderSent',
    order_failed: 'notifTypeOrderFailed',
    order_filled: 'notifTypeOrderFilled',
    order_tp: 'notifTypeOrderTp',
    order_sl: 'notifTypeOrderSl',
    // R103b-fix29: label tag notifikasi salinan macet.
    order_replace_stuck: 'notifTypeOrderReplaceStuck',
    // R117: notifikasi wallet terdaftar + beku.
    wallet_added: 'notifTypeWallet', wallet_removed: 'notifTypeWallet',
    wallet_frozen: 'notifTypeWallet', wallet_unfrozen: 'notifTypeWallet',
    wallet_unfreeze_scheduled: 'notifTypeWallet',
    wallet_unfreeze_cancelled: 'notifTypeWallet',
    email_changed: 'notifTypeEmail',
  };
  return t(map[type] || 'notifGeneric');
}
// R100: satu item notifikasi, dipakai panel lonceng dan rel Beranda.
function notifItemHtml(n) {
  return `<div class="notif-item${n.is_read ? '' : ' unread'}" data-notif="${esc(n.id)}" data-sig="${esc(n.signal_id || '')}" tabindex="0" role="button">`
    + (n.is_read ? '' : '<span class="ndot" aria-hidden="true"></span>')
    + `<div class="nt"><span class="tag">${esc(notifTypeLabel(n.type))}</span>${esc(n.title)}</div>`
    + `<div class="nm">${esc(n.message)}</div>`
    // R117: tombol "Ini bukan saya" pada notifikasi tambah/hapus wallet.
    + ((n.type === 'wallet_added' || n.type === 'wallet_removed' || n.type === 'email_changed')
      ? `<div class="notif-actions"><button type="button" class="btn danger compact" data-wallet-notme="${esc(n.payload?.wallet_id || '')}">${esc(t('walNotMe'))}</button></div>`
      : '')
    + `<div class="ntime">${esc(fmtRel(n.created_at))}</div></div>`;
}
function bindNotifItems(container) {
  $$('[data-wallet-notme]', container).forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const yes = await confirmDialog(t('walNotMe'), t('walNotMeConfirm'), t('walNotMe'));
      if (!yes || !setBtnBusy(btn, true)) return;
      try {
        const res = await api.reportWalletNotMe(btn.dataset.walletNotme || null);
        if (res && res.ok) {
          toast(t('walNotMeDone'));
          S.walletState = null;
          setNotifPanel(false);
          openWithdrawSettings();
        } else {
          toast((res && res.message) || t('errNetwork'), true);
        }
      } catch (err) {
        toastNetwork();
      } finally {
        setBtnBusy(btn, false);
      }
    });
  });
  $$('[data-notif]', container).forEach((el) => {
    const open = async () => {
      // B4-05: klik notifikasi menandainya sebagai dibaca (seperti prototipe).
      const id = el.dataset.notif;
      const item = S.notifs.find((n) => String(n.id) === String(id));
      if (item && !item.is_read) {
        item.is_read = true;
        try { await api.markNotificationRead(id); } catch (e) { /* abaikan */ }
        paintNotifBadge();
      }
      setNotifPanel(false);
      if (el.dataset.sig) openSignalDetail(el.dataset.sig);
    };
    el.addEventListener('click', open);
    onEnterKey(el, open);
  });
}
function renderNotifPanel() {
  // D24: teks tunggal + tag jenis + waktu relatif + dot belum dibaca.
  // Template teks notifikasi Fase 5 (server-side) belum ada — panel hanya
  // menampilkan title/message dari database.
  const panel = $('#notif-panel');
  if (!panel) return;
  const notifs = visibleNotifs();
  let html = `<div class="notif-head"><h3>${esc(t('notifTitle'))}</h3>`
    + `<button class="btn ghost" id="notif-mark-all" type="button" style="min-height:34px;padding:6px 12px;font-size:12.5px;">${esc(t('notifMarkAll'))}</button>`
    + `</div>`;
  if (!notifs.length) {
    html += `<div class="empty" style="padding:24px 12px;">${t('notifEmpty')}</div>`;
  } else {
    html += notifs.map(notifItemHtml).join('');
  }
  panel.innerHTML = html;
  const markAll = $('#notif-mark-all');
  if (markAll) {
    markAll.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!setBtnBusy(markAll, true)) return;
      try {
        await api.markNotificationsRead(visibleNotifs().filter((n) => !n.is_read).map((n) => n.id));
        await loadNotifications();
        renderNotifPanel();
        toast(t('toastNotifRead'));
      } catch (err) {
        toastNetwork();
      } finally {
        setBtnBusy(markAll, false);
      }
    });
  }
  bindNotifItems(panel);
}
function setNotifPanel(open) {
  S.notifOpen = open;
  const panel = $('#notif-panel');
  const bell = $('#notif-bell');
  const bellHp = $('#notif-bell-hp');
  // B4-09: aria-expanded pada lonceng (prototipe) — kedua lonceng.
  if (bell) bell.setAttribute('aria-expanded', String(open));
  if (bellHp) bellHp.setAttribute('aria-expanded', String(open));
  if (!panel) return;
  panel.hidden = !open;
  if (open) {
    positionNotifPanel();
    renderNotifPanel();
  }
}
// R38: panel notifikasi SATU, position:fixed, anak langsung #app —
// posisinya dihitung dari lonceng yang sedang terlihat (sidebar di web,
// strip atas di HP) supaya panel membuka di bawah lonceng itu, tidak
// terpotong tepi kiri (desktop: membuka ke kanan dari sidebar) dan tidak
// keluar viewport (HP: lebar panel dijepit ke dalam layar).
function positionNotifPanel() {
  const panel = $('#notif-panel');
  if (!panel) return;
  const desk = $('#notif-bell');
  const hp = $('#notif-bell-hp');
  const anchor = (desk && desk.offsetParent !== null) ? desk : hp;
  if (!anchor) return;
  const r = anchor.getBoundingClientRect();
  const w = Math.min(window.innerWidth * 0.92, 390);
  let left = r.left;
  if (left + w > window.innerWidth - 8) left = window.innerWidth - w - 8;
  if (left < 8) left = 8;
  panel.style.left = left + 'px';
  panel.style.top = (r.bottom + 8) + 'px';
  panel.style.right = 'auto';
}

// R172: satu pemicu animasi masuk panel (ganti subtab/subhalaman).
// Kelas dilepas sesudah animasi supaya refresh data tidak berkedip.
// R176: spinner tombol bagikan, pola setBtnBusy yang sama.
async function shareBusy(btn, fn) {
  if (!setBtnBusy(btn, true)) return;
  try { await fn(); } finally { setBtnBusy(btn, false); }
}
function enterAnim(el) {
  if (!el) return;
  el.classList.remove('r172-enter');
  void el.offsetWidth;
  el.classList.add('r172-enter');
  el.addEventListener('animationend', () => el.classList.remove('r172-enter'), { once: true });
}

// R174: satu helper spinner tombol menunggu server. Isi, aria-label,
// dan ukuran tombol disimpan lalu dipulihkan persis; tombol nonaktif
// selama menunggu sehingga klik ganda tidak terkirim. Mengembalikan
// false bila tombol sudah sibuk/nonaktif (pemanggil berhenti).
const btnBusyPrev = new WeakMap();
function setBtnBusy(btn, busy) {
  if (!btn) return false;
  if (busy) {
    if (btnBusyPrev.has(btn) || btn.disabled) return false;
    btnBusyPrev.set(btn, {
      html: btn.innerHTML, aria: btn.getAttribute('aria-label'),
      minWidth: btn.style.minWidth, minHeight: btn.style.minHeight,
    });
    btn.style.minWidth = btn.offsetWidth + 'px';
    btn.style.minHeight = btn.offsetHeight + 'px';
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.setAttribute('aria-label', t('loading'));
    btn.innerHTML = '<span class="r91-spinner" aria-hidden="true"></span>';
    return true;
  }
  const prev = btnBusyPrev.get(btn);
  if (!prev) return false;
  btnBusyPrev.delete(btn);
  btn.innerHTML = prev.html;
  btn.style.minWidth = prev.minWidth;
  btn.style.minHeight = prev.minHeight;
  btn.removeAttribute('aria-busy');
  if (prev.aria === null) btn.removeAttribute('aria-label');
  else btn.setAttribute('aria-label', prev.aria);
  btn.disabled = false;
  return true;
}

// ---------------------------------------------------------------- toast ---
export function toast(msg, isErr = false) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast' + (isErr ? ' err' : '');
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.classList.add('r172-out');
    setTimeout(() => el.remove(), 200);
  }, 4000);
}
function toastNetwork() { toast(t('errNetwork'), true); }
function setMyCopies(rows) { S.myCopies = rows; S.copiedIds = new Set(rows.map((c) => c.signal_id)); }

function rpcErrorMessage(res) {
  if (!res) return t('errNetwork');
  if (res.ok) return '';
  const map = {
    pairlimit: 'errPairlimit', notpending: 'errNotpending', conflict: 'errConflict',
    needusername: 'errNeedusername', rr: 'errRr', risk: 'errRisk', invalid: 'errInvalid',
    pair: 'errPair', taken: 'errTaken', shared: 'errShared', notclosed: 'errNotclosed',
    distance: 'errDistance', duplicate: 'errDuplicate',
    minnotional: 'errMinNotional', leverage: 'errLeverage', entrytype: 'errEntryType',
    pairtype: 'errPairType',
    pricerange: 'errPriceRange', pricecooldown: 'errPriceCooldown',
    levelgate: 'errLevelGate',
  };
  if (res.code && map[res.code]) return t(map[res.code]);
  // R102: pesan server sudah memuat pair + maks ("Maks leverage
  // BTCUSDT 125x"); fallback generik bila pesan kosong (server
  // sql/45 selalu mengirim pesan).
  if (res.code === 'maxleverage') return res.message || t('errLeverage');
  // Ronde 35: kode jeda reset — tampilkan pesan server (tanggal akhir jeda).
  if (res.code === 'resetcooldown' || res.code === 'resettoosoon') return res.message || t('errResetCooldown');
}

function authErrorMessage(err) {
  const m = String(err?.message || '');
  if (/invalid login credentials/i.test(m)) return t('authErrInvalid');
  if (/already registered|already exists/i.test(m)) return t('authErrRegistered');
  if (/password.*(6|short|weak)|weak/i.test(m)) return t('authErrWeak');
  if (/failed to fetch|network/i.test(m)) return t('errNetwork');
  return t('authErrGeneric');
}
// R110: pesan galat jaringan di kotak error form (satu sumber; dulu
// ditempel mentah di 4 catch).
function showNetErr(errBox) {
  errBox.textContent = t('errNetwork');
}
// R110: keadaan kosong galat jaringan untuk daftar (satu sumber;
// dulu ditempel mentah di 9 tempat).
function emptyNetErrHtml() {
  return `<div class="empty"><strong>${esc(t('errNetwork'))}</strong></div>`;
}

// -------------------------------------------------------------- overlay ---
// R104f (H2b): resolver dialog konfirmasi yang sedang menunggu.
// Bila overlay ditutup tanpa Ya/Tidak (Escape/backdrop), closeOverlay
// memanggilnya dengan false supaya promise tidak gantung selamanya.
let pendingConfirmResolve = null;

function openOverlay(html) {
  const sheet = $('#overlay-sheet');
  // B4-09: simpan fokus pemicu agar bisa dikembalikan saat overlay ditutup.
  S.lastFocus = document.activeElement;
  sheet.innerHTML = html;
  const ov = $('#overlay');
  ov.classList.remove('closing'); // R21: batalkan animasi tutup bila dibuka lagi cepat.
  ov.classList.add('open');
  // Fokus ke tombol Tutup agar keyboard langsung bisa menutup overlay.
  const closeBtn = sheet.querySelector('#ov-close, #ov-close2, #cf-no, button');
  if (closeBtn) closeBtn.focus();
}
function closeOverlay() {
  const ov = $('#overlay');
  if (!ov.classList.contains('open')) return;
  // R104f (H2b): dialog konfirmasi yang ditutup tanpa Ya/Tidak
  // (Escape/backdrop) harus resolve(false), bukan gantung.
  if (pendingConfirmResolve) {
    const resolvePending = pendingConfirmResolve;
    pendingConfirmResolve = null;
    resolvePending(false);
  }
  // R21: animasi tutup (kebalikan animasi buka) — backdrop + kartu memudar
  // dan mengecil 180ms, baru overlay disembunyikan dan isinya dibersihkan.
  ov.classList.add('closing');
  setTimeout(() => {
    if (!ov.classList.contains('closing')) return; // sudah dibuka lagi.
    ov.classList.remove('open', 'closing');
    $('#overlay-sheet').innerHTML = '';
  }, 180);
  // B4-09: kembalikan fokus ke pemicu (prototipe).
  if (S.lastFocus && S.lastFocus.focus) { try { S.lastFocus.focus(); } catch (e) { /* abaikan */ } }
  S.lastFocus = null;
}
$('#overlay').addEventListener('click', (e) => {
  if (e.target.id === 'overlay') closeOverlay();
});
// B4-09: Escape menutup overlay, lalu panel notifikasi (prototipe).
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const overlayOpen = $('#overlay') && $('#overlay').classList.contains('open');
  if (overlayOpen) { closeOverlay(); return; }
  if (S.notifOpen) setNotifPanel(false);
});

// Dialog konfirmasi kecil. Mengembalikan Promise<boolean>.
// R104f (H2b): tutup tanpa Ya/Tidak (Escape/backdrop) resolve(false)
// lewat pendingConfirmResolve di closeOverlay, jangan gantung.
export function confirmDialog(title, body, yesLabel) {
  return new Promise((resolve) => {
    pendingConfirmResolve = resolve;
    openOverlay(`
      <h2>${esc(title)}</h2>
      <p style="color:var(--muted); font-size:14px;">${esc(body)}</p>
      <div class="detail-actions">
        <button class="btn danger" id="cf-yes" type="button">${esc(yesLabel)}</button>
        <button class="btn compact" id="cf-no" type="button">${esc(t('cancel'))}</button>
      </div>`);
    $('#cf-yes').onclick = () => { pendingConfirmResolve = null; closeOverlay(); resolve(true); };
    $('#cf-no').onclick = () => { pendingConfirmResolve = null; closeOverlay(); resolve(false); };
  });
}

// Ronde 22: satu jalur keluar dipakai sidebar dan Profil (HP).
// (R25: jalur keluar dari dalam Pengaturan dihapus.)
async function doLogout(btn) {
  const yes = await confirmDialog(t('confirmLogoutTitle'), '', t('yesLogout'));
  if (!yes || !setBtnBusy(btn, true)) return;
  clearSecrets();
  try { await api.signOut(); } catch (e) { /* tetap lanjut */ }
  setBtnBusy(btn, false);
  clearSecrets();
  toast(t('toastSignedOut'));
}

// --------------------------------------------------------- tema & bahasa ---
function getThemePref() {
  // R100: default GELAP (palet preview); pengaturan di Profil tetap
  // menawarkan Otomatis/Terang/Gelap dan tetap berfungsi.
  try { return localStorage.getItem('ole-theme') || 'dark'; } catch (e) { return 'dark'; }
}
function applyTheme() {
  const pref = getThemePref();
  document.documentElement.setAttribute('data-theme', pref === 'auto' ? 'auto' : pref);
}
function setThemePref(pref) {
  try { localStorage.setItem('ole-theme', pref); } catch (e) { /* abaikan */ }
  applyTheme();
}


// R170: Wilayah daftar = kode negara ISO 3166-1 alpha-2 (249 kode),
// nama tampil dari Intl.DisplayNames bahasa aktif, tersimpan sebagai
// kode di profiles.region lewat metadata pendaftaran (sql/88).
const REGION_CODES = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
function regionName(code) {
  const c = String(code || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return c || 'Indonesia';
  try { return new Intl.DisplayNames([getLang()], { type: 'region' }).of(c) || c; }
  catch (e) { return c; }
}
function fillRegionOptions() {
  const sel = $('#auth-region');
  if (!sel) return;
  const current = sel.value || 'ID';
  const names = new Intl.DisplayNames([getLang()], { type: 'region' });
  sel.innerHTML = REGION_CODES
    .map((c) => [c, names.of(c) || c])
    .sort((a, b) => a[1].localeCompare(b[1], getLang()))
    .map(([c, n]) => `<option value="${c}">${esc(n)}</option>`)
    .join('');
  sel.value = REGION_CODES.includes(current) ? current : 'ID';
}

// R171: peringatan risiko panjang hanya di layar Masuk, bukan Daftar
// dan bukan layar lupa/atur ulang kata sandi.
function refreshAuthRisk() {
  $('#auth-risk').hidden = S.authScreen !== 'login' || S.authMode === 'signup';
}

function applyI18n() {
  $$('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
  $$('[data-i18n-html]').forEach((el) => { el.innerHTML = t(el.dataset.i18nHtml); });
  refreshSecretEyes();
  document.documentElement.lang = getLang();
  // Pendaftaran ditutup: paksa mode masuk, sembunyikan tombol daftar,
  // dan beri tahu pengunjung bahwa pendaftaran dibuka lagi nanti.
  if (!REGISTRATION_OPEN) S.authMode = 'login';
  $('#auth-submit').textContent = S.authMode === 'login' ? t('login') : t('signup');
  // R91 kecil: hapus aria-label "Memuat…" yang dipasang saat submit. Di
  // jalur sukses finally tidak menghapusnya (R82), dan baris di atas
  // mereset teks jadi "Masuk" tanpa menyentuh atributnya, sehingga sesudah
  // logout tombol tampak "Masuk" tapi nama aksesibelnya tetap "Memuat…".
  // applyI18n adalah tempat label diam ditetapkan, jadi penghapusan di
  // sini menutup semua jalur kembali-ke-diam (showApp, showAuth, ganti
  // bahasa/mode); removeAttribute pada atribut yang tak ada tidak apa-apa.
  $('#auth-submit').removeAttribute('aria-label');
  $('#auth-toggle').hidden = !REGISTRATION_OPEN;
  $('#auth-toggle-q').hidden = !REGISTRATION_OPEN;
  $('#auth-toggle-q').textContent = S.authMode === 'login' ? t('noAccountQ') : t('haveAccountQ');
  $('#auth-toggle').textContent = S.authMode === 'login' ? t('signup') : t('login');
  $('#auth-title').textContent = S.authMode === 'login' ? t('authTitleLogin') : t('authTitleSignup');
  $('#auth-subtitle').textContent = S.authMode === 'login' ? t('authWelcome') : t('authSubSignup');
  fillRegionOptions();
  if (!REGISTRATION_OPEN) {
    const note = $('#auth-notice');
    note.textContent = t('authSignupClosed');
    note.hidden = false;
  }
  // Auth: petunjuk sandi + konfirmasi hanya saat daftar, bukan saat masuk.
  const signup = S.authMode === 'signup';
  $('#password-hint').hidden = !signup;
  $('#auth-forgot-row').hidden = signup; // Ronde 63: lupa kata sandi hanya di layar masuk.
  $('#auth-confirm-field').hidden = !signup;
  $('#auth-region-field').hidden = !signup;
  refreshAuthRisk();
  const pw = $('#auth-password');
  pw.setAttribute('autocomplete', signup ? 'new-password' : 'current-password');
  if (signup) pw.setAttribute('minlength', '8'); else pw.removeAttribute('minlength');
  if (!signup) { $('#auth-password-confirm').value = ''; setMatchHint(''); }
  // Ronde 63 (amandemen): ganti bahasa jangan menghapus hitungan mundur.
  if (S.authScreen === 'sent') refreshResendLock();
  if (S.authScreen === 'login') refreshLoginLock();
  if (S.authScreen === 'recoveryConfirm') showAuthScreen('recoveryConfirm');
  paintHpProfile();
}

// Aturan kata sandi saat daftar: minimal 8 karakter, ada angka + huruf kapital.
function passwordValid(pw) {
  return pw.length >= 8 && /[0-9]/.test(pw) && /[A-Z]/.test(pw);
}
function setMatchHint(state) {
  const el = $('#password-match-hint');
  el.classList.remove('ok', 'bad');
  if (state === 'match') { el.textContent = t('passwordMatch'); el.classList.add('ok'); }
  else if (state === 'mismatch') { el.textContent = t('passwordMismatch'); el.classList.add('bad'); }
  else { el.textContent = ''; }
}
function refreshMatchHint() {
  if (S.authMode !== 'signup') return;
  const pw = $('#auth-password').value;
  const cf = $('#auth-password-confirm').value;
  if (!cf) { setMatchHint(''); return; }
  setMatchHint(pw === cf ? 'match' : 'mismatch');
}
$('#auth-password').addEventListener('input', refreshMatchHint);
$('#auth-password-confirm').addEventListener('input', refreshMatchHint);
// Ronde 63 (amandemen): kunci login mengikuti email yang diketik.
$('#auth-email').addEventListener('input', () => { if (S.authScreen === 'login') refreshLoginLock(); });

// ------------------------------------------------------------------ nav ---
const VIEWS = ['home', 'search', 'trader', 'office-trader', 'office-follower', 'wallet', 'profile', 'admin', 'helpguide', 'settings'];
function showView(name) {
  // R193 revisi: menu Trader/Follower/Dompet tetap tampil untuk admin
  // melihat detail; yang dibatasi hanya aksi pengguna di dalamnya.
  S.view = name;
  VIEWS.forEach((v) => $('#view-' + v).classList.toggle('active', v === name));
  $$('.bottom-nav [data-nav]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.nav === name));
  });
  $$('.side-nav [data-nav]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.nav === name));
  });
  window.scrollTo({ top: 0 });
  const mn = document.querySelector('#app main');
  if (mn) mn.scrollTop = 0;
  if (name === 'home') renderHome();
  if (name === 'search') renderSearch();
  if (name === 'trader') renderTraderProfile();
  if (name === 'office-trader') renderTraderWork();
  if (name === 'office-follower') renderFollowerWork();
  if (name === 'wallet') renderWallet();
  if (name === 'admin') renderAdmin();
  paintHpProfile();
  if (name === 'profile') { S.profileSub = null; renderProfile(); }
  if (name === 'helpguide') renderHelpGuide();
  if (name === 'settings') renderSettings();
}
$$('.bottom-nav [data-nav]').forEach((b) => {
  b.addEventListener('click', () => showView(b.dataset.nav));
});
// Ronde 15 (#3): sidebar web memakai showView yang sama.
$$('.side-nav [data-nav]').forEach((b) => {
  b.addEventListener('click', () => showView(b.dataset.nav));
});
// R191: Profil di HP lewat avatar sudut kanan atas sebelah lonceng.
$('#hp-profile-btn').addEventListener('click', () => showView('profile'));
function paintHpProfile() {
  const btn = $('#hp-profile-btn');
  if (!btn) return;
  const p = S.profile || {};
  const name = p.display_name || p.username || S.user?.email || '?';
  btn.innerHTML = avatarImg(name, S.user?.id, p.avatar_url, 'avatar-sm');
  btn.setAttribute('aria-label', t('navProfile'));
  btn.setAttribute('title', t('navProfile'));
  if (S.view === 'profile') btn.setAttribute('aria-current', 'page');
  else btn.removeAttribute('aria-current');
}
// R191: menu Admin hanya untuk peran admin (sidebar web + menu bawah HP).
function paintAdminNav() {
  $$('[data-nav="admin"]').forEach((b) => { b.hidden = !S.adminRole; });
}
async function loadAdminRole() {
  try {
    const r = await api.getMyAdminRole();
    S.adminRole = (r && r.admin_role) || null;
    S.adminUsername = (r && r.admin_username) || null;
    S.adminUsernameCustom = !!(r && r.admin_username_custom);
  } catch (e) {
    // Gagal ambil peran: menu Admin tetap sembunyi, jangan tebak.
    S.adminRole = null; S.adminUsername = null; S.adminUsernameCustom = false;
  }
  S.adminRoleLoaded = true;
  paintAdminNav();
  paintTraderProfileSanction();
  if (S.view === 'admin') renderAdmin();
  else if (S.view === 'home') renderHome();
  else if (S.view === 'search') renderSearch();
  else if (S.view === 'trader') renderTraderProfile();
  else if (S.view === 'office-trader') renderTraderWork();
  else if (S.view === 'office-follower') renderFollowerWork();
  else if (S.view === 'wallet') renderWallet();
}
$$('#search-tabs [data-stab]').forEach((b) => {
  b.addEventListener('click', () => {
    S.searchTab = b.dataset.stab;
    renderSearch();
    enterAnim($('#search-list'));
  });
});
$('#btn-helpguide-back').addEventListener('click', () => {
  // R30: di halaman detail Panduan, tombol kembali mengarah ke daftar
  // Panduan dulu; di daftar, kembali ke Profil.
  if (S.view === 'helpguide' && S.helpGuideTab === 'guide' && S.guideSub) {
    S.guideSub = null;
    renderHelpGuide();
    return;
  }
  showView('profile');
});
// R38: DUA lonceng (sidebar web + strip atas HP) — keduanya membuka
// panel yang sama; badge juga ada dua dan mengikat kliknya sendiri.
// R37b (D-R37b-1b): badge di luar tombol (anak .notif-wrap) — ketukan di
// badge TIDAK tembus ke tombol (tengah badge di luar lingkaran tombol
// r=18px), jadi badge mengikat kliknya sendiri.
$$('#notif-bell, #notif-bell-hp').forEach((b) => {
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    setNotifPanel(!S.notifOpen);
  });
});
$$('#notif-badge, #notif-badge-hp').forEach((b) => {
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    setNotifPanel(!S.notifOpen);
  });
});
$('#side-logout').addEventListener('click', (e) => doLogout(e.currentTarget));
// Ronde 22: ripple saat ditekan (preview) — satu span .ripple yang
// mengembang dari titik tekan, lalu dihapus; tanpa setPointerCapture.
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.btn:not(:disabled), .fchip, .chip, .tab, .subtab, .seg button, .menurow, .side-nav button, .bottom-nav button, .iconbtn, .bellbtn, .avatar-btn');
  if (!el) return;
  const r = el.getBoundingClientRect();
  const d = Math.max(r.width, r.height);
  const s = document.createElement('span');
  s.className = 'ripple';
  s.style.width = s.style.height = d + 'px';
  s.style.left = (e.clientX - r.left - d / 2) + 'px';
  s.style.top = (e.clientY - r.top - d / 2) + 'px';
  el.appendChild(s);
  setTimeout(() => s.remove(), 480);
});
document.addEventListener('click', (e) => {
  // R38: panel tidak lagi di dalam .notif-wrap (anak langsung #app),
  // jadi klik di dalam panel juga harus diizinkan agar tidak menutupnya.
  if (S.notifOpen && !e.target.closest('.notif-wrap, .notif-panel')) setNotifPanel(false);
  const guideBtn = e.target.closest('[data-guide]');
  if (guideBtn) { openGuideSection(guideBtn.dataset.guide); }
});
// R37: tab kembali terlihat setelah lama disembunyikan — segarkan harga
// bila fetch terakhir sudah lebih dari satu interval (GoTrue juga
// memancarkan SIGNED_IN ulang di sini, tapi refresh ini deterministik dan
// tidak bergantung pada perilaku itu). Timer interval sendiri tidak
// menumpuk saat tab disembunyikan (browser membatasi interval latar).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.user && Date.now() - __lastPriceFetchAt > PRICE_POLL_MS) refreshPrices();
});

// ----------------------------------------------------------------- auth ---
// Ronde 91: splash memudar keluar (.25s, seperti preview V2), bukan hilang mendadak.
function hideSplash() {
  const sp = $('#boot-splash');
  if (!sp || sp.hidden || sp.classList.contains('r91-fade-out')) return;
  sp.classList.add('r91-fade-out');
  setTimeout(() => {
    sp.hidden = true;
    sp.classList.remove('r91-fade-out');
  }, 260);
}
function showAuth() {
  clearSecrets();
  hideSplash();
  $('#app').hidden = true;
  $('#auth-view').hidden = false;
  applyI18n();
  showAuthScreen('login'); // Ronde 63: keluar / gagal boot selalu kembali ke layar masuk.
}
function showApp() {
  clearSecrets();
  hideSplash();
  const authView = $('#auth-view');
  const app = $('#app');
  // Ronde 91: login V2, layar masuk memudar keluar dulu (.25s), lalu
  // aplikasi memudar masuk (.35s). #app baru dibuka sesudah 260ms karena
  // kedua layar berada di alur dokumen biasa.
  if (!authView.hidden) {
    authView.classList.add('r91-fade-out');
    setTimeout(() => {
      authView.hidden = true;
      authView.classList.remove('r91-fade-out');
      app.hidden = false;
      app.classList.add('r91-fade-in');
      setTimeout(() => app.classList.remove('r91-fade-in'), 400);
      // Ronde 91: bila kartu sudah sempat render saat #app masih
      // tersembunyi, stagger belum dimainkan; render ulang sekali supaya
      // stagger dimainkan saat aplikasi muncul.
      if (S.view === 'home') renderHomeList();
    }, 260);
  } else {
    const wasHidden = app.hidden;
    authView.hidden = true;
    app.hidden = false;
    // Ronde 91: boot dengan sesi, aplikasi memudar masuk (.35s).
    // SIGNED_IN ulang (tab kembali aktif) tidak menganimasikan apa-apa:
    // #app sudah terlihat, jadi tidak ada kelas yang ditambah.
    if (wasHidden) {
      app.classList.add('r91-fade-in');
      setTimeout(() => app.classList.remove('r91-fade-in'), 400);
    }
  }
  applyI18n();
}

async function refreshIdentity() {
  if (!S.user) { S.profile = null; S.trader = null; return; }
  const uid = S.user.id;
  try {
    const [profile, trader] = await Promise.all([
      api.getMyProfile(uid),
      api.getMyTrader(uid),
    ]);
    // R83: jangan tulis identitas pengguna lama bila sesi berganti di tengah fetch.
    if (!S.user || S.user.id !== uid) return;
    S.profile = profile;
    S.trader = trader;
    paintHpProfile();
  } catch (e) {
    console.error('refreshIdentity', e);
    toastNetwork();
  }
}

$('#auth-toggle').addEventListener('click', () => {
  S.authMode = S.authMode === 'login' ? 'signup' : 'login';
  $('#auth-error').hidden = true;
  $('#auth-notice').hidden = true;
  applyI18n();
});

$('#auth-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  // Pendaftaran ditutup: tolak submit daftar walau mode diubah manual.
  if (S.authMode === 'signup' && !REGISTRATION_OPEN) {
    const noteBox = $('#auth-notice');
    noteBox.textContent = t('authSignupClosed');
    noteBox.hidden = false;
    return;
  }
  const email = $('#auth-email').value.trim();
  const password = $('#auth-password').value;
  const errBox = $('#auth-error');
  const noteBox = $('#auth-notice');
  errBox.hidden = true;
  noteBox.hidden = true;
  // Ronde 63 (amandemen): kunci login yang masih berjalan tidak bisa
  // dilewati lewat Enter (tombol nonaktif saja tidak cukup).
  if (S.authMode === 'login') {
    const st = readBackoff('login', email);
    if (Date.now() < st.nextAllowedAt) { refreshLoginLock(); return; }
  }
  const btn = $('#auth-submit');
  if (!setBtnBusy(btn, true)) return;
  // R82: masuk BERHASIL = sesi sudah di tangan (data.session); tombol
  // JANGAN diaktifkan lagi di finally, rantai handleSession masih
  // berjalan dan form akan diganti showApp. Mengaktifkan lagi mengundang
  // submit kedua yang terasa seperti "klik pertama tidak jalan".
  let authed = false;
  try {
    if (S.authMode === 'signup') {
      if (!passwordValid(password)) {
        errBox.textContent = t('authErrWeak');
        errBox.hidden = false;
        return;
      }
      if (password !== $('#auth-password-confirm').value) {
        errBox.textContent = t('passwordMismatch');
        errBox.hidden = false;
        return;
      }
      const data = await api.signUp(email, password, $('#auth-region').value);
      clearSecrets();
      if (data.session) authed = true;
      else {
        noteBox.textContent = t('authCheckEmail');
        noteBox.hidden = false;
      }
      // Bila ada sesi langsung, onAuthStateChange yang mengurus sisanya.
    } else {
      const data = await api.signIn(email, password);
      clearSecrets();
      if (data && data.session) authed = true;
    }
  } catch (err) {
    errBox.textContent = authErrorMessage(err);
    errBox.hidden = false;
    // Ronde 63 (amandemen): hanya gagal KREDENSIAL yang dihitung; galat
    // jaringan tidak dihitung. Login berhasil me-reset (di handleSession).
    if (S.authMode === 'login' && /invalid login credentials/i.test(String(err?.message || ''))) {
      const st = readBackoff('login', email);
      const attempts = st.attempts + 1;
      writeBackoff('login', email, { attempts, nextAllowedAt: Date.now() + lockSeconds(LOGIN_LADDER, attempts) * 1000, lastAt: Date.now() });
    }
  } finally {
    // R82: hanya aktifkan lagi bila TIDAK ada sesi (gagal / daftar
    // tanpa sesi). Masuk berhasil = tetap nonaktif "Memuat…" sampai
    // showApp mengganti form.
    if (!authed) setBtnBusy(btn, false);
  }
  // Ronde 63 (amandemen): kunci (bila ada) diterapkan SETELAH finally
  // mengembalikan tombol. R82: lewati bila sudah masuk (authed).
  if (S.authMode === 'login' && !authed) refreshLoginLock();
});

// --------------------------- backoff bertingkat (Ronde 63 amandemen) -----
// Penahan spam/brute-force sisi klien untuk tombol kirim ulang dan login
// gagal. BUKAN pengganti rate limit server: Supabase tetap penegak
// akhirnya. Kunci di localStorage per email, bertahan saat reload;
// hitungan direset setelah 1 jam tanpa percobaan.
const RESEND_LADDER = [60, 120, 300, 600]; // detik; kirim ulang, cap 600
const LOGIN_LADDER = [5, 15, 30, 60, 120, 300]; // detik; login gagal, cap 300
const BACKOFF_IDLE_MS = 3600000; // 1 jam
function backoffKey(prefix, email) {
  return 'ole-' + prefix + '-backoff:' + String(email || '').trim().toLowerCase();
}
function readBackoff(prefix, email) {
  try {
    const raw = localStorage.getItem(backoffKey(prefix, email));
    if (!raw) return { attempts: 0, nextAllowedAt: 0, lastAt: 0 };
    const st = JSON.parse(raw);
    if (!st || typeof st.attempts !== 'number' || typeof st.nextAllowedAt !== 'number') return { attempts: 0, nextAllowedAt: 0, lastAt: 0 };
    if (Date.now() - (st.lastAt || 0) > BACKOFF_IDLE_MS) return { attempts: 0, nextAllowedAt: 0, lastAt: 0 };
    return st;
  } catch (e) { return { attempts: 0, nextAllowedAt: 0, lastAt: 0 }; }
}
function writeBackoff(prefix, email, st) {
  try { localStorage.setItem(backoffKey(prefix, email), JSON.stringify(st)); } catch (e) { /* abaikan */ }
}
function clearBackoff(prefix, email) {
  try { localStorage.removeItem(backoffKey(prefix, email)); } catch (e) { /* abaikan */ }
}
function lockSeconds(ladder, attempts) {
  return ladder[Math.min(Math.max(attempts - 1, 0), ladder.length - 1)];
}
function fmtBackoff(sec) {
  sec = Math.max(0, Math.ceil(sec));
  return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}
function recordResend(email) {
  const st = readBackoff('reset', email);
  const attempts = st.attempts + 1;
  writeBackoff('reset', email, { attempts, nextAllowedAt: Date.now() + lockSeconds(RESEND_LADDER, attempts) * 1000, lastAt: Date.now() });
}
let resendTimer = null;
let loginTimer = null;
function stopTimer(which) {
  if (which === 'resend' && resendTimer) { clearInterval(resendTimer); resendTimer = null; }
  if (which === 'login' && loginTimer) { clearInterval(loginTimer); loginTimer = null; }
}
function refreshResendLock() {
  const btn = $('#sent-resend'); if (!btn) return;
  stopTimer('resend');
  const st = readBackoff('reset', S.resetEmail);
  const remain = Math.ceil((st.nextAllowedAt - Date.now()) / 1000);
  if (remain > 0) {
    btn.disabled = true;
    btn.textContent = t('resendIn', { time: fmtBackoff(remain) });
    resendTimer = setInterval(() => {
      const left = Math.ceil((readBackoff('reset', S.resetEmail).nextAllowedAt - Date.now()) / 1000);
      if (left <= 0) { stopTimer('resend'); btn.disabled = false; btn.textContent = t('resend'); }
      else btn.textContent = t('resendIn', { time: fmtBackoff(left) });
    }, 1000);
  } else {
    btn.disabled = false;
    btn.textContent = t('resend');
  }
}
function refreshLoginLock() {
  const btn = $('#auth-submit'); if (!btn) return;
  stopTimer('login');
  // R171: kunci login tidak menimpa label/tombol mode Daftar.
  if (S.authMode === 'signup') {
    btn.disabled = false;
    btn.textContent = t('signup');
    return;
  }
  const email = $('#auth-email').value.trim();
  const st = readBackoff('login', email);
  const remain = Math.ceil((st.nextAllowedAt - Date.now()) / 1000);
  if (remain > 0) {
    btn.disabled = true;
    btn.textContent = t('loginRetryIn', { time: fmtBackoff(remain) });
    loginTimer = setInterval(() => {
      const left = Math.ceil((readBackoff('login', $('#auth-email').value.trim()).nextAllowedAt - Date.now()) / 1000);
      if (left <= 0) { stopTimer('login'); btn.disabled = false; btn.textContent = t('login'); }
      else btn.textContent = t('loginRetryIn', { time: fmtBackoff(left) });
    }, 1000);
  } else {
    btn.disabled = false;
    btn.textContent = t('login');
  }
}

// Meter kekuatan kata sandi (amandemen pratinjau, R148 dipakai reset +
// Ubah Kata Sandi): aturan SAMA dengan passwordValid (min 8 + angka +
// huruf kapital); panjang >= 12 hanya bonus skor, tidak pernah
// menggagalkan submit. Markup reset statis di index.html memakai id
// reset-meter-fill/reset-rules yang sama polanya.
function pwMeterHtml(prefix) {
  return `<div class="pw-meter"><div class="pw-meter-fill" id="${prefix}-meter-fill"></div></div>
          <ul class="pw-rules" id="${prefix}-rules">
            <li data-rule="len"><span class="rule-dot"></span><span>${esc(t('ruleLen'))}</span></li>
            <li data-rule="num"><span class="rule-dot"></span><span>${esc(t('ruleNum'))}</span></li>
            <li data-rule="upper"><span class="rule-dot"></span><span>${esc(t('ruleUpper'))}</span></li>
          </ul>`;
}
function refreshPwMeter(prefix, value) {
  const pw = value || '';
  const lenOk = pw.length >= 8;
  const numOk = /[0-9]/.test(pw);
  const upOk = /[A-Z]/.test(pw);
  const score = (lenOk ? 1 : 0) + (numOk ? 1 : 0) + (upOk ? 1 : 0) + (pw.length >= 12 ? 1 : 0);
  const fill = $('#' + prefix + '-meter-fill');
  if (fill) {
    fill.style.width = (score * 25) + '%';
    fill.className = 'pw-meter-fill' + (score <= 1 ? ' weak' : score === 2 ? ' mid' : ' strong');
  }
  document.querySelectorAll('#' + prefix + '-rules li').forEach((li) => {
    const rule = li.dataset.rule;
    li.classList.toggle('ok', rule === 'len' ? lenOk : rule === 'num' ? numOk : upOk);
  });
}

// ------------------------------------------------------- lupa kata sandi ---
// Ronde 63: layar-layar auth (login / lupa kata sandi / atur ulang /
// berhasil). Satu tempat kebenaran, hanya satu layar yang tampil.
function showAuthScreen(name) {
  S.authScreen = name;
  const errBox = $('#auth-error');
  const noteBox = $('#auth-notice');
  errBox.hidden = true;
  noteBox.hidden = true;
  $('#auth-form').hidden = name !== 'login';
  $('#forgot-form').hidden = name !== 'forgot';
  $('#sent-screen').hidden = name !== 'sent';
  $('#recovery-confirm').hidden = name !== 'recoveryConfirm';
  $('#reset-form').hidden = name !== 'reset';
  $('#reset-done').hidden = name !== 'resetDone';
  $('#auth-toggle-row').hidden = name !== 'login';
  $('#auth-head').hidden = name !== 'login';
  refreshAuthRisk();
  if (name !== 'sent') stopTimer('resend');
  if (name !== 'login') stopTimer('login');
  // Layar masuk tetap memberi tahu pendaftaran belum dibuka, seperti
  // sebelum ronde ini (applyI18n menampilkannya, lalu dibersihkan di atas).
  if (name === 'login' && !REGISTRATION_OPEN) {
    noteBox.textContent = t('authSignupClosed');
    noteBox.hidden = false;
    refreshLoginLock();
  }
  if (name === 'sent') {
    $('#sent-email').textContent = S.resetEmail || '';
    refreshResendLock();
  }
  if (name === 'recoveryConfirm') {
    const email = S.pendingRecovery?.email || '';
    const masked = email ? maskEmail(email) : '';
    $('#recovery-confirm-text').textContent = t(masked ? 'recoveryConfirmLead' : 'recoveryConfirmLeadNoEmail');
    const chip = $('#recovery-confirm-email');
    chip.textContent = masked;
    chip.hidden = !masked;
  }
  if (name === 'reset') {
    // Tanpa sesi recovery, form tidak bisa menyimpan apa-apa: nonaktifkan
    // + jelaskan linknya tidak valid (bukan form yang rusak).
    const ok = !!S.session;
    $('#reset-password').disabled = !ok;
    $('#reset-confirm').disabled = !ok;
    $('#reset-submit').disabled = !ok;
    if (!ok) { errBox.textContent = t('resetLinkInvalid'); errBox.hidden = false; }
    refreshResetHint();
    refreshPwMeter('reset', $('#reset-password').value);
  }
}

// Link reset email memakai hash #access_token=...&type=recovery (implicit
// flow) atau query ?code=... (PKCE). Periksa hash langsung, karena event
// PASSWORD_RECOVERY bisa terpancar sebelum listener terdaftar.
function isRecoveryHash(hash) {
  const h = String(hash === undefined ? window.location.hash : hash || '');
  return /(?:^|[&#?])type=recovery(?:&|$)/.test(h);
}

// Ronde 64: baca parameter recovery dari URL SENDIRI, sebelum penanganan
// sesi apa pun. Dengan detectSessionInUrl:false, GoTrue tidak lagi
// mengonsumsi hash (dulu: hash dibersihkan saat init klien, sebelum app.js
// sempat membaca isRecoveryHash, link reset malah masuk ke aplikasi).
// Bentuk yang dikenali: hash implicit (#access_token=...&refresh_token=...
// &type=recovery) dan query PKCE (?code=...). Hash recovery tanpa token
// tetap dianggap recovery yang tidak valid (bukan masuk biasa).
function readRecoveryParams() {
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  if (hashParams.get('type') === 'recovery') {
    const access_token = hashParams.get('access_token');
    const refresh_token = hashParams.get('refresh_token');
    if (access_token && refresh_token) return { kind: 'hash', access_token, refresh_token };
    return { kind: 'invalid' };
  }
  const query = new URLSearchParams(window.location.search);
  const code = query.get('code');
  if (code) return { kind: 'pkce', code };
  return null;
}

// Ronde 66: daftar id sesi recovery yang tidak boleh masuk aplikasi.
// Sesi recovery dibuat tab reset (setSession) lalu tersimpan di
// localStorage yang dibagi semua tab origin yang sama; tanpa daftar ini,
// tab lain tanpa hash menemukannya lewat getSession / storage event lalu
// masuk aplikasi (bug yang dilaporkan user: tab yang tidak login jadi
// login sendiri). Id diambil dari klaim session_id di payload JWT
// access_token (stabil saat refresh; token mentah berputar). Tanpa TTL:
// sesi recovery tidak boleh masuk aplikasi selamanya; entri yatim (tab
// ditutup di tengah reset) tidak berbahaya.
const RECOVERY_SESSIONS_KEY = 'ole_recovery_sessions';
const RECOVERY_SESSIONS_MAX = 10;
function decodeJwtPayload(token) {
  try {
    if (!token) return null;
    const parts = token.split('.');
    if (parts.length < 2 || !parts[1]) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch (e) {
    console.error('jwt payload', e);
    return null;
  }
}
function recoverySessionId(session) {
  const json = decodeJwtPayload(session?.access_token);
  if (!json) return null;
  return typeof json?.session_id === 'string' && json.session_id ? json.session_id : null;
}
// Ronde 66 (item 9): pertahanan lapis kedua, menangkap sesi recovery
// yang tidak tertandai di daftar blokir (mis. sesi yang sudah bocor
// sebelum ronde ini). Login normal di aplikasi ini HANYA email+password
// (tidak ada OTP/magic-link/OAuth), jadi sesi yang amr-nya ada dan
// ter-parse tetapi tanpa method password pasti berasal dari link
// recovery (token recovery diverifikasi GoTrue sebagai OTP). Nilai
// amr=otp untuk sesi recovery asli adalah HIPOTESIS, belum terbukti
// live; verifikasi saat user klik link asli lagi setelah deploy.
// Fail-open: amr tidak ada / tidak ter-parse / decode gagal -> jangan
// blokir lewat amr (daftar blokir tetap jalan sebagai mekanisme utama).
// Kembali true bila amr berisi password, false bila amr ada tetapi tanpa
// password (blokir), null bila tidak dapat diputuskan (jangan blokir).
function recoveryAmrHasPassword(session) {
  const json = decodeJwtPayload(session?.access_token);
  if (!json) return null;
  const amr = json?.amr;
  if (!Array.isArray(amr)) return null;
  return amr.some((e) => e && e.method === 'password');
}
function readRecoverySessions() {
  try {
    const v = JSON.parse(localStorage.getItem(RECOVERY_SESSIONS_KEY) || '[]');
    return Array.isArray(v) ? v.filter((e) => e && typeof e.id === 'string') : [];
  } catch (e) { return []; }
}
function markRecoverySession(session) {
  const id = recoverySessionId(session);
  if (!id) return;
  const list = readRecoverySessions().filter((e) => e.id !== id);
  list.unshift({ id, at: Date.now() });
  try { localStorage.setItem(RECOVERY_SESSIONS_KEY, JSON.stringify(list.slice(0, RECOVERY_SESSIONS_MAX))); } catch (e) { /* abaikan */ }
}
function unmarkRecoverySession(session) {
  const id = recoverySessionId(session);
  if (!id) return;
  const list = readRecoverySessions().filter((e) => e.id !== id);
  try { localStorage.setItem(RECOVERY_SESSIONS_KEY, JSON.stringify(list)); } catch (e) { /* abaikan */ }
}
function isRecoverySession(session) {
  const id = recoverySessionId(session);
  if (!id) return false;
  return readRecoverySessions().some((e) => e.id === id);
}

// Ronde 66 (item 7): bersihkan sesi recovery saat alur reset
// ditinggalkan (tab ditutup / reload / navigasi pergi). Daftar blokir
// saja tidak cukup: sesi yang ditinggalkan tetap hidup di localStorage
// dan bisa dipakai tab lain. Pembersihan di sini sinkron (localStorage
// saja, tanpa network), karena pagehide belum tentu memberi waktu
// signOut async selesai.
function goTrueStorageKey() {
  try {
    const host = new URL(SUPABASE_URL).hostname;
    const ref = host.split('.')[0];
    return ref ? 'sb-' + ref + '-auth-token' : null;
  } catch (e) { return null; }
}
function storedRecoverySessionId() {
  try {
    const key = goTrueStorageKey();
    if (!key) return null;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return recoverySessionId(JSON.parse(raw));
  } catch (e) { return null; }
}
function onRecoveryPagehide(e) {
  // bfcache: halaman mungkin dipulihkan dengan sesi in-memory yang
  // masih dipakai; jangan bersihkan, daftar blokir tetap mencegahnya
  // masuk aplikasi.
  if (e && e.persisted) return;
  if (S.authScreen !== 'reset' && S.authScreen !== 'resetDone') return;
  const session = S.session;
  if (!session) return;
  const id = recoverySessionId(session);
  if (!id || !isRecoverySession(session)) return;
  // Hanya hapus kunci storage bila isinya memang sesi recovery ini.
  // Tab lain mungkin sudah login normal dan menimpa kunci itu dengan
  // sesi baru (id beda); sesi itu tidak boleh ikut terhapus.
  let removed = false;
  try {
    if (storedRecoverySessionId() === id) {
      localStorage.removeItem(goTrueStorageKey());
      removed = true;
    }
  } catch (err) { /* abaikan */ }
  if (removed) unmarkRecoverySession(session);
}
function armRecoveryPagehide() {
  window.removeEventListener('pagehide', onRecoveryPagehide);
  window.addEventListener('pagehide', onRecoveryPagehide);
}
function disarmRecoveryPagehide() {
  window.removeEventListener('pagehide', onRecoveryPagehide);
}

function resetErrorMessage(err) {
  const m = String(err?.message || '');
  if (/session missing|no session|invalid.*(token|jwt)|expired|jwt expired/i.test(m)) return t('resetLinkInvalid');
  if (/password.*(6|short|weak)|weak/i.test(m)) return t('authErrWeak');
  if (/failed to fetch|network/i.test(m)) return t('errNetwork');
  return t('authErrGeneric');
}

function setResetHint(state) {
  const el = $('#reset-match-hint');
  el.classList.remove('ok', 'bad');
  if (state === 'match') { el.textContent = t('passwordMatch'); el.classList.add('ok'); }
  else if (state === 'mismatch') { el.textContent = t('passwordMismatch'); el.classList.add('bad'); }
  else { el.textContent = ''; }
}
function refreshResetHint() {
  const pw = $('#reset-password').value;
  const cf = $('#reset-confirm').value;
  if (!cf) { setResetHint(''); return; }
  setResetHint(pw === cf ? 'match' : 'mismatch');
}
$('#reset-password').addEventListener('input', refreshResetHint);
$('#reset-confirm').addEventListener('input', refreshResetHint);
// Ronde 63 (amandemen): meter kekuatan mengikuti aturan passwordValid.
$('#reset-password').addEventListener('input', () => refreshPwMeter('reset', $('#reset-password').value));


// R177: tutup login CSRF tautan recovery (audit Fase 7 K1). Token di URL
// TIDAK langsung ditukar jadi sesi: pengguna mengonfirmasi dulu akun
// tujuan (email tersamar dari klaim token, hanya untuk tampilan; token
// tetap diverifikasi server saat setSession). Sesi aktif akun lain =
// link ditolak, sesi yang ada tidak disentuh. URL dibersihkan segera,
// token hanya hidup di memori tab ini selama konfirmasi.
function clearRecoveryUrl(dropQuery) {
  try {
    const url = new URL(window.location.href);
    url.hash = '';
    if (dropQuery) url.search = '';
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch (e) { /* abaikan */ }
}
function recoveryClaims(recovery) {
  if (recovery?.kind !== 'hash') return null;
  const json = decodeJwtPayload(recovery.access_token);
  if (!json) return null;
  return {
    sub: typeof json.sub === 'string' ? json.sub : '',
    email: typeof json.email === 'string' ? json.email : '',
  };
}
async function beginRecovery(recovery) {
  const claims = recoveryClaims(recovery);
  let existing = null;
  try { existing = await withTimeout(api.getSession(), 10000); } catch (e) { existing = null; }
  clearRecoveryUrl(recovery.kind === 'pkce');
  if (existing?.user && claims?.sub && existing.user.id !== claims.sub) {
    S.pendingRecovery = null;
    await handleSession(existing, 'INITIAL_SESSION');
    toast(t('recoveryConfirmMismatch'));
    return;
  }
  S.pendingRecovery = { recovery, email: claims?.email || '', sub: claims?.sub || '', existing };
  showAuth();
  showAuthScreen('recoveryConfirm');
}
async function confirmRecovery(btn) {
  const pending = S.pendingRecovery;
  if (!pending) { showAuthScreen('login'); return; }
  if (!setBtnBusy(btn, true)) return;
  S.pendingRecovery = null;
  const { recovery } = pending;
  S.recoveryExchangePending = true;
  try {
    let session = null;
    if (recovery.kind === 'hash') {
      // Tandai sebelum setSession menulis localStorage (Ronde 66).
      markRecoverySession({ access_token: recovery.access_token });
      const { session: s } = await withTimeout(api.setSession({ access_token: recovery.access_token, refresh_token: recovery.refresh_token }), 10000);
      session = s;
    } else if (recovery.kind === 'pkce') {
      const { session: s } = await withTimeout(api.exchangeCodeForSession(recovery.code), 10000);
      session = s;
    }
    // Klaim token tidak cocok dengan sesi hasil tukar = jangan dipakai.
    if (session && pending.sub && session.user?.id !== pending.sub) {
      try { await api.signOut(); } catch (e) { /* abaikan */ }
      session = null;
    }
    if (session) markRecoverySession(session);
    setBtnBusy(btn, false);
    enterRecovery(session);
  } catch (e) {
    console.error('confirm recovery', e);
    setBtnBusy(btn, false);
    enterRecovery(null);
  } finally {
    S.recoveryExchangePending = false;
  }
}
async function cancelRecovery(btn) {
  const pending = S.pendingRecovery;
  S.pendingRecovery = null;
  if (pending?.existing?.user) {
    if (!setBtnBusy(btn, true)) return;
    await handleSession(pending.existing, 'INITIAL_SESSION');
    setBtnBusy(btn, false);
    return;
  }
  showAuthScreen('login');
}

// Masuk ke layar atur ulang dari link email. Sesi recovery dibuat boot
// secara eksplisit (setSession / exchangeCodeForSession), bukan oleh klien.
// Parameter recovery dibersihkan dari URL supaya reload tidak memproses
// ulang link yang sama dan token tidak tertinggal di address bar/riwayat;
// ?code= dibuang beserta seluruh query (link reset tidak membawa query lain
// yang bermakna bagi aplikasi).
function enterRecovery(session, opts = {}) {
  try {
    const url = new URL(window.location.href);
    url.hash = '';
    if (opts.dropQuery) url.search = '';
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  } catch (e) { /* abaikan */ }
  S.session = session || null;
  S.user = session?.user || null;
  showAuth();
  showAuthScreen('reset');
  // Ronde 66: persenjatai pembersihan bila tab reset ditinggalkan
  // (ditutup / reload / navigasi pergi) sebelum reset selesai.
  armRecoveryPagehide();
}

// Kembali ke layar masuk dari layar reset/berhasil: hapus dulu sesi
// recovery yang tersimpan, supaya sesi itu tidak langsung memasukkan
// pengguna saat boot berikutnya.
async function exitRecoveryToLogin(btn) {
  if (!setBtnBusy(btn, true)) return;
  // Ronde 66: simpan dulu sesi recovery saat ini. signOut memancarkan
  // SIGNED_OUT dan handleSession men-null-kan S.session sebelum baris
  // unmark tercapai; bila unmark memakai S.session sesudah signOut, id
  // sesi tidak pernah terhapus dari daftar blokir (terbukti harness).
  const session = S.session;
  let signedOut = false;
  try { await api.signOut(); signedOut = true; } catch (e) { /* tetap lanjut ke login */ }
  // Ronde 66: hapus id sesi recovery dari daftar blokir, tapi hanya bila
  // signOut berhasil. Bila signOut gagal, sesi mungkin masih hidup di
  // localStorage; daftar tetap memblokirnya supaya tab lain tidak ikut
  // masuk aplikasi.
  if (signedOut) unmarkRecoverySession(session);
  // Ronde 66: keluar dari alur reset dengan benar (signOut sudah jalan),
  // jadi handler pagehide tidak perlu lagi.
  disarmRecoveryPagehide();
  S.session = null;
  S.user = null;
  setBtnBusy(btn, false);
  showAuthScreen('login');
}

$('#auth-forgot').addEventListener('click', () => { showAuthScreen('forgot'); });
$('#forgot-back').addEventListener('click', () => { showAuthScreen('login'); });
$('#sent-back').addEventListener('click', () => { showAuthScreen('login'); });
$('#sent-resend').addEventListener('click', async () => {
  // Ronde 63 (amandemen): kirim ulang bertingkat. Sukses maupun galat
  // generik (anti-enumerasi) menaikkan kunci berikutnya; galat jaringan
  // tidak dihitung.
  const email = S.resetEmail;
  if (!email) { showAuthScreen('login'); return; }
  const st = readBackoff('reset', email);
  if (Date.now() < st.nextAllowedAt) { refreshResendLock(); return; } // pengaman ganda
  const btn = $('#sent-resend');
  if (!setBtnBusy(btn, true)) return;
  try {
    await api.requestPasswordReset(email);
    recordResend(email);
    toast(t('resendToast'));
    setBtnBusy(btn, false);
    refreshResendLock();
  } catch (err) {
    const m = String(err?.message || '');
    if (/failed to fetch|network/i.test(m)) {
      const errBox = $('#auth-error');
      showNetErr(errBox);
      errBox.hidden = false;
      setBtnBusy(btn, false);
      refreshResendLock();
    } else {
      recordResend(email);
      toast(t('resendToast'));
      setBtnBusy(btn, false);
      refreshResendLock();
    }
  }
});
$('#recovery-confirm-yes').addEventListener('click', (e) => { confirmRecovery(e.currentTarget); });
$('#recovery-confirm-no').addEventListener('click', (e) => { cancelRecovery(e.currentTarget); });
$('#reset-back').addEventListener('click', (e) => { exitRecoveryToLogin(e.currentTarget); });
$('#reset-done-back').addEventListener('click', (e) => { exitRecoveryToLogin(e.currentTarget); });

$('#forgot-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#forgot-email').value.trim();
  const errBox = $('#auth-error');
  const noteBox = $('#auth-notice');
  errBox.hidden = true;
  noteBox.hidden = true;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    errBox.textContent = t('authErrEmail');
    errBox.hidden = false;
    return;
  }
  // Ronde 63 (amandemen): bila link untuk email ini baru saja dikirim dan
  // kuncinya masih berjalan, tampilkan layar sent dengan hitungan mundur
  // tanpa mengirim ulang (menutup celah reload-lalu-kirim-ulang).
  if (Date.now() < readBackoff('reset', email).nextAllowedAt) {
    S.resetEmail = email;
    showAuthScreen('sent');
    return;
  }
  const btn = $('#forgot-submit');
  if (!setBtnBusy(btn, true)) return;
  try {
    await api.requestPasswordReset(email);
    recordResend(email); // percobaan #1, kunci 60 detik
    S.resetEmail = email;
    showAuthScreen('sent');
  } catch (err) {
    // Anti-enumerasi: galat apa pun (termasuk email tidak terdaftar)
    // menampilkan pesan yang sama, kecuali jaringan mati, yang harus jujur.
    const m = String(err?.message || '');
    if (/failed to fetch|network/i.test(m)) {
      showNetErr(errBox);
      errBox.hidden = false;
    } else {
      recordResend(email);
      S.resetEmail = email;
      showAuthScreen('sent');
    }
  } finally {
    setBtnBusy(btn, false);
  }
});

$('#reset-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errBox = $('#auth-error');
  const noteBox = $('#auth-notice');
  errBox.hidden = true;
  noteBox.hidden = true;
  const pw = $('#reset-password').value;
  if (!passwordValid(pw)) { errBox.textContent = t('authErrWeak'); errBox.hidden = false; return; }
  if (pw !== $('#reset-confirm').value) { errBox.textContent = t('passwordMismatch'); errBox.hidden = false; return; }
  if (!S.session) { errBox.textContent = t('resetLinkInvalid'); errBox.hidden = false; return; }
  const btn = $('#reset-submit');
  if (!setBtnBusy(btn, true)) return;
  try {
    await api.updatePassword(pw);
    clearSecrets();
    showAuthScreen('resetDone');
  } catch (err) {
    errBox.textContent = resetErrorMessage(err);
    errBox.hidden = false;
  } finally {
    setBtnBusy(btn, false);
  }
});

// R83: kepala profil trader tidak ikut di-render ulang oleh
// renderTraderProfileBody; tanpa ini, tombol Ikuti yang disembunyikan
// Q1(c) tidak pernah muncul bila profil dibuka sebelum data ikutan
// selesai dimuat. Hanya membangun ulang followbox bila keberadaan tombol
// Ikuti tidak cocok dengan flag (bila cocok, cukup sinkronkan label).
// Jumlah pengikut di baris sub bawah username, tidak ikut dibangun ulang.
function paintTraderFollowbox() {
  const box = document.querySelector('#trader-profile .followbox');
  if (!box || !S.traderProfileId) return;
  const expected = followBtnHtml(S.traderProfileId);
  const hasBtn = !!box.querySelector('[data-follow]');
  if ((expected !== '') === hasBtn) { paintFollowButtons(S.traderProfileId); return; }
  const tr = S.traders.find((x) => x.profile_id === S.traderProfileId);
  if (!tr) return;
  // R115: jumlah pengikut kini di baris sub bawah username, di luar
  // followbox, jadi membangun ulang tombol tidak menyentuhnya.
  // R151: bagikan kini di baris username, di luar followbox, jadi
  // membangun ulang tombol Ikuti/Langganan tidak menyentuhnya.
  box.innerHTML = `${followBtnHtml(S.traderProfileId)}${subscribeBtnHtml(S.traderProfileId)}<span id="tp-admin-sanction"></span>`;
  const root = document.querySelector('#trader-profile');
  if (root) bindFollowSubscribe(root);
  paintTraderProfileSanction();
}

// R83: repaint sesudah pemuat latar selesai, hanya konten di dalam #app,
// TIDAK pernah showApp/showView (R64: jangan timpa layar reset).
function repaintBootData() {
  if (!S.user) return;
  if (S.authScreen === 'reset' || S.authScreen === 'resetDone') return;
  if (S.view === 'home') { renderHomeList(); return; }
  if (S.view === 'trader' && S.traderProfileId) {
    // Bila kepala profil belum ter-render (mis. tautan #trader dibuka
    // sebelum daftar trader termuat, renderTraderProfile menampilkan
    // galat), render ulang penuh supaya profil pulih sendiri sesudah
    // daftar tiba; bila kepala sudah ada, cukup isi + followbox.
    if (!document.querySelector('#trader-profile-body')) { renderTraderProfile(); return; }
    renderTraderProfileBody(S.traderProfileId);
    paintTraderFollowbox();
    return;
  }
  if (S.view === 'search') { renderSearchList(); }
}

// R83: pemuat latar boot, aplikasi tampil dulu (showApp di handleSession),
// data menyusul per kelompok. Tiap kelompok: timeout 10 dtk (Q3, pola D07),
// fallback "nilai lama dipertahankan" (G18), cek seq + uid sebelum tulis
// state (batal bila pengguna keluar atau berganti di tengah boot).
async function loadBootData() {
  const uid = S.user && S.user.id;
  if (!uid) return;
  if (__bootLoadRunning && __bootLoadUid === uid) return; // run pengguna yang sama sudah jalan
  __bootLoadSeq += 1;
  const seq = __bootLoadSeq;
  __bootLoadUid = uid;
  __bootLoadRunning = true;
  try {
    await Promise.all([
      withTimeout(bootLoadGroup1(seq, uid), 10000).catch(() => {}),
      withTimeout(bootLoadGroup2(seq, uid), 10000).catch(() => {}),
      withTimeout(bootLoadGroup3(seq, uid), 10000).catch(() => {}),
    ]);
  } catch (e) { /* tiap kelompok sudah menangani galatnya sendiri */ }
  finally {
    if (__bootLoadSeq === seq) { __bootLoadRunning = false; __bootLoadUid = null; }
  }
}

// R83 kelompok 1 (Q2: badge lonceng di sini): identitas + harga + notifikasi.
async function bootLoadGroup1(seq, uid) {
  startPricePolling();
  const identity = (async () => {
    try { await refreshIdentity(); } catch (e) { /* refreshIdentity sudah toast sendiri */ }
    if (bootLoadStillCurrent(seq, uid)) repaintBootData();
  })();
  const prices = (async () => {
    try { await refreshPrices(); } catch (e) { /* refreshPrices tidak pernah throw */ }
  })();
  const registry = (async () => {
    try { S.cryptoPairs = await api.getCryptoPairs(); } catch (e) { /* registry lama dipertahankan */ }
  })();
  const notifs = (async () => {
    try { await loadNotifications(); } catch (e) { /* loadNotifications tidak pernah throw */ }
  })();
  // R191: peran admin untuk tampil/sembunyi menu Admin.
  const role = (async () => { await loadAdminRole(); })();
  await Promise.all([identity, prices, registry, notifs, role]);
}

// R83 kelompok 2: trader + langganan, lalu hitungan pengikut.
async function bootLoadGroup2(seq, uid) {
  const [tr, sb] = await Promise.allSettled([api.listTraders(), api.listMySubscriptions(uid)]);
  if (!bootLoadStillCurrent(seq, uid)) return;
  // R83 §7: gagal ambil = nilai lama dipertahankan, bukan dikosongkan.
  if (tr.status === 'fulfilled') S.traders = tr.value;
  if (sb.status === 'fulfilled') S.mySubs = sb.value;
  try {
    // R26: kegagalan hitungan BUKAN 0, gagal = null, nilai lama dipertahankan.
    const counts = await Promise.all(S.traders.map((t) => api.countFollowers(t.profile_id).catch(() => null)));
    if (!bootLoadStillCurrent(seq, uid)) return;
    S.traders.forEach((t, i) => { if (counts[i] !== null && counts[i] !== undefined) S.followerCounts[t.profile_id] = counts[i]; });
    paintAllFollowerCounts();
  } catch (e) { /* abaikan, nilai lama dipertahankan */ }
  if (bootLoadStillCurrent(seq, uid)) repaintBootData();
}

// R83 kelompok 3: demo + salinan + ikutan (tombol Salin/Ikuti Q1(c)).
async function bootLoadGroup3(seq, uid) {
  const demo = (async () => {
    try {
      const ids = await api.listDemoTraderIds();
      if (!bootLoadStillCurrent(seq, uid)) return;
      S.demoIds = new Set(ids);
    } catch (e) {
      // R83 §7: gagal ambil = demo lama dipertahankan, bukan dikosongkan.
    }
  })();
  const copies = (async () => {
    try {
      const rows = await api.listMyCopies(uid);
      if (!bootLoadStillCurrent(seq, uid)) return;
      setMyCopies(rows);
    } catch (e) { /* salinan dimuat ulang saat membuka menu Follower */ }
    finally {
      // Flag = percobaan selesai (sukses atau gagal), supaya tombol tidak
      // hilang permanen bila fetch gagal; label memakai data terbaik yang ada.
      if (bootLoadStillCurrent(seq, uid)) S.copiesLoaded = true;
    }
    if (bootLoadStillCurrent(seq, uid)) repaintBootData();
  })();
  const follows = (async () => {
    try {
      const rows = await api.listMyFollows(uid);
      if (!bootLoadStillCurrent(seq, uid)) return;
      S.myFollows = rows;
    } catch (e) { /* ikutan dimuat ulang saat membuka Cari / Trader */ }
    finally {
      if (bootLoadStillCurrent(seq, uid)) S.followsLoaded = true;
    }
    if (bootLoadStillCurrent(seq, uid)) repaintBootData();
  })();
  await Promise.all([demo, copies, follows]);
}

async function handleSession(session, event = 'INITIAL_SESSION') {
  // Ronde 63: hash recovery di URL berarti pengguna sedang mereset, bukan
  // masuk biasa. Jangan jalankan jalur normal (showApp) walau sesi ada;
  // serahkan ke layar atur ulang. Ini menutup balapan antara event
  // INITIAL_SESSION klien dan getSession manual di init.
  // Ronde 67: boot masih menukar token recovery jadi sesi (flag true)
  // dan event ini membawa session null (INITIAL_SESSION dari profil
  // bersih). JANGAN panggil enterRecovery(null): itu merender layar
  // reset tidak valid sesaat sebelum setSession selesai. Tunggu saja:
  // boot memanggil enterRecovery(session) begitu penukaran selesai.
  if (isRecoveryHash()) {
    // R177: selama konfirmasi identitas berjalan, event sesi apa pun
    // tidak boleh menukar token atau masuk aplikasi.
    if (S.recoveryExchangePending || S.pendingRecovery) return;
    enterRecovery(session);
    return;
  }
  if (S.authScreen === 'recoveryConfirm') return;
  // Ronde 63: sedang di layar atur ulang / berhasil, event sesi (mis.
  // TOKEN_REFRESHED pada sesi recovery) tidak boleh memindahkan pengguna
  // ke aplikasi sebelum reset selesai. Sesi null dari klien (mis. event
  // INITIAL_SESSION yang datang terlambat) DIABAIKAN, jangan timpa sesi
  // recovery yang sudah ada; bila sesi justru datang terlambat saat form
  // masih nonaktif, aktifkan form. Submit tetap fail-closed bila sesi
  // memang tidak ada (resetLinkInvalid).
  if (S.authScreen === 'reset' || S.authScreen === 'resetDone') {
    if (session) {
      const wasDisabled = S.authScreen === 'reset' && !S.session;
      S.session = session;
      S.user = session.user || null;
      if (wasDisabled) showAuthScreen('reset');
    }
    return;
  }
  // Ronde 66: sesi recovery tidak boleh masuk aplikasi di tab lain.
  // Sesi itu dibuat tab reset dan tersimpan di localStorage yang dibagi
  // semua tab; tab tanpa hash yang menemukannya lewat getSession /
  // storage event harus tetap di layar masuk. Syarat !S.session
  // melindungi login normal (id sesi beda, tidak ada di daftar) dan tab
  // yang sudah di aplikasi (sesi normal, tidak ditendang keluar).
  // Cabang ini SENGAJA tidak assign S.session, supaya event berikutnya
  // tetap terblokir. Gagal decode JWT -> fail-open (isRecoverySession
  // false, jalur normal tetap jalan).
  // Lapis kedua (item 9): cek amr. Sesi yang amr-nya ada tetapi tanpa
  // method password (recoveryAmrHasPassword false) juga diblokir, untuk
  // menangkap sesi recovery yang tidak tertandai di daftar blokir
  // (mis. yang sudah bocor sebelum ronde ini). amr=otp untuk sesi
  // recovery asli adalah hipotesis, belum terbukti live.
  if (session && !S.session && (isRecoverySession(session) || recoveryAmrHasPassword(session) === false)) {
    showAuth();
    return;
  }
  // R9-1: putuskan navigasi DI AWAL (sebelum await) + hanya untuk login yang
  // benar-benar baru. Supabase (GoTrue) memancarkan SIGNED_IN ulang setiap
  // kali tab kembali aktif (listener visibilitychange internal →
  // _recoverAndRefresh → notify SIGNED_IN bila sesi masih valid), dan
  // INITIAL_SESSION bisa datang dua kali saat boot (listener onAuthChange +
  // getSession manual). Tanpa guard, setiap event itu memaksa showView('home')
  // dan menimpa navigasi pengguna — inilah "lompat ke Beranda" yang tersisa
  // setelah C-01 (ronde 8 hanya menggerbang TOKEN_REFRESHED/USER_UPDATED).
  const prevUserId = S.user?.id || null;
  const newUserId = session?.user?.id || null;
  const isFreshLogin = Boolean(newUserId) && (newUserId !== prevUserId || __oleHomeNavDoneFor !== newUserId);
  S.session = session;
  S.user = session?.user || null;
  // R83: pengguna berganti (termasuk keluar) = state khusus-pengguna kembali
  // netral SEBELUM aplikasi tampil, supaya showApp dini tidak pernah
  // menampilkan data pengguna lama. Trader + harga bersifat global, dibiarkan.
  if (newUserId !== prevUserId) {
    invalidateBootLoad();
    S.profile = null; S.trader = null;
    S.mySubs = []; S.myFollows = []; S.myCopies = []; S.copiedIds = new Set();
    S.mySignals = []; S.traderSignals = [];
    S.notifs = []; S.followerCounts = {}; S.demoIds = new Set();
    S.copiesLoaded = false; S.followsLoaded = false;
    // R188 revisi3: laporan ikut netral, tampilan khusus admin tidak
    // boleh terbawa ke pengguna berikutnya di tab yang sama.
    S.reports = []; S.reportsLoaded = false; S.reportsLoading = false;
    S.adminReports = null; S.adminReportsLoading = false;
    S.adminRoles = null; S.adminRolesLoading = false; S.adminRoleForm = null;
    S.adminRole = null; S.adminUsername = null; S.adminUsernameCustom = false; S.adminRoleLoaded = false; S.adminTab = 'withdraw';
    S.adminAudit = null; S.adminAuditLoading = false; S.adminAuditError = false;
    S.wdAdmin = null; S.wdAdminLoading = false; S.wdAdminError = false;
    paintAdminNav(); paintHpProfile();
    // R83: lonceng ikut direset supaya hitungan belum dibaca pengguna lama
    // tidak tertinggal (dan tidak sempat tampil ke pengguna berikutnya
    // sebelum notifikasi barunya dimuat).
    paintNotifBadge();
  }
  // Ronde 63 (amandemen): masuk berhasil me-reset hitungan gagal login.
  if (S.user?.email) clearBackoff('login', S.user.email);
  if (!S.user) {
    __oleHomeNavDoneFor = null;
    stopPricePolling(); // R37: jangan ambil harga lagi setelah keluar.
    showAuth();
    return;
  }
  if (isFreshLogin) __oleHomeNavDoneFor = newUserId;
  // R83: tampilkan aplikasi SEGERA sesudah sesi diputuskan, data menyusul
  // lewat pemuat latar (loadBootData, fire-and-forget). Cek R64 di sini:
  // event PASSWORD_RECOVERY yang datang saat getSession menunggu tidak
  // boleh tertimpa showApp().
  if (S.authScreen === 'reset' || S.authScreen === 'resetDone' || S.authScreen === 'recoveryConfirm') return;
  showApp();
  // C-01 + R9-1: hanya pindah ke Beranda saat pertama kali masuk / sesi awal
  // untuk user ini. SIGNED_IN ulang (tab kembali aktif, refresh lintas-tab)
  // dan INITIAL_SESSION kedua hanya memuat ulang data — jangan sentuh
  // tampilan yang sedang dibuka pengguna.
  if (isFreshLogin && (event === 'INITIAL_SESSION' || event === 'SIGNED_IN')) {
    showView('home');
    // B-01/B4-02: tautan bagikan profil (#trader/<id>) dibuka setelah masuk.
    openTraderFromHash();
    openWalletNotMeFromHash();
  }
  loadBootData();
}

// ---------------------------------------------------------- kartu sinyal ---
function statusPill(status) {
  const cls = { PENDING: '', AKTIF: 'green', WIN: 'green', LOSS: 'red', CANCELLED: '', EXPIRED: '' }[status] || '';
  const label = { PENDING: 'pending', AKTIF: 'active', WIN: 'win', LOSS: 'loss', CANCELLED: 'cancelled', EXPIRED: 'expired' }[status] || status;
  return `<span class="pill ${cls}">${esc(t(label))}</span>`;
}

function priceOf(pair) {
  const v = S.prices.get(pair);
  return typeof v === 'number' && v > 0 ? v : null;
}
// R99: baris registry pair Binance (decimals dll); null bila belum dimuat.
function registryRow(pair) {
  return (S.cryptoPairs || []).find((r) => r.symbol === pair) || null;
}
// ------------------------------------------------------- harga live (R37) ---
// D-R37-1: harga HANYA dimuat sekali saat boot (handleSession) — "Harga
// sekarang" + floating di kartu sinyal beku selama halaman terbuka. Perbaikan:
// polling tiap 1 menit (mark price Binance berubah tiap 1 menit via cron
// fetch-binance-prices Ronde 98; 1 menit menangkap tiap update tanpa
// membanjiri) + repaint murah
// dari cache. Satu timer saja (guard __priceTimer), dihentikan saat keluar.
const PRICE_POLL_MS = 1 * 60 * 1000;
let __priceTimer = null;
let __priceRefreshing = false;
let __lastPriceFetchAt = 0;
function paintTicker() {
  const box = $('#ticker');
  const track = $('#ticker-track');
  if (!box || !track) return;
  // Hanya pair yang punya harga live — tidak pernah diisi angka karangan.
  const pairs = CRYPTO_PAIRS.filter((p) => priceOf(p) !== null);
  if (pairs.length === 0) { box.hidden = true; track.innerHTML = ''; return; }
  box.hidden = false;
  const half = pairs.map((p) => {
    const now = priceOf(p);
    const prev = S.prevPrices.get(p);
    const dir = (typeof prev === 'number' && prev > 0)
      ? (now > prev ? 'up' : (now < prev ? 'down' : 'same')) : 'none';
    const arrow = dir === 'up' ? '<span class="tk-arrow up" aria-hidden="true">▲</span>'
      : dir === 'down' ? '<span class="tk-arrow down" aria-hidden="true">▼</span>' : '';
    return `<span class="tk-item" data-pair="${esc(p)}"><b class="tk-pair">${esc(p)}</b><span class="tk-price mono">${fmtNum(now, decimalsForPair(p, registryRow(p)))}</span>${arrow}</span>`;
  }).join('');
  // Track digandakan (paruh kedua aria-hidden): animasi translateX(-50%)
  // berputar mulus tanpa lompat. Mengganti isi track TIDAK me-restart
  // animasi CSS pada track itu sendiri, jadi marquee tidak meloncat tiap poll.
  track.innerHTML = `<span class="tk-half">${half}</span><span class="tk-half" aria-hidden="true">${half}</span>`;
}
function applyPrices(next) {
  if (!(next instanceof Map)) return false;
  // R37b (D-R37-10): prevPrices STICKY per pair — pembanding hanya maju
  // bila harga pair itu BENAR-BENAR berubah. Bila sama, prev dipertahankan
  // supaya panah arah gerakan terakhir TIDAK hilang di poll berikutnya
  // (sebelumnya S.prevPrices = S.prices menimpa di setiap poll, jadi panah
  // hanya hidup ≤5 menit lalu lenyap). Boot tetap tanpa panah: harga baru
  // yang belum pernah ada di S.prices tidak mengisi prev (cur bukan number).
  for (const [p, v] of next) {
    const cur = S.prices.get(p);
    if (typeof cur === 'number' && cur > 0 && v !== cur) S.prevPrices.set(p, cur);
  }
  S.prices = next;
  __lastPriceFetchAt = Date.now();
  paintTicker();
  return true;
}
async function refreshPrices() {
  if (!S.user || __priceRefreshing) return;
  __priceRefreshing = true;
  try {
    const next = await api.getCryptoPrices();
    if (applyPrices(next)) await refreshVisibleSignalLists();
  } catch (e) { /* gagal: nilai lama dipertahankan, bukan 0 (pola R26) */ }
  finally { __priceRefreshing = false; }
}
async function refreshVisibleSignalLists() {
  // R104g: poll harga 1 menit JUGA menyegarkan status sinyal tampilan
  // yang sedang terlihat, lalu repaint. Sebelumnya fungsi ini hanya
  // repaint dari cache, jadi badge kartu bisa PENDING ber menit-menit
  // sesudah sinyal AKTIF server-side (aktivasi hanya diketahui klien
  // saat navigasi/aksi). Perbaikan ini memakai fetcher + render yang
  // SUDAH DIPAKAI tiap tampilan, bukan jalur baru: home memakai
  // listPublicSignals + renderHomeList (fetch yang sama dengan
  // renderHome, tanpa skeleton dan tanpa reset filter), profil memakai
  // listTraderSignals + renderTraderProfileBody, office-trader memakai
  // listMySignals + paintOfficeList (renderOfficeList sendiri TIDAK
  // dipakai di sini karena gagal fetch di sana menampilkan pesan galat
  // dan menghapus daftar; di poll, gagal = cache lama dipertahankan,
  // pola R26), follower memakai listMyCopies + invalidate/ensureAllSignals
  // + renderOfficeFollowerTab. TIDAK ada timer kedua: satu-satunya
  // pemicu tetap __priceTimer.
  // Larangan lama di sini ("JANGAN renderHome/renderOffice") berlaku
  // untuk render PENUH (bangun ulang badan + form edit); bentuk baru
  // ini hanya me-refresh DATA lalu repaint daftar saja, jadi form edit
  // (di luar #office-list) dan filter tidak tersentuh.
  // R102-fix14: form posting ikut disegarkan tiap poll harga; hanya
  // teks/hitungan di rail (refreshRiskBox tidak pernah menyentuh nilai
  // input), jadi form edit tidak terhapus seperti renderTraderWork.
  if ($('#sig-form')) refreshRiskBox();
  // R83: jangan repaint saat layar reset (R64), konten #app sedang hidden.
  if (S.authScreen === 'reset' || S.authScreen === 'resetDone') return;
  try {
    // R112 (temuan 1 + 4 uji live 2026-12-11): poll yang sama juga
    // menyegarkan SALINAN dan NOTIFIKASI untuk semua tampilan. Dulu
    // salinan hanya disegarkan di tab Follower Sinyal, jadi salinan
    // yang lahir server-side (auto salin) tidak mengubah label tombol
    // kartu di Beranda/profil/Ruang Kerja Trader ("Salin sinyal"
    // padahal sudah tersalin). Notifikasi hanya dimuat saat boot,
    // jadi order_sent yang lahir selama sesi tidak pernah tampil
    // sampai reload. Satu mekanisme kesegaran, tanpa timer baru.
    // Gagal fetch salinan = cache lama dipertahankan (pola R26);
    // loadNotifications tidak pernah throw dan mengecat badge.
    const [copyRows] = await Promise.all([
      api.listMyCopies(S.user.id).catch(() => null),
      loadNotifications(),
    ]);
    if (copyRows) {
      setMyCopies(copyRows);
    }
    if (S.notifOpen) renderNotifPanel();
    if (S.view === 'home') {
      S.homeSignals = await api.listPublicSignals();
    } else if (S.view === 'trader' && S.traderProfileId) {
      S.traderSignals = await api.listTraderSignals(S.traderProfileId);
    } else if (S.view === 'office-trader' && S.officeTraderTab === 'sinyal') {
      // R105: hanya tab Sinyal. Tab Profil / Statistik dilewati
      // sepenuhnya supaya fetch tiap menit tidak sia-sia (tidak ada
      // #office-list di tab itu); pola guard yang sama dengan tab
      // Auto Salin / Binance di follower (R104g).
      S.mySignals = await api.listMySignals(S.user.id);
    } else if (S.view === 'office-follower' && S.followerTab === 'signals') {
      // R104g: hanya tab Sinyal. Tab Auto Salin / Binance dilewati
      // sepenuhnya supaya render ulang tidak menghapus editor risiko
      // atau konten tab yang sedang dipakai pengguna. Salinan sudah
      // disegarkan di atas (R112), tidak fetch dua kali.
      invalidateAllSignals();
      await ensureAllSignals();
    }
  } catch (e) { /* gagal: cache lama dipertahankan, repaint di bawah tetap jalan */ }
  if (S.view === 'home') { renderHomeList(); return; }
  if (S.view === 'trader' && S.traderProfileId) { renderTraderProfileBody(S.traderProfileId); return; }
  if (S.view === 'office-trader') { paintOfficeList(); return; }
  // R114: tab Salinan ikut dicat ulang dari salinan yang baru
  // disegarkan di atas; tab Auto Salin / Hubungkan tetap dilewati.
  if (S.view === 'office-follower' && (S.followerTab === 'signals' || S.followerTab === 'copies')) { renderOfficeFollowerTab(); }
}
function startPricePolling() {
  // Idempotent: handleSession bisa jalan berulang (GoTrue memancarkan
  // SIGNED_IN ulang saat tab kembali aktif) — timer kedua tidak dibuat.
  if (__priceTimer !== null) return;
  __priceTimer = setInterval(() => { refreshPrices(); }, PRICE_POLL_MS);
}
function stopPricePolling() {
  if (__priceTimer !== null) { clearInterval(__priceTimer); __priceTimer = null; }
}
function floatingUsd(sig) {
  const now = priceOf(sig.pair);
  if (now === null) return null;
  const entry = Number(sig.entry);
  const notional = Number(sig.notional_usdt);
  if (!(entry > 0) || !(notional > 0)) return null;
  const diff = now - entry;
  const signed = sig.direction === 'SELL' ? -diff : diff;
  return signed * notional / entry;
}
function riskTargetUsd(sig) {
  const rr = calcRr(Number(sig.entry), Number(sig.stop_loss), Number(sig.take_profit));
  const risk = calcCryptoRisk({ entry: Number(sig.entry), sl: Number(sig.stop_loss), notional: Number(sig.notional_usdt), refBalanceUsd: 0 });
  if (rr === null || !Number.isFinite(risk.riskUsd)) return { riskUsd: null, targetUsd: null, rr };
  return { riskUsd: risk.riskUsd, targetUsd: risk.riskUsd * rr, rr };
}

function pairHtml(pair) {
  // D58: XAUUSDT memakai tag emas seperti prototipe.
  return pair === 'XAUUSDT' ? `<span class="goldtag">${esc(pair)}</span>` : esc(pair);
}
function signalCardHtml(sig) {
  const tr = traderOf(sig);
  const name = traderHandle(tr); // publik: hanya @username (ronde 5)
  const level = levelOfSignal(sig);
  const mine = S.user && sig.trader_id === S.user.id;
  const locked = isLockedOrHidden(sig);
  const d = decimalsForPair(sig.pair, registryRow(sig.pair));
  const dirCls = sig.direction === 'BUY' ? 'buy' : 'sell';
  // D10: flag duplikat — dihitung sebelum cabang terkunci supaya tampil
  // juga di kartu terkunci (tidak membocorkan pair/arah).
  const dupHtml = dupFlagHtml(sig);
  // D02: kartu terkunci prototipe (lockedCardHTML) — pair, arah, entry,
  // SL, TP, hasil disembunyikan total; hanya nama/meta + judul terkunci +
  // tombol Langganan/Ikuti.
  if (locked) {
    return `<article class="sig ${dirCls}" data-sig="${esc(sig.id)}">
    <div class="sig-top"><button class="avatar-btn" data-profile="${esc(sig.trader_id)}" aria-label="${esc(name)}">${avatarImg(name, sig.trader_id, tr.trader_avatar_url, 'avatar-sm')}</button><div class="who"><button class="name" data-profile="${esc(sig.trader_id)}">${esc(name)}${verifiedBadge(level)}${demoBadge(sig.trader_id)}</button><div class="who-lvl"><span class="lvlbadge">${esc(levelName(level, getLang()))}</span></div></div><div class="right">${subBadgeHtml(sig.trader_id)}<span class="pill">${ICONS.lock} ${esc(t('locked'))}</span></div></div>
    <div class="locked-body"><span aria-hidden="true">${ICONS.lock}</span><div><div class="lt">${esc(t('lockedTitle'))}</div><div class="ld">${esc(lockedDescFor(sig.trader_id))}</div></div></div>
    ${dupHtml}
    <div class="sig-foot"><span class="facts">${esc(t('lockedTitle'))}</span>${subscribeBtnHtml(sig.trader_id)}${followBtnHtml(sig.trader_id)}</div>
  </article>`;
  }
  let levelsHtml;
  {
    // R54: sel ke-4 DIHAPUS dari kartu (dulu: Harga sekarang untuk sinyal
    // terbuka, Harga keluar untuk WIN/LOSS). Keduanya duplikat: harga
    // sekarang sudah tampil di baris status kartu (jarak entry / floating)
    // + Detail + ticker; harga keluar tetap di Detail. Tersisa 3 sel.
    levelsHtml = `<div class="sig-levels">
      <div class="lv"><small>${esc(t('entry'))}</small><b class="mono">${fmtNum(sig.entry, d)}</b></div>
      <div class="lv"><small>${esc(t('stopLoss'))}</small><b class="mono">${fmtNum(sig.stop_loss, d)}</b></div>
      <div class="lv"><small>${esc(t('takeProfit'))}</small><b class="mono">${fmtNum(sig.take_profit, d)}</b></div>
    </div>`;
  }
  // Angka hasil di kanan baris pair (sinyal tertutup saja, bertanda — D13).
  const resultHtml = (sig.status === 'WIN' || sig.status === 'LOSS') && sig.profit_usd !== null && sig.profit_usd !== undefined
    ? `<span class="sig-result ${sig.status === 'WIN' ? 'win' : 'loss'}">${esc(fmtUsd0(sig.profit_usd))} <span>(${sig.profit_pips !== null && sig.profit_pips !== undefined ? `${fmtPointsSigned(sig.profit_pips)} · ` : ''}${sig.r_value !== null && sig.r_value !== undefined ? esc(fmtRShort(sig.r_value)) : ''})</span></span>`
    : '';
  // B1-06: urutan aksi prototipe — Ubah → Batalkan → [ikon bagikan] →
  // Detail → Salin (PENDING) → Ikuti.
  // R9-4: sinyal PENDING yang sudah dibagikan tidak bisa diubah lagi —
  // tombol Ubah disembunyikan (server juga menolak, update_signal 'shared').
  // Batalkan tetap ada: membatalkan menarik sinyal, bukan mengubah isinya.
  const actions = [];
  if (!S.adminRole && mine && sig.status === 'PENDING') {
    if (!sig.shared_at) {
      actions.push(`<button class="btn" type="button" data-act="edit" data-sig="${esc(sig.id)}">${esc(t('editSignal'))}</button>`);
    }
    actions.push(`<button class="btn danger" type="button" data-act="cancel" data-sig="${esc(sig.id)}">${esc(t('cancelSignal'))}</button>`);
  }
  if (mine) {
    // R19: HANYA sinyal selesai (WIN/LOSS) yang bisa dibagikan — sinyal
    // yang dibagikan adalah bukti hasil akhir; PENDING/AKTIF belum punya
    // hasil. Tombol DISEMBUNYIKAN (bukan disabled yang membingungkan).
    // Sinyal PENDING yang sudah dibagikan SEBELUM R19 tetap terkunci
    // (grandfathered) — tombolnya juga hilang, bukan dibuka lagi.
    if (sig.status === 'WIN' || sig.status === 'LOSS') {
      // R119: ikon saja atas pilihan user sesudah pratinjau ikon-tombol
      // (menggantikan ikon + teks R9b); label Bagikan di tooltip.
      actions.push(iconBtnHtml(`data-act="share" data-sig="${esc(sig.id)}"`, ICONS.share, t('sigShare')));
    }
  }
  actions.push(`<button class="btn" type="button" data-act="detail" data-sig="${esc(sig.id)}">${esc(t('sigDetail'))}</button>`);
  // D29: Salin hanya bila PENDING; label berubah "Sudah disalin" bila sudah.
  // R83 Q1(c): tombol Salin disembunyikan sampai data salinan selesai dimuat.
  // Ronde 96: sinyal tertandai duplikat tidak bisa disalin (tombol hilang).
  const copied = S.copiedIds.has(sig.id);
  if (!S.adminRole && sig.status === 'PENDING' && S.copiesLoaded && !sig.duplicate_flagged) {
    actions.push(`<button class="btn" type="button" data-act="copy" data-sig="${esc(sig.id)}">${copied ? ICONS.check + ' ' : ICONS.copy + ' '}${esc(copied ? t('copied') : t('copySignal'))}</button>`);
  }
  if (!mine) actions.push(followBtnHtml(sig.trader_id));
  const editedBadge = (sig.version && Number(sig.version) > 1)
    ? ` <span class="pill edited">${esc(t('editedBadge'))}</span>` : '';
  return `<article class="sig ${dirCls}" data-sig="${esc(sig.id)}" tabindex="0" role="button">
    <div class="sig-top"><button class="avatar-btn" data-profile="${esc(sig.trader_id)}" aria-label="${esc(name)}">${avatarImg(name, sig.trader_id, tr.trader_avatar_url, 'avatar-sm')}</button><div class="who"><button class="name" data-profile="${esc(sig.trader_id)}">${esc(name)}${verifiedBadge(level)}${demoBadge(sig.trader_id)}</button><div class="who-lvl"><span class="lvlbadge">${esc(levelName(level, getLang()))}</span></div></div><div class="right">${subBadgeHtml(sig.trader_id)}</div></div>
    ${dupHtml}
    <div class="sig-head">
      <div class="sig-pair-row">
        <span class="sig-pair sig-pair-lg">${pairHtml(sig.pair)}</span>
        <span class="spacer"></span>
        ${resultHtml}
      </div>
      <div class="sig-dir-row">
        <span class="dir ${dirCls}">${esc(sig.direction)}</span>
        <span class="pill">${esc(t(sig.entry_type === 'stop' ? 'entryStop' : 'entryLimit'))}</span>
      </div>
    </div>
    ${levelsHtml}
    <div class="sig-pills">${statusPill(sig.status)}${editedBadge}</div>
    <div class="sig-actions">${actions.join('')}</div>
  </article>`;
}

function bindSignalCards(root) {
  $$('[data-profile]', root).forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      openTraderProfile(b.dataset.profile);
    });
  });
  bindFollowSubscribe(root);
  $$('[data-sig]', root).forEach((el) => {
    const open = () => openSignalDetail(el.dataset.sig);
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-act]')) return;
      open();
    });
    onEnterKey(el, open);
  });
  $$('[data-act]', root).forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.sig;
      const act = btn.dataset.act;
      if (act === 'detail') { openSignalDetail(id); return; }
      if (act === 'share') { const sg = findSignal(id); if (sg) shareBusy(btn, () => downloadShareCard(sg)); return; }
      if (act === 'copy') {
        if (!setBtnBusy(btn, true)) return;
        const copied = await copySignalText(id);
        setBtnBusy(btn, false);
        if (copied) paintCopyButtons(id);
        return;
      }
      if (act === 'edit') {
        const sig = findSignal(id);
        if (sig) startEditSignal(sig);
        return;
      }
      if (act === 'cancel') {
        const sig = findSignal(id);
        if (!sig) return;
        const yes = await confirmDialog(t('confirmCancelTitle'), t('confirmCancelBody'), t('yesCancel'));
        if (!yes || !setBtnBusy(btn, true)) return;
        try {
          const res = await api.cancelSignal(sig.id);
          if (!res.ok) { toast(rpcErrorMessage(res), true); return; }
          toast(t('toastCancelled'));
          invalidateAllSignals();
          await renderTraderWork();
          await renderHome();
        } catch (err) {
          toastNetwork();
        } finally {
          setBtnBusy(btn, false);
        }
      }
    });
  });
}

// Salin sinyal (B2-01 + B4-07): salin teks lengkap (format prototipe) ke
// clipboard DAN catat salinan ke tabel copies (notional = notional sinyal sumber).
// Salinan ganda tidak dicatat dua kali (unique DB) — toast membedakan
// "baru tercatat" vs "sudah ada di Jurnal". Mengembalikan true bila
// berhasil (pemanggil memperbarui tombolnya).
// ------------------------------------------------------- dialog Salin ------
// Ronde 103a: tombol Salin membuka DIALOG (bukan salin satu klik).
// Follower mengatur USDT + leverage + saldo acuan sendiri (Q8/Q9);
// risiko dihitung live pada notional efektif Q10; tombol Konfirmasi
// nonaktif bila ada galat. Salinan MANUAL tetap tercatat seperti
// sekarang (tanpa notifikasi baru, Q13); order ke Binance dikirim
// otomatis sejak R103b (terhubung) atau tetap manual (belum terhubung).
// Teks sinyal tetap disalin ke clipboard saat konfirmasi sukses
// (perilaku lama: eksekusi manual butuh teksnya).
async function copySignalText(id) {
  const sig = findSignal(id);
  if (!sig) return false;
  // R103b-fix56 (tetangga H-E fix55): sinyal bukan PENDING
  // memberi umpan balik toast, bukan diam (seperti cabang
  // terkunci/duplikat di bawah).
  if (sig.status !== 'PENDING') { toast(t('errNotpending'), true); return false; }
  // Paywall tetap berlaku (prototipe): sinyal terkunci tidak bisa disalin.
  if (isLockedOrHidden(sig)) { toast(lockedDescFor(sig.trader_id), true); return false; }
  // Ronde 96: sinyal yang ditandai duplikat tidak bisa disalin.
  if (sig.duplicate_flagged) { toast(t('errDuplicate'), true); return false; }
  // Ronde 103a: belum masuk -> layar masuk (dulu: toast errNetwork).
  if (!S.user) { showAuth(); return false; }
  // Ronde 103a: sudah disalin -> ringkasan, bukan dialog.
  if (S.copiedIds.has(id)) { openCopySummary(id); return true; }
  openCopyDialog(id);
  return true;
}

// Teks ringkasan sinyal untuk clipboard (dulu dibangun di copySignalText).
function copySignalShareText(sig) {
  const tr = traderOf(sig);
  const level = levelOfSignal(sig);
  const rt = riskTargetUsd(sig);
  const d = decimalsForPair(sig.pair, registryRow(sig.pair));
  const riskPoints = Math.abs(Number(sig.entry) - Number(sig.stop_loss)) / pointSize(Number(sig.entry));
  const targetPoints = Math.abs(Number(sig.take_profit) - Number(sig.entry)) / pointSize(Number(sig.entry));
  const rr = calcRr(Number(sig.entry), Number(sig.stop_loss), Number(sig.take_profit));
  return t('copyTextHead', { pair: sig.pair, dir: sig.direction, status: sig.status }) + '\n'
    + t('copyTraderLine', { handle: traderHandle(tr), lvl: `Level ${level} · ${levelName(level, getLang())}` }) + '\n'
    + `Entry: ${fmtNum(sig.entry, d)}\n`
    + `Stop Loss: ${fmtNum(sig.stop_loss, d)}\n`
    + `Take Profit: ${fmtNum(sig.take_profit, d)}\n`
    + t('copyRiskLine', { notional: fmtUsd(Number(sig.notional_usdt)), risk: rt.riskUsd !== null ? fmtUsd(rt.riskUsd) : '-', target: rt.targetUsd !== null ? fmtUsd(rt.targetUsd) : '-' }) + '\n'
    + t('copyDistLine', { sl: Math.round(riskPoints), tp: Math.round(targetPoints) }) + '\n'
    + `R:R 1:${rr !== null ? ds(rr.toFixed(2)) : '\u2014'}\n`
    + t('copyRLine', { r: t('copyNotDone') });
}

// Status pengiriman salinan untuk dialog sukses + ringkasan: jujur R103a.
function copyDeliveryStatus() {
  return S.binanceConnected === true ? t('cpStatusWaiting') : t('cpStatusManual');
}

// Ronde 103b: status pengiriman salinan dari kolom order DB (jujur:
// terkirim/gagal/menunggu, bukan tebakan dari status koneksi).
// Tanpa order -> status lama (menunggu/manual). Dicabut (Q3) -> label
// dicabut, apa pun order_status-nya.
function copyOrderStatusText(copy) {
  if (!copy) return copyDeliveryStatus();
  if (copy.status === 'revoked') return t('cpStatusRevoked');
  const st = copy.order_status;
  if (!st) return copyDeliveryStatus();
  const map = {
    sending: 'cpOrderSending', sent: 'cpOrderSent', partial: 'cpOrderPartial',
    filled: 'cpOrderFilled', tp_hit: 'cpOrderTpHit', sl_hit: 'cpOrderSlHit',
    cancelled_signal: 'cpOrderCancelledSignal', cancelled: 'cpOrderCancelled',
    failed: 'cpOrderFailed', rejected: 'cpOrderRejected', replacing: 'cpOrderReplacing',
  };
  return map[st] ? t(map[st]) : copyDeliveryStatus();
}

// Ronde phantom (V8): salinan yang gagal kirim tidak punya hasil
// trading. Baris riwayatnya menampilkan status gagal, bukan profit
// sinyal. Ronde 103b-fix18: salinan TANPA POSISI pada sinyal selesai
// juga tidak punya hasil (entry tidak pernah terisi, order dibatalkan
// sebelum terisi). Ronde 103b-fix19: hal yang sama berlaku untuk
// sinyal AKTIF. Ronde 103b-fix20: salinan TERISI pada sinyal AKTIF
// tampil kosong di pemanggil (fix53; dulu tanda pisah);
// floating dihilangkan atas perintah user. Gerbang AKTIF di sini
// tetap berlaku untuk salinan tanpa posisi. Mengembalikan override {res, resCls, closedLbl}
// atau null bila salinan punya posisi / sinyal belum selesai
// (pemanggil memakai hasil sinyal biasa).
function copyJournalOutcome(copy, sig) {
  if (!copy) return null;
  if (copy.order_status === 'failed') {
    return { res: copyOrderStatusText(copy), resCls: '', closedLbl: null };
  }
  if (!sig || (sig.status !== 'WIN' && sig.status !== 'LOSS' && sig.status !== 'AKTIF')) return null;
  if (copyIsFilled(copy)) return null;
  return { res: copyOrderStatusText(copy), resCls: '', closedLbl: null };
}

// Ronde 103b-fix4 (opsi B): kaki SL/TP yang tertunda (ID NULL)
// dipasang otomatis saat entry terisi. Catatan itu tampil bila entry
// sudah terkirim tapi salah satu kaki belum terpasang.
function copyHasPendingLegs(copy) {
  return !!copy && !!copy.binance_order_id && copy.order_status === 'sent'
    && (!copy.binance_sl_order_id || !copy.binance_tp_order_id);
}

// Ronde 103b-fix17 (lubang batal PENDING): salinan terisi tidak boleh
// dihapus, posisinya akan yatim. Predikat dari kolom DB (bukan tebakan
// UI): status keluarga terisi ATAU qty terisi > 0. Null-safe: tanpa
// objek salinan -> false (perilaku kini; server tetap otoritas).
function copyIsFilled(copy) {
  if (!copy) return false;
  return ['partial', 'filled', 'tp_hit', 'sl_hit'].includes(copy.order_status)
    || Number(copy.binance_filled_qty) > 0;
}

// Ronde 103b: pesan galat pengiriman order (binance-send-order) per
// kode. Kode tanpa pemetaan -> binErrUnknown (generik, tidak berbohong).
function sendErrorMessage(res) {
  if (!res || res.ok) return '';
  const map = {
    invalid_key: 'binErrInvalidKey', invalid_permissions: 'binErrInvalidPerm',
    no_trade: 'binErrNoTrade', network: 'binErrNetwork',
    insufficient_balance: 'cpErrSendBalance', margin_insufficient: 'cpErrSendBalance',
    trigger_passed: 'cpErrSendTriggerPassed',
    order_rejected: 'cpErrSendRejected', reduce_only_rejected: 'cpErrSendReduceOnly',
    not_connected: 'cpErrSendNotConnected', signal_not_pending: 'cpErrSendNotPending',
    locked: 'cpErrSendLocked', duplicate_flagged: 'cpErrSendDuplicate',
    sending: 'cpErrSendSending', not_replacing: 'cpErrSendNotReplacing',
    invalid_state: 'cpErrSendInvalidState', signal_active: 'cpErrSendActive',
    entry_filled: 'cpErrSendEntryFilled',
    has_order: 'cpErrSendActive', // R103b-fix6 (D3, §6.5): RPC delete_copy menolak hapus salinan yang masih ber-order (hanya mungkin lewat balapan antar-tab); tidak ada kunci khusus, pakai pesan terdekat ("tutup posisi di Binance" = tindakan yang benar).
    risk: 'cpErrRisk', minnotional: 'cpErrMinNotional', leverage: 'cpErrLeverage',
    maxleverage: 'cpErrMaxLeverage', notfound: 'cpErrSendNotFound',
    signature: 'cpErrSendSignature', rate_limit: 'cpErrSendRateLimit',
    invalid_order: 'cpErrSendInvalidOrder', params_not_read: 'cpErrSendParamsNotRead',
    precision: 'cpErrSendPrecision', algo_order_required: 'cpErrSendAlgoRequired',
    leverage_rejected: 'cpErrSendLeverageRejected',
    margin_type_blocked: 'cpErrSendMarginTypeBlocked',
    margin_type_rejected: 'cpErrSendMarginTypeRejected',
    // Ronde 103b-fix50 (audit item 10): kode yang sebelumnya jatuh ke
    // binErrUnknown di jurnal. Teksnya netral (tanpa awalan "Gagal:")
    // supaya kode informatif (gap_close_*, cancel_unverified) tetap
    // benar dibaca pada baris yang bukan gagal.
    position_side_mismatch: 'cpErrPositionSide',
    reduce_only_not_allowed: 'cpErrReduceOnlyHedge',
    cancel_unverified: 'cpErrCancelUnverified',
    leg_rejected: 'cpErrLegRejected',
    position_gone: 'cpErrPositionGone',
    gap_close_sl: 'cpErrGapCloseSl', gap_close_tp: 'cpErrGapCloseTp',
    close_failed: 'cpErrCloseFailed', gap_close_failed: 'cpErrGapCloseFailed',
    stale_sending: 'cpErrStaleSending', no_order: 'cpErrNoOrder',
    timestamp: 'cpErrTimestamp', order_not_found: 'cpErrOrderNotFound',
    invalid: 'cpErrInvalidValue', stale_entry: 'cpErrStaleEntry',
  };
  if (res.code && map[res.code]) return t(map[res.code]);
  return t('binErrUnknown');
}

// Ronde 103b-fix50: alasan gagal salinan dari kolom
// copies.order_error (sudah dibaca listMyCopies, belum pernah
// dirender). Pakai peta sendErrorMessage yang sama supaya satu
// sumber kebenaran kode-ke-teks; kode tak dikenal tetap
// binErrUnknown (generik, tidak berbohong).
function orderErrorMessage(code) {
  if (!code) return '';
  return sendErrorMessage({ ok: false, code: String(code) });
}

// Ronde 103b-fix6 (D3): SATU jalur hapus salinan, selalu dari data DB
// segar. Keputusan "ada order Binance atau tidak" TIDAK BOLEH diambil
// dari state lokal (basi): baris yang terhapus tanpa batal Binance
// jadi paket yatim. Terima id (bukan objek lokal). Bila baris tidak
// ada: sudah hilang. Bila ada order: cancelCopyOrder; gagal apa pun
// -> lempar, baris dipertahankan (fail-closed). Bila getCopyById
// gagal -> lempar 'network', JANGAN hapus langsung. Hapus tanpa order
// lewat RPC delete_copy (sql/56); DELETE langsung dicabut server.
// Dipakai tombol hapus baris jurnal + tombol batalkan di ringkasan.
// Gagal cancel / gagal hapus -> throw Error(kode) supaya pemanggil
// memetakan pesannya.
async function uncopyCopy(copyId) {
  if (!copyId) throw new Error('notfound');
  let fresh;
  try {
    fresh = await api.getCopyById(copyId);
  } catch (e) {
    throw new Error('network');
  }
  if (!fresh) return { ok: true, alreadyGone: true };
  if (fresh.binance_order_id) {
    // R104f (H8): batasi tunggu cancel 30 dtk. Tanpa timeout,
    // panggilan Edge/network yang gantung membuat Hapus diam
    // selamanya. withTimeout menolak 'session-timeout'; ubah jadi
    // 'network' supaya pemanggil ber-toast binErrNetwork. Galat
    // lain dari cancelCopyOrder diteruskan apa adanya (perilaku lama).
    let res;
    try {
      res = await withTimeout(api.cancelCopyOrder(fresh.id), 30000);
    } catch (e) {
      if (e && e.message === 'session-timeout') throw new Error('network');
      throw e;
    }
    if (!res || !res.ok) throw new Error(res && res.code ? res.code : 'cancel_failed');
    return res;
  }
  const del = await api.deleteCopy(fresh.id);
  if (!del || !del.ok) throw new Error(del && del.code ? del.code : 'cancel_failed');
  return { ok: true, manual: true };
}

// Ronde 103a: dialog Salin. Ronde 103a-fix1: bentuk dialog yang sama
// dipakai ulang untuk mode edit (openCopyEdit) lewat openCopyForm;
// openCopyDialog tetap jalur salin baru.
async function openCopyDialog(signalId) {
  const sig = findSignal(signalId);
  if (!sig || !S.user) return;
  openCopyForm(sig, {
    mode: 'copy',
    notionalDefault: Number(sig.notional_usdt) || 0,
    levDefault: Number(sig.leverage) || 10,
    refDefault: Number(S.profile?.follower_ref_balance_usd) || COPY_REF_DEFAULT,
    titleKey: 'cpTitle',
  });
}

// Ronde 103a-fix1: buka dialog edit risiko untuk salinan PENDING.
// Hanya salinan status 'copied' dari sinyal masih PENDING yang bisa
// diubah; pair/arah/entry/SL/TP sinyal sumber tidak bisa diubah.
async function openCopyEdit(copyId) {
  if (!S.user) { showAuth(); return; }
  const copy = (S.myCopies || []).find((c) => c.id === copyId);
  if (!copy) { toastNetwork(); return; }
  const sig = findSignal(copy.signal_id);
  if (!sig || sig.status !== 'PENDING' || copy.status !== 'copied') {
    toast(t('cpErrNotEditable'), true);
    return;
  }
  openCopyForm(sig, {
    mode: 'edit',
    copy,
    notionalDefault: Number(copy.notional_usdt) || 0,
    levDefault: Number(copy.leverage) || 10,
    refDefault: Number(copy.ref_balance_usd) || Number(S.profile?.follower_ref_balance_usd) || COPY_REF_DEFAULT,
    titleKey: 'cpEditTitle',
  });
}

// Satu bentuk dialog untuk salin baru dan edit risiko (mode 'copy' |
// 'edit'). o: { mode, copy?, notionalDefault, levDefault, refDefault,
// titleKey }.
async function openCopyForm(sig, o) {
  if (!sig || !S.user) return;
  // Status Binance (label tombol + status sukses). Gagal baca -> anggap
  // belum terhubung (fail-safe jujur: jangan klaim menunggu pengiriman
  // bila koneksi tidak terbukti).
  let connected = false;
  try { connected = !!(await api.getBinanceStatus()); } catch (e) { connected = false; }
  S.binanceConnected = connected;
  const reg = registryRow(sig.pair) || {};
  const d = decimalsForPair(sig.pair, reg);
  const stepSize = Number(reg.step_size) || null;
  const minNotional = Number(reg.min_notional) || CRYPTO_MIN_NOTIONAL[sig.pair] || null;
  const maxLev = Number(reg.max_leverage) || null;
  // R103b-fix10: tabel tier leverage Binance + stempel refresh pair ini.
  const brackets = Array.isArray(reg.leverage_brackets) ? reg.leverage_brackets : null;
  const bracketsUpdatedAt = reg.brackets_updated_at || null;
  const refDefault = o.refDefault;
  const notionalDefault = o.notionalDefault;
  const levDefault = o.levDefault;
  const entry = Number(sig.entry);
  const sl = Number(sig.stop_loss);
  openOverlay(`<div class="overlay-head"><h2>${esc(t(o.titleKey))}</h2><span class="spacer"></span>${iconBtnHtml('id="ov-close2"', ICONS.x, t('close'))}</div>`
    + `<div class="cp-sig"><span class="p mono">${esc(sig.pair)}</span> <span class="dir ${sig.direction === 'BUY' ? 'buy' : 'sell'}" style="font-size:11px;padding:3px 9px">${esc(sig.direction)}</span><span style="color:var(--muted)">Entry ${esc(fmtNum(entry, d))} · SL ${esc(fmtNum(sl, d))} · TP ${esc(fmtNum(Number(sig.take_profit), d))}</span></div>`
    + `<div class="cp-grid"><div class="field"><label for="cp-notional">${esc(t('cpNotional'))}</label><input id="cp-notional" type="number" min="0" step="any" inputmode="decimal" value="${esc(String(notionalDefault))}"></div>`
    + `<div class="field"><label for="cp-leverage">${esc(t('cpLeverage'))}</label><input id="cp-leverage" type="number" min="1" step="1" inputmode="numeric" value="${esc(String(levDefault))}"><div class="cp-hint" id="cp-tierhint"></div></div></div>`
    + `<div class="field"><label for="cp-ref">${esc(t('cpRefBalance'))}</label><input id="cp-ref" type="number" min="${COPY_REF_MIN}" max="${COPY_REF_MAX}" step="any" inputmode="decimal" value="${esc(String(refDefault))}"><div class="cp-hint">${esc(t('cpRefHint'))}</div></div>`
    + `<div class="sf-calc"><div class="sf-riskbox"><div class="sf-risk-top"><span>${esc(t('cpRisk'))}</span><b class="num" id="cp-riskval">\u2014</b></div><div class="sf-riskbar"><div id="cp-riskfill"></div></div><div class="sf-riskcap" id="cp-riskcap"></div></div>`
    + `<dl class="sf-stats"><div class="sf-stat"><dt>${esc(t('cpEffective'))}</dt><dd id="cp-eff">\u2014</dd></div><div class="sf-stat"><dt>${esc(t('cpMargin'))}</dt><dd id="cp-margin">\u2014</dd></div><div class="sf-stat"><dt>${esc(t('feeLbl'))}</dt><dd id="cp-fee">\u2014</dd></div><div class="sf-stat"><dt>${esc(t('cpLiq'))}</dt><dd id="cp-liq">\u2014</dd></div></dl><div class="cp-hint" id="cp-liqhint"></div><div class="cp-hint" id="cp-feenote"></div></div>`
    + `<ul class="sf-errors" id="cp-errors"></ul><div class="cp-warn" id="cp-warn" hidden></div>`
    + `<div class="detail-actions"><button class="btn primary" id="cp-confirm" type="button">${esc(o.mode === 'edit' ? t('cpEditConfirm') : (connected ? t('cpConfirm') : t('cpConfirmManual')))}</button></div>`);
  $('#ov-close2').onclick = closeOverlay;
  // R103b-fix11: saldo wallet Binance pemanggil untuk estimasi
  // likuidasi CROSS (null = belum/tak diketahui -> liq "\u2014" + hint).
  // Diambil sekali saat dialog dibuka; paint() ulang saat resolve.
  let dialogWalletBalance = null;
  // R103b-fix55: galat submit terakhir. paint() merender ulang
  // nilai ini bersama galat validasi, supaya paint() asinkron
  // (janji saldo wallet di atas) tidak menghapus pesan galat
  // submit yang baru ditulis handler. Dikosongkan saat pengguna
  // mengubah input (percobaan baru) atau saat validasi gagal.
  let submitErr = '';
  api.getBinanceAccountBalance().then((b) => {
    dialogWalletBalance = b ? b.totalWalletBalance : null;
    if (document.getElementById('cp-liq')) paint(); // dialog mungkin sudah ditutup
  });
  const readInputs = () => ({
    notional: parseFloat($('#cp-notional').value),
    leverage: parseInt($('#cp-leverage').value, 10),
    ref: parseFloat($('#cp-ref').value),
  });
  const paint = () => {
    const inp = readInputs();
    const v = validateCopySignal({ entry, stopLoss: sl, notional: inp.notional, leverage: inp.leverage, refBalanceUsd: inp.ref, stepSize, minNotional, maxLeverage: maxLev, leverageBrackets: brackets, bracketsUpdatedAt });
    // R103b-fix10: cap leverage efektif (tier Binance untuk notional
    // EFEKTIF) -> atribut max input + hint. Leverage yang terisi TIDAK
    // diturunkan otomatis bila melebihi cap (submit diblokir pesan);
    // menurunkan diam-diam mengubah margin + likuidasi pilihan user.
    const capEff = v.tierMaxLeverage !== null
      ? (Number.isFinite(maxLev) ? Math.min(v.tierMaxLeverage, maxLev) : v.tierMaxLeverage)
      : null;
    const levInput = $('#cp-leverage');
    if (capEff !== null) levInput.max = String(capEff);
    else levInput.removeAttribute('max');
    const tierHint = $('#cp-tierhint');
    if (tierHint) tierHint.textContent = capEff !== null ? t('cpTierHint', { max: capEff }) : '';
    const riskEl = $('#cp-riskval');
    const capEl = $('#cp-riskcap');
    const fillEl = $('#cp-riskfill');
    riskEl.textContent = v.riskUsd !== null ? fmtUsd(v.riskUsd) : '\u2014';
    capEl.textContent = v.riskCapUsd !== null
      ? `${t('cpRiskCap')}: ${fmtUsd(v.riskCapUsd)}${v.riskCapRatio !== null ? ` · ${ds((v.riskCapRatio * 100).toFixed(2))}%` : ''}`
      : '\u2014';
    const ratio = v.riskCapRatio !== null ? v.riskCapRatio : 0;
    fillEl.style.width = `${Math.min(Math.max(ratio, 0), 1) * 100}%`;
    fillEl.classList.toggle('over', ratio > 1);
    $('#cp-eff').textContent = v.effectiveNotional !== null ? fmtUsd(v.effectiveNotional) : '\u2014';
    const margin = (v.effectiveNotional !== null && Number.isInteger(inp.leverage) && inp.leverage >= 1) ? calcCryptoMargin(v.effectiveNotional, inp.leverage) : null;
    $('#cp-margin').textContent = margin !== null ? fmtUsd(margin) : '\u2014';
    // Ronde fee-warning: fee pulang-pergi (notional EFEKTIF) + menang/
    // kalah bersih sesudah fee. Hanya memberi tahu; tidak memengaruhi
    // gate submit (#cp-confirm tetap hanya bergantung v.ok).
    const fee = calcRoundTripFee(v.effectiveNotional);
    $('#cp-fee').textContent = fee !== null ? fmtUsd(fee) : '\u2014';
    const cpRr = calcRr(entry, sl, Number(sig.take_profit));
    const cpNet = (fee !== null && v.riskUsd !== null) ? calcNetOutcome(v.riskUsd, cpRr, fee) : null;
    const cpFeeNote = $('#cp-feenote');
    if (cpFeeNote) cpFeeNote.textContent = cpNet === null ? '' : t('feeNote', { win: (cpNet.netWin >= 0 ? '+' : '') + fmtUsd(cpNet.netWin), loss: fmtUsd(cpNet.netLoss) });
    // R103b-fix11: likuidasi CROSS (butuh saldo wallet; qty = notional
    // EFEKTIF / entry). Saldo tak diketahui -> "\u2014" + hint, JANGAN
    // tampilkan angka isolated.
    const qty = (v.effectiveNotional !== null && entry > 0) ? v.effectiveNotional / entry : null;
    const liq = calcCrossLiquidationEstimate(sig.direction, entry, qty, dialogWalletBalance);
    $('#cp-liq').textContent = liq !== null ? fmtNum(liq, d) : '\u2014';
    const liqHint = $('#cp-liqhint');
    if (liqHint) liqHint.textContent = dialogWalletBalance === null ? t('cpLiqHint') : '';
    // Pesan galat: saldo acuan di luar rentang disebut spesifik; sisanya
    // memakai kode validator (urutan server).
    const msgs = [];
    const refOk = Number.isFinite(inp.ref) && inp.ref >= COPY_REF_MIN && inp.ref <= COPY_REF_MAX;
    if (!refOk) msgs.push(t('cpErrRefRange'));
    for (const code of v.errors) {
      if (code === 'invalid' && !refOk) continue; // sudah disebut di atas
      if (code === 'invalid') msgs.push(t('cpErrInvalid'));
      else if (code === 'risk') msgs.push(t('cpErrRisk'));
      else if (code === 'minnotional') msgs.push(t('cpErrMinNotional'));
      else if (code === 'leverage') msgs.push(t('cpErrLeverage'));
      else if (code === 'brackets') msgs.push(t('cpErrBrackets'));
      else if (code === 'maxleverage') msgs.push(t('cpErrMaxLeverage') + (capEff !== null ? ` (${capEff}x)` : (maxLev ? ` (${maxLev}x)` : '')));
    }
    // R103b-fix55: galat submit ikut dirender ulang di sini,
    // supaya paint() asinkron tidak menghapusnya.
    if (submitErr) msgs.push(submitErr);
    $('#cp-errors').innerHTML = msgs.map((m) => `<li>${esc(m)}</li>`).join('');
    const warnEl = $('#cp-warn');
    if (v.ok && v.riskCapRatio !== null && v.riskCapRatio >= 0.8) {
      warnEl.textContent = t('cpWarnNearCap');
      warnEl.hidden = false;
    } else {
      warnEl.hidden = true;
    }
    $('#cp-confirm').disabled = !v.ok;
    return v;
  };
  ['cp-notional', 'cp-leverage', 'cp-ref'].forEach((id) => {
    // R103b-fix55: input baru = percobaan baru, galat submit lama dibuang.
    $('#' + id).addEventListener('input', () => { submitErr = ''; paint(); });
  });
  paint();
  $('#cp-confirm').addEventListener('click', async () => {
    const btn = $('#cp-confirm');
    const inp = readInputs();
    const v = validateCopySignal({ entry, stopLoss: sl, notional: inp.notional, leverage: inp.leverage, refBalanceUsd: inp.ref, stepSize, minNotional, maxLeverage: maxLev, leverageBrackets: brackets, bracketsUpdatedAt });
    if (!v.ok) { submitErr = ''; paint(); return; }
    if (!setBtnBusy(btn, true)) return;
    try {
      // Ronde 103a-fix1: mode edit memanggil update_copy (sql/51),
      // bukan copy_signal (yang idempoten dan mengembalikan baris lama).
      const res = o.mode === 'edit'
        ? await api.updateCopy(o.copy.id, inp.notional, inp.leverage, inp.ref)
        : await api.copySignal(S.user.id, sig.id, inp.notional, inp.leverage, inp.ref);
      if (!res.ok) {
        // Pesan server diutamakan (ramah + memuat angka $); fallback
        // ke pesan generik per kode.
        // R103b-fix55: lewat submitErr + paint(), bukan tulis
        // langsung ke #cp-errors (paint() asinkron menimpanya).
        submitErr = res.message || rpcErrorMessage(res) || t('errInvalid');
        setBtnBusy(btn, false);
        paint();
        return;
      }
      // Sukses (atau duplikat idempoten): muat ulang salinan dari server
      // (sumber kebenaran: notional efektif + ref snapshot).
      S.copiedIds.add(sig.id);
      if (res.refBalanceUsd !== null && res.refBalanceUsd !== undefined) {
        S.profile = { ...(S.profile || {}), follower_ref_balance_usd: Number(res.refBalanceUsd) };
      }
      try {
        const rows = await api.listMyCopies(S.user.id);
        setMyCopies(rows);
      } catch (e) { /* daftar dimuat ulang saat membuka menu Follower */ }
      paintCopyButtons(sig.id);
      if (S.view === 'office-follower') renderOfficeFollowerTab();
      // Ronde 103b (Q2): edit sukses + order sudah terkirim -> kirim
      // ulang paket baru (batalkan + tempatkan ulang otomatis). Gagal
      // kirim ulang -> dialog tetap terbuka + pesan server + tombol
      // diaktifkan lagi (salinan tetap 'replacing', order lama jalan).
      if (o.mode === 'edit') {
        if (res.replaceRequired) {
          let sendRes = null;
          try { sendRes = await api.sendCopyOrder(o.copy.id, { replace: true }); } catch (e) { sendRes = { ok: false, code: 'network' }; }
          if (!sendRes || !sendRes.ok) {
            // R103b-fix55: lewat submitErr + paint() (lihat di atas).
            submitErr = sendErrorMessage(sendRes);
            setBtnBusy(btn, false);
            paint();
            return;
          }
          try {
            const rows = await api.listMyCopies(S.user.id);
            setMyCopies(rows);
          } catch (e) { /* daftar dimuat ulang saat membuka menu Follower */ }
        }
        openCopySummary(sig.id);
        return;
      }
      // Ronde 103b: salin baru + terhubung -> kirim order ke Binance.
      // Gagal kirim TIDAK membatalkan salinan (tetap tercatat manual);
      // sheet sukses menampilkan status gagal + tombol kirim ulang.
      let sendRes = null;
      if (connected) {
        try { sendRes = await api.sendCopyOrder(res.id, {}); } catch (e) { sendRes = { ok: false, code: 'network' }; }
        if (sendRes && sendRes.ok) {
          try {
            const rows = await api.listMyCopies(S.user.id);
            setMyCopies(rows);
          } catch (e) { /* daftar dimuat ulang saat membuka menu Follower */ }
        }
      }
      // Tulis clipboard best-effort: JANGAN ditunggu tanpa batas, tanpa
      // izin clipboard promise-nya bisa menggantung selamanya (headless)
      // dan sheet sukses tidak pernah tampil. Batas 1,5 detik.
      let copiedText = false;
      try {
        copiedText = await Promise.race([
          navigator.clipboard.writeText(copySignalShareText(sig)).then(() => true),
          new Promise((res) => setTimeout(() => res(false), 1500)),
        ]);
      } catch (e) { /* clipboard tidak tersedia */ }
      openCopySuccess(sig, res, connected, copiedText, sendRes);
    } catch (e) {
      // R103b-fix55: lewat submitErr + paint() (lihat di atas).
      submitErr = t('errNetwork');
      setBtnBusy(btn, false);
      paint();
    }
  });
}

// State sukses dialog Salin (menggantikan isi sheet, bukan toast semata).
// Ronde 103b: sendRes = hasil binance-send-order (null bila manual).
// Order ID + Status dibaca dari baris salinan (sumber kebenaran);
// gagal kirim -> pesan galat + tombol kirim ulang.
function openCopySuccess(sig, res, connected, copiedText, sendRes = null) {
  const eff = Number(res.effectiveNotionalUsd ?? res.notional_usdt);
  const lev = Number(res.leverage);
  const ref = Number(res.refBalanceUsd ?? res.ref_balance_usd);
  const risk = (Number.isFinite(eff) && Number.isFinite(Number(sig.entry)) && Number.isFinite(Number(sig.stop_loss)))
    ? calcCryptoRisk({ entry: Number(sig.entry), sl: Number(sig.stop_loss), notional: eff, refBalanceUsd: ref }).riskUsd : null;
  const copy = (S.myCopies || []).find((c) => c.signal_id === sig.id) || null;
  const failed = !!(sendRes && !sendRes.ok);
  const row = (label, value) => `<div class="sf-stat"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
  openOverlay(`<div class="overlay-head"><h2>${esc(t('cpCopiedTitle'))}</h2><span class="spacer"></span>${iconBtnHtml('id="ov-close2"', ICONS.x, t('close'))}</div>`
    + `<div class="cp-sig"><span class="p mono">${esc(sig.pair)}</span> <span class="dir ${sig.direction === 'BUY' ? 'buy' : 'sell'}" style="font-size:11px;padding:3px 9px">${esc(sig.direction)}</span></div>`
    + `<dl class="sf-stats">`
    + row(t('cpEffective'), Number.isFinite(eff) ? fmtUsd(eff) : '\u2014')
    + row(t('cpLeverage'), Number.isFinite(lev) ? `${lev}x` : '\u2014')
    + row(t('cpRisk'), risk !== null ? fmtUsd(risk) : '\u2014')
    + row(t('cpRefBalance'), Number.isFinite(ref) ? fmtUsd(ref) : '\u2014')
    + row(t('cpOrderId'), copy && copy.binance_order_id ? String(copy.binance_order_id) : '\u2014')
    + row('Status', failed ? t('cpOrderFailed') : (copy ? copyOrderStatusText(copy) : (connected ? t('cpStatusWaiting') : t('cpStatusManual'))))
    + `</dl>`
    + (failed ? `<div class="cp-note">${esc(sendErrorMessage(sendRes))}</div>` : '')
    + `<div class="cp-note">${esc(connected ? t('cpNoteWaiting') : t('cpNoteManual'))}</div>`
    + (!failed && copyHasPendingLegs(copy) ? `<div class="cp-note">${esc(t('cpOrderAutoLegs'))}</div>` : '')
    + (copiedText ? `<div class="cp-note">${esc(t('cpCopiedText'))}</div>` : '')
    + `<div class="detail-actions">${failed ? `<button class="btn primary" id="cp-retry" type="button">${esc(t('cpRetrySend'))}</button>` : ''}<button class="btn ${failed ? '' : 'primary'}" id="cp-view" type="button">${esc(t('cpViewCopies'))}</button><button class="btn compact" id="cp-close" type="button">${esc(t('close'))}</button></div>`);
  $('#ov-close2').onclick = closeOverlay;
  $('#cp-close').onclick = closeOverlay;
  const retryBtn = $('#cp-retry');
  if (retryBtn && copy) retryBtn.onclick = async () => {
    if (!setBtnBusy(retryBtn, true)) return;
    let r2 = null;
    try { r2 = await api.sendCopyOrder(copy.id, {}); } catch (e) { r2 = { ok: false, code: 'network' }; }
    if (r2 && r2.ok) {
      try {
        const rows = await api.listMyCopies(S.user.id);
        setMyCopies(rows);
      } catch (e) { /* abaikan */ }
      openCopySuccess(sig, res, connected, copiedText, r2);
    } else {
      setBtnBusy(retryBtn, false);
      toast(sendErrorMessage(r2), true);
    }
  };
  $('#cp-view').onclick = () => {
    closeOverlay();
    S.followerTab = 'signals';
    showView('office-follower');
  };
}

// Ringkasan salinan yang sudah ada (klik tombol "Sudah disalin"): baca
// saja, tanpa edit di tempat. Mau nilai lain: batalkan dulu, salin ulang.
async function openCopySummary(signalId) {
  const sig = findSignal(signalId);
  if (!sig || !S.user) return;
  let copy = (S.myCopies || []).find((c) => c.signal_id === signalId);
  if (!copy) {
    try {
      const rows = await api.listMyCopies(S.user.id);
      setMyCopies(rows);
      copy = rows.find((c) => c.signal_id === signalId);
    } catch (e) { /* abaikan, cek di bawah */ }
  }
  if (!copy) { toastNetwork(); return; }
  const ref = Number(copy.ref_balance_usd);
  const d = decimalsForPair(sig.pair, registryRow(sig.pair));
  // R103b-fix7 (D5): desimal qty terisi dari step_size pair.
  const stepSize = Number((registryRow(sig.pair) || {}).step_size);
  const qd = decimalsOf(Number.isFinite(stepSize) && stepSize > 0 ? stepSize : 0.001);
  const revoked = copy.status === 'revoked';
  const canRetry = !revoked && (copy.order_status === 'failed' || copy.order_status === 'replacing');
  const row = (label, value) => `<div class="sf-stat"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
  openOverlay(`<div class="overlay-head"><h2>${esc(t('cpSummaryTitle'))}</h2><span class="spacer"></span>${iconBtnHtml('id="ov-close2"', ICONS.x, t('close'))}</div>`
    + `<div class="cp-sig"><span class="p mono">${esc(sig.pair)}</span> <span class="dir ${sig.direction === 'BUY' ? 'buy' : 'sell'}" style="font-size:11px;padding:3px 9px">${esc(sig.direction)}</span><span style="color:var(--muted)">${esc(t('copied'))} · ${esc(fmtRel(copy.created_at))}</span></div>`
    + `<dl class="sf-stats">`
    + row(t('cpEffective'), copy.notional_usdt != null ? fmtUsd(Number(copy.notional_usdt)) : '\u2014')
    + row(t('cpLeverage'), copy.leverage != null ? `${Number(copy.leverage)}x` : '\u2014')
    + row(t('cpRefBalance'), Number.isFinite(ref) ? fmtUsd(ref) : '\u2014')
    + (copy.binance_order_id ? row(t('cpOrderId'), String(copy.binance_order_id)) : '')
    + (copy.binance_sl_order_id ? row(t('cpOrderSlId'), String(copy.binance_sl_order_id)) : '')
    + (copy.binance_tp_order_id ? row(t('cpOrderTpId'), String(copy.binance_tp_order_id)) : '')
    + (copy.binance_filled_qty != null ? row(t('cpFilledQty'), ds(fmtNum(Number(copy.binance_filled_qty), qd))) : '')
    + (copy.binance_liquidation_price != null ? row(t('cpLiqPrice'), fmtNum(Number(copy.binance_liquidation_price), d)) : '')
    + row('Status', copyOrderStatusText(copy))
    + `</dl>`
    + (revoked ? `<div class="cp-note">${esc(t('cpRevokedNote'))}</div>` : (copyIsFilled(copy) ? '' : `<div class="cp-note">${esc(t('cpEditHint'))}</div>`))
    + (copyHasPendingLegs(copy) ? `<div class="cp-note">${esc(t('cpOrderAutoLegs'))}</div>` : '')
    + `<div class="detail-actions">${sig.status === 'PENDING' && copy.status === 'copied' && !copyIsFilled(copy) ? iconBtnHtml('id="cp-edit"', ICONS.edit, t('cpEditBtn'), 'edit') : ''}${canRetry ? `<button class="btn primary" id="cp-retry" type="button">${esc(t('cpRetrySend'))}</button>` : ''}<button class="btn ${canRetry ? '' : 'primary'}" id="cp-view" type="button">${esc(t('cpViewCopies'))}</button>${revoked || copyIsFilled(copy) ? '' : `<button class="btn" id="cp-uncopy" type="button">${esc(t('uncopyBtn'))}</button>`}</div>`);
  $('#ov-close2').onclick = closeOverlay;
  // Ronde 103a-fix1: tombol Ubah risiko di ringkasan salinan PENDING.
  // Ronde 103b-fix52: salinan terisi tidak punya tombol Ubah dan
  // tidak punya hint edit (server tolak order_filled).
  const editBtn = $('#cp-edit');
  if (editBtn) editBtn.onclick = () => openCopyEdit(copy.id);
  // Ronde 103b: kirim ulang order yang gagal / penggantian yang belum
  // selesai. 'replacing' memakai action replace (klaim idempotensi).
  const retryBtn = $('#cp-retry');
  if (retryBtn) retryBtn.onclick = async () => {
    if (!setBtnBusy(retryBtn, true)) return;
    let r2 = null;
    try { r2 = await api.sendCopyOrder(copy.id, { replace: copy.order_status === 'replacing' }); } catch (e) { r2 = { ok: false, code: 'network' }; }
    if (r2 && r2.ok) {
      try {
        const rows = await api.listMyCopies(S.user.id);
        setMyCopies(rows);
      } catch (e) { /* abaikan */ }
      openCopySummary(signalId);
    } else {
      setBtnBusy(retryBtn, false);
      toast(sendErrorMessage(r2), true);
    }
  };
  $('#cp-view').onclick = () => {
    closeOverlay();
    S.followerTab = 'signals';
    showView('office-follower');
  };
  const uncopyBtn = $('#cp-uncopy');
  if (uncopyBtn) uncopyBtn.onclick = async () => {
    const sigLabel = (isLockedOrHidden(sig) || isHistoryLockedForMe(sig)) ? t('lockedTitle') : `${sig.pair} ${sig.direction} ${sig.entry}`;
    const yes = await confirmDialog(t('confirmUncopyTitle'), t('confirmUncopyBody', { sig: sigLabel }), t('yesDelete'));
    if (!yes || !setBtnBusy(uncopyBtn, true)) return;
    try {
      // Ronde 103b: bila ada order Binance, batalkan ordernya dulu.
      await uncopyCopy(copy.id);
      S.copiedIds.delete(copy.signal_id);
      S.myCopies = S.myCopies.filter((c) => c.id !== copy.id);
      toast(t('jrnlDeleted'));
      closeOverlay();
      paintCopyButtons(sig.id);
      if (S.view === 'office-follower') await renderFollowerWork();
      renderHomeList();
    } catch (e) {
      toast(sendErrorMessage({ ok: false, code: String(e.message || '') }), true);
    } finally {
      setBtnBusy(uncopyBtn, false);
    }
  };
}

function findSignal(id) {
  return S.homeSignals.find((s) => s.id === id)
    || S.mySignals.find((s) => s.id === id)
    || S.traderSignals.find((s) => s.id === id)
    || S.allSignals.find((s) => s.id === id)
    || findCopiedSignal(id)
    || null;
}
// Ronde 84: cari sinyal di salinan follower (S.myCopies): CANCELLED /
// EXPIRED yang disalin tidak ada di keempat daftar di atas (query-nya
// membuang kedua status itu), tapi Detail baris jurnal butuh datanya.
function findCopiedSignal(id) {
  for (const c of S.myCopies || []) {
    const s = one(c.signals) || one(c.signal_snapshot);
    if (s && s.id === id) return s;
  }
  return null;
}

// ------------------------------------------------------- kartu bagikan ---
// ID kartu + kode verifikasi deterministik dari UUID sinyal (FNV-1a),
// pola yang sama seperti prototipe. Tautan verifikasi tampil sebagai teks;
// kode QR menyusul (butuh pustaka QR).
function shareCardId(sig) {
  return 'SM-' + String(sig.id).replace(/-/g, '').slice(0, 8).toUpperCase();
}
function verifyCode(sig) {
  const s = String(sig.id);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ('0000000' + (h >>> 0).toString(16).toUpperCase()).slice(-8);
}
function shareVerifyUrl(sig) {
  return `https://olesignals.onrender.com/v/${shareCardId(sig)}?code=${verifyCode(sig)}`;
}
// R103b-fix26/fix28: satu sumber kebenaran untuk tampilan leverage
// (kartu PNG + teks salin): angka valid >= 1 tampil "Nx", selebihnya "-".
function leverageText(v) {
  const n = Number(v);
  return (Number.isFinite(n) && n >= 1) ? `${n}x` : '-';
}
// Buang tag HTML dari string i18n sebelum digambar di canvas — canvas tidak
// me-render markup, tag akan tampil literal (bug ronde 5b: <strong> tampil
// di PNG kartu bagikan). Spasi ganda hasil penghapusan ikut dirapikan.
function stripTags(s) {
  return String(s || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}
// Bungkus teks ke beberapa baris sesuai lebar maksimum (diukur dengan font
// canvas yang sedang aktif). Kata tunggal yang melebihi lebar maksimum
// dipotong per karakter supaya tidak meluber keluar canvas.
function wrapText(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  const pushLine = () => { if (line) { lines.push(line); line = ''; } };
  for (const word of String(text).split(' ').filter(Boolean)) {
    let w = word;
    while (ctx.measureText(w).width > maxWidth) {
      pushLine();
      let cut = w.length;
      while (cut > 1 && ctx.measureText(w.slice(0, cut)).width > maxWidth) cut--;
      lines.push(w.slice(0, cut));
      w = w.slice(cut);
      if (!w) break;
    }
    if (!w) continue;
    const test = line ? line + ' ' + w : w;
    if (ctx.measureText(test).width <= maxWidth) line = test;
    else { pushLine(); line = w; }
  }
  pushLine();
  return lines.length ? lines : [''];
}
// ---- kartu bagikan: port drawSignalCard prototipe (D01) ----------------
// Latar foto (assets/share-bg.webp, diambil dari prototipe) + brand emas
// "OLE SIGNALS" + pil BUY/SELL + pil status + blok jarak-ke-entry +
// sparkline + garis TP/ENTRY/SL + ENTRY/SL/TP 3 kolom + QR + footer.
// Pil "DATA CONTOH" dan catatan kaki "DATA CONTOH" prototipe TIDAK
// dipasang (data live nyata) — catatan kaki memakai teks peringatan
// risiko (ronde 5b). Sparkline dibuat dari jalan acak ber-seed dari ID
// sinyal (seperti prototipe: 48 titik entry -> harga akhir) karena belum
// ada riwayat harga tersimpan — BUKAN harga historis nyata.
let shareBgImg = null;
let shareBgTried = false;
function loadShareBg() {
  if (shareBgTried) return Promise.resolve(shareBgImg);
  shareBgTried = true;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => { shareBgImg = img; resolve(img); };
    img.onerror = () => resolve(null);
    img.src = '/assets/share-bg.webp';
  });
}
function cardSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function cardRand(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t2 = Math.imul(a ^ (a >>> 15), 1 | a);
    t2 = (t2 + Math.imul(t2 ^ (t2 >>> 7), 61 | t2)) ^ t2;
    return ((t2 ^ (t2 >>> 14)) >>> 0) / 4294967296;
  };
}
function cardRoundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
const CARD_MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const CARD_MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function cardDateStr(d) {
  const months = getLang() === 'en' ? CARD_MONTHS_EN : CARD_MONTHS_ID;
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}, ${p2(d.getHours())}.${p2(d.getMinutes())}`;
}
function cardBg(ctx) {
  if (shareBgImg && shareBgImg.complete && shareBgImg.naturalWidth) {
    ctx.drawImage(shareBgImg, 0, 0, 1080, 1080);
  } else {
    const g = ctx.createLinearGradient(0, 0, 0, 1080);
    g.addColorStop(0, '#111A2E'); g.addColorStop(0.55, '#0D1526'); g.addColorStop(1, '#0A1128');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 1080, 1080);
    const glow = ctx.createRadialGradient(950, 90, 10, 950, 90, 520);
    glow.addColorStop(0, 'rgba(56,189,248,0.16)'); glow.addColorStop(1, 'rgba(56,189,248,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, 1080, 1080);
    const glow2 = ctx.createRadialGradient(80, 1020, 10, 80, 1020, 480);
    glow2.addColorStop(0, 'rgba(255,196,0,0.10)'); glow2.addColorStop(1, 'rgba(255,196,0,0)');
    ctx.fillStyle = glow2; ctx.fillRect(0, 0, 1080, 1080);
  }
  const ov = ctx.createLinearGradient(0, 0, 1080, 0);
  ov.addColorStop(0, 'rgba(10,17,40,0.82)');
  ov.addColorStop(0.55, 'rgba(10,17,40,0.55)');
  ov.addColorStop(1, 'rgba(10,17,40,0.15)');
  ctx.fillStyle = ov; ctx.fillRect(0, 0, 1080, 1080);
  ctx.fillStyle = '#FFC400';
  ctx.fillRect(72, 128, 120, 4);
}
function cardStatusPill(ctx, text, bg, x, yCenter) {
  ctx.font = '800 30px Inter, sans-serif';
  const w = ctx.measureText(text).width + 48;
  const h = 52;
  cardRoundRect(ctx, x, yCenter - h / 2, w, h, h / 2);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.fillStyle = '#0A1128';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + w / 2, yCenter + 1);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  return w;
}
function cardSpark(ctx, sig, x, y, w, h, levels) {
  const n = 48;
  const rnd = cardRand(cardSeed(sig.id + '|' + sig.status));
  const cur = priceOf(sig.pair);
  const start = Number(sig.entry);
  const end = (sig.close_price !== null && sig.close_price !== undefined)
    ? Number(sig.close_price) : (cur !== null ? cur : start);
  const lo = Math.min(start, end, Number(sig.stop_loss), Number(sig.take_profit));
  const hi = Math.max(start, end, Number(sig.stop_loss), Number(sig.take_profit));
  const pts = [];
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1);
    const base = start + (end - start) * f;
    const amp = (hi - lo) * 0.22;
    const noise = (rnd() - 0.5) * 2 * amp * Math.sin(f * Math.PI);
    pts.push(base + noise);
  }
  let pmin = Math.min(...pts);
  let pmax = Math.max(...pts);
  if (pmax - pmin < 1e-12) { pmin -= 1; pmax += 1; }
  if (levels) {
    pmin = Math.min(pmin, Number(sig.stop_loss), Number(sig.take_profit), start, cur !== null ? cur : start);
    pmax = Math.max(pmax, Number(sig.stop_loss), Number(sig.take_profit), start, cur !== null ? cur : start);
    const pad = (pmax - pmin) * 0.04;
    pmin -= pad; pmax += pad;
  }
  const Yv = (v) => y + h - ((v - pmin) / (pmax - pmin)) * h;
  const X = [];
  const Y = [];
  for (let i = 0; i < n; i++) { X.push(x + (i / (n - 1)) * w); Y.push(Yv(pts[i])); }
  const fuv = levels && cur !== null ? floatingUsd(sig) : 0;
  const col = sig.status === 'LOSS' ? '#FF1744'
    : (sig.status === 'WIN' ? '#00E676'
      : (sig.status === 'PENDING' ? '#FFC400' : ((fuv !== null && fuv >= 0) ? '#00E676' : '#FF1744')));
  ctx.beginPath();
  ctx.moveTo(X[0], y + h);
  for (let i = 0; i < n; i++) ctx.lineTo(X[i], Y[i]);
  ctx.lineTo(X[n - 1], y + h);
  ctx.closePath();
  const fg = ctx.createLinearGradient(0, y, 0, y + h);
  fg.addColorStop(0, col + '33');
  fg.addColorStop(1, col + '00');
  ctx.fillStyle = fg;
  ctx.fill();
  if (levels) {
    const lvls = [
      { v: Number(sig.take_profit), col: '#00E676', lbl: 'TP' },
      { v: start, col: sig.status === 'PENDING' ? '#FFC400' : '#94A3B8', lbl: 'ENTRY' },
      { v: Number(sig.stop_loss), col: '#FF1744', lbl: 'SL' },
    ];
    if (ctx.setLineDash) ctx.setLineDash([9, 9]);
    ctx.lineWidth = 2.5;
    ctx.font = '700 22px Inter, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    for (const lv of lvls) {
      const ly = Yv(lv.v);
      ctx.beginPath();
      ctx.moveTo(x, ly);
      ctx.lineTo(x + w, ly);
      ctx.strokeStyle = lv.col;
      ctx.stroke();
      ctx.fillStyle = lv.col;
      ctx.fillText(lv.lbl, x + w + 10, ly + 8);
    }
    if (ctx.setLineDash) ctx.setLineDash([]);
  }
  ctx.beginPath();
  ctx.moveTo(X[0], Y[0]);
  for (let i = 1; i < n; i++) ctx.lineTo(X[i], Y[i]);
  ctx.strokeStyle = col;
  ctx.lineWidth = 5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(X[n - 1], Y[n - 1], 9, 0, Math.PI * 2);
  ctx.fillStyle = col;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#0A1128';
  ctx.stroke();
  if (levels && cur !== null) {
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 24px Inter, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(fmtNum(cur, decimalsForPair(sig.pair, registryRow(sig.pair))), X[n - 1] - 12, Y[n - 1] + 8);
    ctx.textAlign = 'left';
  }
}
function cardHero(ctx, sig, y) {
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const open = sig.status === 'PENDING' || sig.status === 'AKTIF';
  const subY = open ? y + 82 : y + 72;
  const d = decimalsForPair(sig.pair, registryRow(sig.pair));
  if (sig.status === 'WIN' || sig.status === 'LOSS') {
    const uv = Number(sig.profit_usd) || 0;
    ctx.fillStyle = sig.status === 'WIN' ? '#00E676' : '#FF1744';
    ctx.font = '800 150px Inter, sans-serif';
    ctx.fillText(fmtUsd0(uv), 72, y);
    const sub = fmtPointsSigned(sig.profit_pips) + '  ·  ' + fmtRShort(sig.r_value);
    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 42px Inter, sans-serif';
    ctx.fillText(sub, 72, subY);
    cardStatusPill(ctx, statusPillLabel(sig.status), sig.status === 'WIN' ? '#00E676' : '#FF1744', 72 + ctx.measureText(sub).width + 20, subY - 15);
    return subY;
  }
  if (sig.status === 'AKTIF') {
    const cur = priceOf(sig.pair);
    const fuv = floatingUsd(sig);
    const fpoints = cur !== null ? pointsPnl(sig.direction, sig.entry, cur) : null;
    const rt = riskTargetUsd(sig);
    const frv = (fuv !== null && rt.riskUsd) ? fuv / rt.riskUsd : 0;
    ctx.fillStyle = '#94A3B8';
    ctx.font = '600 24px Inter, sans-serif';
    try { ctx.letterSpacing = '3px'; } catch (e) { /* abaikan */ }
    ctx.fillText(fuv !== null && fuv >= 0 ? t('cardFloatProfit') : t('cardFloatLoss'), 72, y - 137);
    try { ctx.letterSpacing = '0px'; } catch (e) { /* abaikan */ }
    ctx.fillStyle = fuv !== null && fuv >= 0 ? '#00E676' : '#FF1744';
    ctx.font = '800 150px Inter, sans-serif';
    ctx.fillText(fuv !== null ? fmtUsd0(fuv) : '—', 72, y);
    const subA = fuv !== null
      ? fmtPointsSigned(fpoints) + '  ·  ' + fmtRShort(frv)
      : t('sigNoPrice');
    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 42px Inter, sans-serif';
    ctx.fillText(subA, 72, subY);
    cardStatusPill(ctx, statusPillLabel(sig.status), '#38BDF8', 72 + ctx.measureText(subA).width + 20, subY - 15);
    return subY;
  }
  // PENDING: jarak harga sekarang ke entry + harga sekarang.
  const curP = priceOf(sig.pair);
  const dist = curP !== null ? cryptoPendingDistancePoints(Number(sig.entry), curP) : null;
  ctx.fillStyle = '#94A3B8';
  ctx.font = '600 24px Inter, sans-serif';
  try { ctx.letterSpacing = '3px'; } catch (e) { /* abaikan */ }
  ctx.fillText(t('cardDistToEntry'), 72, y - 137);
  try { ctx.letterSpacing = '0px'; } catch (e) { /* abaikan */ }
  ctx.fillStyle = '#FFC400';
  ctx.font = '800 150px Inter, sans-serif';
  ctx.fillText(dist !== null ? `${Math.round(dist)} ${t('pointsUnit')}` : '-', 72, y);
  const subP = curP !== null
    ? t('cardNowPrice') + fmtNum(curP, d)
    : t('sigNoPrice');
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 42px Inter, sans-serif';
  ctx.fillText(subP, 72, subY);
  cardStatusPill(ctx, statusPillLabel(sig.status), '#FFC400', 72 + ctx.measureText(subP).width + 20, subY - 15);
  return subY;
}
function cardFooter(ctx, sig) {
  const cardId = shareCardId(sig);
  const code = verifyCode(sig);
  const qx = 72;
  const qy = 896;
  const qs = 100;
  cardRoundRect(ctx, qx, qy, qs, qs, 14);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  let qr = null;
  try {
    const qlib = window.qrcode;
    if (qlib) { qr = qlib(0, 'M'); qr.addData(shareVerifyUrl(sig)); qr.make(); }
  } catch (e) { qr = null; }
  if (qr) {
    const n = qr.getModuleCount();
    const m = (qs - 12) / (n + 4);
    const ox = qx + (qs - m * n) / 2;
    const oy = qy + (qs - m * n) / 2;
    ctx.fillStyle = '#0A1128';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) ctx.fillRect(ox + c * m, oy + r * m, m + 0.5, m + 0.5);
      }
    }
  } else {
    ctx.fillStyle = '#0A1128';
    ctx.font = '700 24px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('QR', qx + qs / 2, qy + qs / 2);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
  const tx = qx + qs + 24;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 30px Inter, sans-serif';
  ctx.fillText('OLE Signals', tx, 925);
  const w1 = ctx.measureText('OLE Signals').width;
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 30px Inter, sans-serif';
  ctx.fillText(`  ·  ID ${cardId}`, tx + w1, 925);
  ctx.fillText(t('cardVerifyCode'), tx, 957);
  const w2 = ctx.measureText(t('cardVerifyCode')).width;
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 30px Inter, sans-serif';
  ctx.fillText(code, tx + w2 + 12, 957);
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 28px Inter, sans-serif';
  const open = sig.status === 'PENDING' || sig.status === 'AKTIF';
  ctx.fillText(open ? `${t('cardPriceAsOf')}${cardDateStr(new Date())}  ·  ${t('cardNotFinal')}` : cardDateStr(new Date()), tx, 989);
  // Catatan kaki: teks peringatan risiko (bukan "DATA CONTOH" — data live
  // nyata). Dibungkus maks. 3 baris, font adaptif 18→14px.
  // B4-08 (lanjutan): teks digambar top-down MULAI DI BAWAH kotak QR
  // (QR berakhir y=996) agar tidak menumpuk garis tanggal (y=974) dan
  // tidak menabrak kotak QR putih — sebelumnya baseline 1072 bottom-up
  // menaruh baris pertama di y=1024, tepat di atas garis tanggal dan
  // di dalam area QR.
  const riskText = stripTags(t('riskWarn'));
  const riskMaxW = 1080 - 72 * 2;
  let riskFont = 14;
  let riskLines = [];
  for (const px of [18, 16, 14]) {
    ctx.font = `500 ${px}px Inter, sans-serif`;
    riskLines = wrapText(ctx, riskText, riskMaxW);
    riskFont = px;
    if (riskLines.length <= 3) break;
  }
  const riskLH = riskFont + 8;
  ctx.fillStyle = '#94A3B8';
  ctx.font = `500 ${riskFont}px Inter, sans-serif`;
  riskLines.slice(0, 3).forEach((ln, i) => {
    ctx.fillText(ln, 72, 1016 + i * riskLH);
  });
}
async function drawShareCard(sig) {
  await loadShareBg();
  const cv = document.createElement('canvas');
  cv.width = 1080;
  cv.height = 1080;
  const ctx = cv.getContext('2d');
  const tr = traderOf(sig);
  const name = traderHandle(tr); // publik: hanya @username (ronde 5)
  const level = levelOfSignal(sig);
  const d = decimalsForPair(sig.pair, registryRow(sig.pair));
  const open = sig.status === 'PENDING' || sig.status === 'AKTIF';
  cardBg(ctx);
  // Brand emas (nama live tetap "OLE SIGNALS", gaya prototipe).
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFC400';
  ctx.font = '700 30px Inter, sans-serif';
  try { ctx.letterSpacing = '6px'; } catch (e) { /* abaikan */ }
  ctx.fillText('OLE SIGNALS', 72, 96);
  try { ctx.letterSpacing = '0px'; } catch (e) { /* abaikan */ }
  // Baris trader: avatar + ring cyan, username, "Level N · Pangkat".
  ctx.beginPath();
  ctx.arc(116, 200, 44, 0, Math.PI * 2);
  ctx.fillStyle = '#111A2E';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#38BDF8';
  ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 44px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initialOf(name), 116, 202);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 46px Inter, sans-serif';
  ctx.fillText(name, 184, 208);
  const folN = S.followerCounts ? (S.followerCounts[sig.trader_id] || 0) : 0;
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 30px Inter, sans-serif';
  ctx.fillText(`Level ${level} · ${levelName(level, getLang())}${folN > 0 ? `  ·  ${folN} ${getLang() === 'en' ? 'followers' : 'pengikut'}` : ''}${isDemo(sig.trader_id) ? ' · Demo' : ''}`, 184, 252);
  // Pair + pil BUY/SELL.
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 96px Inter, sans-serif';
  const pairY = open ? 330 : 350;
  ctx.fillText(sig.pair, 72, pairY);
  const pw = ctx.measureText(sig.pair).width;
  const isBuy = sig.direction === 'BUY';
  ctx.font = '800 30px Inter, sans-serif';
  const dw = ctx.measureText(sig.direction).width + 56;
  const px = 72 + pw + 28;
  cardRoundRect(ctx, px, pairY - 55, dw, 40, 20);
  ctx.fillStyle = isBuy ? '#00E676' : '#FF1744';
  ctx.fill();
  ctx.fillStyle = '#0A1128';
  ctx.textAlign = 'center';
  ctx.fillText(sig.direction, px + dw / 2, pairY - 24);
  ctx.textAlign = 'left';
  // Angka hero + sparkline + detail 3 kolom + footer.
  cardHero(ctx, sig, open ? 500 : 510);
  cardSpark(ctx, sig, 72, 632, 540, 138, open);
  ctx.fillStyle = 'rgba(148,163,184,0.25)';
  ctx.fillRect(72, 800, 1080 - 144, 2);
  const levText = leverageText(sig.leverage);
  const cols = [
    ['ENTRY', fmtNum(sig.entry, d)],
    ['STOP LOSS', fmtNum(sig.stop_loss, d)],
    ['TAKE PROFIT', fmtNum(sig.take_profit, d)],
    ['LEVERAGE', levText],
  ];
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  cols.forEach(([label, val], i) => {
    const cx = 72 + i * 216;
    ctx.fillStyle = '#94A3B8';
    ctx.font = '600 26px Inter, sans-serif';
    ctx.fillText(label, cx, 836);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 38px Inter, sans-serif';
    ctx.fillText(val, cx, 884);
  });
  cardFooter(ctx, sig);
  return cv;
}
function statusPillLabel(status) {
  return { PENDING: t('pending'), AKTIF: t('active'), WIN: t('win'), LOSS: t('loss'), CANCELLED: t('cancelled'), EXPIRED: t('expired') }[status] || status;
}
// B-03: urutan bagikan seperti prototipe (shareCardPNG) — lembar bagikan
// native dulu (navigator.share + file, di HP), lalu salin gambar ke
// clipboard, lalu unduh. Sebelumnya hanya mengunduh.
// R9-4: tandai sinyal sebagai sudah dibagikan (best-effort — kegagalan RPC
// tidak boleh merusak alur bagikan; kunci server ditegakkan update_signal,
// kunci UI dari shared_at di objek lokal). Kembalikan true bila berhasil
// ditandai, agar tampilan bisa diperbarui (tombol Ubah hilang, label kunci).
// R9b: urutan prototipe DIHAPUS — unduh LANGSUNG. Alasan: `await
// navigator.share(...)` menggantungkan seluruh alur di browser desktop yang
// mendukung berbagi file (lembar bagikan OS terbuka, fungsi tertahan sampai
// pengguna menyelesaikan/menutupnya; selama itu tidak ada toast, unduhan,
// atau kunci — cacat live ronde 9+10). Harness tidak menangkapnya karena
// headless-shell TIDAK punya navigator.share sehingga cabang itu tidak
// pernah terpicu lokal. Tombolnya pun berlabel "Unduh kartu (PNG)" —
// unduhan langsung adalah perilaku yang dijanjikan dan terverifikasi di
// semua platform. Berbagi native bisa ditambah lagi nanti sebagai opsi
// eksplisit bila user minta (bukan sebagai langkah pertama yang menggantung).
async function markSharedBestEffort(sig) {
  try {
    // R19: RPC bisa menolak dengan { ok:false } TANPA throw (pola
    // api_error) — hasil HARUS diperiksa. Sebelumnya hasil diabaikan:
    // RPC menolak 'notclosed' tapi shared_at lokal tetap diisi (cacat
    // yang ditangkap harness r19). 'notclosed' diberi toast jujur;
    // kegagalan lain tetap diam (best-effort seperti sebelumnya).
    const res = await api.markSignalShared(sig.id);
    if (res && res.ok === false) {
      if (res.code === 'notclosed') toast(t('errNotclosed'), true);
      return false;
    }
    sig.shared_at = new Date().toISOString();
    return true;
  } catch (e) { return false; }
}
// R9-4: perbarui tampilan setelah sinyal ditandai dibagikan — daftar feed +
// menu Trader dirender ulang dari state (objek lokal sudah punya shared_at).
async function refreshAfterShare() {
  try { renderHomeList(); } catch (e) { /* abaikan */ }
  try { await renderTraderWork(); } catch (e) { /* abaikan */ }
}
async function downloadShareCard(sig) {
  // R19: hanya sinyal selesai (WIN/LOSS) yang bisa dibagikan. Tolak DI
  // SINI, sebelum menggambar/mengunduh — jangan sampai PNG terlanjur
  // diunduh lalu RPC menolak (toast jadi bertentangan dengan unduhan).
  // Jalur normal sudah tidak menampilkan tombolnya; gerbang ini untuk
  // panggilan langsung (mis. konsol) dan kondisi balap.
  if (sig.status !== 'WIN' && sig.status !== 'LOSS') {
    toast(t('errNotclosed'), true);
    return;
  }
  try {
    const cv = await drawShareCard(sig);
    const blob = await new Promise((resolve) => cv.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('no-blob');
    const fileName = `${shareCardId(sig)}.png`;
    // R9b: unduh langsung (lihat catatan di atas markSharedBestEffort).
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(t('toastShareSaved'));
    if (await markSharedBestEffort(sig)) await refreshAfterShare();
  } catch (e) {
    toastNetwork();
  }
}

// R9-5 (B-05): kartu PNG portofolio untuk share profil — mengikuti
// drawPortfolioCard prototipe (baris 7952-7990): nama + level + total profit
// + total R + WR + grid 2×2 (win rate, recovery factor, profit factor, max
// drawdown) + QR/kode verifikasi. Palet live (navy/sky/amber), geometri
// prototipe. QR = deep link profil #trader/<id> (router sudah jalan) — /v/
// belum bisa memverifikasi kartu portofolio, jadi QR tidak menunjuk /v/
// (perluasan /v/ adalah tindak lanjut terpisah). Foto avatar TIDAK digambar
// (huruf awal seperti prototipe; menggambar URL Storage ke canvas berisiko
// taint → toBlob gagal dan seluruh share rusak).
function portfolioCardId(tr) {
  const u = String(tr.username || tr.profile_id || '').replace(/^@/, '').toUpperCase();
  return 'SM-P-' + u;
}
function portfolioVerifyCode(tr) {
  const s = portfolioCardId(tr);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  const hex = ('0000000' + (h >>> 0).toString(16).toUpperCase()).slice(-8);
  return hex.slice(0, 4) + '-' + hex.slice(4);
}
function portfolioVerifyUrl(tr) {
  return `https://olesignals.onrender.com/#trader/${tr.profile_id}`;
}
// Footer kartu portofolio — geometri SAMA dengan cardFooter sinyal (QR
// 100×100 di y=896, teks 912/946/974, risiko dari y=1016; hasil perbaikan
// B4-08). Fungsi terpisah agar cardFooter sinyal tidak tersentuh.
function cardPortfolioFooter(ctx, tr) {
  const cardId = portfolioCardId(tr);
  const code = portfolioVerifyCode(tr);
  const qx = 72;
  const qy = 896;
  const qs = 100;
  cardRoundRect(ctx, qx, qy, qs, qs, 14);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  let qr = null;
  try {
    const qlib = window.qrcode;
    if (qlib) { qr = qlib(0, 'M'); qr.addData(portfolioVerifyUrl(tr)); qr.make(); }
  } catch (e) { qr = null; }
  if (qr) {
    const n = qr.getModuleCount();
    const m = (qs - 12) / (n + 4);
    const ox = qx + (qs - m * n) / 2;
    const oy = qy + (qs - m * n) / 2;
    ctx.fillStyle = '#0A1128';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isDark(r, c)) ctx.fillRect(ox + c * m, oy + r * m, m + 0.5, m + 0.5);
      }
    }
  } else {
    ctx.fillStyle = '#0A1128';
    ctx.font = '700 24px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('QR', qx + qs / 2, qy + qs / 2);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }
  const tx = qx + qs + 24;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 30px Inter, sans-serif';
  ctx.fillText('OLE Signals', tx, 925);
  const w1 = ctx.measureText('OLE Signals').width;
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 30px Inter, sans-serif';
  ctx.fillText(`  ·  ID ${cardId}`, tx + w1, 925);
  ctx.fillText(t('cardVerifyCode'), tx, 957);
  const w2 = ctx.measureText(t('cardVerifyCode')).width;
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 30px Inter, sans-serif';
  ctx.fillText(code, tx + w2 + 12, 957);
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 28px Inter, sans-serif';
  ctx.fillText(cardDateStr(new Date()), tx, 989);
  const riskText = stripTags(t('riskWarn'));
  const riskMaxW = 1080 - 72 * 2;
  let riskFont = 14;
  let riskLines = [];
  for (const px of [18, 16, 14]) {
    ctx.font = `500 ${px}px Inter, sans-serif`;
    riskLines = wrapText(ctx, riskText, riskMaxW);
    riskFont = px;
    if (riskLines.length <= 3) break;
  }
  const riskLH = riskFont + 8;
  ctx.fillStyle = '#94A3B8';
  ctx.font = `500 ${riskFont}px Inter, sans-serif`;
  riskLines.slice(0, 3).forEach((ln, i) => {
    ctx.fillText(ln, 72, 1016 + i * riskLH);
  });
}
async function drawPortfolioCard(tr) {
  await loadShareBg();
  const cv = document.createElement('canvas');
  cv.width = 1080;
  cv.height = 1080;
  const ctx = cv.getContext('2d');
  const st = statsForTrader(tr.profile_id);
  const p = progressOf(tr);
  const level = levelOfProgress(p);
  const name = traderHandle(tr);
  cardBg(ctx);
  // Brand emas (nama live tetap "OLE SIGNALS", gaya prototipe).
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFC400';
  ctx.font = '700 30px Inter, sans-serif';
  try { ctx.letterSpacing = '6px'; } catch (e) { /* abaikan */ }
  ctx.fillText('OLE SIGNALS', 72, 96);
  try { ctx.letterSpacing = '0px'; } catch (e) { /* abaikan */ }
  // Baris trader: avatar huruf awal + ring sky, username, "Level N · Pangkat".
  ctx.beginPath();
  ctx.arc(116, 200, 44, 0, Math.PI * 2);
  ctx.fillStyle = '#111A2E';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#38BDF8';
  ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 44px Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initialOf(name), 116, 202);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const folN = S.followerCounts ? (S.followerCounts[tr.profile_id] || 0) : 0;
  let nameFont = 46;
  ctx.font = `700 ${nameFont}px Inter, sans-serif`;
  while (nameFont > 30 && ctx.measureText(name).width > 800) {
    nameFont -= 2;
    ctx.font = `700 ${nameFont}px Inter, sans-serif`;
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(name, 184, 208);
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 30px Inter, sans-serif';
  ctx.fillText(`Level ${level} · ${levelName(level, getLang())}${folN > 0 ? `  ·  ${folN} ${getLang() === 'en' ? 'followers' : 'pengikut'}` : ''}${isDemo(tr.profile_id) ? ' · Demo' : ''}`, 184, 252);
  // Total profit (hero) + R + WR.
  ctx.fillStyle = '#94A3B8';
  ctx.font = '600 30px Inter, sans-serif';
  ctx.fillText('TOTAL PROFIT', 72, 330);
  const heroText = fmtUsd0(st.totalUSD);
  let heroFont = 150;
  ctx.font = `800 ${heroFont}px Inter, sans-serif`;
  while (heroFont > 100 && ctx.measureText(heroText).width > 936) {
    heroFont -= 10;
    ctx.font = `800 ${heroFont}px Inter, sans-serif`;
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(heroText, 72, 480);
  ctx.fillStyle = '#FFC400';
  ctx.font = '700 52px Inter, sans-serif';
  ctx.fillText(`${fmtRShort(st.totalR)}  ·  ${st.wr === null ? '—' : ds(st.wr.toFixed(1)) + '% WR'}`, 72, 560);
  // Grid 2×2: win rate, recovery factor, profit factor, max drawdown.
  const grid = [
    ['WIN RATE', st.wr === null ? '—' : ds(st.wr.toFixed(1)) + '%'],
    ['RECOVERY FACTOR', fmtRf(st.recovery)],
    ['PROFIT FACTOR', fmtPf(st.pf)],
    ['MAX DRAWDOWN', fmtUsd0(-(st.drawdown ? st.drawdown.usd : 0))],
  ];
  grid.forEach(([label, val], i) => {
    const cx = 72 + (i % 2) * 300;
    const cy = 688 + Math.floor(i / 2) * 122;
    ctx.fillStyle = '#94A3B8';
    ctx.font = '600 26px Inter, sans-serif';
    ctx.fillText(label, cx, cy);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 48px Inter, sans-serif';
    ctx.fillText(val, cx, cy + 56);
  });
  // Pembatas di atas footer (di bawah grid yang berakhir y=866, di atas QR y=896).
  ctx.fillStyle = 'rgba(148,163,184,0.25)';
  ctx.fillRect(72, 884, 1080 - 144, 2);
  cardPortfolioFooter(ctx, tr);
  return cv;
}
// R9-5: kartu PNG portofolio untuk share profil.
// R9b: unduh LANGSUNG (tanpa navigator.share / clipboard) — alasan sama
// seperti downloadShareCard: `await navigator.share(...)` menggantungkan
// alur di browser desktop (lembar bagikan OS), sehingga klik "Bagikan
// profil trader" tidak menghasilkan apa-apa yang terlihat (cacat live
// ronde 9+10). Unduhan langsung deterministik di semua platform.
async function downloadPortfolioCard(tr) {
  try {
    await ensureAllSignals();
    const cv = await drawPortfolioCard(tr);
    const blob = await new Promise((resolve) => cv.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('no-blob');
    const fileName = `portofolio-${String(tr.username || tr.profile_id || '').replace(/^@/, '')}.png`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(t('toastShareSaved'));
  } catch (e) {
    toastNetwork();
  }
}

function fmtHoldMin(mins) {
  if (mins === null || mins === undefined) return '—';
  const m = Math.round(Number(mins) || 0);
  if (m < 60) return `${m} mnt`;
  const h = m / 60;
  if (h < 24) return `${h.toLocaleString('id-ID', { maximumFractionDigits: 1 })} jam`;
  return `${(h / 24).toLocaleString('id-ID', { maximumFractionDigits: 1 })} hari`;
}

async function openSignalDetail(id) {
  let sig = findSignal(id);
  if (!sig) return;
  // R104f (F-02): baca ulang sinyal segar, cache lokal tidak tahu
  // aktivasi server-side sampai daftar dimuat ulang. Gagal baca ->
  // pakai cache (dialog tetap terbuka, fail-safe).
  try {
    const fresh = await api.getSignalById(id);
    if (fresh) sig = fresh;
  } catch (e) { /* abaikan, pakai cache */ }
  // B4-11: panel notifikasi ditutup saat membuka detail sinyal (prototipe).
  setNotifPanel(false);
  const tr = traderOf(sig);
  const name = traderHandle(tr); // publik: hanya @username (ronde 5)
  const level = levelOfSignal(sig);
  const mine = S.user && sig.trader_id === S.user.id;
  const locked = isLockedOrHidden(sig) || isHistoryLockedForMe(sig); // Ronde 84: baris riwayat terkunci juga membuka overlay terkunci
  const d = decimalsForPair(sig.pair, registryRow(sig.pair));
  const dirCls = sig.direction === 'BUY' ? 'buy' : 'sell';
  const editedBadge = (sig.version && Number(sig.version) > 1)
    ? ` <span class="pill edited">${esc(t('editedBadge'))}</span>` : '';
  const dupHtml = dupFlagHtml(sig);
  // D02: overlay terkunci — tanpa pair/arah/entry/SL/TP; hanya nama/meta +
  // judul terkunci + tombol Langganan (prototipe: subscribe + Tutup).
  if (locked) {
    openOverlay(`
    <div class="sig-top"><button class="avatar-btn" data-profile="${esc(sig.trader_id)}" aria-label="${esc(name)}">${avatarImg(name, sig.trader_id, tr.trader_avatar_url, 'avatar-sm')}</button><div class="who"><button class="name" data-profile="${esc(sig.trader_id)}">${esc(name)}${verifiedBadge(level)}${demoBadge(sig.trader_id)}</button><div class="who-lvl"><span class="pill">${esc(levelName(level, getLang()))}</span></div></div><span class="spacer"></span><span class="pill">${ICONS.lock} ${esc(t('locked'))}</span></div>
    <div class="locked-body" style="margin-top:14px;"><span aria-hidden="true">${ICONS.lock}</span><div><div class="lt">${esc(t('lockedTitle'))}</div><div class="ld">${esc(lockedDescFor(sig.trader_id))}</div></div></div>
    ${dupHtml}
    <div class="detail-actions">${subscribeBtnHtml(sig.trader_id)}<button class="btn compact" id="ov-close2" type="button">${esc(t('close'))}</button></div>`);
    $('#ov-close2').onclick = closeOverlay;
    bindFollowSubscribe($('#overlay-sheet'));
    $$('#overlay-sheet [data-profile]').forEach((b) => {
      b.addEventListener('click', () => { closeOverlay(); openTraderProfile(b.dataset.profile); });
    });
    return;
  }
  const rt = riskTargetUsd(sig);
  // Ronde 35: % risiko dihitung dari saldo acuan level pemilik sinyal.
  const ownerProg = progressOf(tr);
  const ownerRef = ownerProg && Number(ownerProg.level_ref_balance) > 0 ? Number(ownerProg.level_ref_balance) : START_BALANCE_USD;
  const riskPct = rt.riskUsd !== null && ownerRef > 0 ? (rt.riskUsd / ownerRef) * 100 : null;
  const riskPoints = Math.abs(Number(sig.entry) - Number(sig.stop_loss)) / pointSize(Number(sig.entry));
  const targetPoints = Math.abs(Number(sig.take_profit) - Number(sig.entry)) / pointSize(Number(sig.entry));
  const now = priceOf(sig.pair);
  const done = sig.status === 'WIN' || sig.status === 'LOSS';
  const histClosed = sig.status === 'CANCELLED' || sig.status === 'EXPIRED'; // Ronde 84
  let holdTxt;
  if (done) {
    holdTxt = sig.holding_minutes !== null && sig.holding_minutes !== undefined ? fmtHoldMin(sig.holding_minutes) : '—';
  } else if (sig.status === 'AKTIF' && sig.activated_at) {
    holdTxt = fmtHoldMin((Date.now() - new Date(sig.activated_at).getTime()) / 60000);
  } else if (histClosed) {
    holdTxt = null; // Ronde 84: baris lama ditahan disembunyikan untuk CANCELLED/EXPIRED
  } else {
    holdTxt = t('detHoldPending');
  }
  const drow = (k, v) => `<div class="lv"><span class="k">${esc(k)}</span><span class="v mono">${v}</span></div>`;
  let rowsHtml = `<div class="detail-rows">`;
  // Ronde 84 (Q3, dikoreksi user 02:29 WIB "gabung aja"): baris waktu
  // batal/kedaluwarsa digabung di bawah bersama baris waktu lain
  // (Diposting/Entry tersentuh), bukan di bawah baris Entry.
  const closedLbl = sig.status === 'CANCELLED' ? t('detCancelledAt') : sig.status === 'EXPIRED' ? t('detExpiredAt') : null;
  rowsHtml += drow(t('entry'), esc(fmtNum(sig.entry, d)))
    + drow(t('stopLoss'), esc(fmtNum(sig.stop_loss, d)))
    + drow(t('takeProfit'), esc(fmtNum(sig.take_profit, d)))
    + drow(done ? t('sigExit') : t('sigNow'), done
      ? ((sig.close_price !== null && sig.close_price !== undefined) ? esc(fmtNum(sig.close_price, d)) : '—')
      : (now !== null ? esc(fmtNum(now, d)) : '—'));
  rowsHtml += drow(t('notional'), sig.notional_usdt !== null && sig.notional_usdt !== undefined ? esc(fmtUsd(Number(sig.notional_usdt))) : '-')
    + drow(t('leverage'), sig.leverage !== null && sig.leverage !== undefined ? esc(String(sig.leverage) + 'x') : '-')
    + drow(t('margin'), sig.margin_usd !== null && sig.margin_usd !== undefined ? esc(fmtUsd(Number(sig.margin_usd))) : '-');
  // Ronde 35: jenis entry sinyal (Stop/Limit; sinyal lama = Limit).
  rowsHtml += drow(t('detEntryType'), esc(t(sig.entry_type === 'stop' ? 'entryStop' : 'entryLimit')));
  rowsHtml += drow(t('riskUsd'), rt.riskUsd !== null ? esc(fmtUsd(rt.riskUsd)) : '—')
    + drow(t('detRiskBal'), riskPct !== null ? esc(t('detRiskBalVal', { pct: riskPct.toFixed(2), bal: fmtUsd(ownerRef) })) : '—')
    + drow(t('detFullTP'), rt.targetUsd !== null ? esc(fmtUsd(rt.targetUsd)) : '—')
    + drow(t('riskReward'), '1:' + (rt.rr !== null ? ds(rt.rr.toFixed(2)) : '—'))
    + drow(t('detDist'), `${Math.round(riskPoints)} ${t('pointsUnit')} / ${Math.round(targetPoints)} ${t('pointsUnit')}`);
  // Ronde 84: baris lama ditahan disembunyikan untuk CANCELLED/EXPIRED.
  if (holdTxt !== null) rowsHtml += drow(t('detHold'), esc(holdTxt));
  rowsHtml += drow(t('detPosted'), `${esc(fmtRel(sig.created_at))} · ${esc(fmtDate(sig.created_at))}`);
  if (sig.status === 'PENDING' && sig.expires_at) rowsHtml += drow(t('detExpiry'), esc(fmtExpiry(sig.expires_at))); // Ronde 85: kedaluwarsa pindah dari kartu ke Detail
  if (sig.activated_at) rowsHtml += drow(t('dtEntry'), esc(fmtDate(sig.activated_at)));
  if (sig.closed_at && done) rowsHtml += drow(sig.status === 'WIN' ? t('dtTP') : t('dtSL'), esc(fmtDate(sig.closed_at)));
  if (closedLbl && sig.closed_at) rowsHtml += drow(closedLbl, esc(fmtDate(sig.closed_at))); // Ronde 84 (Q3, koreksi 02:29 WIB): gabung baris waktu di bawah
  if (done) {
    // D49: hasil akhir datar "$X · +Np · +R" (bukan "$X (Np · R)").
    const finalParts = [];
    if (sig.profit_pips !== null && sig.profit_pips !== undefined) finalParts.push(fmtPointsSigned(sig.profit_pips));
    if (sig.r_value !== null && sig.r_value !== undefined) finalParts.push(fmtRShort(sig.r_value));
    rowsHtml += drow(t('detFinal'), esc(fmtUsd0(sig.profit_usd)) + (finalParts.length ? ` · ${esc(finalParts.join(' · '))}` : ''));
  }
  rowsHtml += `</div>`;
  // D37 (r12/F1, r30b): PENDING tidak lagi menampilkan catatan apa pun —
  // status PENDING sudah ada di pill. AKTIF/WIN/LOSS tetap menampilkan
  // "Entry tersentuh · dinilai sistem dari harga" (penjelasan cara sistem
  // menilai hasil, bukan label kunci). Ronde 84: CANCELLED/EXPIRED tidak
  // pernah aktif, jadi catatan "Entry tersentuh" salah untuk keduanya.
  const lockNote = (sig.status === 'PENDING' || histClosed) ? '' : esc(t('detLockedNote'));
  // R103b-fix7 (D5): bagian salinan viewer di jalur TIDAK terkunci.
  // Judul memakai kunci cpSummaryTitle yang sudah ada (tidak ada kunci
  // baru selain 3 kunci §2.3). Bila binance_order_id null (belum
  // terkirim), bagian tidak tampil sama sekali.
  const myCopy = (S.myCopies || []).find((c) => c.signal_id === sig.id);
  let copyHtml = '';
  if (myCopy && myCopy.binance_order_id) {
    const stepSize = Number((registryRow(sig.pair) || {}).step_size);
    const qd = decimalsOf(Number.isFinite(stepSize) && stepSize > 0 ? stepSize : 0.001);
    const crow = (label, value) => `<div class="sf-stat"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
    copyHtml = `<h3 class="section">${esc(t('cpSummaryTitle'))}</h3><dl class="sf-stats">`
      + crow(t('cpOrderId'), String(myCopy.binance_order_id))
      + (myCopy.binance_sl_order_id ? crow(t('cpOrderSlId'), String(myCopy.binance_sl_order_id)) : '')
      + (myCopy.binance_tp_order_id ? crow(t('cpOrderTpId'), String(myCopy.binance_tp_order_id)) : '')
      + (myCopy.binance_filled_qty != null ? crow(t('cpFilledQty'), ds(fmtNum(Number(myCopy.binance_filled_qty), qd))) : '')
      + crow('Status', copyOrderStatusText(myCopy))
      + `</dl>`;
  }
  const actions = [];
  // R19: "Unduh kartu (PNG)" hanya untuk sinyal selesai (WIN/LOSS) —
  // `done` sudah didefinisikan di atas (status WIN/LOSS). PENDING/AKTIF
  // tidak menampilkan tombol ini.
  if (mine && done) {
    actions.push(iconBtnHtml('id="ov-share"', ICONS.share, t('sigShare')));
  }
  // Ronde 96: sinyal tertandai duplikat tidak bisa disalin (tombol hilang).
  // R112 (temuan 1): label dari S.copiedIds yang sama dengan kartu,
  // supaya salinan manual maupun auto tampil "Sudah disalin" di sini
  // juga (kliknya membuka ringkasan lewat copySignalText).
  if (!S.adminRole && sig.status === 'PENDING' && !sig.duplicate_flagged) {
    const copied = S.copiedIds.has(sig.id);
    actions.push(`<button class="btn primary" id="ov-copy" type="button">${copied ? ICONS.check : ICONS.copy} ${esc(copied ? t('copied') : t('copySignal'))}</button>`);
  }
  actions.push(`<button class="btn" id="ov-trader" type="button">${esc(t('sigViewTrader'))}</button>`);
  actions.push(`<button class="btn compact" id="ov-close2" type="button">${esc(t('close'))}</button>`);
  openOverlay(`
    <div class="sig-top"><button class="avatar-btn" data-profile="${esc(sig.trader_id)}" aria-label="${esc(name)}">${avatarImg(name, sig.trader_id, tr.trader_avatar_url, 'avatar-sm')}</button><div class="who"><button class="name" data-profile="${esc(sig.trader_id)}">${esc(name)}${verifiedBadge(level)}${demoBadge(sig.trader_id)}</button><div class="who-lvl"><span class="pill">${esc(levelName(level, getLang()))}</span></div></div><span class="spacer"></span>${statusPill(sig.status)}${editedBadge}</div>
    ${dupHtml}
    <div class="sig-main"><span class="sig-pair sig-pair-lg">${pairHtml(sig.pair)}</span><span class="dir ${dirCls}">${esc(sig.direction)}</span><span class="spacer"></span>${lockNote ? `<span class="det-lock-note">${lockNote}</span>` : ''}</div>
    ${rowsHtml}
    ${copyHtml}
    ${actions.length ? `<div class="detail-actions">${actions.join('')}</div>` : ''}`);
  const closeBtn2 = $('#ov-close2');
  if (closeBtn2) closeBtn2.onclick = closeOverlay;
  const copyBtn = $('#ov-copy');
  if (copyBtn) {
    copyBtn.onclick = async () => {
      if (!setBtnBusy(copyBtn, true)) return;
      const copied = await copySignalText(sig.id);
      setBtnBusy(copyBtn, false);
      if (copied) { copyBtn.innerHTML = ICONS.check + ' ' + t('copied'); paintCopyButtons(sig.id); }
    };
  }
  const shareBtn = $('#ov-share');
  if (shareBtn) shareBtn.onclick = () => shareBusy(shareBtn, () => downloadShareCard(sig));
  const traderBtn = $('#ov-trader');
  if (traderBtn) {
    traderBtn.onclick = () => {
      closeOverlay();
      openTraderProfile(sig.trader_id);
    };
  }
  $$('#overlay-sheet [data-profile]').forEach((b) => {
    b.addEventListener('click', () => { closeOverlay(); openTraderProfile(b.dataset.profile); });
  });
}

// R51: grafik Akumulasi profit Arah A — garis kumulatif + label sumbu Y ($),
// label tanggal sumbu X (tanggal sama dikelompokkan), titik per trade yang
// bisa diklik, label nilai akhir, filter tahunan. Teks dibuat sebagai HTML
// (bukan di dalam SVG) supaya tidak terdistorsi saat kartu melebar/menyempit;
// SVG hanya garis + area. points = [{profit, date}] kronologis SATU tahun.
function chartDateLabel(iso) {
  try {
    return new Intl.DateTimeFormat(getLang() === 'en' ? 'en-US' : 'id-ID', {
      day: 'numeric', month: 'short',
    }).format(new Date(iso));
  } catch (e) { return ''; }
}
function chartYearOf(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.getFullYear();
}
function resolveChartYear(points) {
  const years = [...new Set((points || []).map((p) => chartYearOf(p.date)).filter((y) => y !== null))].sort((a, b) => a - b);
  const nowYear = new Date().getFullYear();
  if (years.length === 0) { S.chartYear = nowYear; return { years: [], year: nowYear }; }
  if (S.chartYear === null || !years.includes(S.chartYear)) S.chartYear = years[years.length - 1];
  return { years, year: S.chartYear };
}
// R155: prefix sum kumulatif dihitung sekali per render/bind, bukan dihitung
// ulang tiap gerakan pointer. cum[i] = total profit trade 1..i, cum[0] = 0.
function chartPrefix(points) {
  const cum = [0];
  for (const p of points) cum.push(cum[cum.length - 1] + p.profit);
  return cum;
}
// R155: isi tooltip grafik (tanggal + nomor trade + profit trade + kumulatif).
// Nilai yang berubah diberi data-chart-* supaya update cukup textContent.
function chartTipHtml(points, cum, selIdx) {
  return `<div data-chart-tip-line>${esc(fmtDateShort(points[selIdx].date))} · ${esc(t('stChartTradeOf', { n: selIdx + 1, total: points.length }))}</div>`
    + `<div>${esc(t('stChartTradeProfit'))} <b class="mono" data-chart-tip-profit>${esc(fmtUsd(points[selIdx].profit))}</b> · ${esc(t('stChartCum'))} <b class="mono" data-chart-tip-cum>${esc(fmtUsd(cum[selIdx + 1]))}</b></div>`;
}
// R155: tipiskan garis per ember piksel, min dan maks tiap ember dipertahankan
// supaya bentuk kurva tidak berubah walau trade-nya ribuan.
function thinChartLine(cum, px, py, plotW) {
  const n = cum.length - 1;
  const buckets = Math.max(1, Math.floor(plotW / 4));
  const idx = [0];
  if (cum.length > buckets * 2) {
    const size = Math.ceil(cum.length / buckets);
    for (let start = 0; start < cum.length; start += size) {
      const end = Math.min(cum.length, start + size);
      let lo = start;
      let hi = start;
      for (let i = start + 1; i < end; i++) {
        if (cum[i] < cum[lo]) lo = i;
        if (cum[i] > cum[hi]) hi = i;
      }
      for (const i of [Math.min(lo, hi), Math.max(lo, hi)]) {
        if (i > idx[idx.length - 1]) idx.push(i);
      }
    }
    if (idx[idx.length - 1] !== n) idx.push(n);
  } else {
    for (let i = 1; i <= n; i++) idx.push(i);
  }
  return idx.map((i) => `${px(i).toFixed(1)},${py(cum[i]).toFixed(1)}`).join(' ');
}
function accumChartSVG(points, cum, selIdx) {
  const n = points.length;
  const min = Math.min(...cum, 0);
  const max = Math.max(...cum, 0);
  const span = (max - min) || 1;
  const PLOT_W = 480, PLOT_H = 114;
  const px = (i) => (i / n) * PLOT_W;
  const py = (v) => (1 - (v - min) / span) * PLOT_H;
  const up = cum[n] >= 0;
  const color = up ? 'var(--buy)' : 'var(--sell)';
  const line = thinChartLine(cum, px, py, PLOT_W);
  const area = `0,${PLOT_H} ${line} ${PLOT_W},${PLOT_H}`;
  // Label sumbu Y: max / 0 / min, dedup bila dua label berhimpit (<9px).
  const yRows = [];
  for (const v of [max, 0, min]) {
    const y = py(v);
    if (yRows.some((r) => Math.abs(r.y - y) < 9)) continue;
    yRows.push({ v, y });
  }
  const grid = yRows.map((r) => `<line x1="0" x2="${PLOT_W}" y1="${r.y.toFixed(1)}" y2="${r.y.toFixed(1)}" stroke="var(--line)" stroke-width="1"/>`).join('');
  const yLabels = yRows.map((r) => `<div style="position:absolute;left:0;top:${(r.y / PLOT_H * 100).toFixed(2)}%;transform:translateY(-50%);width:62px;text-align:right;font-size:11px;color:var(--muted)" class="mono">${esc(fmtUsd(r.v))}</div>`).join('');
  // Label sumbu X: trade berurutan dengan tanggal sama jadi SATU label di
  // tengah kelompok; bila kelompok > 6, tipiskan merata jadi maks 6 label.
  const groups = [];
  for (let j = 0; j < n; j++) {
    const lbl = chartDateLabel(points[j].date);
    const g = groups[groups.length - 1];
    if (g && g.label === lbl) g.end = j; else groups.push({ label: lbl, start: j, end: j });
  }
  let shown = groups;
  if (shown.length > 6) { const step = Math.ceil(shown.length / 6); shown = shown.filter((_, i) => i % step === 0); }
  const xLabels = shown.map((g) => {
    const mid = (px(g.start + 1) + px(g.end + 1)) / 2;
    const pct = Math.max(3, Math.min(97, (mid / PLOT_W) * 100));
    return `<div style="position:absolute;left:${pct.toFixed(2)}%;bottom:0;transform:translateX(-50%);font-size:11px;color:var(--muted);white-space:nowrap">${esc(g.label)}</div>`;
  }).join('');
  // R155: garis pandu + tooltip TIDAK tampil sebelum interaksi. Muncul saat
  // hover mouse, sentuh, atau fokus keyboard, lalu mengikuti lewat transform.
  const guide = `<div class="chart-guide" data-chart-guide hidden></div>`;
  const tip = `<div class="chart-tip" data-chart-tip hidden>${chartTipHtml(points, cum, selIdx)}</div>`;
  // Label nilai akhir di dekat titik terakhir (di bawah bila terlalu dekat
  // ke atas, di atas bila tidak).
  const endY = py(cum[n]);
  const endTop = Math.max(3, Math.min(97, ((endY < 24 ? endY + 16 : endY - 16) / PLOT_H) * 100));
  const endLabel = `<div style="position:absolute;right:0;top:${endTop.toFixed(2)}%;transform:translateY(-50%);font-size:12px;font-weight:700;color:${color}" class="mono">${esc(fmtUsd(cum[n]))}</div>`;
  return `<div class="chart-plot" data-chart-plot data-chart-n="${n}" tabindex="0" role="slider" aria-label="${esc(t('stChartTitle'))}" aria-valuemin="1" aria-valuemax="${n}" aria-valuenow="${selIdx + 1}" aria-valuetext="${esc(t('stChartTradeOf', { n: selIdx + 1, total: n }))} · ${esc(fmtDateShort(points[selIdx].date))}" style="position:relative;height:150px;margin-top:10px">`
    + `<div data-chart-area style="position:absolute;left:68px;right:12px;top:14px;bottom:22px">`
    + `<svg width="100%" height="100%" viewBox="0 0 ${PLOT_W} ${PLOT_H}" preserveAspectRatio="none" aria-hidden="true">${grid}<polygon points="${area}" fill="${color}" opacity="0.12"/><polyline points="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`
    + guide + tip + endLabel
    + `</div>`
    + `<div style="position:absolute;left:0;width:62px;top:14px;bottom:22px">${yLabels}</div>`
    + `<div style="position:absolute;left:68px;right:12px;bottom:0;height:18px">${xLabels}</div>`
    + `</div>`;
}
function chartDetailHtml(points, cum, selIdx) {
  const p = points[selIdx];
  const cls = (v) => (v > 0 ? 'pips-pos' : v < 0 ? 'pips-neg' : '');
  const cell = (label, val, c, attr) => `<div class="stat-cell"><div class="num mono ${c}" ${attr}>${val}</div><div class="lbl">${esc(label)}</div></div>`;
  return `<div style="margin-top:12px;font-size:12px;color:var(--muted)" data-chart-detail-title>${esc(t('stChartTradeOf', { n: selIdx + 1, total: points.length }))}</div>`
  + `<div class="pstats" style="margin-top:6px">`
    + cell(t('stChartDate'), esc(fmtDateShort(p.date)), '', 'data-chart-detail-date')
    + cell(t('stChartTradeProfit'), esc(fmtUsd(p.profit)), cls(p.profit), 'data-chart-detail-profit')
    + cell(t('stChartCum'), esc(fmtUsd(cum[selIdx + 1])), cls(cum[selIdx + 1]), 'data-chart-detail-cum')
    + `</div>`;
}
// R155: posisi pointer (clientX) -> indeks trade terdekat, dari rect area yang
// di-cache bindChartYear (bukan getBoundingClientRect tiap gerakan).
function chartIdxFromX(rect, clientX, n) {
  if (!rect || !rect.width || !n) return 0;
  const x = (clientX - rect.left) / rect.width;
  return Math.max(0, Math.min(n - 1, Math.round(x * n) - 1));
}
// R155: trade tahun berjalan yang digambar chartCardHtml (dipakai bindChartYear
// untuk hover/sentuh/keyboard tanpa membaca ulang DOM).
function chartYearPoints(s) {
  const { year } = resolveChartYear(s.chartPoints || []);
  return (s.chartPoints || []).filter((p) => chartYearOf(p.date) === year);
}
function chartCardHtml(s, surface) {
  const points = s.chartPoints || [];
  const { years, year } = resolveChartYear(points);
  const yearPts = points.filter((p) => chartYearOf(p.date) === year);
  const cum = chartPrefix(yearPts);
  const total = cum[cum.length - 1];
  const unit = yearPts.length === 1 ? 'trade' : t('stThTrades').toLowerCase();
  const totalCls = total > 0 ? 'pips-pos' : total < 0 ? 'pips-neg' : '';
  const yearOpts = years.length ? years.map((y) => [y, String(y)]) : [[year, String(year)]];
  const yearField = `<div class="field" style="max-width:180px;margin:12px 0 0"><label>${esc(t('ppmYearLabel'))}</label>${dropdownHtml('chart-year-' + surface, yearOpts, year)}</div>`;
  const totalLine = `<div style="margin-top:12px;display:flex;align-items:baseline;gap:6px;flex-wrap:wrap"><span style="font-size:15px;font-weight:700">${esc(t('stChartTotal', { year }))}:</span><b class="mono ${totalCls}" style="font-size:22px">${esc(fmtUsd(total))}</b><span style="color:var(--muted);font-size:13px">· ${yearPts.length} ${unit}</span></div>`;
  let inner;
  if (yearPts.length < 2) {
    inner = `<div class="empty" style="padding:24px 12px;"><strong>${esc(t('stChartEmpty'))}</strong></div>`;
  } else {
    const sel = Math.max(0, Math.min(S.chartPoint ?? yearPts.length - 1, yearPts.length - 1));
    inner = accumChartSVG(yearPts, cum, sel) + `<div data-chart-detail>${chartDetailHtml(yearPts, cum, sel)}</div>`;
  }
  return `<div class="chart-card" id="chart-card-${surface}"><h3>${esc(t('stChartTitle'))}</h3><div class="sub">${esc(t('stChartSub'))}</div>${yearField}${totalLine}${inner}</div>`;
}
// R155: ikat dropdown tahun grafik + hover/sentuh/keyboard pada plot. Desktop
// hover tanpa klik langsung menampilkan tooltip mengikuti mouse; HP sentuh
// langsung menampilkan lalu mengikuti geseran; tanpa interaksi tidak tampil.
// Gerakan digabung per frame (requestAnimationFrame, posisi terakhir saja),
// indeks sama dilewati, posisi lewat transform, teks lewat textContent.
function bindChartYear(surface, rerender, points = []) {
  bindDropdown('chart-year-' + surface);
  const hidden = document.getElementById('chart-year-' + surface);
  if (hidden) hidden.addEventListener('change', () => {
    S.chartYear = Number(hidden.value) || null;
    S.chartPoint = null;
    rerender();
  });
  const card = document.getElementById('chart-card-' + surface);
  if (!card) return;
  const plot = card.querySelector('[data-chart-plot]');
  const area = plot ? plot.querySelector('[data-chart-area]') : null;
  if (!plot || !area || points.length < 2) return;
  const n = points.length;
  const cum = chartPrefix(points);
  const guide = area.querySelector('[data-chart-guide]');
  const tip = area.querySelector('[data-chart-tip]');
  const refs = {
    tipLine: tip ? tip.querySelector('[data-chart-tip-line]') : null,
    tipProfit: tip ? tip.querySelector('[data-chart-tip-profit]') : null,
    tipCum: tip ? tip.querySelector('[data-chart-tip-cum]') : null,
    title: card.querySelector('[data-chart-detail-title]'),
    date: card.querySelector('[data-chart-detail-date]'),
    profit: card.querySelector('[data-chart-detail-profit]'),
    cum: card.querySelector('[data-chart-detail-cum]'),
  };
  let rect = null;
  let sel = Math.max(0, Math.min(S.chartPoint ?? n - 1, n - 1));
  let visible = false;
  let dragging = false;
  let raf = 0;
  let pendingX = null;
  const refreshRect = () => { rect = area.getBoundingClientRect(); return rect; };
  const cls = (v) => (v > 0 ? 'pips-pos' : v < 0 ? 'pips-neg' : '');
  function show(idx, force) {
    const next = Math.max(0, Math.min(n - 1, idx));
    if (!rect) refreshRect();
    const w = rect.width || 0;
    const gx = ((next + 1) / n) * w;
    if (guide) {
      guide.hidden = false;
      guide.style.transform = `translate3d(${(gx - 0.5).toFixed(1)}px, 0, 0)`;
    }
    if (tip) {
      // Lebar tooltip tetap dari CSS, jadi jepit tepi tanpa membaca layout.
      const tw = Math.min(232, Math.max(0, w - 8));
      const left = Math.max(4, Math.min(Math.max(4, w - tw - 4), gx - tw / 2));
      tip.hidden = false;
      tip.style.transform = `translate3d(${left.toFixed(1)}px, 0, 0)`;
    }
    visible = true;
    if (next === sel && !force) return;
    sel = next;
    S.chartPoint = sel;
    const p = points[sel];
    const tradeOf = t('stChartTradeOf', { n: sel + 1, total: n });
    if (refs.tipLine) refs.tipLine.textContent = `${fmtDateShort(p.date)} · ${tradeOf}`;
    if (refs.tipProfit) refs.tipProfit.textContent = fmtUsd(p.profit);
    if (refs.tipCum) refs.tipCum.textContent = fmtUsd(cum[sel + 1]);
    if (refs.title) refs.title.textContent = tradeOf;
    if (refs.date) refs.date.textContent = fmtDateShort(p.date);
    if (refs.profit) {
      refs.profit.textContent = fmtUsd(p.profit);
      refs.profit.className = `num mono ${cls(p.profit)}`;
    }
    if (refs.cum) {
      refs.cum.textContent = fmtUsd(cum[sel + 1]);
      refs.cum.className = `num mono ${cls(cum[sel + 1])}`;
    }
    plot.setAttribute('aria-valuenow', String(sel + 1));
    plot.setAttribute('aria-valuetext', `${tradeOf} · ${fmtDateShort(p.date)}`);
  }
  function hide() {
    visible = false;
    if (guide) guide.hidden = true;
    if (tip) tip.hidden = true;
  }
  function schedule(clientX) {
    pendingX = clientX;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (pendingX === null) return;
      const x = pendingX;
      pendingX = null;
      show(chartIdxFromX(rect || refreshRect(), x, n));
    });
  }
  // Rect di-cache; segarkan saat ukuran berubah atau halaman digulir.
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      rect = null;
      if (visible) { refreshRect(); show(sel, true); }
    });
    ro.observe(area);
  }
  window.addEventListener('scroll', () => { rect = null; }, { passive: true, capture: true });
  plot.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'touch') return;
    refreshRect();
    schedule(e.clientX);
  });
  plot.addEventListener('pointerdown', (e) => {
    dragging = true;
    try { plot.setPointerCapture(e.pointerId); } catch (err) {}
    plot.focus();
    refreshRect();
    show(chartIdxFromX(rect, e.clientX, n), true);
  });
  plot.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch' && !dragging) return;
    schedule(e.clientX);
  });
  const endDrag = (e) => {
    dragging = false;
    if (e.pointerType === 'touch') hide();
  };
  plot.addEventListener('pointerup', endDrag);
  plot.addEventListener('pointercancel', endDrag);
  plot.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'touch' && !dragging) hide();
  });
  plot.addEventListener('focus', () => { refreshRect(); show(sel, true); });
  plot.addEventListener('blur', hide);
  plot.addEventListener('keydown', (e) => {
    let next = null;
    if (e.key === 'ArrowLeft') next = Math.max(0, sel - 1);
    else if (e.key === 'ArrowRight') next = Math.min(n - 1, sel + 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    if (next === null) return;
    e.preventDefault();
    refreshRect();
    show(next, true);
  });
}
// R29: tahun terpilih untuk tabel Profit Per Month (state global S.monthYear).
// Daftar tahun = tahun-tahun yang ada di s.months (urut naik). Default =
// tahun terbaru yang ada datanya; bila tidak ada data sama sekali, tahun
// berjalan. Bila tahun yang tersimpan tidak ada di data (mis. pindah
// permukaan ke trader lain), dijepit ke tahun terbaru yang ada.
function resolveMonthYear(months) {
  const years = [...new Set((months || []).map((e) => e.year))].sort((a, b) => a - b);
  const nowYear = new Date().getFullYear();
  if (years.length === 0) { S.monthYear = nowYear; return { years: [], year: nowYear }; }
  if (S.monthYear === null || !years.includes(S.monthYear)) S.monthYear = years[years.length - 1];
  return { years, year: S.monthYear };
}
function monthNameShort(year, month) {
  return new Date(year, month, 1).toLocaleString(getLang() === 'en' ? 'en-US' : 'id-ID', { month: 'short' });
}
function monthTableHtml(months, surface) {
  const { years, year } = resolveMonthYear(months);
  const now = new Date();
  // Tahun lampau: Januari s.d. Desember. Tahun berjalan: Januari s.d.
  // bulan berjalan (bulan depan tidak tampil).
  const lastMonth = year < now.getFullYear() ? 11 : now.getMonth();
  const byKey = {};
  for (const e of months || []) byKey[e.year + '-' + e.month] = e;
  const rows = [];
  for (let m = 0; m <= lastMonth; m++) rows.push(byKey[year + '-' + m] || null);
  // Ringkasan tahunan: total, rata-rata per bulan yang ditampilkan, bulan
  // terbaik/terburuk di antara bulan yang ada trade-nya. Tanpa trade: "—".
  const withTrades = rows.filter(Boolean);
  const has = withTrades.length > 0;
  const total = withTrades.reduce((a, e) => a + e.profit, 0);
  const avg = has ? total / rows.length : null;
  let best = null, worst = null;
  for (const e of withTrades) {
    if (!best || e.profit > best.profit) best = e;
    if (!worst || e.profit < worst.profit) worst = e;
  }
  const profitCls = (v) => (v > 0 ? 'pips-pos' : v < 0 ? 'pips-neg' : '');
  const sumCell = (label, val, cls) => `<div class="stat-cell"><div class="num mono ${cls}">${val}</div><div class="lbl">${esc(label)}</div></div>`;
  const summary = `<div class="pstats" style="margin-top:12px">`
    + sumCell(t('ppmSumTotal'), has ? esc(fmtUsd(total)) : '—', has ? profitCls(total) : '')
    + sumCell(t('ppmSumAvg'), has ? esc(fmtUsd(avg)) : '—', has ? profitCls(avg) : '')
    + sumCell(t('ppmSumBest') + (best ? ' · ' + monthNameShort(best.year, best.month) : ''), best ? esc(fmtUsd(best.profit)) : '—', best ? profitCls(best.profit) : '')
    + sumCell(t('ppmSumWorst') + (worst ? ' · ' + monthNameShort(worst.year, worst.month) : ''), worst ? esc(fmtUsd(worst.profit)) : '—', worst ? profitCls(worst.profit) : '')
    + `</div>`;
  const body = (months || []).length === 0
    ? `<tr><td colspan="5" style="color:var(--muted)">${esc(t('ppmNoTrades'))}</td></tr>`
    : rows.map((e, m) => {
        const mName = new Date(year, m, 1).toLocaleString(getLang() === 'en' ? 'en-US' : 'id-ID', { month: 'long', year: 'numeric' });
        // R26: bulan tanpa trade tertutup tampil "—" (bukan $0.00).
        if (!e) return `<tr><td class="mono" style="font-weight:700">${esc(mName)}</td><td class="num mono">—</td><td class="num mono">—</td><td class="num mono">0</td><td class="num mono">—</td></tr>`;
        return `<tr><td class="mono" style="font-weight:700">${esc(mName)}</td>`
          + `<td class="num mono ${e.profit > 0 ? 'pips-pos' : e.profit < 0 ? 'pips-neg' : ''}">${esc(fmtUsd(e.profit))}</td>`
          + `<td class="num mono ${e.points > 0 ? 'pips-pos' : e.points < 0 ? 'pips-neg' : ''}">${e.points >= 0 ? '+' : ''}${Math.round(e.points)}</td>`
          + `<td class="num mono">${e.trades}</td>`
          + `<td class="num mono">${e.wr === null ? '—' : ds(e.wr.toFixed(1)) + '%'}</td></tr>`;
      }).join('');
  const yearOpts = years.length ? years.map((y) => [y, String(y)]) : [[year, String(year)]];
  return `<div class="chart-card"><h3>${esc(t('stMonthTitle'))}</h3><div class="sub">${esc(t('stMonthSub'))}</div>`
    + `<div class="field" style="max-width:180px;margin:12px 0 0"><label>${esc(t('ppmYearLabel'))}</label>${dropdownHtml('month-year-' + surface, yearOpts, year)}</div>`
    + summary
    + `<div class="board-wrap" style="box-shadow:none"><table class="board"><thead><tr><th>${esc(t('stThMonth'))}</th><th class="num">${esc(t('stThProfit'))}</th><th class="num">${esc(t('stThPips'))}</th><th class="num">${esc(t('stThTrades'))}</th><th class="num">${esc(t('stThWR'))}</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
}
// R29: ikat pemilih tahun tabel Profit Per Month; ganti tahun → render ulang permukaan.
function bindMonthYear(surface, rerender) {
  bindDropdown('month-year-' + surface);
  const hidden = document.getElementById('month-year-' + surface);
  if (hidden) hidden.addEventListener('change', () => {
    S.monthYear = Number(hidden.value) || null;
    rerender();
  });
}
function pairTableHtml(s, subKey = 'stPairSub') {
  const rows = s.perPair.filter((e) => e.trades > 0);
  const body = rows.length ? rows.map((e) => {
    const sk = e.streaks;
    const longTxt = (sk.longestWin || sk.longestLose) ? `${sk.longestWin}W / ${sk.longestLose}L` : '—';
    return `<tr><td class="mono" style="font-weight:700">${esc(e.pair)}</td>`
      + `<td class="num mono">${e.trades}</td>`
      + `<td class="num mono">${e.wr === null ? '—' : ds(e.wr.toFixed(1)) + '%'}</td>`
      + `<td class="num mono ${e.totalUSD > 0 ? 'pips-pos' : e.totalUSD < 0 ? 'pips-neg' : ''}">${esc(fmtUsd(e.totalUSD, true))}</td>`
      + `<td class="num mono">${fmtPf(e.pf)}</td>`
      + `<td class="num mono ${e.totalR > 0 ? 'pips-pos' : e.totalR < 0 ? 'pips-neg' : ''}">${esc(fmtR(e.totalR))}</td>`
      + `<td class="num mono">${e.avgRR === null ? '\u2014' : esc(ds(e.avgRR.toFixed(2)))}</td>`
      + `<td class="num mono">${e.avgSL === null ? '—' : ds(e.avgSL.toFixed(1))}</td>`
      + `<td class="num mono">${e.avgTP === null ? '—' : ds(e.avgTP.toFixed(1))}</td>`
      + `<td class="num mono">${longTxt}</td>`
      + `<td class="num mono ${e.drawdown.usd > 0 ? 'pips-neg' : ''}">${e.drawdown.usd > 0 ? '-' + esc(fmtUsd(e.drawdown.usd)) + ` (${e.drawdown.pct.toFixed(1)}%)` : '\u2014'}</td>`
      + `<td class="num mono">${fmtRf(e.recovery)}</td>`
      + `<td class="num mono">${fmtHoldMin(e.avgHold)}</td></tr>`;
  }).join('') : `<tr><td colspan="13" style="color:var(--muted)">${esc(t('ppNoTrades'))}</td></tr>`;
  return `<div class="chart-card"><h3>${esc(t('stPairTitle'))}</h3><div class="sub">${esc(t(subKey))}<span class="estbadge">${esc(t('estBadge'))}</span> <button class="guidelink" type="button" data-guide="risk">${esc(t('sigDetail'))} ${ICONS.arrow}</button></div>`
    + `<div class="board-wrap pair-board" style="box-shadow:none"><table class="board"><thead><tr><th>${esc(t('stThPair'))}</th><th class="num">${esc(t('stThTrades'))}</th><th class="num">${esc(t('stThWR'))}</th><th class="num">${esc(t('stThProfit'))}</th><th class="num">${esc(t('stThPF'))}</th><th class="num">${esc(t('stThTotalR'))}</th><th class="num">${esc(t('stThAvgR'))}</th><th class="num">${esc(t('stThAvgSL'))}</th><th class="num">${esc(t('stThAvgTP'))}</th><th class="num">${esc(t('stThStreak'))}</th><th class="num">${esc(t('stThMaxDD'))}</th><th class="num">${esc(t('stThRecovery'))}</th><th class="num">${esc(t('stThHold'))}</th></tr></thead><tbody>${body}</tbody></table></div></div>`;
}
// Ronde 36: parameter monthSurface wajib diisi pemanggil (dulu default
// 'jurnal' — permukaan itu dihapus bersama tab Jurnal follower).
// R101-fix3: seksi statistik hanya judul + tabel "Statistik Saya"
// (11 baris label kiri / nilai kanan, seperti screenshot user).
// R105: helper ini dipakai di subtab Statistik satu kolom (urutan
// ke-2, sesudah grafik). Hanya dipanggil cabang Statistik Trader,
// jadi tidak ada view lain yang berubah.
function statsTableHtml(s) {
  // R102-fix12: angka untung hijau, angka rugi merah, nol netral.
  // Max drawdown usd selalu >= 0 (besaran kerugian): merah bila > 0.
  // Recovery null (tampil strip) netral; Infinity (> 0) hijau.
  const signCls = (v) => (v > 0 ? 'pips-pos' : v < 0 ? 'pips-neg' : '');
  const row = (label, value, cls = '') => `<div class="srow"><span>${esc(label)}</span><b class="${cls}">${esc(value)}</b></div>`;
  return row(t('stTotalSignals'), String(s.totalSignals))
    + row(t('stWinRate'), ds(s.wr.toFixed(1)) + '%')
    + row(t('stProfitNet'), fmtUsdId(s.totalUSD), signCls(s.totalUSD))
    + row(t('stTotalRRow'), ds(s.totalR.toFixed(2)), signCls(s.totalR))
    + row(t('stAvgRRow'), s.avgRR === null ? '\u2014' : ds(s.avgRR.toFixed(2)))
    + row(t('stProfitFactor'), ds(fmtPf(s.pf)))
    + row(t('stMaxDDRow'), fmtUsdId(s.drawdown.usd) + ' (' + ds(s.drawdown.pct.toFixed(2)) + '%)', s.drawdown.usd > 0 ? 'pips-neg' : '')
    + row(t('stRecovery'), ds(fmtRf(s.recovery)), signCls(s.recovery))
    + row(t('stStreakWinLong'), String(s.streaks.longestWin))
    + row(t('stStreakLoseLong'), String(s.streaks.longestLose))
    + row(t('stHoldAvgRow'), fmtHoldMin(s.avgHold))
    + row(t('stTotalPoints'), fmtPointsSigned(s.totalPoints), signCls(s.totalPoints));
}
function statsSectionHtml(s, titleKey, subKey = null) {
  return `<div class="subcard stat-table"><h3>${esc(t(titleKey))}</h3>`
    + (subKey ? `<p class="sub">${esc(t(subKey))}</p>` : '')
    + (s.closed === 0 ? `<div class="empty"><strong>${esc(t('stNoTrades'))}</strong></div>` : statsTableHtml(s))
    + `</div>`;
}
export function fmtDateShort(iso) {
  try {
    return new Intl.DateTimeFormat(getLang() === 'en' ? 'en-US' : 'id-ID', {
      day: 'numeric', month: 'short', year: 'numeric',
    }).format(new Date(iso));
  } catch (e) { return String(iso || ''); }
}
// Baris jurnal 2 baris (seperti prototipe): baris 1 "diposting {rel} · lot
// {lot}", baris 2 timeline tanggal absolut (Diposting / Entry tersentuh /
// TP-SL tersentuh).
function journalRowHtml(sig, opts = {}) {
  // Ronde 76: salinan sinyal TERKUNCI dirender sebagai baris terkunci
  // (perlakuan D02), bukan baris jurnal biasa. Baris biasa menampilkan
  // pair + arah + status dari view (signals_public tidak meredaksi
  // pair/direction). Baris salinan tetap ada (copies tidak dihapus);
  // tombol Detail membuka overlay D02 yang juga terkunci; tombol hapus
  // tetap seperti sekarang (PENDING bisa dihapus, AKTIF nonaktif).
  // Untuk sinyal sendiri dan WIN/LOSS, isLockedOrHidden selalu false.
  // Ronde 84: baris CANCELLED/EXPIRED trader L5+ berbayar juga dirender
  // terkunci bagi non-subscriber (isHistoryLockedForMe).
  if (isLockedOrHidden(sig) || isHistoryLockedForMe(sig)) {
    const traderName = opts.showTrader ? esc(traderHandle(traderOf(sig))) + ' · ' : '';
    // Baris terkunci tidak memakai kunci jrnlCopiedAgo/myJrnlPosted (keduanya
    // menyertakan notional yang teredaksi); cukup status salinan + waktu relatif.
    const postedTxt = opts.isCopy
      ? t('copied') + ' · ' + fmtRel(opts.copyCreatedAt || sig.created_at)
      : fmtRel(sig.created_at);
    let extraBtns = '';
    // Revisi Q6 Ronde 84 (01:58 WIB): riwayat permanen, tanpa tombol hapus.
    // Hanya salinan PENDING yang bisa dihapus; AKTIF tetap tombol nonaktif.
    if (opts.isCopy && opts.copyId && opts.copyStatus !== 'revoked') {
      if (sig.status === 'PENDING' && !copyIsFilled(opts.copy)) {
        extraBtns += `<button class="iconbtn trashbtn" type="button" data-uncopy="${esc(opts.copyId)}" aria-label="${esc(t('uncopyBtn'))}" style="width:34px;height:34px;font-size:14px;">${ICONS.trash}</button>`;
      } else if (sig.status === 'AKTIF') {
        extraBtns += `<button class="iconbtn" type="button" disabled title="${esc(t('jrnlNoDeleteActive'))}" style="width:34px;height:34px;font-size:14px;">${ICONS.trash}</button>`;
      }
    }
    return `<div class="hist-row"><span style="color:var(--muted)">${traderName}${esc(postedTxt)}</span>`
      + `<span style="margin-left:auto;display:flex;gap:8px;align-items:center;"><button class="btn" type="button" data-jdetail="${esc(sig.id)}" style="min-height:34px;padding:6px 12px;font-size:12.5px;">${esc(t('sigDetail'))}</button>${subscribeBtnHtml(sig.trader_id)}${extraBtns}</span>`
      + `<div class="locked-body" style="flex-basis:100%;margin-top:8px;"><span aria-hidden="true">${ICONS.lock}</span><div><div class="lt">${esc(t('lockedTitle'))}</div><div class="ld">${esc(lockedDescFor(sig.trader_id))}</div></div></div>`
      + `</div>`;
  }
  const d = decimalsForPair(sig.pair, registryRow(sig.pair));
  const dirCls = sig.direction === 'BUY' ? 'buy' : 'sell';
  // Ronde phantom (V8): salinan gagal kirim memakai override hasil
  // (bukan profit sinyal). Pill status sinyal dibiarkan (sinyal itu
  // memang WIN/LOSS); yang diperbaiki adalah hasil SALINAN.
  const copyOutcome = opts.isCopy ? copyJournalOutcome(opts.copy, sig) : null;
  // Ronde 84: hanya WIN berhak kelas positif, LOSS kelas negatif; baris
  // tanpa hasil (PENDING/AKTIF/CANCELLED/EXPIRED) netral.
  const resCls = copyOutcome ? copyOutcome.resCls : (sig.status === 'WIN' ? 'pips-pos' : sig.status === 'LOSS' ? 'pips-neg' : '');
  // D14 (r30b): salinan follower, PENDING dan AKTIF tanpa hasil
  // tampil kosong (fix53; dulu tanda pisah, pola Ronde 26);
  // hasil tertutup bertanda (D13).
  // Ronde 103b-fix20 (perintah user 2026-12-06): floating salinan
  // dihilangkan, status AKTIF sudah cukup (pill + baris status).
  // Ronde 103b-fix53 (perintah user 2026-12-08): sel hasil salinan
  // PENDING/AKTIF tanpa hasil tampil kosong, bukan strip. Span
  // .res tetap dirender (kosong) karena membawa margin-left auto
  // yang mendorong tombol Detail ke kanan.
  let res;
  if (copyOutcome) {
    res = esc(copyOutcome.res);
  } else if (opts.isCopy && (sig.status === 'PENDING' || sig.status === 'AKTIF')) {
    res = '';
  } else {
    res = `${sig.profit_usd !== null && sig.profit_usd !== undefined ? fmtUsd0(sig.profit_usd) : '—'}`
      + `${sig.profit_pips !== null && sig.profit_pips !== undefined ? ` · ${fmtPointsSigned(sig.profit_pips)}` : ''}`
      + `${sig.r_value !== null && sig.r_value !== undefined ? ` · ${fmtRShort(sig.r_value)}` : ''}`;
  }
  const traderName = opts.showTrader ? (() => { const tr = traderOf(sig); return esc(traderHandle(tr)) + ' · '; })() : '';
  // Ronde 8b (c): waktu "disalin" memakai created_at baris copies (waktu
  // salin), bukan created_at sinyal — seperti prototipe journalRow
  // (myCopies[s.id].ago).
  // R61: lot NULL (salinan sinyal terkunci) tampil '—', bukan "0.00".
  const sizeTxt = sig.notional_usdt == null ? '-' : fmtUsd(Number(sig.notional_usdt));
  const postedTxt = opts.isCopy
    ? t('jrnlCopiedAgo', { ago: fmtRel(opts.copyCreatedAt || sig.created_at), size: sizeTxt })
    : t('myJrnlPosted', { ago: fmtRel(sig.created_at), size: sizeTxt });
  // D13: tombol Bagikan untuk sinyal sendiri. D14: tombol hapus salinan.
  // Revisi Q6 Ronde 84 (01:58 WIB): hanya PENDING yang bisa dihapus;
  // AKTIF menampilkan ikon nonaktif + catatan, riwayat permanen.
  // R19: tombol Bagikan hanya untuk sinyal selesai (WIN/LOSS). Riwayat
  // profil memang sudah hanya berisi WIN/LOSS — gerbang ini pertahanan
  // berlapis bila pemanggil berubah.
  let extraBtns = '';
  if (opts.mine && (sig.status === 'WIN' || sig.status === 'LOSS')) {
    extraBtns += `<button class="iconbtn" type="button" data-jshare="${esc(sig.id)}" aria-label="${esc(t('sigShareDownload'))}" style="width:34px;height:34px;font-size:14px;">${ICONS.share}</button>`;
  }
  if (opts.isCopy && opts.copyId) {
    if (sig.status === 'PENDING') {
      // Ronde 103a-fix1: ubah risiko salinan PENDING. Hanya salinan
      // status 'copied' yang mendapat tombol (baris riwayat tidak
      // punya copyId, salinan 'closed'/'revoked' tidak punya
      // copyStatus 'copied'); AKTIF terkunci.
      // Ronde 103b (Q3): salinan 'revoked' TIDAK punya tombol
      // Ubah/batalkan (riwayat saja).
      // Ronde 103b-fix52: salinan terisi tidak punya tombol Ubah
      // (server tolak order_filled); cermin penjaga tombol Batal.
      if (opts.copyStatus === 'copied' && !copyIsFilled(opts.copy)) {
        extraBtns += iconBtnHtml(`data-cpedit="${esc(opts.copyId)}"`, ICONS.edit, t('cpEditBtn'), 'edit');
      }
      if (opts.copyStatus !== 'revoked' && !copyIsFilled(opts.copy)) {
        extraBtns += `<button class="iconbtn trashbtn" type="button" data-uncopy="${esc(opts.copyId)}" aria-label="${esc(t('uncopyBtn'))}" style="width:34px;height:34px;font-size:14px;">${ICONS.trash}</button>`;
      }
    } else if (sig.status === 'AKTIF') {
      extraBtns += `<button class="iconbtn" type="button" disabled title="${esc(t('jrnlNoDeleteActive'))}" style="width:34px;height:34px;font-size:14px;">${ICONS.trash}</button>`;
    }
  }
  // Ronde 96: label duplikat pada baris biasa (baris terkunci di atas
  // tidak diberi label, locked-body sudah menjelaskan keadaannya).
  const dupHtml = dupFlagHtml(sig);
  // Ronde 103b: status pengiriman salinan dari kolom order DB (jujur:
  // terkirim/gagal/menunggu, bukan tebakan dari status koneksi).
  // Salinan 'revoked' (Q3) diberi label. Perkiraan unrealized (Q4)
  // hanya bila posisi masih jalan (order terisi) dan sinyal sudah
  // WIN/LOSS; perkiraan BUKAN NET dan tidak masuk total mana pun
  // (baris `res` tetap hasil sinyal, perilaku lama).
  let cpStatusHtml = '';
  const cp = opts.copy || null;
  if (opts.isCopy && (sig.status === 'PENDING' || sig.status === 'AKTIF')) {
    cpStatusHtml = `<div class="cp-status">${esc(copyOrderStatusText(cp))}</div>`;
    if (cp && cp.binance_order_id && S.binanceConnected === false) {
      cpStatusHtml += `<div class="cp-status">${esc(t('cpDisconnectedNote'))}</div>`;
    }
  }
  if (opts.isCopy && cp && cp.status === 'revoked'
    && sig.status !== 'PENDING' && sig.status !== 'AKTIF') {
    cpStatusHtml += `<div class="cp-status">${esc(t('cpStatusRevoked'))}</div>`;
  }
  if (opts.isCopy && cp && (cp.order_status === 'filled' || cp.order_status === 'partial')
    && (sig.status === 'WIN' || sig.status === 'LOSS')) {
    const mark = priceOf(sig.pair);
    const entry = Number(sig.entry);
    const qty = cp.binance_filled_qty != null ? Number(cp.binance_filled_qty)
      : (Number(cp.notional_usdt) > 0 && entry > 0 ? Number(cp.notional_usdt) / entry : null);
    if (mark !== null && entry > 0 && qty !== null && qty > 0) {
      const diff = mark - entry;
      const signed = sig.direction === 'SELL' ? -diff : diff;
      cpStatusHtml += `<div class="cp-status">${esc(t('cpEstimate', { amt: fmtUsd0(signed * qty) }))}</div>`;
    }
  }
  // Ronde 103b-fix50 (audit item 10): alasan gagal dari
  // copies.order_error. Tampil bila dan hanya bila kode ada
  // (non-null); gagal tanpa kode tetap generik (jangan ditebak).
  // Gaya .cp-status yang sama seperti baris status lain.
  if (opts.isCopy && cp && cp.order_error) {
    cpStatusHtml += `<div class="cp-status">${esc(orderErrorMessage(cp.order_error))}</div>`;
  }
  // R144: kepala tetap pair + arah, status kanan; meta di bawah pair.
  return `<div class="hist-row"><div class="hist-head"><span class="p mono">${esc(sig.pair)}</span>`
    + `<span class="dir ${dirCls}" style="font-size:11px;padding:3px 9px">${esc(sig.direction)}</span>`
    + `<span class="hist-status">${statusPill(sig.status)}</span></div>`
    + `<div class="hist-meta">${traderName}${esc(postedTxt)}</div>`
    + `<div class="hist-result-row"><span class="res mono ${resCls}">${res}</span>`
    + `<button class="btn" type="button" data-jdetail="${esc(sig.id)}" style="min-height:34px;padding:6px 12px;font-size:12.5px;">${esc(t('sigDetail'))}</button>`
    + extraBtns + `</div>`
    + cpStatusHtml
    + dupHtml
    + `</div>`;
}
function bindJournalRows(root) {
  $$('[data-jdetail]', root).forEach((b) => {
    b.addEventListener('click', () => openSignalDetail(b.dataset.jdetail));
  });
  $$('[data-jshare]', root).forEach((b) => {
    b.addEventListener('click', () => {
      const sg = findSignal(b.dataset.jshare);
      if (sg) shareBusy(b, () => downloadShareCard(sg));
    });
  });
  // Ronde 103a-fix1: tombol Ubah risiko di baris Salinan aktif.
  $$('[data-cpedit]', root).forEach((b) => {
    b.addEventListener('click', () => openCopyEdit(b.dataset.cpedit));
  });
  $$('[data-uncopy]', root).forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const copyId = b.dataset.uncopy;
        // R24 item 5: konfirmasi dulu sebelum hapus — penghapusan langsung
        // tanpa dialog pernah jadi laporan user (09:05 WIB).
        const copy = S.myCopies.find((c) => c.id === copyId);
        const sig = copy ? findSignal(copy.signal_id) : null;
        // Ronde 76: dialog hapus salinan sinyal terkunci memakai judul
        // terkunci (t('lockedTitle')), bukan pair + arah + entry. Sinyal
        // yang sudah dihapus (mis. reset) tidak ada di daftar S; label
        // memakai snapshot salinan milik follower bila ada. Entry tidak
        // pernah null pada sinyal tidak terkunci (kolom NOT NULL; null
        // hanya dari redaksi view), jadi tanpa fallback strip.
        const snap = copy && !sig ? one(copy.signal_snapshot) : null;
        const eff = sig || snap;
        const sigLabel = !eff ? '' : ((isLockedOrHidden(eff) || isHistoryLockedForMe(eff)) ? t('lockedTitle') : `${eff.pair} ${eff.direction} ${eff.entry}`); // Ronde 84: baris riwayat terkunci memakai judul terkunci
        const yes = await confirmDialog(t('confirmUncopyTitle'), t('confirmUncopyBody', { sig: sigLabel }), t('yesDelete'));
        if (!yes || !setBtnBusy(b, true)) return;
        // Ronde 8b (a): hapus salinan dari state lokal SEBELUM render
        // ulang — kalau tidak, kartu sinyal tetap menampilkan
        // "Sudah disalin" karena S.copiedIds masih berisi id sinyalnya.
        // Ronde 103b-fix6 (D3): SATU jalur hapus, selalu dari data DB
        // segar (uncopyCopy membaca ulang barisnya). JANGAN hapus
        // langsung by id bila salinan tidak ketemu lokal: itulah
        // jalur yang meninggalkan paket Binance yatim.
        await uncopyCopy(copyId);
        if (copy) S.copiedIds.delete(copy.signal_id);
        S.myCopies = S.myCopies.filter((c) => c.id !== copyId);
        toast(t('jrnlDeleted'));
        if (S.view === 'office-trader') await renderTraderWork();
        else if (S.view === 'office-follower') await renderFollowerWork();
        renderHomeList(); // kartu feed ikut diperbarui tanpa reload
      } catch (e) {
        toast(sendErrorMessage({ ok: false, code: String(e.message || '') }), true);
      } finally {
        setBtnBusy(b, false);
      }
    });
  });
}

// -------------------------------------------------------------- Beranda ---
function renderHomeFilters() {
  const box = $('#home-filters');
  if (!box) return;
  // Strip pair sendiri (scroll horizontal, tanpa tombol geser) lalu
  // baris status terpisah di bawahnya — seperti prototipe.
  // Daftar pair = PAIR_LIST prototipe (8 pair + "Semua pair" = 9 chip).
  const pairs = CRYPTO_PAIRS; // R99: 10 pair crypto (sama dengan form + is_allowed_pair)
  const f = S.feedFilter;
  const strip = box.querySelector('#pair-strip');
  const keepX = strip ? strip.scrollLeft : 0;
  let html = '<div class="feed-filters">';
  html += '<div class="pair-strip" id="pair-strip">';
  html += `<button class="fchip" type="button" data-fpair="ALL" aria-pressed="${f.pair === 'ALL'}">${esc(t('feedAllPairs'))}</button>`;
  for (const p of pairs) {
    html += `<button class="fchip" type="button" data-fpair="${esc(p)}" aria-pressed="${f.pair === p}">${esc(p)}</button>`;
  }
  html += '</div>';
  html += '<span class="filter-break" aria-hidden="true"></span>';
  // Ronde 22: status jadi segmented control ala preview (wadah abu-abu,
  // yang terpilih kartu putih) + opsi Selesai (WIN/LOSS) seperti preview.
  html += '<div class="seg" role="group">';
  html += `<button class="fchip" type="button" data-fstatus="ALL" aria-pressed="${f.status === 'ALL'}">${esc(t('feedAllStatus'))}</button>`;
  html += `<button class="fchip" type="button" data-fstatus="AKTIF" aria-pressed="${f.status === 'AKTIF'}">${esc(t('tabActive'))}</button>`;
  html += `<button class="fchip" type="button" data-fstatus="PENDING" aria-pressed="${f.status === 'PENDING'}">${esc(t('tabPending'))}</button>`;
  html += `<button class="fchip" type="button" data-fstatus="SELESAI" aria-pressed="${f.status === 'SELESAI'}">${esc(t('feedDone'))}</button>`;
  html += '</div>';
  html += '</div>';
  box.innerHTML = html;
  const strip2 = box.querySelector('#pair-strip');
  if (strip2) {
    strip2.scrollLeft = keepX;
    // R9-3: roda mouse vertikal digeser ke scroll horizontal strip. Tanpa
    // handler ini roda hanya menggeser halaman, strip diam (scrollbar
    // disembunyikan, tidak ada affordance lain). Bila strip sudah di ujung
    // arah gulir, event dibiarkan lolos agar halaman tetap bisa di-scroll.
    // (Geser jari sudah bekerja lewat overflow-x: auto.)
    strip2.addEventListener('wheel', (ev) => {
      if (!ev.deltaY) return; // gulir horizontal murni — ditangani native
      const canLeft = strip2.scrollLeft > 0;
      const canRight = strip2.scrollLeft + strip2.clientWidth < strip2.scrollWidth - 1;
      if ((ev.deltaY > 0 && canRight) || (ev.deltaY < 0 && canLeft)) {
        ev.preventDefault();
        strip2.scrollLeft += ev.deltaY;
      }
    }, { passive: false });
    // R20: seret mouse (drag) untuk menggeser strip. Roda saja tidak
    // cukup — pengguna desktop yang mencoba menyeret strip sebelumnya
    // tidak terjadi apa-apa (tidak ada handler drag). Hanya pointer mouse;
    // sentuh tetap memakai scroll native (overflow-x: auto).
    // R20b: JANGAN setPointerCapture di sini — capture me-retarget event
    // click ke strip sehingga handler klik chip tidak pernah jalan (klik
    // chip pair mati; terbukti probe: pointerdown menarget chip, lalu
    // pointerup + click menarget div#pair-strip). Sebagai gantinya,
    // pointermove/pointerup dipasang di window selama drag (pola standar):
    // event click tetap menarget chip, dan drag tetap berlanjut walau
    // pointer keluar strip.
    let dragX = null, dragScroll = 0, dragged = false;
    const onDragMove = (ev) => {
      if (dragX === null || ev.pointerType !== 'mouse') return;
      const dx = ev.clientX - dragX;
      if (Math.abs(dx) > 5) dragged = true;
      strip2.scrollLeft = dragScroll - dx;
    };
    const endDrag = () => {
      dragX = null;
      strip2.classList.remove('dragging');
      window.removeEventListener('pointermove', onDragMove);
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
      // Bila seret berakhir tanpa click yang menelan flag (mis. dilepas
      // di luar strip), bersihkan flag setelah jeda singkat agar klik chip
      // berikutnya tidak ikut tertelan.
      if (dragged) setTimeout(() => { dragged = false; }, 150);
    };
    strip2.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType !== 'mouse') return;
      dragX = ev.clientX; dragScroll = strip2.scrollLeft; dragged = false;
      strip2.classList.add('dragging');
      window.addEventListener('pointermove', onDragMove);
      window.addEventListener('pointerup', endDrag);
      window.addEventListener('pointercancel', endDrag);
    });
    // Bila habis diseret, klik chip yang terpicu di bawah pointer harus
    // dibatalkan (kalau tidak, seret malah memfilter pair).
    strip2.addEventListener('click', (ev) => {
      if (dragged) { ev.preventDefault(); ev.stopPropagation(); dragged = false; }
    }, true);
  }
  $$('[data-fpair]', box).forEach((b) => {
    b.addEventListener('click', () => { S.feedFilter.pair = b.dataset.fpair; renderHomeList(); renderHomeFilters(); });
  });
  $$('[data-fstatus]', box).forEach((b) => {
    b.addEventListener('click', () => { S.feedFilter.status = b.dataset.fstatus; renderHomeList(); renderHomeFilters(); });
  });
}
function homeFilteredSignals() {
  const f = S.feedFilter;
  const rank = (st) => (st === 'PENDING' ? 0 : st === 'AKTIF' ? 1 : 2);
  return S.homeSignals
    // B1-03: saat filter pair aktif, sinyal terkunci disembunyikan — pair
    // sinyal terkunci memang tidak ditampilkan, jadi tidak boleh ikut filter.
    .filter((s) => (f.pair === 'ALL' || (s.pair === f.pair && !isLockedForMe(s)))
      && (f.status === 'ALL' || s.status === f.status
        || (f.status === 'SELESAI' && (s.status === 'WIN' || s.status === 'LOSS'))))
    .sort((a, b) => (rank(a.status) - rank(b.status))
      || (new Date(b.created_at) - new Date(a.created_at)));
}
// Ronde 91: kerangka feed Beranda (skeleton V2 preview). Judul + 3 chip
// (pendiri filter) + dua kartu, batang abu-abu berkilau, tanpa teks/angka.
// Ronde 94: satu kartu sinyal diekstrak ke skelSignalCardHtml supaya
// dipakai ulang permukaan lain; bentuk Beranda TIDAK berubah.
function skelSignalCardHtml() {
  return '<div class="skel-card" aria-hidden="true"><div class="skel skel-line w60"></div><div class="skel skel-line w35"></div><div class="skel-row"><div class="skel skel-box"></div><div class="skel skel-box"></div><div class="skel skel-box"></div></div></div>';
}
function skelSignalCardsHtml(n) {
  let h = '';
  for (let i = 0; i < (n || 2); i++) h += skelSignalCardHtml();
  return h;
}
// Ronde 94: kerangka kartu trader Cari (head: avatar + 2 baris; mini: 3 sel).
function skelTraderCardsHtml(n) {
  const card = '<div class="skel-tcard" aria-hidden="true"><div class="skel-head"><div class="skel skel-circle"></div><div class="skel-lines"><div class="skel skel-line w60"></div><div class="skel skel-line w35"></div></div></div><div class="skel-mini"><div class="skel skel-box"></div><div class="skel skel-box"></div><div class="skel skel-box"></div></div></div>';
  let h = '';
  for (let i = 0; i < (n || 2); i++) h += card;
  return h;
}
// Ronde 94: kerangka kartu Peringkat (head: avatar + 2 baris; stat: 4 sel).
function skelBoardCardsHtml(n) {
  const card = '<div class="skel-board" aria-hidden="true"><div class="skel-head"><div class="skel skel-circle"></div><div class="skel-lines"><div class="skel skel-line w60"></div><div class="skel skel-line w35"></div></div></div><div class="skel-mini"><div class="skel skel-box"></div><div class="skel skel-box"></div><div class="skel skel-box"></div><div class="skel skel-box"></div></div></div>';
  let h = '';
  for (let i = 0; i < (n || 2); i++) h += card;
  return h;
}
// Ronde 94: kerangka badan Office (judul + 3 chip + 2 kartu sinyal).
// R176: skeleton awal ruang kerja ikut halaman persis: subtab asli
// tampil, batang hanya isi tab awal (Posting form / Sinyal daftar).
function skelSubtabsHtml(labels, active) {
  return '<div class="subtabs" role="tablist">' + labels.map((l, i) =>
    `<button class="subtab" role="tab" aria-selected="${i === active}" disabled>${esc(l)}</button>`).join('') + '</div>';
}
function skelOfficeTraderHtml() {
  const field = (lbl) => `<div class="field"><label>${esc(lbl)}</label><div class="skel skel-field2"></div></div>`;
  return skelSubtabsHtml([t('profTabPosting'), t('profTabSignals'), t('profTabProfile'), t('profTabStats')], 0)
    + `<div class="card sf-card" aria-hidden="true"><div class="sf-head"><h2>${esc(t('formTitleNew'))}</h2></div>`
    + '<div class="sf-pills"><span class="skel skel-chip"></span><span class="skel skel-chip"></span><span class="skel skel-chip"></span></div>'
    + field(t('formPairLbl')) + field(t('direction')) + field(t('entry')) + field(t('tp')) + field(t('sl'))
    + '<div class="skel skel-btn2 primary"></div></div>';
}
function skelOfficeFollowerHtml() {
  return skelSubtabsHtml([t('profTabSignals'), t('profTabCopies'), t('acTab'), t('officeBinanceTab')], 0)
    + `<h2 style="font-size:16px; margin: 6px 0 10px;">${esc(t('officeFollowSignals'))}</h2>`
    + '<div class="pfilters"><span class="skel skel-chip"></span><span class="skel skel-chip"></span><span class="skel skel-chip"></span></div>'
    + `<div class="feed-grid">${skelSignalCardsHtml(2)}</div>`;
}
// Ronde 94: kerangka tab Profil di profil trader (judul + 3 sel + grafik).
function skelProfileTabHtml() {
  return '<div class="skel-wrap"><div class="skel skel-title"></div><div class="skel-row"><div class="skel skel-box"></div><div class="skel skel-box"></div><div class="skel skel-box"></div></div><div class="skel-card" aria-hidden="true" style="margin-top:12px;"><div class="skel skel-line w45"></div><div class="skel skel-line w80"></div></div></div>';
}
// Ronde 94: kerangka kartu verifikasi /v/ (3 baris tengah).
function skelVerifyHtml() {
  return '<div class="skel-verify" aria-hidden="true"><div class="skel skel-line w60"></div><div class="skel skel-line w80"></div><div class="skel skel-line w45"></div></div>';
}
// R173: skeleton semua permukaan memuat halaman. Bentuknya mengikuti
// halaman aslinya persis: kelas kartu/baris yang sama dengan render
// aslinya, judul dan label statis asli tetap tampil, batang .skel
// hanya mengganti data yang belum datang. Ukuran batang mengikuti
// teks/tombol/kolom aslinya, bukan satu pola generik untuk semua.
function skelBar(w, cls) {
  return `<div class="skel skel-line ${cls || ''}" style="width:${w}px;max-width:100%"></div>`;
}
function skelLines2(w1, w2, cls) {
  return `<div class="skel-lines2 ${cls || ''}">${skelBar(w1, 'md')}${skelBar(w2, 'sm')}</div>`;
}
// Baris .bin-perm-row asli (Auto Salin, izin Binance): teks kiri,
// kanan ikon edit 40px + switch 48x28, atau pill izin.
function skelPermRowsHtml(n, side) {
  let h = '';
  for (let i = 0; i < n; i++) {
    h += '<div class="bin-perm-row">' + skelLines2(118, 176)
      + (side === 'switch'
        ? '<div class="skel-side"><span class="skel skel-iconbtn"></span>'
          + '<span class="skel skel-switch"></span></div>'
        : '<span class="skel skel-binpill"></span>')
      + '</div>';
  }
  return h;
}
// Baris .menurow asli (Dompet, Admin, Pelanggan, Wallet): judul +
// keterangan kiri, jumlah mono + chevron kanan, padding 13px.
function skelMenuRowsHtml(n, side) {
  let h = '';
  for (let i = 0; i < n; i++) {
    h += '<div class="menurow" style="cursor:default;"><span class="grow">'
      + skelLines2(150, 190, 'menu') + '</span>'
      + (side === 'icons'
        ? '<span class="skel skel-iconbtn"></span><span class="skel skel-iconbtn"></span>'
        : '<span class="skel skel-amt"></span><span class="skel skel-chev"></span>')
      + '</div>';
  }
  return h;
}
function skelAutoCopyHtml() {
  const logRow = '<div class="bin-perm-row">' + skelLines2(128, 210)
    + '<span class="skel skel-btn2 sm"></span></div>';
  return `<div class="subcard" aria-hidden="true"><h3>${esc(t('acTitle'))}</h3>`
    + skelPermRowsHtml(3, 'switch') + '</div>'
    + `<div class="subcard" aria-hidden="true"><h3>${esc(t('acLogTitle'))}</h3>`
    + logRow + logRow + '</div>';
}
function skelBinanceHtml() {
  const permLabels = [
    ['binPermTrading', 'binPermTradingSub'],
    ['binPermWithdraw', 'binPermWithdrawSub'],
    ['binPermIp', 'binPermIpSub'],
  ];
  const perm = `<div class="bin-perm"><div class="bin-perm-title">${esc(t('binPermTitle'))}</div>`
    + permLabels.map(([a, b]) => `<div class="bin-perm-row"><div><b>${esc(t(a))}</b>`
      + `<span>${esc(t(b))}</span></div><span class="skel skel-binpill"></span></div>`).join('')
    + '</div>';
  const field = (labelKey, secret) => `<div class="field"><label>${esc(t(labelKey))}</label>`
    + `<div class="skel skel-field2${secret ? ' tall' : ''}"></div></div>`;
  return `<div class="subcard bin-reg" aria-hidden="true"><h3>${esc(t('binReferralTitle'))}</h3>`
    + skelBar(420, 'md') + skelBar(300, 'md')
    + '<div class="skel skel-btn2 compact"></div>'
    + skelBar(210, 'sm') + '</div>'
    + `<div class="subcard" aria-hidden="true"><h3>${esc(t('binConnectTitle'))}</h3>`
    + skelBar(460, 'md') + skelBar(260, 'md')
    + '<div class="skel-toggle2"><span class="skel"></span><span class="skel"></span></div>'
    + field('binApiKeyLbl', false)
    + field('binApiSecretLbl', true)
    + skelBar(300, 'sm')
    + perm
    + '<div class="skel skel-btn2 primary"></div>'
    + '<div class="bin-safety">' + skelBar(150, 'md') + skelBar(380, 'sm') + '</div>'
    + '</div>';
}
function skelWalletHtml() {
  return skelMenuRowsHtml(2, 'icons');
}
function skelPayHtml() {
  const setRow = (w1, w2, right) => '<div class="setrow"><span class="grow">'
    + skelLines2(w1, w2) + '</span>' + right + '</div>';
  return '<div aria-hidden="true">'
    + '<div class="skel-pay-summary">' + skelBar(300, 'md') + '</div>'
    + '<div class="skel skel-notice2"></div>'
    + setRow(170, 150, '<span class="skel skel-check"></span>')
    + setRow(110, 150, '')
    + '<div class="detail-actions"><span class="skel skel-btn2 ghost"></span>'
    + '<span class="skel skel-btn2 primary"></span></div></div>';
}
function skelAdminHtml() {
  const col = (titleKey) => `<div class="card" aria-hidden="true">`
    + `<h3 class="section">${esc(t(titleKey))}</h3>`
    + skelMenuRowsHtml(3, 'amount') + '</div>';
  // R192: skeleton mengikuti kartu saldo hot wallet di atas antrean.
  return '<div class="wal-hero" aria-hidden="true">'
    + '<span class="skel skel-badge"></span>'
    + `<div class="wal-bal-label">${esc(t('wdHotWallet'))}</div>`
    + '<div class="skel skel-bal2"></div></div>'
    + '<div class="wd-admin-grid">' + col('wdQueue') + col('wdHistory') + '</div>';
}
// R191: skeleton ruang Admin mengikuti bentuknya: subtab asli sesuai
// peran, lalu kartu antrean/riwayat (Penarikan) atau kartu baris
// (Laporan/Peran/Catatan).
function skelAdminCardHtml(titleKey) {
  return `<div class="card" aria-hidden="true"><h3 class="section">${esc(t(titleKey))}</h3>`
    + skelMenuRowsHtml(3, 'amount') + '</div>';
}
function skelAdminRoomHtml(tabLabels, active, titleKey) {
  return skelSubtabsHtml(tabLabels, active)
    + (titleKey ? skelAdminCardHtml(titleKey) : skelAdminHtml());
}
function skelDompetHtml() {
  const infoRow = (labelKey, w) => '<div class="wal-info-row">'
    + `<span class="wal-info-label">${esc(t(labelKey))}</span>`
    + skelBar(w, 'md') + '</div>';
  return '<div class="cols cols-wallet"><div>'
    + '<div class="wal-hero" aria-hidden="true">'
    + '<span class="skel skel-badge"></span>'
    + `<div class="wal-bal-label">${esc(t('walletBalLabel'))}</div>`
    + '<div class="skel skel-bal2"></div>'
    + '<div class="wal-actions"><span class="skel skel-btn2 compact"></span></div>'
    + '<div class="wal-info">'
    + infoRow('walletMain', 170)
    + infoRow('walletWithdrawLabel', 300)
    + infoRow('walletStatus', 220)
    + '</div></div></div>'
    + '<div class="card" aria-hidden="true">'
    + `<div class="subtabs" role="tablist"><button type="button" class="subtab" aria-selected="true" disabled>${esc(t('walletHistTx'))}</button>`
    + `<button type="button" class="subtab" aria-selected="false" disabled>${esc(t('walletHistSubs'))}</button></div>`
    + `<h3 class="section">${esc(t('walletHistTx'))}</h3>`
    + '<div class="row df-row" style="margin-bottom:12px;">'
    + '<span class="skel skel-chip2"></span><span class="skel skel-chip2 wide"></span></div>'
    + skelMenuRowsHtml(3, 'amount')
    + '</div></div>';
}
function skelPriceHtml() {
  return '<div class="subs-price" aria-hidden="true"><div class="subs-price-row">'
    + '<div class="subs-price-now">' + skelBar(190, 'md') + '</div>'
    + '<span class="skel skel-btn2 compact"></span></div></div>';
}
function skelSubsHtml() {
  return skelMenuRowsHtml(3, 'amount');
}
function skelScoreHtml() {
  const comp = '<div class="score-comp"><div class="score-comp-row">'
    + skelBar(120, 'sm') + skelBar(52, 'md') + '</div>'
    + '<div class="skel-score-val">' + skelBar(86, 'md') + '</div>'
    + '<div class="score-bar"></div></div>';
  const hist = '<div class="score-hrow">' + skelBar(130, 'md')
    + skelBar(34, 'md') + '</div>';
  return '<div class="score-card" aria-hidden="true">'
    + '<div class="score-hero"><span class="skel skel-band"></span>'
    + '<div class="skel-gauge2"><span class="skel skel-score-num"></span></div>'
    + '<div class="skel-score-sub">' + skelBar(190, 'sm') + '</div></div>'
    + '<div class="score-range"><div>' + skelBar(110, 'sm')
    + '<div class="skel-score-range">' + skelBar(170, 'md') + '</div></div>'
    + skelBar(70, 'sm') + '</div>'
    + '<div class="score-valid">' + skelBar(300, 'sm') + '</div>'
    + '<div class="score-comps">' + comp.repeat(5) + '</div>'
    + `<div class="score-hist"><h4>${esc(t('scoreHistory'))}</h4>`
    + hist + hist + '</div></div>';
}
function homeSkeletonHtml() {
  return '<div class="skel-wrap"><div class="skel skel-title"></div><div class="skel-chips"><span class="skel skel-chip"></span><span class="skel skel-chip"></span><span class="skel skel-chip"></span></div>' + skelSignalCardsHtml(2) + '</div>';
}
function renderHomeList() {
  const list = $('#home-list');
  if (!list) return;
  const rows = homeFilteredSignals();
  if (rows.length === 0) {
    // Ronde 91: selama fetch awal berjalan tampilkan skeleton, bukan
    // pesan kosong (menutup balapan repaintBootData sebelum fetch selesai).
    list.innerHTML = __homeLoading ? homeSkeletonHtml() : `<div class="empty">${t('feedEmpty')}</div>`;
    return;
  }
  list.innerHTML = rows.map(signalCardHtml).join('');
  // Ronde 91: stagger hanya saat kartu pertama kali muncul (masuk/boot).
  // Flag dipakai sinkron supaya repaint berikutnya (boot group, refresh
  // harga, klik filter) tidak menganimasikan ulang kartu.
  if (!__feedEnterDone && !$('#app').hidden) {
    __feedEnterDone = true;
    list.querySelectorAll('.sig').forEach((el, i) => {
      el.classList.add('sig-enter');
      el.style.animationDelay = Math.min(i, 3) * 160 + 'ms';
    });
  }
  bindSignalCards(list);
}
async function renderHome(force = false) {
  const list = $('#home-list');
  if (!force && S.homeSignals.length === 0) list.innerHTML = homeSkeletonHtml();
  __homeLoading = true;
  try {
    const [sigs, follows] = await Promise.all([
      api.listPublicSignals(),
      S.user ? api.listMyFollows(S.user.id).catch(() => []) : Promise.resolve([]),
    ]);
    S.homeSignals = sigs;
    S.myFollows = follows;
    await ensureAllSignals();
  } catch (e) {
    list.innerHTML = emptyNetErrHtml();
    return;
  } finally {
    __homeLoading = false;
  }
  renderHomeFilters();
  renderHomeList();
}

// ------------------------------------------------------------------ Cari ---
// R136 revisi: kartu Peringkat memakai susunan kartu Cari yang sama
// persis (identitas atas, statistik tengah, meta, Ikuti + Langganan,
// Lihat profil trader di bawah). boardStats hanya mengganti statistik
// tengah jadi enam metrik peringkat periode terpilih.
function traderCardHtml(tr, rank, badge, boardStats) {
  const p = progressOf(tr);
  const level = levelOfProgress(p);
  const st = boardStats || statsForTrader(tr.profile_id);
  const ddUsd = (st.drawdown && st.drawdown.usd) || 0; // R16: Max DD kartu Cari
  const price = tr.subscription_price_usd;
  // R130: berlangganan aktif cukup satu pill Berlangganan menggantikan
  // pill harga/Gratis di semua tab, tidak duplikat di tab Langganan.
  const sub = activeSubscription(tr.profile_id);
  const subBadge = price !== null && price !== undefined && Number(price) > 0
    ? `${esc(t('subscribe'))} ${esc(fmtUsdtPrice(price))}${esc(t('perMonth'))}`
    : esc(t('profFree'));
  // R17: lencana tab Diikuti tetap; pill Berlangganan dari langganan
  // aktif sendiri, bukan dari tab.
  const badgeHtml = sub ? `<span class="pill gold">${esc(t('subscribed'))}</span>`
    : badge === 'followed' ? `<span class="pill">${esc(t('followed'))}</span>` : '';
  const pricePillHtml = sub ? '' : `<span class="pill">${subBadge}</span>`;
  const handle = traderHandle(tr); // publik: hanya @username (ronde 5)
  const folN = S.followerCounts[tr.profile_id];
  // R34 (audit B-1/S-3): pola "—" Ronde 26 — trader tanpa trade tertutup
  // tidak menampilkan "$0.00" / "0R" mentah di kartu (WR + Max DD sudah
  // "—" sejak dulu; Total Profit + Total R disamakan di sini).
  const has = st.closed > 0;
  const statsHtml = boardStats ? `<div class="board-stats">
      <div class="bs"><b class="${has ? (st.totalUSD >= 0 ? 'pips-pos' : 'pips-neg') : ''}">${has ? esc(fmtUsd(st.totalUSD, true)) : '—'}</b><small>${esc(t('thProfit'))}</small></div>
      <div class="bs"><b>${has ? esc(fmtR(st.totalR)) : '—'}</b><small>${esc(t('stTotalRNet'))}</small></div>
      <div class="bs"><b class="${st.drawdown.usd > 0 ? 'pips-neg' : ''}">${st.drawdown.usd > 0 ? '-' + esc(fmtUsd(st.drawdown.usd)) + ` (${ds(st.drawdown.pct.toFixed(1))}%)` : '—'}</b><small>${esc(t('thMaxDD'))}</small></div>
      <div class="bs"><b>${fmtPf(st.pf)}</b><small>${esc(t('thPF'))}</small></div>
      <div class="bs"><b>${fmtRf(st.recovery)}</b><small>${esc(t('thRecovery'))}</small></div>
      <div class="bs"><b>${st.totalSignals}</b><small>${esc(t('thSignals'))}</small></div>
    </div>` : `<div class="mini">
      <div class="mini-row r1">
        <div class="cell hero"><div class="v">${has ? esc(fmtUsd(st.totalUSD)) : '—'}</div><div class="k">${esc(t('stTotalProfitUSD'))}</div></div>
        <div class="cell"><div class="v">${st.totalSignals}</div><div class="k">${esc(t('stSignals'))}</div></div>
        <div class="cell"><div class="v">${st.wr === null ? '—' : st.wr.toFixed(0) + '%'}</div><div class="k">${esc(t('stWinRate'))}</div></div>
      </div>
      <div class="mini-row r2">
        <div class="cell"><div class="v ${has && st.totalR > 0 ? 'pips-pos' : has && st.totalR < 0 ? 'pips-neg' : ''}">${has ? esc(fmtR(st.totalR)) : '—'}</div><div class="k">${esc(t('stTotalRNet'))}</div></div>
        <div class="cell"><div class="v ${ddUsd > 0 ? 'pips-neg' : ''}">${ddUsd > 0 ? '-' + esc(fmtUsd(ddUsd)) : '—'}</div><div class="k">${esc(t('stMaxDDShort'))}</div></div>
      </div>
    </div>`;
  return `<article class="tcard" data-trader="${esc(tr.profile_id)}" tabindex="0" role="button">
    <div class="head">
      <span class="rank-num${rank <= 3 ? ' top' : ''}">${rank}</span>
      ${avatarImg(handle, tr.profile_id, tr.trader_avatar_url, 'avatar')}
      <div style="min-width:0; flex:1;">
        <div class="n"><span class="handle">${esc(handle)}</span>${verifiedBadge(level)}</div>
        <div class="n-sub"><span class="lvlbadge">Level ${level} · ${esc(levelName(level, getLang()))}</span>${demoBadge(tr.profile_id)}</div>
      </div>
    </div>
    ${statsHtml}
    <div class="meta">${badgeHtml}${pricePillHtml}<span class="fol">${folN === undefined ? '—' : esc(t('followersCount', { n: folN }))}</span></div>
    <div class="actions"><div class="actions-row">${followBtnHtml(tr.profile_id)}<button class="btn view-full" type="button" data-act="view" data-trader="${esc(tr.profile_id)}">${esc(t('sigViewTrader'))}</button>${subscribeBtnHtml(tr.profile_id)}</div></div>
  </article>`;
}

function traderStatsMap() {
  const map = {};
  for (const tr of S.traders) map[tr.profile_id] = statsForTrader(tr.profile_id);
  return map;
}

function renderSearchList() {
  const list = $('#search-list');
  if (!list) return;
  if (S.searchTab === 'board') {
    renderBoardList();
    return;
  }
  if (S.traders.length === 0) {
    list.innerHTML = `<div class="empty"><strong>${esc(t('searchEmpty'))}</strong></div>`;
    return;
  }
  const f = S.searchFilters;
  const stats = traderStatsMap();
  const q = (f.q || '').trim().toLowerCase();
  let pfHidden = 0;
  // R17: tab Diikuti/Langganan membatasi daftar ke trader yang diikuti /
  // dilanggan (data dimuat renderSearch). Di kedua tab ini hanya pencarian
  // nama (q) + pengurutan yang berlaku — filter pair/WR/dll hanya di tab
  // Traders (kontrolnya hanya tampil di sana).
  const tabScope = S.searchTab === 'followed'
    ? new Set(S.myFollows.map((x) => x.trader_id))
    : S.searchTab === 'subs'
      ? new Set(S.mySubs.filter(isActiveSubscription).map((x) => x.trader_id))
      : null;
  let rows = S.traders.filter((tr) => {
    if (tabScope && !tabScope.has(tr.profile_id)) return false;
    const st = stats[tr.profile_id];
    const p = progressOf(tr);
    const level = levelOfProgress(p);
    if (q) {
      // B1-11b: prototipe hanya mencocokkan handle (@ diabaikan) — nama
      // tampilan bukan identitas publik, jadi tidak dicari.
      const username = (tr.username || '').toLowerCase();
      if (!(username.includes(q) || ('@' + username).includes(q))) return false;
    }
    if (S.searchTab !== 'traders') return true;
    // Ronde 76: sinyal terkunci tidak dihitung (sama seperti filter pair
    // Beranda), supaya trader L5 berbayar tidak muncul di filter pair
    // dari sinyalnya yang terkunci.
    if (f.pair !== 'ALL' && !signalsOfTrader(tr.profile_id).some((s) => s.pair === f.pair && !isLockedOrHidden(s))) return false;
    if (f.topPair !== 'ALL' && topPairOf(tr.profile_id) !== f.topPair) return false;
    if (Number(f.wrMin) > 0 && !(st.wr !== null && st.wr >= Number(f.wrMin))) return false;
    // B1-11a: prototipe — trader tanpa R (null) LOLOS filter R:R minimal
    // (null < 1,5 bernilai false); hanya R yang ada dan di bawah batas
    // yang disaring keluar.
    if (Number(f.rrMin) > 0 && st.avgRR !== null && st.avgRR !== undefined && st.avgRR < Number(f.rrMin)) return false;
    if (Number(f.pfMin) > 0) {
      if (st.pf === null || st.pf === undefined) { pfHidden++; return false; }
      if (st.pf < Number(f.pfMin)) return false;
    }
    if (Number(f.levelMin) > 0 && level < Number(f.levelMin)) return false;
    const price = tr.subscription_price_usd;
    if (f.price === 'free' && price !== null && price !== undefined && Number(price) > 0) return false;
    if (f.price === 'paid' && !(price !== null && price !== undefined && Number(price) > 0)) return false;
    if (Number(f.rfMin) > 0 && !(st.recovery !== null && st.recovery !== undefined && st.recovery >= Number(f.rfMin))) return false;
    return true;
  });
  // Urutan deterministik: kriteria pilihan, lalu total R, lalu profit,
  // lalu nama — tidak bergantung pada urutan baris dari database.
  const sortKey = (tr) => {
    const st = stats[tr.profile_id];
    const p = progressOf(tr);
    let primary;
    if (S.searchFilters.sort === 'profit') primary = st.totalUSD;
    else if (S.searchFilters.sort === 'totalr') primary = st.totalR;
    else if (S.searchFilters.sort === 'wr') primary = st.wr === null ? -1 : st.wr;
    else if (S.searchFilters.sort === 'rf') primary = st.recovery === null || st.recovery === undefined ? -1 : (st.recovery === Infinity ? 999 : st.recovery);
    else if (S.searchFilters.sort === 'followers') primary = S.followerCounts[tr.profile_id] || 0;
    else primary = levelOfProgress(p);
    return [primary, st.totalR, st.totalUSD, (tr.trader_display_name || '').toLowerCase()];
  };
  rows = [...rows].sort((a, b) => {
    const ka = sortKey(a);
    const kb = sortKey(b);
    for (let i = 0; i < 3; i++) {
      if (kb[i] !== ka[i]) return kb[i] - ka[i];
    }
    return ka[3] < kb[3] ? -1 : ka[3] > kb[3] ? 1 : 0;
  });
  S.searchPfHidden = pfHidden;
  S.searchLastCount = rows.length;
  let html = `<p class="sub">${esc(t('searchCount', { n: rows.length, total: S.traders.length }))}</p>`;
  if (rows.length === 0) {
    // R17: pesan kosong khusus per tab — bila belum mengikuti / belum
    // berlangganan siapa pun. Bila hanya pencarian nama (q) yang
    // menyaring habis, pakai searchNoMatch seperti biasa.
    // (officeFollowedEmpty tidak dipakai: kalimat keduanya ("Cari trader
    // di menu Cari...") + <br />-nya tidak cocok di konteks tab Cari.)
    let key = 'searchNoMatch';
    if (S.searchTab === 'followed' && S.myFollows.length === 0) key = 'searchFollowedEmpty';
    if (S.searchTab === 'subs' && !S.mySubs.some(isActiveSubscription)) key = 'searchSubsEmpty';
    html += `<div class="empty"><strong>${esc(t(key))}</strong></div>`;
    list.innerHTML = html;
    return;
  }
  // Rank = peringkat komposit (papan Peringkat), bukan urutan sort aktif.
  const ranked = rankedTraders(S.traders, stats);
  const rankOf = {};
  ranked.forEach((r, i) => { rankOf[r.tr.profile_id] = i + 1; });
  // R17: lencana tab di kartu (hanya di tab Diikuti/Langganan).
  const badge = S.searchTab === 'followed' ? 'followed' : S.searchTab === 'subs' ? 'subscribed' : null;
  html += `<div class="traders">` + rows.map((tr) => traderCardHtml(tr, rankOf[tr.profile_id] || '—', badge)).join('') + `</div>`;
  list.innerHTML = html;
  $$('[data-trader]', list).forEach((el) => {
    const open = () => openTraderProfile(el.dataset.trader);
    el.addEventListener('click', open);
    onEnterKey(el, open);
  });
  bindFollowSubscribe(list);
  // R26: bila ada kartu yang hitungannya belum diketahui ("—"), coba muat
  // ulang di latar belakang (dibatasi 1×/10 detik) lalu cat ulang.
  if ([...list.querySelectorAll('.tcard .fol')].some((el) => el.textContent.trim() === '—')) refreshFollowerCounts();
}

// R24: dropdown kustom pengganti <select> native — picker OS tidak bisa
// di-style, jadi nilai disimpan di <input type="hidden" id> yang sama dan
// tampilannya dirender sebagai tombol pil + popup opsi (bahasa R22/R23).
// Kode lama yang membaca $('#id').value tetap bekerja; saat opsi dipilih,
// dropdown mengeset hidden value lalu me-dispatch event change + input,
// sehingga listener lama (filter Cari, refreshRiskBox form) tetap menyala.
function dropdownHtml(id, options, current) {
  const cur = options.find(([v]) => String(v) === String(current)) || options[0] || ['', ''];
  const curV = String(cur[0]);
  return `<input type="hidden" id="${id}" value="${esc(curV)}">`
    + `<div class="dd" data-dd="${id}"><button type="button" class="dd-btn" aria-haspopup="listbox" aria-expanded="false"><span class="dd-val">${esc(cur[1])}</span><span class="dd-chev">${ICONS.chevD}</span></button>`
    + `<div class="dd-pop" role="listbox" hidden>${options.map(([v, l, dis]) => `<button type="button" class="dd-opt" role="option" data-v="${esc(String(v))}" data-lbl="${esc(l)}" aria-selected="${String(v) === curV}"${dis ? ' disabled' : ''}><span>${esc(l)}</span><span class="dd-check">${ICONS.check}</span></button>`).join('')}</div></div>`;
}
function closeAllDropdowns() {
  document.querySelectorAll('.dd-pop').forEach((p) => { p.hidden = true; });
  document.querySelectorAll('.dd-btn').forEach((b) => b.setAttribute('aria-expanded', 'false'));
}
function bindDropdown(id) {
  const wrap = document.querySelector(`[data-dd="${id}"]`);
  if (!wrap) return;
  const btn = wrap.querySelector('.dd-btn');
  const pop = wrap.querySelector('.dd-pop');
  const hidden = document.getElementById(id);
  if (!btn || !pop || !hidden) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = pop.hidden;
    closeAllDropdowns();
    if (willOpen) { pop.hidden = false; btn.setAttribute('aria-expanded', 'true'); }
  });
  pop.querySelectorAll('.dd-opt').forEach((opt) => {
    opt.addEventListener('click', () => {
      const v = opt.dataset.v;
      hidden.value = v;
      wrap.querySelector('.dd-val').textContent = opt.dataset.lbl;
      pop.querySelectorAll('.dd-opt').forEach((o) => o.setAttribute('aria-selected', String(o === opt)));
      closeAllDropdowns();
      hidden.dispatchEvent(new Event('input', { bubbles: true }));
      hidden.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
}
// Sekali saja (di boot): klik di luar / Escape menutup popup dropdown.
if (!window.__ddGlobalBound) {
  window.__ddGlobalBound = true;
  document.addEventListener('click', (e) => { if (!e.target.closest('.dd')) closeAllDropdowns(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAllDropdowns(); });
}
function renderSearchControls() {
  const controls = $('#search-controls');
  if (!controls) return;
  controls.style.display = S.searchTab === 'traders' ? '' : 'none';
  if (S.searchTab !== 'traders') { controls.innerHTML = ''; return; }
  if (!S.searchDraft) S.searchDraft = { ...S.searchFilters };
  const d = S.searchDraft;
  // R99: 10 pair crypto (sama dengan form + is_allowed_pair + strip feed).
  const pairs = CRYPTO_PAIRS;
  const pairOptions = [['ALL', t('optAllPairs')], ...pairs.map((p) => [p, p])];
  controls.innerHTML = `<div class="search-grid">
    <div class="field"><label>${esc(t('searchNameLabel'))}</label><input id="search-q" type="search" placeholder="${esc(t('searchPh'))}" value="${esc(d.q)}" aria-label="${esc(t('searchPh'))}" /></div>
    <div class="field"><label>${esc(t('searchFilterPair'))}</label>${dropdownHtml('search-pair', pairOptions, d.pair)}</div>
    <div class="field"><label>${esc(t('searchFilterTopPair'))}</label>${dropdownHtml('search-top-pair', pairOptions, d.topPair)}</div>
    <div class="field"><label>${esc(t('sortBy'))}</label>${dropdownHtml('search-sort', [
      ['wr', t('sortWr')], ['profit', t('sortProfit')], ['followers', t('sortFollowers')], ['rf', t('sortRf')],
      ['totalr', t('sortTotalR')], ['level', t('sortLevel')],
    ], d.sort)}</div>
    <div class="field"><label>${esc(t('searchFilterWrMin'))}</label>${dropdownHtml('search-wr-min', [[0, t('feedFilterAll')], [50, '≥ 50%'], [55, '≥ 55%'], [60, '≥ 60%'], [65, '≥ 65%']], d.wrMin)}</div>
    <div class="field"><label>${esc(t('searchFilterRrMin'))}</label>${dropdownHtml('search-rr-min', [[0, t('feedFilterAll')], [1.5, '≥ 1:1,5'], [2, '≥ 1:2'], [2.5, '≥ 1:2,5']], d.rrMin)}</div>
    <div class="field"><label>${esc(t('searchFilterPfMin'))}</label>${dropdownHtml('search-pf-min', [[0, t('feedFilterAll')], [1, '≥ 1,0'], [1.5, '≥ 1,5'], [2, '≥ 2,0'], [3, '≥ 3,0']], d.pfMin)}</div>
    <div class="field"><label>${esc(t('searchFilterLevelMin'))}</label>${dropdownHtml('search-level-min', [[1, t('optAllLevels')], [2, `≥ Level 2 · ${levelName(2, getLang())}`], [3, `≥ Level 3 · ${levelName(3, getLang())}`], [4, `≥ Level 4 · ${levelName(4, getLang())}`], [5, `≥ Level 5 · ${levelName(5, getLang())}`]], d.levelMin)}</div>
    <div class="field"><label>${esc(t('searchFilterPrice'))}</label>${dropdownHtml('search-price', [['all', t('feedFilterAll')], ['free', t('searchPriceFree')], ['paid', t('searchPricePaid')]], d.price)}</div>
    <div class="field"><label>${esc(t('searchFilterRfMin'))}</label>${dropdownHtml('search-rf-min', [[0, t('feedFilterAll')], [3, '≥ 3x'], [5, '≥ 5x'], [8, '≥ 8x']], d.rfMin)}</div>
  </div>
  <div class="search-actions">
    <button class="btn primary compact" id="search-apply" type="button">${ICONS.search}<span>${esc(t('searchBtn'))}</span></button>
    <button class="btn btn-reset" id="search-reset" type="button">${esc(t('searchReset'))}</button>
  </div>`;
  const readDraft = () => {
    S.searchDraft = {
      q: $('#search-q').value,
      pair: $('#search-pair').value,
      topPair: $('#search-top-pair').value,
      sort: $('#search-sort').value,
      wrMin: $('#search-wr-min').value,
      rrMin: $('#search-rr-min').value,
      pfMin: $('#search-pf-min').value,
      levelMin: $('#search-level-min').value,
      price: $('#search-price').value,
      rfMin: $('#search-rf-min').value,
    };
  };
  // B1-02: filter menyaring LANGSUNG saat diubah (prototipe) — tombol
  // "Cari" tetap ada untuk membaca ulang + toast konfirmasi.
  ['search-pair', 'search-top-pair', 'search-sort', 'search-wr-min', 'search-rr-min', 'search-pf-min', 'search-level-min', 'search-price', 'search-rf-min'].forEach((id) => {
    $('#' + id).addEventListener('change', () => { readDraft(); applySearchDraft(); });
  });
  // R24: dropdown kustom — klik opsi me-dispatch 'change' pada hidden input
  // di atas, jadi filter tetap menyaring langsung seperti select lama.
  ['search-pair', 'search-top-pair', 'search-sort', 'search-wr-min', 'search-rr-min', 'search-pf-min', 'search-level-min', 'search-price', 'search-rf-min'].forEach(bindDropdown);
  let searchDebounce = null;
  $('#search-q').addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(() => { readDraft(); applySearchDraft(); }, 250);
  });
  $('#search-q').addEventListener('change', readDraft);
  $('#search-q').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); readDraft(); applySearchDraft(); }
  });
  $('#search-apply').addEventListener('click', () => {
    readDraft();
    applySearchDraft();
    // B1-12: toast konfirmasi + gulir ke hitungan hasil (prototipe).
    toast(t('toastSearchRun', { n: S.searchLastCount ?? 0, total: S.traders.length }));
    const list = $('#search-list');
    if (list) list.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#search-reset').addEventListener('click', () => {
    S.searchFilters = { q: '', pair: 'ALL', topPair: 'ALL', sort: 'wr', wrMin: '0', rrMin: '0', pfMin: '0', levelMin: '1', price: 'all', rfMin: '0' };
    S.searchDraft = { ...S.searchFilters };
    renderSearchControls();
    renderSearchList();
    toast(t('toastSearchReset'));
  });
}
function applySearchDraft() {
  S.searchFilters = { ...S.searchDraft };
  renderSearchList();
}

async function renderSearch() {
  const list = $('#search-list');
  $$('#search-tabs [data-stab]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.stab === S.searchTab));
  });
  // Ronde 94: skeleton tanpa teks "Memuat", bentuk mengikuti tab aktif.
  list.innerHTML = S.searchTab === 'board'
    ? `<div class="board-grid">${skelBoardCardsHtml(2)}</div>`
    : `<div class="traders">${skelTraderCardsHtml(2)}</div>`;
  try {
    // Ronde 15 (#2) + Ronde 17: muat daftar ikutan dan langganan juga —
    // tab Diikuti / Langganan butuh S.myFollows / S.mySubs walau pengguna
    // langsung membuka Cari.
    const [traders, follows, subs] = await Promise.all([
      api.listTraders(),
      S.user ? api.listMyFollows(S.user.id).catch(() => []) : Promise.resolve([]),
      S.user ? api.listMySubscriptions(S.user.id).catch(() => []) : Promise.resolve([]),
      ensureAllSignals(),
    ]);
    S.traders = traders;
    S.myFollows = follows;
    S.mySubs = subs;
    try {
      // R26: lihat catatan di handleSession — kegagalan bukan 0.
      const counts = await Promise.all(S.traders.map((tr) => api.countFollowers(tr.profile_id).catch(() => null)));
      S.traders.forEach((tr, i) => { if (counts[i] !== null && counts[i] !== undefined) S.followerCounts[tr.profile_id] = counts[i]; });
      paintAllFollowerCounts();
    } catch (e) { /* abaikan */ }
  } catch (e) {
    list.innerHTML = emptyNetErrHtml();
    return;
  }
  renderSearchControls();
  renderSearchList();
}

// --------------------------------------------------------------- Peringkat ---
function boardCardHtml(row, rank) {
  // R136 revisi: susunan kartu Cari persis, statistik peringkat periode
  // terpilih sebagai override. Peringkat tampil sebagai rank-num kartu.
  return traderCardHtml(row.tr, rank, null, row.stats);
}
// R100: binding kartu Peringkat, dipakai daftar Cari dan rel Beranda.
function bindBoardCards(container) {
  bindFollowSubscribe(container);
  $$('[data-profile]', container).forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      openTraderProfile(b.dataset.profile);
    });
  });
  $$('[data-trader]', container).forEach((el) => {
    const open = () => openTraderProfile(el.dataset.trader);
    el.addEventListener('click', open);
    onEnterKey(el, open);
  });
}
// R136: statistik Peringkat per periode dari sinyal tertutup yang
// closed_at-nya di dalam periode (jatuh ke created_at). ALL = seumur akun.
function boardStatsMap(period) {
  const months = { '1M': 1, '3M': 3, '6M': 6, '1Y': 12 }[period];
  if (!months) return traderStatsMap();
  const cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - months);
  const map = {};
  for (const tr of S.traders) {
    map[tr.profile_id] = computeStats(signalsOfTrader(tr.profile_id).filter((sig) =>
      (sig.status === 'WIN' || sig.status === 'LOSS')
      && new Date(sig.closed_at || sig.created_at) >= cutoff));
  }
  return map;
}
function renderBoardList() {
  const list = $('#search-list');
  if (!list) return;
  const stats = boardStatsMap(S.boardPeriod);
  const ranked = rankedTraders(S.traders, stats);
  // R136 revisi: filter periode pola filter Cari persis, panel
  // .search-grid berisi .field label + dropdownHtml, bukan chip.
  let html = `<div class="board-intro">`
    + `<button class="guidelink" id="board-guide-link" type="button">${esc(t('guideCta'))}<span aria-hidden="true"> ${ICONS.arrow}</span></button></div>`
    + `<div class="board-controls"><div class="search-grid">`
    + `<div class="field"><label>${esc(t('boardPeriodLbl'))}</label>${dropdownHtml('board-period', [
      ['ALL', t('rangeAll')], ['1M', t('boardPeriod1M')], ['3M', t('boardPeriod3M')],
      ['6M', t('boardPeriod6M')], ['1Y', t('boardPeriod1Y')],
    ], S.boardPeriod)}</div></div>`
    + `</div>`;
  // D55: prototipe tidak menampilkan pesan apa pun bila daftar kosong.
  const perPage = 10;
  const pages = Math.max(1, Math.ceil(ranked.length / perPage));
  S.boardPage = Math.min(S.boardPage, pages);
  const start = (S.boardPage - 1) * perPage;
  const shown = ranked.slice(start, start + perPage);
  // R39: kartu Peringkat ikut aturan kolom global (.board-grid: 2 kolom
  // web, 1 kolom HP) — bukan tumpuk vertikal lagi.
  html += `<div class="board-grid" style="margin-top:14px;">` + shown.map((r, i) => boardCardHtml(r, start + i + 1)).join('') + `</div>`;
  // D32: catatan risiko di bawah board.
  html += `<div class="risk-note">${t('boardRiskNote')}</div>`;
  if (pages > 1 || ranked.length > 0) {
    const from = ranked.length ? start + 1 : 0;
    const to = Math.min(start + perPage, ranked.length);
    let btns = '';
    for (let pg = 1; pg <= pages; pg++) {
      btns += `<button class="btn${pg === S.boardPage ? ' cur' : ''}" type="button" data-boardpage="${pg}"${pg === S.boardPage ? ' aria-current="page"' : ''}>${pg}</button>`;
    }
    html += `<div class="board-pager"><span class="pinfo">${esc(t('boardPageOf', { page: S.boardPage, pages, from, to, total: ranked.length }))}</span>`
      + iconBtnHtml(`id="board-prev"${S.boardPage <= 1 ? ' disabled' : ''}`, ICONS.chevL, t('boardPrev'))
      + btns
      + iconBtnHtml(`id="board-next"${S.boardPage >= pages ? ' disabled' : ''}`, ICONS.chevR, t('boardNext')) + `</div>`;
  }
  list.innerHTML = html;
  $('#board-guide-link').addEventListener('click', () => openGuideSection('board'));
  bindDropdown('board-period');
  $('#board-period').addEventListener('change', (e) => {
    S.boardPeriod = e.target.value;
    S.boardPage = 1;
    renderBoardList();
  });
  const prev = $('#board-prev');
  if (prev) prev.addEventListener('click', () => { S.boardPage--; renderBoardList(); });
  const next = $('#board-next');
  if (next) next.addEventListener('click', () => { S.boardPage++; renderBoardList(); });
  $$('[data-boardpage]', list).forEach((b) => {
    b.addEventListener('click', () => {
      S.boardPage = Number(b.dataset.boardpage);
      renderBoardList();
    });
  });
  bindBoardCards(list);
}
function openGuideSection(id) {
  // R30: Panduan drill-in — buka langsung halaman detail seksi itu.
  // Id tidak dikenal -> renderGuide jatuh kembali ke daftar.
  S.guideSub = id || null;
  S.helpGuideTab = 'guide';
  showView('helpguide');
}

// Profil trader sebagai HALAMAN PENUH (seperti prototipe), bukan modal.
// Tombol kembali mengarah ke tempat asal (Cari/Beranda); nav asal tetap
// ditandai aktif. Tombol Ikuti/Langganan TIDAK dibangun (Fase 5).
// B-01/B4-02: deep link profil trader (#trader/<id>) — tautan yang
// dibagikan lewat "Bagikan profil trader" harus membuka profil trader itu,
// bukan Beranda. Dipanggil setelah sesi siap + saat hash berubah.
function openTraderFromHash() {
  const m = String(window.location.hash || '').match(/^#trader\/([0-9a-f-]{36})$/i);
  if (!m) return false;
  openTraderProfile(m[1]);
  return true;
}
window.addEventListener('hashchange', () => {
  // Hanya saat sudah masuk; bila belum masuk, handleSession yang membuka
  // tautan itu setelah login (hash masih ada).
  if (S.user) { openTraderFromHash(); openWalletNotMeFromHash(); }
});
function openTraderProfile(traderId) {
  S.traderProfileId = traderId;
  S.traderProfileFrom = S.view;
  S.traderProfileTab = 'sinyal';
  S.traderProfileFilter = 'ALL';
  S.traderProfileRange = 'ALL';
  S.traderProfileCustom = { from: '', to: '' };
  S.dateFilterOpen = '';
  S.dateFilterDraft = null;
  showView('trader');
}
async function renderTraderProfile() {
  const box = $('#trader-profile');
  if (!box) return;
  const traderId = S.traderProfileId;
  const tr = S.traders.find((x) => x.profile_id === traderId);
  if (!tr) {
    box.innerHTML = emptyNetErrHtml();
    return;
  }
  // Nav asal tetap ditandai aktif selama di halaman profil trader.
  $$('.bottom-nav [data-nav]').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.nav === S.traderProfileFrom));
  });
  const p = progressOf(tr);
  const level = levelOfProgress(p);
  const name = traderHandle(tr); // publik: hanya @username (ronde 5)
  box.innerHTML = `
    ${iconBtnHtml('id="tp-back"', ICONS.chevL, t('back'), 'backbtn')}
    <div class="profile-head trader-profile-head">
      ${avatarImg(name, traderId, tr.trader_avatar_url, 'avatar-lg')}
      <div class="profile-id">
        <h2 class="profile-name-row"><span>${esc(name)}</span>${verifiedBadge(level)}${iconBtnHtml('id="tp-share"', ICONS.share, t('shareTrader'))}</h2>
        <div class="sub"><span>Level ${level} · ${esc(levelName(level, getLang()))} · <span class="followers" id="tp-followers">\u2014</span></span>${demoBadge(traderId)}</div>
      </div>
      <div class="followbox">${followBtnHtml(traderId)}${subscribeBtnHtml(traderId)}<span id="tp-admin-sanction"></span></div>
    </div>
    <div class="subtabs profile-subtabs" role="tablist">
      <button class="subtab" role="tab" data-ptab="sinyal" aria-selected="${S.traderProfileTab === 'sinyal'}">${esc(t('profTabSignals'))}</button>
      <button class="subtab" role="tab" data-ptab="profil" aria-selected="${S.traderProfileTab === 'profil'}">${esc(t('profTabProfile'))}</button>
      <button class="subtab" role="tab" data-ptab="statistik" aria-selected="${S.traderProfileTab === 'statistik'}">${esc(t('profTabStats'))}</button>
    </div>
    <div id="trader-profile-body">${S.traderProfileTab === 'sinyal' ? skelSignalCardsHtml(2) : skelProfileTabHtml()}</div>`;
  $('#tp-back').addEventListener('click', () => {
    showView(['home', 'office-trader', 'office-follower', 'search'].includes(S.traderProfileFrom) ? S.traderProfileFrom : 'search');
  });
  bindFollowSubscribe(box);
  paintTraderProfileSanction();
  const tpShare = $('#tp-share');
  if (tpShare) {
    // R9-5 (B-05): bagikan kartu PNG portofolio (dulu hanya teks).
    tpShare.addEventListener('click', () => shareBusy(tpShare, () => downloadPortfolioCard(tr)));
  }
  $$('#trader-profile [data-ptab]').forEach((b) => {
    b.addEventListener('click', () => {
      S.traderProfileTab = b.dataset.ptab;
      $$('#trader-profile [data-ptab]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.ptab === S.traderProfileTab)));
      renderTraderProfileBody(traderId);
      enterAnim($('#trader-profile-body'));
    });
  });
  try {
    const [sigs, followers] = await Promise.all([
      api.listTraderSignals(traderId),
      api.countFollowers(traderId).catch(() => null),
    ]);
    S.traderSignals = sigs;
    await ensureAllSignals();
    const fTxt = followers === null ? '—' : t('followersCount', { n: followers });
    const fEl = $('#tp-followers');
    if (fEl) fEl.textContent = fTxt;
    renderTraderProfileBody(traderId);
  } catch (e) {
    const b = $('#trader-profile-body');
    if (b) b.innerHTML = emptyNetErrHtml();
  }
}
// R102-fix13: kartu publik kini kartu Saldo LENGKAP (saldo + progres
// level), dihitung untuk trader yang dilihat, bukan akun login.
function publicBalanceCardHtml(traderId) {
  const tr = S.traders.find((x) => x.profile_id === traderId);
  const aktif = S.traderSignals.filter((s) => s.trader_id === traderId && s.status === 'AKTIF');
  return balanceCardHtmlFor(tr, { labelKey: 'publicBalanceCard', floatingFromKey: 'balFloatingFromPublic', aktif });
}
function renderTraderProfileBody(traderId) {
  const box = $('#trader-profile-body');
  if (!box) return;
  const sigs = S.traderSignals.filter((s) => s.trader_id === traderId);
  if (S.traderProfileTab === 'statistik') {
    const st = statsForTrader(traderId);
    // R105: Statistik satu kolom, urutan: grafik, Statistik Saya,
    // per bulan, per pair (pindah dari subtab Profil).
    // Cek empty ganda dihapus: statsSectionHtml sudah menampilkan empty
    // state sendiri di dalam kartu saat closed === 0.
    box.innerHTML = `<div>`
      + chartCardHtml(st, 'profile')
      + statsSectionHtml(st, 'officeStatsTitle', null)
      + monthTableHtml(st.months, 'profile')
      + pairTableHtml(st, 'stPairSubAbove')
      + `</div>`;
    bindMonthYear('profile', () => renderTraderProfileBody(traderId));
    bindChartYear('profile', () => renderTraderProfileBody(traderId), chartYearPoints(st));
    updateBoardScrollHints(box);
    return;
  }
  if (S.traderProfileTab === 'profil') {
    // R105: Profil kunjungan kartu Saldo publik; statistik pindah ke
    // subtab Statistik. R114: submenu Skor PUBLIK di bawah Saldo
    // publik untuk semua pengunjung; di bawah Level 5 tampil
    // terkunci jujur tanpa angka karangan.
    const visitLevel = levelOfProgress(progressOf(
      S.traders.find((x) => x.profile_id === traderId)));
    box.innerHTML = publicBalanceCardHtml(traderId)
      + scoreSubmenuHtml(traderId, false, visitLevel);
    loadScoreSubmenu(box);
    // R102-fix13: tombol panduan di kartu Saldo publik (sama seperti workspace).
    const balGuide = $('#bal-guide-link');
    if (balGuide) balGuide.addEventListener('click', () => openGuideSection('level'));
    updateBoardScrollHints(box);
    return;
  }
  const open = sigs.filter((s) => s.status === 'PENDING' || s.status === 'AKTIF');
  // D11: Riwayat hanya sinyal kena TP/SL (WIN/LOSS).
  const done = sigs.filter((s) => ['WIN', 'LOSS'].includes(s.status));
  const f = S.traderProfileFilter;
  const chip = (val, label, n) => `<button class="chip" type="button" data-pfilter="${val}" aria-pressed="${f === val}">${esc(label)}${n !== undefined ? ` (${n})` : ''}</button>`;
  let html = `<h3 class="section">${esc(t('profSignalsAll'))}</h3>`
    + `<div class="pfilters">${chip('ALL', t('pfAll', { n: open.length }))}${chip('PENDING', t('pfPending'))}${chip('AKTIF', t('pfActive'))}<button class="chip hist-tab" type="button" data-pfilter="HISTORY" aria-pressed="${f === 'HISTORY'}">${esc(t('tabHistory'))} (${done.length})</button></div>`;
  if (f === 'HISTORY') {
    const range = S.traderProfileRange;
    const shown = done.filter((s) => withinHistRange(s.closed_at || s.created_at, range, S.traderProfileCustom));
    html += `<div class="pfilters"><button class="chip" type="button" data-prange="ALL" aria-pressed="${range === 'ALL'}">${esc(t('rangeAll'))}</button>${dateFilterBarHtml('trader')}</div>`;
    const mineHere = S.user && traderId === S.user.id;
    html += shown.length
      ? `<div class="hist journal-scroll tall" tabindex="0">` + shown.map((x) => journalRowHtml(x, { mine: mineHere })).join('') + `</div>`
      : `<div class="empty"><strong>${esc(range === 'ALL' ? t('profJournalEmpty') : t('histEmptyRange'))}</strong></div>`;
  } else {
    const shown = f === 'ALL' ? open : open.filter((s) => s.status === f);
    // R20: feed profil trader 2 kolom di web (seperti Beranda) — bungkus
    // .feed-grid; Riwayat (jurnal) tidak disentuh.
    html += shown.length
      ? `<div class="feed-grid">` + shown.map(signalCardHtml).join('') + `</div>`
      : `<div class="empty"><strong>${esc(sigs.length === 0 ? t('profNoSignals') : t('profNoFilter'))}</strong></div>`;
  }
  box.innerHTML = html;
  $$('[data-pfilter]', box).forEach((b) => {
    b.addEventListener('click', () => {
      S.traderProfileFilter = b.dataset.pfilter;
      renderTraderProfileBody(traderId);
    });
  });
  $$('[data-prange]', box).forEach((b) => {
    b.addEventListener('click', () => {
      S.traderProfileRange = b.dataset.prange;
      renderTraderProfileBody(traderId);
    });
  });
  bindDateFilter(box, 'trader', () => renderTraderProfileBody(traderId));
  bindSignalCards(box);
  bindJournalRows(box);
}

// ------------------------------------------------- Trader: saldo & statistik ---
// R102-fix13: kartu Saldo lengkap untuk trader APAPUN. Workspace
// memanggilnya dengan S.trader + sinyal AKTIF sendiri; profil publik
// memanggilnya dengan trader yang dilihat + sinyal AKTIF trader itu.
// Satu sumber rendering, tidak ada duplikasi blok.
function balanceCardHtmlFor(trader, opts) {
  const p = progressOf(trader);
  const level = levelOfProgress(p);
  const balance = p ? Number(p.balance_usd) : START_BALANCE_USD;
  const r = p ? Number(p.r_since_level) || 0 : 0;
  const trades = p ? Number(p.trades_since_level) || 0 : 0;
  const ref = levelRef(level);
  const nextRef = nextLevelRef(level);
  const downRef = downLevelRef(level);
  const cumProfit = balance - START_BALANCE_USD;
  const pctStart = ((balance - START_BALANCE_USD) / START_BALANCE_USD) * 100;
  // Floating dari sinyal AKTIF trader ini (butuh harga live; strip bila tak ada).
  const aktif = opts.aktif || [];
  let floating = null;
  if (aktif.length === 0) floating = 0;
  else {
    const vals = aktif.map((s) => floatingUsd(s));
    if (vals.every((v) => v !== null)) floating = vals.reduce((a, b) => a + b, 0);
  }
  const equity = floating === null ? null : balance + floating;
  // R45: progres Syarat 1 diukur DARI acuan level ref(L) KE ambang naik
  // ref(L+1) — bukan saldo/ambang. Saldo di bawah acuan = 0% (kosong),
  // seperti Syarat 2 yang kosong saat R negatif.
  const pctBal = Math.min(100, Math.max(0, ((balance - ref) / (nextRef - ref)) * 100));
  const pctR = Math.min(100, Math.max(0, (r / 5) * 100));
  const pctTr = Math.min(100, (trades / 5) * 100);
  const pctDownBal = ref > downRef ? Math.min(100, Math.max(0, ((ref - balance) / (ref - downRef)) * 100)) : 0;
  const pctDownR = r < 0 ? Math.min(100, (-r / 5) * 100) : 0;
  // R48: bar turun BEKU 0% selama Level 1 (baris statis, revisi R46).
  // Turun level tidak bisa jalan di lantai (engine: while v_level > 1),
  // jadi bar tidak bergerak; mulai L2 bar memakai nilai terhitung.
  const pctDownBalShown = level > 1 ? pctDownBal : 0;
  const pctDownRShown = level > 1 ? pctDownR : 0;
  const upCount = (balance >= nextRef ? 1 : 0) + (r >= 5 ? 1 : 0) + (trades >= 5 ? 1 : 0);
  const downCount = (balance <= downRef ? 1 : 0) + (r <= -5 ? 1 : 0);
  const rShort = (thr) => Math.abs(thr - r).toFixed(2).replace(/\.?0+$/, '');
  // Kotak syarat seperti prototipe: label + pill, bilah, lalu detail
  // (angka acuan + "kurang $X"). Nilai i18n mengandung <span class="mono">
  // sehingga detail dirender mentah (tanpa esc) — isinya angka/format aman.
  // R101-fix7: pill syarat kini IKON saja (terpenuhi = centang, belum =
  // silang); teks hanya di aria-label agar tetap terbaca pembaca layar.
  const condBox = (met, label, detail, pct) => `<div class="cond">
      <div class="cond-head"><span>${esc(label)}</span><span class="stchip ${met ? 'ok' : 'no'} icon" aria-label="${esc(t(met ? 'balCondMet' : 'balCondUnmet'))}">${met ? ICONS.check : ICONS.x}</span></div>
      <div class="progress"><div class="track"><div class="fill" style="width:${pct.toFixed(0)}%"></div></div></div>
      <div class="cval">${detail}</div>
    </div>`;
  const balUpMet = balance >= nextRef;
  const rUpMet = r >= 5;
  const balDownMet = balance <= downRef;
  const rDownMet = r <= -5;
  // R49: badge turun BEKU "BELUM TERPENUHI" selama Level 1 (sejajar bar beku
  // R48) — mulai L2 badge memakai nilai terhitung.
  const balDownMetShown = level > 1 ? balDownMet : false;
  const rDownMetShown = level > 1 ? rDownMet : false;
  const balUpDetail = t('condBalDetail', { bal: fmtUsd(balance), ref: fmtUsd(ref), thr: fmtUsd(nextRef) })
    + (balUpMet ? t('condReached') : t('condShort', { amt: fmtUsd(nextRef - balance) }));
  const rUpDetail = t('condRDetail', { r: fmtRShort(r), thr: '+5R' })
    + (rUpMet ? t('condRReached') : t('condRShort', { amt: rShort(5) }));
  const balDownBase = t('condBalDetailDown', { bal: fmtUsd(balance), ref: fmtUsd(ref), thr: fmtUsd(downRef) });
  const balDownDetail = balDownBase
    + (balDownMet ? t('condReached') : t('condAbove', { amt: fmtUsd(balance - downRef) }));
  const rDownBase = t('condRDetail', { r: fmtRShort(r), thr: '−5R' });
  const rDownDetail = rDownBase
    + (rDownMet ? t('condRReached') : t('condRShort', { amt: rShort(-5) }));
  // R50: teks detail turun BEKU di Level 1 — suffix penilaian ("— tercapai" /
  // "— kurang ... lagi" / "— masih di atas ambang ...") dihilangkan, hanya
  // angka (saldo, R, ambang) yang tampil; mulai L2 detail terhitung normal.
  // Suffix "belum terpenuhi" tidak dipakai apa adanya: condRShort untuk
  // R −7 akan menulis "kurang 2R lagi" (arah salah, ambang sudah dilewati)
  // dan condAbove untuk saldo di bawah ambang menulis jumlah negatif —
  // menghilangkan suffix adalah fallback yang jujur.
  const balDownDetailShown = level > 1 ? balDownDetail : balDownBase;
  const rDownDetailShown = level > 1 ? rDownDetail : rDownBase;
  return `<div class="balance-card">
    <div class="balance-top">
      <div>
        <div style="font-size:12.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;">${esc(t(opts.labelKey))}</div>
        <div class="amt">${esc(fmtUsd(balance))}</div>
      </div>
    </div>
    <div class="sig-facts" style="margin-top:0;">
      <span>${esc(t('balStartPrefix'))}${esc(t('balCumProfit'))}: <b>${esc(fmtUsd(cumProfit))}</b> (${pctStart >= 0 ? '+' : ''}${ds(pctStart.toFixed(1))}% ${esc(t('balPctStart'))})</span>
      <span>${esc(t('balEquity'))}: <b>${equity !== null ? esc(fmtUsd(equity)) : '—'}</b></span>
      <span>${esc(t('balFloating'))}: <b>${floating !== null ? esc(fmtUsd(floating)) : '\u2014'}</b>${esc(t(opts.floatingFromKey || 'balFloatingFrom'))}</span>
    </div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <span class="pill gold">Level ${level} · ${esc(levelName(level, getLang()))}</span>
      <span style="font-size:13px;color:var(--muted);">${level > 1 ? t('lvlProgress', { up: upCount, down: downCount }) : t('lvlProgressUp', { up: upCount })}</span>
    </div>
    <div>
      <div style="font-weight:700; font-size:12px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted);">${esc(t('balUpTitle'))}</div>
      <div class="conds">
        ${condBox(balUpMet, t('condBalUp'), balUpDetail, pctBal)}
        ${condBox(rUpMet, t('condRUp'), rUpDetail, pctR)}
        ${condBox(trades >= 5, t('condTradesUp'), t('condTradesDetail', { n: trades }), pctTr)}
      </div>
    </div>
    <div>
      <div style="font-weight:700; font-size:12px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted);">${esc(t('balDownTitle'))}</div>
      <div class="conds">
        ${condBox(balDownMetShown, t('condBalDown'), balDownDetailShown, pctDownBalShown)}
        ${condBox(rDownMetShown, t('condRDown'), rDownDetailShown, pctDownRShown)}
      </div>
    </div>
    <button class="guidelink" id="bal-guide-link" type="button" style="padding-top:0;">${esc(t('balGuide'))}<span aria-hidden="true"> ${ICONS.arrow}</span></button>
  </div>`;
}
function balanceCardHtml() {
  return balanceCardHtmlFor(S.trader, { labelKey: 'balanceCard', floatingFromKey: 'balFloatingFrom', aktif: S.mySignals.filter((s) => s.status === 'AKTIF') });
}

// ------------------------------------------------- R113: submenu Skor --
// Penempatan (koreksi user 2026-12-13): submenu di Profil tepat di
// bawah kartu Saldo (saldo acuan level), sebelum Langganan. R114:
// tampil PUBLIK, profil kunjungan posisi yang sama di bawah Saldo
// publik untuk semua pengunjung.
// Tampilan patokan disetujui 2026-12-12: gauge setengah lingkaran
// lurus, kepala navy gradasi, busur terisi sky mengikuti nilai + titik
// penanda ujung, skor besar di tengah busur, label band, kartu kisaran
// harga, kartu komponen, faktor validitas, riwayat per bulan.
function scoreBandKey(score) {
  return score <= 40 ? 'scoreBand0' : score <= 60 ? 'scoreBand1'
    : score <= 80 ? 'scoreBand2' : 'scoreBand3';
}
function scoreGaugeSvg(score) {
  const cx = 170; const cy = 160; const r = 120;
  const len = Math.PI * r;
  const filled = len * Math.max(0, Math.min(100, score)) / 100;
  const a = Math.PI * (1 - Math.max(0, Math.min(100, score)) / 100);
  const nx = cx + r * Math.cos(a);
  const ny = cy - r * Math.sin(a);
  const ticks = [0, 25, 50, 75, 100].map((v) => {
    const aa = Math.PI * (1 - v / 100);
    const tx = cx + 143 * Math.cos(aa);
    const ty = cy - 143 * Math.sin(aa);
    return `<text x="${tx.toFixed(1)}" y="${(ty + 4).toFixed(1)}" text-anchor="middle" font-size="12" fill="#7DD3FC">${v}</text>`;
  }).join('');
  return `<svg viewBox="0 0 340 172" role="img" aria-label="${esc(t('scoreTitle'))} ${score} ${esc(t('scoreOf100'))}">`
    + '<defs><linearGradient id="score-grad" x1="0" x2="1">'
    + '<stop offset="0" stop-color="#0369A1"/><stop offset="1" stop-color="#38BDF8"/>'
    + '</linearGradient></defs>'
    + '<path d="M 50 160 A 120 120 0 0 1 290 160" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="16" stroke-linecap="round"/>'
    + `<path class="gauge-arc" style="--gauge-len:${len.toFixed(1)}" d="M 50 160 A 120 120 0 0 1 290 160" fill="none" stroke="url(#score-grad)" stroke-width="16" stroke-linecap="round" stroke-dasharray="${filled.toFixed(1)} ${len.toFixed(1)}"/>`
    + `<circle cx="${nx.toFixed(1)}" cy="${ny.toFixed(1)}" r="11" fill="#fff" stroke="#38BDF8" stroke-width="5"/>`
    + ticks + '</svg>';
}
function scoreFactorText(v) {
  if (v === null || v === undefined) return '-';
  const n = Number(v);
  if (n >= 999) return '99+';
  return ds(n.toFixed(2));
}
function scoreCardHtml(rows) {
  const row = rows[0];
  const score = Number(row.score) || 0;
  const comps = [
    [t('scoreCompLevel'), 'Level ' + row.level, row.level_points, 25],
    [t('scoreCompR'), fmtRShort(Number(row.total_r) || 0), row.total_r_points, 25],
    [t('scoreCompPf'), scoreFactorText(row.profit_factor), row.profit_factor_points, 15],
    [t('scoreCompRf'), scoreFactorText(row.recovery_factor), row.recovery_factor_points, 20],
    [t('scoreCompDd'), ds((Number(row.drawdown_pct) || 0).toFixed(1)) + '%', row.drawdown_points, 15],
  ];
  const monthLabel = (iso) => {
    try {
      return new Intl.DateTimeFormat(getLang() === 'en' ? 'en-US' : 'id-ID',
        { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z'));
    } catch (e) { return String(iso || ''); }
  };
  const validity = ds(String(Number(row.validity) || 0).replace(/0$/, '').replace(/\.$/, ''));
  let html = `<div class="score-card">
    <div class="score-hero">
      <span class="score-band">${esc(t(scoreBandKey(score)))}</span>
      <div class="score-gauge">${scoreGaugeSvg(score)}
        <div class="score-center">
          <div class="score-num">${score}<small> /100</small></div>
        </div>
      </div>
      <div class="score-sub">${esc(t('scoreTitle'))}, ${esc(t('scoreUpdated').toLowerCase())}</div>
    </div>
    <div class="score-range">
      <div><div class="score-range-lbl">${esc(t('scoreRangeLbl'))}</div>
      <b>$${esc(Number(row.price_min_usd))} - $${esc(Number(row.price_max_usd))} USDT</b></div>
      <div class="score-range-per">${esc(t('scorePer30'))}</div>
    </div>
    <div class="score-valid">${esc(t('scoreValidity', { factor: validity, n: row.trades_6m }))}</div>
    <div class="score-comps">`
    + comps.map((c) => `<div class="score-comp">
        <div class="score-comp-row"><span class="score-comp-lbl">${esc(c[0])}</span>
        <span class="score-comp-pts">${c[2]} <span>/ ${c[3]}</span></span></div>
        <div class="score-comp-val">${esc(c[1])}</div>
        <div class="score-bar"><i style="width:${Math.round((Number(c[2]) / c[3]) * 100)}%"></i></div>
      </div>`).join('')
    + `</div>
    <div class="score-hist"><h4>${esc(t('scoreHistory'))}</h4>`
    + rows.map((h) => `<div class="score-hrow"><span>${esc(monthLabel(h.period_month))}</span><b>${esc(h.score)}</b></div>`).join('')
    + '</div>';
  return html + '</div>';
}
// R134 revisi user: keadaan harga + tombol Ubah; klik Ubah membuka
// kolom isi + Simpan + Batal. Isi 0 = gratis, harga di dalam kisaran
// skor = berbayar. Tidak ada tombol Jadikan gratis.
function subscriptionPriceState(row) {
  const price = S.trader?.subscription_price_usd;
  const hasPrice = price !== null && price !== undefined && Number(price) > 0;
  const changedAt = S.trader?.subscription_price_changed_at
    ? new Date(S.trader.subscription_price_changed_at) : null;
  const nextChange = changedAt && !S.trader?.is_demo
    ? new Date(changedAt.getTime()) : null;
  if (nextChange) nextChange.setMonth(nextChange.getMonth() + 1);
  return {
    price, hasPrice, nextChange,
    inCooldown: !!(nextChange && nextChange.getTime() > Date.now()),
    outside: hasPrice
      && (Number(price) < Number(row.price_min_usd)
        || Number(price) > Number(row.price_max_usd)),
  };
}
function subscriptionPriceViewHtml(row) {
  const st = subscriptionPriceState(row);
  return `<div class="subs-price">
    <div class="subs-price-row">
      <div class="subs-price-now">${esc(t('scorePriceNow', {
        price: st.hasPrice ? fmtUsdtPrice(st.price) + t('perMonth') : t('scorePriceFree'),
      }))}</div>
      <button class="btn compact" type="button" id="subs-price-edit">${esc(t('scorePriceEdit'))}</button>
    </div>
    ${st.outside ? `<p class="note">${esc(t('scorePriceOutside'))}</p>` : ''}
    ${st.inCooldown ? `<p class="note">${esc(t('scorePriceCooldown', { date: fmtDate(st.nextChange.toISOString()) }))}</p>` : ''}
  </div>`;
}
function subscriptionPriceFormHtml(row) {
  const st = subscriptionPriceState(row);
  return `<form class="subs-price" id="subs-price-form">
    <div class="field">
      <label for="subs-price-input">${esc(t('scorePriceLbl'))}</label>
      <input id="subs-price-input" type="number" step="0.01" min="0"
        max="${esc(row.price_max_usd)}"
        value="${st.hasPrice ? esc(st.price) : '0'}" required />
    </div>
    <p class="note">${esc(t('scorePriceHint', { min: row.price_min_usd, max: row.price_max_usd }))}</p>
    ${st.inCooldown ? `<p class="note">${esc(t('scorePriceCooldown', { date: fmtDate(st.nextChange.toISOString()) }))}</p>` : ''}
    <div class="subs-price-actions">
      <button class="btn compact" type="button" id="subs-price-cancel">${esc(t('cancel'))}</button>
      <button class="btn primary compact" type="submit" id="subs-price-save">${esc(t('scorePriceSave'))}</button>
    </div>
  </form>`;
}
function scoreSubmenuHtml(traderId, own, level) {
  // R114: skor tampil publik. Di bawah Level 5 keadaan terkunci
  // yang jujur untuk pemilik maupun pengunjung, tanpa angka skor.
  if (level < PAY_GATE_LEVEL) {
    return `<div class="subcard score-locked"><h3>${esc(t('scoreLockedTitle'))}</h3>`
      + `<p>${esc(t(own ? 'scoreLockedNote' : 'scoreLockedNotePublic'))}</p></div>`;
  }
  return `<div class="score-slot" data-score-for="${esc(traderId)}" data-score-own="${own ? '1' : ''}">`
    + skelScoreHtml() + `</div>`;
}
async function loadScoreSubmenu(root) {
  const slot = root ? root.querySelector('[data-score-for]') : null;
  if (!slot) return;
  const traderId = slot.dataset.scoreFor;
  try {
    const rows = await api.listTraderScores(traderId);
    if (!slot.isConnected) return;
    slot.innerHTML = rows.length
      ? scoreCardHtml(rows)
      : `<div class="subcard"><h3>${esc(t('scoreTitle'))}</h3><p>${esc(t('scoreEmpty'))}</p></div>`;
  } catch (e) {
    if (slot.isConnected) slot.innerHTML = emptyNetErrHtml();
  }
}
// R134 revisi: form harga di kartu Pelanggan, Skor hanya menentukan
// kisaran. Aturan sama: L5+, kisaran skor, ubah 1x sebulan, RPC sama.
async function loadSubscriptionPriceForm(root, level) {
  const slot = root ? root.querySelector('#subs-price-slot') : null;
  if (!slot) return;
  if (level < PAY_GATE_LEVEL) {
    slot.innerHTML = `<p class="note">${esc(t('officeSubsNote'))}</p>`;
    return;
  }
  try {
    const rows = await api.listTraderScores(S.user.id);
    if (!slot.isConnected) return;
    if (!rows.length) {
      slot.innerHTML = `<p class="note">${esc(t('scoreEmpty'))}</p>`;
      return;
    }
    renderSubscriptionPriceSlot(slot, rows[0], false);
  } catch (e) {
    if (slot.isConnected) slot.innerHTML = emptyNetErrHtml();
  }
}
function renderSubscriptionPriceSlot(slot, row, editing) {
  slot.innerHTML = editing
    ? subscriptionPriceFormHtml(row) : subscriptionPriceViewHtml(row);
  bindSubscriptionPriceForm(slot, row, editing);
}
function bindSubscriptionPriceForm(slot, row, editing) {
  if (!editing) {
    const editBtn = slot.querySelector('#subs-price-edit');
    if (editBtn && S.adminRole) editBtn.disabled = true;
    if (editBtn) editBtn.addEventListener('click', () => {
      renderSubscriptionPriceSlot(slot, row, true);
      slot.querySelector('#subs-price-input')?.focus();
    });
    return;
  }
  const form = slot.querySelector('#subs-price-form');
  if (!form) return;
  const cancelBtn = slot.querySelector('#subs-price-cancel');
  if (cancelBtn) cancelBtn.addEventListener('click', () => {
    renderSubscriptionPriceSlot(slot, row, false);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = slot.querySelector('#subs-price-input');
    const price = Number(input?.value);
    const st = subscriptionPriceState(row);
    const inRange = price >= Number(row.price_min_usd)
      && price <= Number(row.price_max_usd);
    if (price !== 0 && !inRange) {
      toast(t('errPriceRange'), true);
      return;
    }
    // Aturan lama server: harga berbayar hanya bisa diubah 1x/bulan,
    // menggratiskan (0) bebas kapan saja. Cerminkan di sini, server
    // tetap penentu akhir.
    if (price > 0 && st.inCooldown
        && price !== Number(st.hasPrice ? st.price : 0)) {
      toast(t('errPriceCooldown'), true);
      return;
    }
    const saveBtn = slot.querySelector('#subs-price-save');
    if (saveBtn && !setBtnBusy(saveBtn, true)) return;
    try {
      const res = await api.setSubscriptionPrice(price);
      if (!res.ok) { toast(rpcErrorMessage(res), true); return; }
      toast(t('scorePriceSaved'));
      await refreshIdentity();
      await refreshTraders();
      renderOfficeTraderTab();
    } catch (err) {
      toastNetwork();
    } finally {
      if (saveBtn) setBtnBusy(saveBtn, false);
    }
  });
}

// ------------------------------------------------------------- form sinyal ---
function signalFormHtml(editing) {
  const sig = editing || null;
  // R9-6: username trader wajib dibuat sebelum posting (prototipe
  // paintPostUsernameWarn) — banner + tombol submit dinonaktifkan supaya
  // pengguna tidak mengisi form dengan sia-sia.
  const needUsername = !S.trader?.username;
  // R102-fix14: pills header dari nilai live (level + saldo acuan).
  const prog = progressOf(S.trader);
  const sfLevel = levelOfProgress(prog);
  const sfRef = prog && Number(prog.level_ref_balance) > 0
    ? Number(prog.level_ref_balance) : START_BALANCE_USD;
  const sfMaxRisk = sfRef * 0.01;
  return `<div class="card sf-card">
    <div class="sf-head">
      <h2>${esc(editing ? t('formTitleEdit') : t('formTitleNew'))}</h2>
    </div>
    <div class="sf-pills">
      <span class="sf-pill">Level ${sfLevel} · <b>${esc(levelName(sfLevel, getLang()))}</b></span>
      <span class="sf-pill">${esc(t('sfRefLbl'))}: <b>${esc(fmtUsd(sfRef))}</b></span>
      <span class="sf-pill">Margin: <b>CROSS</b></span>
      <span class="sf-pill">${esc(t('sfTriggerLbl'))}: <b>Mark Price</b></span>
    </div>
    <div class="risk-note"><span>${t('formRisk')}</span></div>
    ${needUsername ? `<div class="risk-note" role="alert"><span><strong>${esc(t('postUsernameWarnTitle'))}</strong> ${esc(t('postUsernameWarn'))} <button type="button" class="linkbtn" id="sf-username-cta">${esc(t('postUsernameWarnCta'))}</button></span></div>` : ''}
    <form id="sig-form">
      <div class="sf-layout">
      <section class="sf-form">
      <div class="sf-pairbar">
        <div class="field">
          <label for="sf-pair">${esc(t('formPairLbl'))}</label>
          ${dropdownHtml('sf-pair', CRYPTO_PAIRS.map((p) => [p, p]), sig ? sig.pair : null)}
        </div>
        <div class="sf-lastprice"><span class="sf-lastprice-lbl">${esc(t('sfLastPrice'))}</span><span class="sf-lastprice-val num" id="sf-lastprice">\u2014</span></div>
      </div>
      <div class="sf-row2">
        <div class="field">
          <label>${esc(t('direction'))}</label>
          <div class="dir-toggle" role="group">
            <button type="button" class="buy" id="sf-buy" aria-pressed="${sig ? String(sig.direction === 'BUY') : 'true'}">${esc(t('buy'))}</button>
            <button type="button" class="sell" id="sf-sell" aria-pressed="${sig ? String(sig.direction === 'SELL') : 'false'}">${esc(t('sell'))}</button>
          </div>
        </div>
        <div class="field">
          <label>${esc(t('formEntryTypeLbl'))}</label>
          <div class="dir-toggle" role="group">
            <button type="button" id="sf-stop" aria-pressed="${sig ? String(sig.entry_type === 'stop') : 'true'}">${esc(t('entryStop'))}</button>
            <button type="button" id="sf-limit" aria-pressed="${sig ? String(sig.entry_type === 'limit') : 'false'}">${esc(t('entryLimit'))}</button>
          </div>
        </div>
      </div>
      <div class="field">
        <label for="sf-notional">${esc(t('formNotionalLbl'))}</label>
        <div class="sf-suffix"><input id="sf-notional" type="number" step="any" min="0" required value="${sig ? esc(sig.notional_usdt) : '100'}" /><span class="sf-unit">USDT</span></div>
        <div class="sf-chips" role="group" aria-label="${esc(t('formNotionalLbl'))}">${[500, 1000, 2500, 5000, 10000].map((n) => `<button type="button" data-sf-usdt="${n}" aria-pressed="false">${esc(n.toLocaleString(getLang() === 'en' ? 'en-US' : 'id-ID'))}</button>`).join('')}</div>
        <span class="hint" id="sf-minnotional-hint"></span>
      </div>
      <div class="field">
        <div class="sf-row3">
          <div>
            <label for="sf-entry" id="sf-entry-label">${esc(t('formEntryLbl'))}</label>
            <input id="sf-entry" type="number" step="any" min="0" required value="${sig ? esc(sig.entry) : ''}" />
          </div>
          <div>
            <label for="sf-sl">${esc(t('stopLoss'))} <span class="sf-tag-sl num" id="sf-sltag"></span></label>
            <input id="sf-sl" type="number" step="any" min="0" required value="${sig ? esc(sig.stop_loss) : ''}" />
          </div>
          <div>
            <label for="sf-tp">${esc(t('takeProfit'))} <span class="sf-tag-tp num" id="sf-tptag"></span></label>
            <input id="sf-tp" type="number" step="any" min="0" required value="${sig ? esc(sig.take_profit) : ''}" />
          </div>
        </div>
        <span class="hint" id="sf-entry-hint">${esc(t('formEntryDistHint'))}</span>
      </div>
      <div class="field">
        <label for="sf-leverage">${esc(t('formLeverageLbl'))}</label>
        <div class="sf-levrow">
          <input type="range" id="sf-levrange" min="1" max="50" step="1" value="${sig ? esc(sig.leverage) : '10'}" aria-label="${esc(t('formLeverageLbl'))}" />
          <div class="sf-suffix small"><input id="sf-leverage" type="number" step="1" min="1" required value="${sig ? esc(sig.leverage) : '10'}" /><span class="sf-unit">x</span></div>
        </div>
        <div class="sf-chips" role="group" aria-label="${esc(t('formLeverageLbl'))}">${[3, 5, 10, 20, 25, 50].map((n) => `<button type="button" data-sf-lev="${n}" aria-pressed="false">${n}x</button>`).join('')}</div>
        <span class="hint" id="sf-maxlev-hint"></span>
      </div>
      </section>
      <aside class="sf-calc" aria-label="${esc(t('sfCalcTitle'))}">
        <div class="sf-calc-head">
          <h3>${esc(t('sfCalcTitle'))}</h3>
          <span class="sf-badge" id="sf-dirbadge">${esc(t('buy'))}</span>
        </div>
        <div class="sf-riskbox">
          <div class="sf-risk-top"><span>${esc(t('sfRiskSl'))}</span><b class="num" id="sf-riskval">\u2014</b></div>
          <div class="sf-riskbar" aria-hidden="true"><div id="sf-riskfill"></div></div>
          <div class="sf-riskcap" id="sf-riskcap"></div>
        </div>
        <dl class="sf-stats">
          <div class="sf-stat"><dt>${esc(t('sfMarginLbl'))}</dt><dd class="num" id="sf-stat-margin">\u2014</dd></div>
          <div class="sf-stat"><dt>${esc(t('sfProfitLbl'))}</dt><dd class="num" id="sf-stat-profit">\u2014</dd></div>
          <div class="sf-stat"><dt>${esc(t('feeLbl'))}</dt><dd class="num" id="sf-stat-fee">\u2014</dd></div>
          <div class="sf-stat"><dt>${esc(t('riskReward'))}</dt><dd class="num" id="sf-stat-rr">\u2014</dd></div>
          <div class="sf-stat"><dt>${esc(t('sfLiqLbl'))}</dt><dd class="num" id="sf-stat-liq">\u2014</dd></div>
          <div class="sf-stat"><dt>${esc(t('sfDistLbl'))}</dt><dd class="num" id="sf-stat-dist">\u2014</dd></div>
          <div class="sf-stat"><dt>${esc(t('sfStatusLbl'))}</dt><dd><span class="sf-badge sf-badge-pending">PENDING</span></dd></div>
        </dl>
        <div class="sf-note" id="sf-liqhint"></div>
        <div class="sf-note" id="sf-feenote"></div>
        <div class="sf-quota" id="sf-quota"></div>
        <div class="sf-note" id="sf-entrynote"></div>
        <div class="sf-rrnote" id="sf-rrnote"></div>
        <div class="sf-warn" id="sf-marginwarn"></div>
        <div class="sf-warn" id="sf-resetwarn"></div>
        <ul class="sf-errors" id="sf-errors"></ul>
        <div class="sf-oknote" id="sf-oknote">${esc(t('sfOkNote'))}</div>
        <div class="sf-foot">
          <button class="btn primary" type="submit" id="sf-submit"${needUsername ? ' disabled' : ''}><span aria-hidden="true">${ICONS.lock}</span>${editing ? esc(t('submitEdit')) : esc(t('postSignal'))}</button>
          ${editing ? `<button class="btn compact" type="button" id="sf-cancel-edit">${esc(t('cancelEdit'))}</button>` : ''}
        </div>
        <div class="err" id="sf-err" style="color:var(--sell); font-size:13px; min-height:1.2em; margin-bottom:8px;"></div>
      </aside>
      </div>
    </form>
  </div>
  <div class="sf-rules">
    <strong>${esc(t('sfRulesTitle'))}</strong>
    <ul>
      <li>${esc(t('sfRuleRisk', { level: sfLevel, bal: fmtUsd(sfRef), max: fmtUsd(sfMaxRisk) }))}</li>
      <li>${esc(t('sfRuleRr'))}</li>
      <li>${esc(t('sfRuleTypes'))}</li>
      <li>${esc(t('sfRuleQuota'))}</li>
    </ul>
  </div>`;
}

function readSignalForm() {
  const direction = $('#sf-buy').getAttribute('aria-pressed') === 'true' ? 'BUY' : 'SELL';
  const entryType = $('#sf-stop').getAttribute('aria-pressed') === 'true' ? 'stop' : 'limit';
  return {
    pair: $('#sf-pair').value,
    direction,
    entryType,
    entry: parseFloat($('#sf-entry').value),
    sl: parseFloat($('#sf-sl').value),
    tp: parseFloat($('#sf-tp').value),
    notional: parseFloat($('#sf-notional').value),
    leverage: parseFloat($('#sf-leverage').value),
  };
}

// R102-fix14: daftar kesalahan tampilan saja (display-only) untuk rail
// "Hitungan langsung". Cerminan validateCryptoSignal di js/risk.js:
// predikat dan urutan SAMA dengan gate (invalid -> invalid-order -> rr
// -> risk -> minnotional -> leverage/guard -> maxleverage -> entrytype
// -> distance; mark hilang = 'invalid' di tahap entrytype). Tiap cek
// hanya dievaluasi bila inputnya cukup valid untuk dihitung (mis. RR
// dilewati bila SL = entry, karena itu sudah dilaporkan errOrder).
// INVARIAN: gate (validateCryptoSignal) === null <==> daftar ini kosong.
// Quota per pair, masa jeda reset, dan username BUKAN bagian gate:
// ketiganya hanya menonaktifkan tombol submit (lihat refreshRiskBox).
// collectFormErrors tidak pernah dipakai untuk memutuskan validasi;
// ia hanya merender daftar.
function collectFormErrors(v, ctx) {
  const errors = [];
  const finPos = (x) => Number.isFinite(x) && x > 0;
  const pricesOk = finPos(v.entry) && finPos(v.sl) && finPos(v.tp);
  if (!finPos(v.entry)) errors.push({ key: 'sfErrEntryInvalid', text: t('sfErrEntryInvalid') });
  if (!finPos(v.sl)) errors.push({ key: 'sfErrSlInvalid', text: t('sfErrSlInvalid') });
  if (!finPos(v.tp)) errors.push({ key: 'sfErrTpInvalid', text: t('sfErrTpInvalid') });
  if (!finPos(v.notional)) errors.push({ key: 'sfErrNotionalInvalid', text: t('sfErrNotionalInvalid') });
  if (!Number.isInteger(v.leverage) || !(v.leverage >= 1)) errors.push({ key: 'sfErrLevInvalid', text: t('sfErrLevInvalid') });
  if (pricesOk) {
    const orderOk = v.direction === 'BUY'
      ? (v.sl < v.entry && v.entry < v.tp)
      : (v.tp < v.entry && v.entry < v.sl);
    if (!orderOk) errors.push({ key: 'errOrder', text: t('errOrder') });
    else {
      const rr = calcRr(v.entry, v.sl, v.tp);
      if (rr !== null && Math.round(rr * 1e6) / 1e6 < 1) errors.push({ key: 'errRr', text: t('errRr') });
    }
  }
  if (finPos(v.entry) && finPos(v.sl) && finPos(v.notional)) {
    const risk = calcCryptoRisk({ entry: v.entry, sl: v.sl, notional: v.notional, refBalanceUsd: ctx.refBalance });
    if (ctx.refBalance > 0 && (Math.round(risk.riskUsd * 100) / 100) / ctx.refBalance > 0.01) errors.push({ key: 'errRisk', text: t('errRisk') });
  }
  if (finPos(v.notional) && v.notional < ctx.minNotional) errors.push({ key: 'errMinNotional', text: t('errMinNotional', { min: ctx.minNotional, pair: v.pair }) });
  if (finPos(v.entry) && finPos(v.sl) && v.sl !== v.entry && Number.isInteger(v.leverage) && v.leverage >= 1) {
    const guard = calcCryptoLeverageGuard({ entry: v.entry, sl: v.sl, leverage: v.leverage });
    if (!guard.ok) errors.push({ key: 'errLeverage', text: t('errLeverage') });
  }
  if (Number.isInteger(v.leverage) && v.leverage >= 1 && finPos(v.notional)) {
    // R103b-fix10: tier Binance untuk notional ini harus bisa
    // ditentukan (fail-closed); bila bisa, cap = min(tier, registry).
    const tierMax = isBracketsFresh(ctx.bracketsUpdatedAt) ? maxLeverageForNotional(ctx.brackets, v.notional) : null;
    if (tierMax === null) {
      errors.push({ key: 'errBrackets', text: t('errBrackets') });
    } else {
      const cap = Number.isFinite(ctx.maxLev) ? Math.min(tierMax, ctx.maxLev) : tierMax;
      if (v.leverage > cap) errors.push({ key: 'errMaxLeverage', text: t('errMaxLeverage', { pair: v.pair, max: cap }) });
    }
  }
  if (ctx.mark === null) errors.push({ key: 'sfErrNoPrice', text: t('sfErrNoPrice') });
  if (ctx.mark !== null && finPos(v.entry)) {
    const sideOk = v.entryType === 'limit'
      ? (v.direction === 'BUY' ? v.entry < ctx.mark : v.entry > ctx.mark)
      : (v.direction === 'BUY' ? v.entry > ctx.mark : v.entry < ctx.mark);
    if (!sideOk) errors.push({ key: 'errEntryType', text: t('errEntryType', { type: t(v.entryType === 'stop' ? 'entryStop' : 'entryLimit') }) });
    const dist = cryptoPendingDistancePoints(v.entry, ctx.mark);
    if (dist !== null && Math.round(dist * 1e4) / 1e4 < MIN_PENDING_POINTS) errors.push({ key: 'errDistance', text: t('errDistance') });
  }
  return errors;
}

// R112 (temuan 2 uji live 2026-12-11): daftar error form hanya
// DITAMPILKAN sesudah pengguna berinteraksi dengan form, atau pada
// form edit (field terisi sinyal; error seperti entrytype basi
// bermakna). Form baru kosong dan form reset sesudah posting sukses
// tidak lagi membuka dengan error merah "tidak valid". Gate tombol
// submit tidak ikut berubah: tetap nonaktif selama ada error.
// Penanda menempel pada elemen form, jadi form hasil render ulang
// (sesudah posting) mulai bersih lagi dengan sendirinya.
function sfErrorsShown() {
  const form = $('#sig-form');
  return !!(form && form.dataset.sfTouched) || !!S.editingId;
}
function markSignalFormTouched() {
  const form = $('#sig-form');
  if (form) form.dataset.sfTouched = '1';
}

function refreshRiskBox() {
  // R102-fix14: #sf-risk (kotak lama) sudah tidak ada; penjaga sekarang
  // #sig-form, yang hanya ada bila form posting sedang dirender.
  if (!$('#sig-form')) return;
  const v = readSignalForm();
  // Ronde 35: risiko dihitung dari SALDO ACUAN LEVEL ref(level), bukan
  // saldo simulasi aktual. level_ref_balance dirawat recalc/reset;
  // fallback $10.000 = ref(1) bila progress belum ada.
  const prog = progressOf(S.trader);
  const refBalance = prog && Number(prog.level_ref_balance) > 0
    ? Number(prog.level_ref_balance) : START_BALANCE_USD;
  // Ronde 35: masa jeda reset — tombol posting ikut nonaktif di UI
  // (server tetap menegakkan; ini cerminan, bukan pengganti).
  const inResetCd = !!(prog && prog.reset_cooldown_until
    && new Date(prog.reset_cooldown_until).getTime() > Date.now());
  // B2-08: nonaktifkan tombol posting saat pair sudah penuh (2 terbuka).
  // Sinyal yang sedang diedit tidak dihitung — mengedit salah satu dari
  // 2 sinyal itu tetap diizinkan (server tetap menegakkan batasnya).
  const nExcl = S.mySignals.filter((s) => s.pair === v.pair && (s.status === 'PENDING' || s.status === 'AKTIF') && s.id !== S.editingId).length;
  const full = nExcl >= 2;
  const maxLev = registryRow(v.pair)?.max_leverage ?? null;
  const minNotional = CRYPTO_MIN_NOTIONAL[v.pair] ?? 5;
  // R103b-fix10: tabel tier leverage Binance + stempel refresh pair ini.
  const brackets = registryRow(v.pair)?.leverage_brackets ?? null;
  const bracketsUpdatedAt = registryRow(v.pair)?.brackets_updated_at ?? null;
  // S.prices adalah Map<pair, mark> (angka), bukan objek {mark}.
  const rawMark = S.prices.get(v.pair);
  const mark = (typeof rawMark === 'number' && rawMark > 0) ? rawMark : null;
  const ctx = { refBalance, maxLev, minNotional, mark, brackets, bracketsUpdatedAt };
  const dec = decimalsForPair(v.pair, registryRow(v.pair));
  const fmtPrice = (x) => fmtNum(x, dec);
  // Harga terakhir (live mark) + hint min notional / maks leverage.
  const lp = $('#sf-lastprice');
  if (lp) lp.textContent = mark !== null ? fmtPrice(mark) : '\u2014';
  const mnh = $('#sf-minnotional-hint');
  if (mnh) mnh.textContent = t('formNotionalHint', { min: minNotional });
  // R103b-fix10: cap leverage efektif = min(tier Binance untuk
  // notional ini, maks registry, guard likuidasi). Hint menampilkan
  // cap efektif; bila tier tidak bisa ditentukan, hint dikosongkan
  // dan error 'brackets' (collectFormErrors) yang memblokir submit.
  const tierMax = isBracketsFresh(bracketsUpdatedAt) ? maxLeverageForNotional(brackets, v.notional) : null;
  const guardMax = (Number.isFinite(v.entry) && Number.isFinite(v.sl) && v.sl !== v.entry)
    ? calcCryptoLeverageGuard({ entry: v.entry, sl: v.sl, leverage: 1 }).maxLeverage : null;
  const guardCap = Number.isFinite(guardMax) ? Math.ceil(guardMax) - 1 : null;
  const capEff = tierMax !== null
    ? Math.min(tierMax, Number.isFinite(maxLev) ? maxLev : tierMax, Number.isFinite(guardCap) && guardCap >= 1 ? guardCap : tierMax)
    : null;
  const mlh = $('#sf-maxlev-hint');
  if (mlh) mlh.textContent = capEff !== null ? t('binLevHint', { max: capEff, pair: v.pair }) : '';
  // Slider + input angka leverage: batas live per pair (fix11).
  const range = $('#sf-levrange');
  if (range) {
    range.max = String(capEff ?? maxLev ?? 50);
    if (Number.isInteger(v.leverage) && v.leverage >= 1) range.value = String(v.leverage);
  }
  const levIn = $('#sf-leverage');
  if (levIn) levIn.max = String(capEff ?? maxLev ?? 125);
  // Chip USDT + chip leverage: tekan yang cocok dengan nilai saat ini.
  document.querySelectorAll('#sig-form [data-sf-usdt]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number.isFinite(v.notional) && Number(b.dataset.sfUsdt) === v.notional));
  });
  document.querySelectorAll('#sig-form [data-sf-lev]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number.isInteger(v.leverage) && Number(b.dataset.sfLev) === v.leverage));
  });
  // Label entry berubah menurut tipe (stop = trigger, limit = entry).
  const entryLbl = $('#sf-entry-label');
  if (entryLbl) entryLbl.textContent = t(v.entryType === 'stop' ? 'sfEntryTriggerLbl' : 'sfEntryLimitLbl');
  // Badge arah di rail.
  const badge = $('#sf-dirbadge');
  if (badge) {
    badge.textContent = v.direction === 'BUY' ? t('buy') : t('sell');
    badge.classList.toggle('buy', v.direction === 'BUY');
    badge.classList.toggle('sell', v.direction === 'SELL');
  }
  // Tag jarak SL / TP dalam poin (Q4).
  const slPoints = (Number.isFinite(v.entry) && Number.isFinite(v.sl)) ? Math.abs(v.entry - v.sl) / pointSize(v.entry) : null;
  const tpPoints = (Number.isFinite(v.entry) && Number.isFinite(v.tp)) ? Math.abs(v.tp - v.entry) / pointSize(v.entry) : null;
  const slTag = $('#sf-sltag');
  if (slTag) slTag.textContent = slPoints === null ? '' : `(${fmtNum(Math.round(slPoints), 0)} poin)`;
  const tpTag = $('#sf-tptag');
  if (tpTag) tpTag.textContent = tpPoints === null ? '' : `(${fmtNum(Math.round(tpPoints), 0)} poin)`;
  // Hint jarak entry dari mark live (poin); tanpa mark, hint statis saja.
  const hint = $('#sf-entry-hint');
  if (hint) {
    const d = (Number.isFinite(v.entry) && mark !== null) ? cryptoPendingDistancePoints(v.entry, mark) : null;
    hint.textContent = d === null
      ? t('formEntryDistHint')
      : `${t('formEntryDistHint')} ${t('sfEntryDistNow', { n: Math.round(d), mark: fmtPrice(mark) })}`;
  }
  // Hitungan utama dari rumus live (js/risk.js): risiko, margin, profit,
  // RR, likuidasi (m = 0,004). Masing-masing '--' bila input belum lengkap.
  const rr = (Number.isFinite(v.entry) && Number.isFinite(v.sl) && Number.isFinite(v.tp)) ? calcRr(v.entry, v.sl, v.tp) : null;
  const risk = ([v.entry, v.sl, v.notional].every((x) => Number.isFinite(x) && x > 0))
    ? calcCryptoRisk({ entry: v.entry, sl: v.sl, notional: v.notional, refBalanceUsd: refBalance })
    : null;
  const margin = calcCryptoMargin(v.notional, v.leverage);
  const profit = (risk && rr !== null && Number.isFinite(rr)) ? risk.riskUsd * rr : null;
  // R103b-fix11: likuidasi CROSS (butuh saldo wallet; qty = notional
  // / entry). Saldo tak diketahui -> "\u2014" + hint, JANGAN tampilkan
  // angka isolated.
  const liqQty = (Number.isFinite(v.notional) && v.notional > 0 && Number.isFinite(v.entry) && v.entry > 0) ? v.notional / v.entry : null;
  const liq = calcCrossLiquidationEstimate(v.direction, v.entry, liqQty, S.binanceWalletBalance);
  const liqHintEl = $('#sf-liqhint');
  if (liqHintEl) liqHintEl.textContent = S.binanceWalletBalance === null ? t('sfLiqHint') : '';
  const set = (id, val, color) => {
    const n = $(id);
    if (!n) return;
    n.textContent = val;
    if (color !== undefined) n.style.color = color;
  };
  const riskVal = $('#sf-riskval');
  if (riskVal) {
    riskVal.textContent = risk === null ? '\u2014' : fmtUsd(risk.riskUsd);
    riskVal.style.color = risk === null ? '' : (risk.riskUsd > refBalance * 0.01 ? 'var(--sell)' : 'var(--buy)');
  }
  const fill = $('#sf-riskfill');
  if (fill) {
    const pct = risk === null ? 0 : Math.min(100, (risk.riskUsd / (refBalance * 0.01)) * 100);
    fill.style.width = `${pct}%`;
    fill.classList.toggle('over', risk !== null && risk.riskUsd > refBalance * 0.01);
  }
  const cap = $('#sf-riskcap');
  if (cap) {
    cap.textContent = risk === null
      ? t('sfRiskCapEmpty', { max: fmtUsd(refBalance * 0.01), bal: fmtUsd(refBalance) })
      : t('sfRiskCap', { max: fmtUsd(refBalance * 0.01), pct: fmtNum((risk.riskUsd / (refBalance * 0.01)) * 100, 1) });
  }
  set('#sf-stat-margin', margin === null ? '\u2014' : fmtUsd(margin));
  set('#sf-stat-profit', profit === null ? '\u2014' : fmtUsd(profit), profit === null ? undefined : 'var(--buy)');
  // Ronde fee-warning: fee pulang-pergi (notional yang diketik) +
  // menang/kalah bersih sesudah fee. Hanya memberi tahu; tidak
  // memengaruhi validasi (collectFormErrors) atau gate submit.
  // Baris "Potensi profit (TP)" di atas tetap BRUTO.
  const fee = calcRoundTripFee(v.notional);
  set('#sf-stat-fee', fee === null ? '\u2014' : fmtUsd(fee));
  const net = (fee !== null && risk !== null) ? calcNetOutcome(risk.riskUsd, rr, fee) : null;
  const feeNoteEl = $('#sf-feenote');
  if (feeNoteEl) feeNoteEl.textContent = net === null ? '' : t('feeNote', { win: (net.netWin >= 0 ? '+' : '') + fmtUsd(net.netWin), loss: fmtUsd(net.netLoss) });
  set('#sf-stat-rr', rr === null ? '\u2014' : (Number.isFinite(rr) ? `1:${fmtNum(rr, 2)}` : '\u2014'));
  set('#sf-stat-liq', liq === null ? '\u2014' : fmtPrice(liq));
  set('#sf-stat-dist', (slPoints === null || tpPoints === null) ? '\u2014' : `${fmtNum(Math.round(slPoints), 0)} / ${fmtNum(Math.round(tpPoints), 0)} poin`);
  // Kuota per pair (maks 2 sinyal terbuka; R10: hanya angka, tanpa teks).
  const quota = $('#sf-quota');
  if (quota) quota.textContent = t('sfQuotaLbl', { pair: v.pair, used: nExcl });
  // Ronde 99: jenis entry DIPILIH trader (Stop/Limit), bukan disimpulkan
  // dari harga live. Catatan menjelaskan arah harga yang dibutuhkan jenis
  // yang dipilih; tanpa entry, catatan tidak ditampilkan.
  const entryNote = $('#sf-entrynote');
  if (entryNote) {
    entryNote.textContent = Number.isFinite(v.entry)
      ? t('entryTypeNote', { type: t(v.entryType === 'stop' ? 'entryStop' : 'entryLimit'), verb: (v.direction === 'BUY') === (v.entryType === 'stop') ? t('entryVerbRise') : t('entryVerbFall'), entry: fmtPrice(v.entry) })
      : '';
  }
  // Notifikasi RR / margin / masa jeda reset (tetap pakai kunci lama).
  const rrNote = $('#sf-rrnote');
  if (rrNote) rrNote.textContent = (rr === null || !Number.isFinite(rr)) ? '' : (rr >= 5 ? t('calcRR5', { rr: fmtNum(rr, 2) }) : t('calcRRN', { rr: fmtNum(rr, 2) }));
  const marginWarn = $('#sf-marginwarn');
  if (marginWarn) marginWarn.textContent = (margin !== null && margin / refBalance > 0.01) ? t('calcMarginWarn') : '';
  const resetWarn = $('#sf-resetwarn');
  if (resetWarn) resetWarn.textContent = inResetCd ? t('resetCooldownWarn', { date: fmtDate(prog.reset_cooldown_until) }) : '';
  // Daftar error tampilan + ok-note + gate tombol (preview: tombol
  // Terbitkan nonaktif saat ada error; handler submit tetap menjadi
  // penjaga kedua bila harga bergerak di antara refresh).
  const errors = collectFormErrors(v, ctx);
  const errList = $('#sf-errors');
  if (errList) {
    // R112: sembunyikan sampai form disentuh / mode edit (lihat
    // sfErrorsShown); errors tetap menggerbang tombol di bawah.
    const showErrors = sfErrorsShown();
    errList.innerHTML = showErrors ? errors.map((e) => `<li>${esc(e.text)}</li>`).join('') : '';
    errList.hidden = !showErrors || errors.length === 0;
  }
  const okNote = $('#sf-oknote');
  if (okNote) okNote.hidden = errors.length > 0 || full || inResetCd;
  const submitBtn = $('#sf-submit');
  if (submitBtn) {
    // R9-6: tombol juga nonaktif bila username trader belum dibuat
    // (banner postUsernameWarn); semua kondisi digabung.
    submitBtn.disabled = full || !S.trader?.username || inResetCd || errors.length > 0;
    submitBtn.title = full ? t('errPairlimit', { pair: v.pair }) : '';
  }
}

// R103b-fix11: ambil saldo wallet Binance pemanggil untuk estimasi
// likuidasi CROSS (cache 5 menit + dedup request berjalan). Gagal
// -> null (tampilan "\u2014" + hint). Dipanggil sekali saat form posting
// dibuka; refreshRiskBox() ulang saat resolve bila form masih tampil.
const BINANCE_BALANCE_TTL_MS = 5 * 60 * 1000;
let binanceBalancePromise = null;
function ensureBinanceBalance() {
  const now = Date.now();
  if (S.binanceWalletBalance !== null && now - S.binanceWalletBalanceAt < BINANCE_BALANCE_TTL_MS) {
    return Promise.resolve(S.binanceWalletBalance);
  }
  if (binanceBalancePromise) return binanceBalancePromise;
  binanceBalancePromise = api.getBinanceAccountBalance().then((b) => {
    binanceBalancePromise = null;
    S.binanceWalletBalance = b ? b.totalWalletBalance : null;
    S.binanceWalletBalanceAt = Date.now();
    if (document.getElementById('sf-stat-liq')) refreshRiskBox();
    return S.binanceWalletBalance;
  });
  return binanceBalancePromise;
}

function bindSignalForm(editing) {
  // R103b-fix11: saldo untuk estimasi likuidasi cross.
  ensureBinanceBalance();
  // R112 (temuan 2): tandai form disentuh pada interaksi yang
  // mengubah nilai (input field, toggle arah/tipe, chip), fase
  // capture supaya penanda terpasang SEBELUM handler refreshRiskBox
  // yang terdaftar sesudahnya. Klik fokus semata tidak menandai.
  const sfForm = $('#sig-form');
  sfForm.addEventListener('input', markSignalFormTouched, true);
  sfForm.addEventListener('click', (e) => {
    if (e.target.closest('#sf-buy, #sf-sell, #sf-stop, #sf-limit, [data-sf-usdt], [data-sf-lev]')) {
      markSignalFormTouched();
    }
  }, true);
  const buyBtn = $('#sf-buy');
  const sellBtn = $('#sf-sell');
  const guideLink = $('#sf-guide-link');
  if (guideLink) guideLink.addEventListener('click', () => openGuideSection('signal'));
  // R9-6: tombol banner username → Trader → Profil (Akun Trader).
  const usernameCta = $('#sf-username-cta');
  if (usernameCta) {
    usernameCta.addEventListener('click', () => {
      S.officeTraderTab = 'profil';
      showView('office-trader');
    });
  }
  const setDir = (dir) => {
    buyBtn.setAttribute('aria-pressed', String(dir === 'BUY'));
    sellBtn.setAttribute('aria-pressed', String(dir === 'SELL'));
    refreshRiskBox();
  };
  buyBtn.addEventListener('click', () => setDir('BUY'));
  sellBtn.addEventListener('click', () => setDir('SELL'));
  // R99: jenis entry Stop/Limit dipilih trader (bukan disimpulkan).
  const stopBtn = $('#sf-stop');
  const limitBtn = $('#sf-limit');
  const setEntryType = (et) => {
    stopBtn.setAttribute('aria-pressed', String(et === 'stop'));
    limitBtn.setAttribute('aria-pressed', String(et === 'limit'));
    refreshRiskBox();
  };
  stopBtn.addEventListener('click', () => setEntryType('stop'));
  limitBtn.addEventListener('click', () => setEntryType('limit'));
  // R102-fix14: chip USDT cepat + chip leverage + slider leverage.
  document.querySelectorAll('#sig-form [data-sf-usdt]').forEach((b) => {
    b.addEventListener('click', () => {
      $('#sf-notional').value = b.dataset.sfUsdt;
      refreshRiskBox();
    });
  });
  document.querySelectorAll('#sig-form [data-sf-lev]').forEach((b) => {
    b.addEventListener('click', () => {
      $('#sf-leverage').value = b.dataset.sfLev;
      refreshRiskBox();
    });
  });
  const levRange = $('#sf-levrange');
  if (levRange) {
    levRange.addEventListener('input', () => {
      $('#sf-leverage').value = levRange.value;
      refreshRiskBox();
    });
  }
  ['sf-pair', 'sf-entry', 'sf-sl', 'sf-tp', 'sf-notional', 'sf-leverage'].forEach((id) => {
    $('#' + id).addEventListener('input', refreshRiskBox);
  });
  bindDropdown('sf-pair'); // R24: klik opsi me-dispatch 'input' → refreshRiskBox
  refreshRiskBox();
  const cancelEdit = $('#sf-cancel-edit');
  if (cancelEdit) {
    // R114: "Batal ubah" kembali ke subtab Sinyal (form edit ada
    // di subtab Posting).
    cancelEdit.addEventListener('click', () => {
      S.editingId = null;
      S.editingVersion = null;
      S.officeTraderTab = 'sinyal';
      renderTraderWork();
    });
  }
  $('#sig-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    // R112: percobaan submit = interaksi; error validasi tampil.
    markSignalFormTouched();
    const errBox = $('#sf-err');
    errBox.textContent = '';
    const v = readSignalForm();
    // Ronde 35: validasi client memakai saldo acuan level (server yang memutuskan).
    const prog = progressOf(S.trader);
    const refBalance = prog && Number(prog.level_ref_balance) > 0 ? Number(prog.level_ref_balance) : START_BALANCE_USD;
    const code = validateCryptoSignal({ ...v, refBalanceUsd: refBalance, prices: S.prices, maxLeverage: registryRow(v.pair)?.max_leverage ?? null, leverageBrackets: registryRow(v.pair)?.leverage_brackets ?? null, bracketsUpdatedAt: registryRow(v.pair)?.brackets_updated_at ?? null });
    // Ronde 59: kode yang sudah ditampilkan di rail Hitungan langsung
    // (#sf-errors) JANGAN diulang di #sf-err: kalimat yang sama dua
    // kali berurutan adalah cacat (prinsip tanpa-teks-berulang, R57).
    // refreshRiskBox() dipanggil ulang supaya pesannya sinkron dengan
    // harga terbaru.
    if (code === 'invalid-order' || code === 'rr' || code === 'risk' || code === 'distance' || code === 'minnotional' || code === 'leverage' || code === 'maxleverage' || code === 'brackets' || code === 'entrytype') {
      refreshRiskBox();
      return;
    }
    if (code === 'pair') { errBox.textContent = t('errPair'); return; }
    if (code === 'invalid') { errBox.textContent = t('errInvalid'); return; }
    const btn = $('#sf-submit');
    if (!setBtnBusy(btn, true)) return;
    try {
      let res;
      if (editing) {
        res = await api.updateSignal({ id: editing.id, ...v, version: S.editingVersion });
      } else {
        res = await api.createSignal(v);
      }
      if (!res.ok) {
        errBox.textContent = rpcErrorMessage(res);
        if (res.code === 'conflict') {
          // Data basi — muat ulang agar versi terbaru tampil.
          S.editingId = null;
          S.editingVersion = null;
          S.officeTraderTab = 'sinyal';
          await renderTraderWork();
        }
        return;
      }
      toast(editing ? t('toastUpdated') : t('toastPosted'));
      S.editingId = null;
      S.editingVersion = null;
      // R114: sesudah posting/edit berhasil pindah ke subtab Sinyal
      // supaya sinyalnya langsung terlihat.
      S.officeTraderTab = 'sinyal';
      invalidateAllSignals();
      await refreshIdentity();
      if (editing) {
        // Ronde 103b-fix6 (D5): kartu Beranda bisa menampilkan teks
        // status salinan yang basi satu render sesudah edit, karena
        // S.myCopies tidak di-refresh di sini. Muat ulang dulu
        // supaya status langsung terbaru. Gagal refresh diabaikan
        // (tampilan lama tetap tampil, tanpa toast galat baru).
        try {
          const rows = await api.listMyCopies(S.user.id);
          setMyCopies(rows);
        } catch (e) { /* abaikan */ }
      }
      await renderTraderWork();
      await renderHome();
    } catch (err) {
      showNetErr(errBox);
    } finally {
      setBtnBusy(btn, false);
      refreshRiskBox();
    }
  });
}

function startEditSignal(sig) {
  // R9-4: pertahanan lapis kedua — tombol Ubah sudah disembunyikan untuk
  // sinyal yang dibagikan, tapi jangan buka form edit bila dipanggil langsung
  // (mis. DOM basi). Server juga menolak simpan (update_signal 'shared').
  if (sig.shared_at) {
    toast(t('errShared'), true);
    return;
  }
  S.editingId = sig.id;
  S.editingVersion = sig.version;
  // R114: form edit ada di subtab Posting.
  S.officeTraderTab = 'posting';
  showView('office-trader');
  setTimeout(() => {
    const form = $('#sig-form');
    if (form) form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 50);
}


// ------------------------------------------------------- form username ---
// D05: satu komponen untuk kedua peran (prototipe usernameFormHTML):
// input + cek ketersediaan debounce 250 ms + langkah konfirmasi
// ("Ya, ubah/tetapkan username" + "Kembali") sebelum menyimpan.
// Validasi + cooldown 1x/bulan ditegakkan server-side (RPC check_username
// / setup_trader_identity / set_follower_username, sql/13); klien hanya
// menampilkan hasil server.
function usernameStatusMsg(res) {
  if (!res) return '';
  if (res.ok) return { txt: t('usernameAvailable'), cls: 'ok' };
  if (res.code === 'cooldown') return { txt: res.message || t('usernameCheckCooldown', { date: '—' }), cls: 'bad' };
  const map = { format: 'usernameCheckFormat', banned: 'usernameCheckBanned', reserved: 'usernameCheckReserved', taken: 'usernameCheckTaken', empty: 'usernameCheckEmpty' };
  return { txt: t(map[res.code] || 'usernameCheckEmpty'), cls: 'bad' };
}
// R12/F3: tombol submit username hanya aktif bila (a) cek ketersediaan
// lolos DAN (b) draft BERBEDA dari username saat ini. Sebelumnya hanya
// (a) — mengembalikan field ke username saat ini (yang lolos cek karena
// bukan milik orang lain) tetap mengaktifkan tombol padahal tidak ada
// perubahan untuk disubmit.
function usernameCanSubmit(kind) {
  const ui = S.usernameUI[kind];
  if (!ui || !ui.res || !ui.res.ok) return false;
  const cur = kind === 'trader' ? (S.trader?.username || '') : (S.profile?.username || '');
  return (ui.draft || '') !== cur;
}
// Ronde 68 (Arah C): cek format username client-side untuk centang
// aturan (cermin regex server sql/13:
// ^[A-Za-z0-9_][A-Za-z0-9_.]{2,29}$). len = panjang 3-30; chars =
// karakter diizinkan + tanpa titik di awal. Kedua centang hijau berarti
// lolos cek format server. Draft kosong = kedua centang netral.
function usernameFormatChecks(v) {
  const s = String(v || '');
  return {
    len: s.length >= 3 && s.length <= 30,
    chars: /^[A-Za-z0-9_][A-Za-z0-9_.]*$/.test(s),
  };
}
function usernameFormHtml(kind, opts = {}) {
  const ui = S.usernameUI[kind];
  const isTrader = kind === 'trader';
  const set = isTrader ? !!S.trader : !!(S.profile && S.profile.username);
  const cur = isTrader ? (S.trader?.username || '') : (S.profile?.username || '');
  if (!ui.draft && set) { ui.draft = cur; }
  const warn = isTrader ? t('usernameWarnTrader') : t('usernameWarnFollower');
  // R28: peringatan "wajib dibuat" hanya bila username BELUM ada. Bila
  // sudah ada (form ubah), peringatan itu sudah tidak berlaku.
  // Ronde 68: cabang kosong Trader (Arah C) menyembunyikan peringatan ini
  // (opts.hideWarn), karena warnbar di atas sudah menyatakan syarat sekali;
  // tanpa pengulangan.
  const note = (set || opts.hideWarn) ? '' : `<div class="risk-note"><span>${esc(warn)}</span></div>`;
  if (ui.pending) {
    return note + `<p class="lead-sm"><b>@${esc(ui.pending)}</b> — ${esc(set ? t('usernameChangeTo') : t('usernameSetTo'))}</p>`
      + `<div class="detail-actions"><button type="button" class="btn primary" data-uconfirm="${kind}">${esc(set ? t('usernameYesChange') : t('usernameYesSet'))}</button><button type="button" class="btn compact" data-uback="${kind}">${esc(t('back'))}</button></div>`;
  }
  const st = usernameStatusMsg(ui.res);
  // Ronde 68 (Arah C): baris hint diganti dua centang aturan format
  // (pola .pw-rules form reset R63); baris status server tetap ada.
  const fc = usernameFormatChecks(ui.draft || '');
  const rules = opts.checks
    ? `<ul class="pw-rules"><li data-uname-rule="len"${fc.len ? ' class="ok"' : ''}><span class="rule-dot"></span><span>${esc(t('usernameRuleLen'))}</span></li><li data-uname-rule="chars"${fc.chars ? ' class="ok"' : ''}><span class="rule-dot"></span><span>${esc(t('usernameRuleChars'))}</span></li></ul>`
    : `<div class="hint">${esc(t('usernameHint'))}</div>`;
  return note + `<form class="wal-panel" data-username-form="${kind}" novalidate><div class="field"><label for="uname-${kind}">${esc(isTrader ? t('usernameTraderLbl') : t('usernameFollowerLbl'))}</label><input id="uname-${kind}" data-username-input="${kind}" maxlength="30" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(ui.draft || '')}">${rules}<div class="hint${st.cls ? ' ' + st.cls : ''}" data-username-status="${kind}">${esc(st.txt)}</div></div>`
    + `<div class="form-err" data-username-err="${kind}" role="alert"></div><div class="detail-actions"><button type="submit" class="btn primary" data-username-submit="${kind}"${usernameCanSubmit(kind) ? '' : ' disabled'}>${esc(set ? t('usernameChangeBtn') : t('usernameCreateBtn'))}</button></div></form>`;
}
function paintUsernameStatus(kind, root = document) {
  const ui = S.usernameUI[kind];
  const st = usernameStatusMsg(ui.res);
  const el = root.querySelector(`[data-username-status="${kind}"]`);
  if (el) {
    el.textContent = st.txt;
    el.classList.remove('ok', 'bad');
    if (st.cls) el.classList.add(st.cls);
  }
  const b = root.querySelector(`[data-username-submit="${kind}"]`);
  if (b) b.disabled = !usernameCanSubmit(kind);
  // Ronde 68 (Arah C): perbarui centang aturan format dari draft
  // (client-side, tanpa menunggu cek server). No-op bila form ini tidak
  // punya baris centang (alur lain: Akun, follower).
  const fc = usernameFormatChecks(ui.draft || '');
  const lenEl = root.querySelector('[data-uname-rule="len"]');
  if (lenEl) lenEl.classList.toggle('ok', fc.len);
  const chEl = root.querySelector('[data-uname-rule="chars"]');
  if (chEl) chEl.classList.toggle('ok', fc.chars);
}
function bindUsernameForm(root, kind, onDone) {
  const ui = S.usernameUI[kind];
  const input = root.querySelector(`[data-username-input="${kind}"]`);
  if (input) {
    input.addEventListener('input', () => {
      const v = input.value.trim().replace(/^@+/, '');
      ui.draft = v;
      ui.res = null;
      paintUsernameStatus(kind, root);
      clearTimeout(ui.timer);
      if (!v) return;
      // R28: nama yang sama dengan username saat ini TIDAK dicek
      // ketersediaannya — server memang menjawab "tersedia" untuk nama
      // sendiri (taken check mengecualikan diri), tapi menampilkan itu
      // menyesatkan: tidak ada yang berubah untuk diubah. Status dibiarkan
      // kosong dan tombol tetap nonaktif (usernameCanSubmit).
      const cur = kind === 'trader' ? (S.trader?.username || '') : (S.profile?.username || '');
      if (v === cur) return;
      ui.timer = setTimeout(async () => {
        try {
          const r = await api.checkUsername(kind, v);
          if (ui.draft !== v) return;
          ui.res = r;
        } catch (e) {
          ui.res = null;
        }
        paintUsernameStatus(kind, root);
      }, 250);
    });
  }
  const form = root.querySelector(`[data-username-form="${kind}"]`);
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!ui.draft) return;
      // R28: jangan tampilkan langkah konfirmasi untuk nama yang sama
      // dengan username saat ini (tombol sudah nonaktif, ini jaring
      // pengaman bila form tersubmit lewat jalan lain).
      const cur = kind === 'trader' ? (S.trader?.username || '') : (S.profile?.username || '');
      if (ui.draft === cur) return;
      const submitBtn = form.querySelector('button[type="submit"]');
      if (!setBtnBusy(submitBtn, true)) return;
      try {
        const r = await api.checkUsername(kind, ui.draft);
        if (!r.ok) {
          ui.res = r;
          paintUsernameStatus(kind, root);
          const er = root.querySelector(`[data-username-err="${kind}"]`);
          if (er) er.textContent = usernameStatusMsg(r).txt;
          return;
        }
        ui.pending = r.value || ui.draft;
        onDone();
      } catch (err) {
        toastNetwork();
      } finally {
        setBtnBusy(submitBtn, false);
      }
    });
  }
  const confirmBtn = root.querySelector(`[data-uconfirm="${kind}"]`);
  if (confirmBtn) {
    confirmBtn.addEventListener('click', async () => {
      const value = ui.pending;
      ui.pending = null;
      if (!setBtnBusy(confirmBtn, true)) return;
      try {
        let res;
        if (kind === 'trader') {
          // Ronde 68 (Arah C): field nama tampilan dihapus dari halaman
          // Trader (user 2026-11-28: ubah nama sudah ada di menu Akun).
          // Ronde 70 (user 2026-11-28): nama tampilan trader = username
          // trader, BUKAN nama profil. TANPA perubahan server.
          const displayName = value;
          res = await api.setupTraderIdentity(value, displayName);
        } else {
          res = await api.setFollowerUsername(value);
        }
        if (!res.ok) {
          toast(rpcErrorMessage(res), true);
          onDone();
          return;
        }
        ui.draft = '';
        ui.res = null;
        toast(t('usernameSet') + '@' + value);
        await refreshIdentity();
        onDone();
      } catch (err) {
        toastNetwork();
        onDone();
      } finally {
        setBtnBusy(confirmBtn, false);
      }
    });
  }
  const backBtn = root.querySelector(`[data-uback="${kind}"]`);
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      ui.pending = null;
      onDone();
    });
  }
}

// ------------------------------------------- Trader & Follower (R38) ---
// R38: Ruang Kerja dipecah jadi dua menu (Trader + Follower) —
// role-toggle dihapus; tiap menu merender cabangnya sendiri.
async function renderTraderWork() {
  const body = $('#trader-work-body');
  if (!body) return;
  if (!S.trader) {
    // D04: belum ada identitas trader — tampilkan banner + form penyiapan
    // username (komponen D05). Ronde 68 (Arah C): kartu sempit di tengah,
    // hanya field username. Field nama tampilan dihapus (ubah nama sudah
    // ada di menu Akun) dan banner merah muda dihapus (warnbar di atas
    // sudah menyatakan syarat sekali).
    body.innerHTML = `<div class="warnbar" role="alert">${esc(t('officeNeedUsernameBanner'))}</div>`
      + `<div class="subcard narrow-card" style="margin-top:14px;"><h3>${esc(t('officeIdentityTitle'))}</h3>`
      // R11/D3: pembungkus LUAR sengaja <div>, bukan <form> — usernameFormHtml
      // me-render <form> sendiri; form bersarang dibuang parser HTML sehingga
      // tombol "Buat username" dulu mati (submit native ke /?).
      + `<div id="id-username-wrap">${usernameFormHtml('trader', { hideWarn: true, checks: true })}</div></div>`;
    bindUsernameForm(body, 'trader', () => renderTraderWork());
    return;
  }
  await renderOfficeTrader(body);
}

async function renderFollowerWork() {
  const body = $('#follower-work-body');
  if (!body) return;
  await renderOfficeFollower(body);
}

function traderIdentityCardHtml() {
  const tr = S.trader;
  const p = progressOf(tr);
  const level = levelOfProgress(p);
  const username = tr.username ? '@' + tr.username : '—';
  const price = tr.subscription_price_usd;
  const subLabel = price !== null && price !== undefined && Number(price) > 0
    ? `${esc(t('subscribe'))} ${esc(fmtUsdtPrice(price))}${esc(t('perMonth'))}` : esc(t('profFree'));
  const draftDel = !!S.photoDraft.trader;
  const uploadDraft = !!S.photoUploadDraft.trader;
  const avUrl = draftDel ? null : (S.photoUploadPreview.trader || tr.trader_avatar_url);
  return `<div class="card">
    <div class="board-top">
      ${avatarImg(username, tr.profile_id, avUrl, 'avatar-md')}
      <div style="min-width:0; flex:1;">
        <div style="font-weight:800; font-size:16px;">${esc(username)}${verifiedBadge(level)}${demoBadge(tr.profile_id)}</div>
        <div style="font-size:13px; color:var(--muted);">Level ${level} · ${esc(levelName(level, getLang()))} · ${subLabel}</div>
      </div>
      <button class="iconbtn" id="trader-share-btn" type="button" aria-label="${esc(t('shareTrader'))}">${ICONS.share}</button>
      <input type="file" id="trader-photo-input" accept="image/jpeg,image/png,image/webp,image/gif" hidden />
      <label class="iconbtn" for="trader-photo-input" title="${esc(t('photoChangeTrader'))}" style="cursor:pointer;">${ICONS.camera}</label>
      ${avUrl && !uploadDraft ? `<button class="iconbtn trashbtn" id="trader-photo-del" type="button" aria-label="${esc(t('photoRemoveTrader'))}" title="${esc(t('photoRemoveTrader'))}">${ICONS.trash}</button>` : ''}
    </div>
    ${draftDel || uploadDraft ? `<div class="avatar-edit">
      ${draftDel ? `<span class="note">${esc(t('photoRemoveDraft'))}</span>` : ''}
      <button class="btn primary compact" id="trader-photo-done" type="button">${esc(t('doneBtn'))}</button><button class="btn compact" id="trader-photo-cancel" type="button">${esc(t('cancel'))}</button>
    </div>` : ''}
  </div>`;
}

function avatarImg(name, id, url, sizeCls) {
  if (url) return `<img class="avatar ${sizeCls}" src="${esc(url)}" alt="" style="object-fit:cover;" />`;
  return avatarHtml(name, id, sizeCls);
}
// B3-06: pilih foto hanya men-stage draft (pratinjau) — foto baru
// diterapkan HANYA saat pengguna menekan "Selesai", seperti alur hapus
// foto dan seperti prototipe (memilih foto yang salah masih bisa dibatalkan).
function bindPhotoInput(inputId, target) {
  const input = document.getElementById(inputId);
  if (!input) return;
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast(t('photoError'), true); input.value = ''; return; }
    if (S.photoUploadPreview[target]) URL.revokeObjectURL(S.photoUploadPreview[target]);
    S.photoUploadDraft[target] = file;
    S.photoUploadPreview[target] = URL.createObjectURL(file);
    S.photoDraft[target] = false; // foto baru membatalkan draft hapus
    if (S.view === 'office-trader') renderOfficeTraderTab();
    if (S.view === 'profile') renderProfile();
    input.value = '';
  });
}

// A-01: muat ulang daftar trader agar foto baru/hapus foto langsung tampil
// di feed, Cari, dan Peringkat (bukan hanya di Profil/Ruang Kerja).
async function refreshTraders() {
  try { S.traders = await api.listTraders(); } catch (e) { /* abaikan */ }
}

async function renderOfficeTrader(box) {
  // Ronde 94: tampilkan skeleton bila badan masih kosong (buka pertama;
  // konten lama tetap tampil bila sudah ada, tanpa kedip).
  if (!box.innerHTML.trim()) box.innerHTML = skelOfficeTraderHtml();
  try {
    const [mySigs] = await Promise.all([
      api.listMySignals(S.user.id),
      ensureAllSignals(),
    ]);
    S.mySignals = mySigs;
  } catch (e) {
    box.innerHTML = emptyNetErrHtml();
    return;
  }
  const editing = S.editingId
    ? S.mySignals.find((s) => s.id === S.editingId) || null
    : null;
  // Kartu identitas + saldo/level HANYA di sub-tab Profil (prototipe).
  // R114: form posting subtab sendiri "Posting" sebelum Sinyal.
  let html = `<div class="subtabs" role="tablist">
    <button class="subtab" role="tab" data-otab="posting" aria-selected="${S.officeTraderTab === 'posting'}">${esc(t('profTabPosting'))}</button>
    <button class="subtab" role="tab" data-otab="sinyal" aria-selected="${S.officeTraderTab === 'sinyal'}">${esc(t('profTabSignals'))}</button>
    <button class="subtab" role="tab" data-otab="profil" aria-selected="${S.officeTraderTab === 'profil'}">${esc(t('profTabProfile'))}</button>
    <button class="subtab" role="tab" data-otab="statistik" aria-selected="${S.officeTraderTab === 'statistik'}">${esc(t('profTabStats'))}</button>
  </div><div id="office-trader-body"></div>`;
  box.innerHTML = html;
  $$('[data-otab]', box).forEach((b) => {
    b.addEventListener('click', () => {
      S.officeTraderTab = b.dataset.otab;
      renderOfficeTraderTab();
      enterAnim($('#office-trader-body'));
    });
  });
  renderOfficeTraderTab(editing);
}
function renderOfficeTraderTab(editing = null) {
  const box = $('#office-trader-body');
  if (!box) return;
  // Perbarui aria-selected subtab.
  $$('[data-otab]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.otab === S.officeTraderTab)));
  if (S.officeTraderTab === 'posting') {
    // R114: form posting (termasuk mode edit) pindah utuh dari
    // subtab Sinyal; perilaku form tidak berubah.
    const ed = editing !== null ? editing : (S.editingId ? S.mySignals.find((s) => s.id === S.editingId) || null : null);
    box.innerHTML = signalFormHtml(ed);
    bindSignalForm(ed);
    if (S.adminRole) $$('input, select, textarea, button', box).forEach((el) => { el.disabled = true; });
    return;
  }
  if (S.officeTraderTab === 'statistik') {
    const st = statsForTrader(S.user.id);
    const resetRow = (k, v) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:8px 0;border-bottom:1px solid var(--line);"><span style="color:var(--muted);">${esc(k)}</span><b>${esc(v)}</b></div>`;
    // Ronde 35: kartu Reset statistik — data live dari trader_progress.
    // _addMonth mengikuti prototipe (jepit ke hari terakhir bulan).
    const addMonth = (d) => { const e = new Date(d); const day = e.getDate(); e.setDate(1); e.setMonth(e.getMonth() + 1); e.setDate(Math.min(day, new Date(e.getFullYear(), e.getMonth() + 1, 0).getDate())); return e; };
    const rprog = progressOf(S.trader);
    const rLast = rprog?.last_reset_at ? new Date(rprog.last_reset_at) : null;
    const rCdUntil = rprog?.reset_cooldown_until ? new Date(rprog.reset_cooldown_until) : null;
    const rInCd = !!(rCdUntil && rCdUntil.getTime() > Date.now());
    const rNext = rLast ? addMonth(rLast) : null;
    const rIsDemo = !!S.trader?.is_demo;
    const rCanReset = !S.adminRole && !rInCd && (rIsDemo || !rLast || (rNext && Date.now() >= rNext.getTime()));
    const rNextTxt = rCanReset ? t('resetNow') : (rNext ? fmtDate(rNext.toISOString()) : t('resetNow'));
    // R105: Statistik satu kolom, urutan: grafik, Statistik Saya,
    // per bulan, per pair, Reset (pindah dari subtab Profil).
    box.innerHTML = `<div>`
      + chartCardHtml(st, 'office')
      + statsSectionHtml(st, 'officeStatsTitle', null)
      + monthTableHtml(st.months, 'office')
      + pairTableHtml(st)
      + `<div class="subcard" style="margin-top:14px;">
          <h3>${esc(t('resetTitle'))}</h3>
          <p>${esc(t('resetDesc'))}</p>
          ${resetRow(t('resetRule'), t('resetOnceMonth'))}
          ${resetRow(t('resetLast'), rLast ? fmtDate(rLast.toISOString()) : '—')}
          ${resetRow(t('resetNext'), rNextTxt)}
          ${rInCd ? `<p class="note" style="color:var(--sell);">${esc(t('resetInCooldown', { date: fmtDate(rCdUntil.toISOString()) }))}</p>` : ''}
          <div style="margin-top:12px;"><button class="btn primary compact" type="button" id="reset-btn"${rCanReset ? '' : ' disabled'}>${esc(t('resetBtn'))}</button></div>
          ${(!rCanReset && !rInCd) ? `<p class="note">${esc(t('resetNotYet'))}</p>` : ''}
        </div>`
      + `</div>`;
    // Ronde 35: reset butuh dialog konfirmasi (tindakan destruktif).
    const resetBtn = $('#reset-btn');
    if (resetBtn) {
      resetBtn.addEventListener('click', async () => {
        const yes = await confirmDialog(t('recoveryConfirmTitle'), t('resetConfirmBody'), t('recoveryConfirmYes'));
        if (!yes) return;
        if (!setBtnBusy(resetBtn, true)) return;
        try {
          const res = await api.resetTraderStats();
          if (!res.ok) { toast(rpcErrorMessage(res), true); return; }
          toast(t('toastResetDone', { n: res.deleted ?? 0, subs: res.paused ?? 0 }));
          invalidateAllSignals();
          await refreshIdentity();
          await renderTraderWork();
        } catch (err) {
          toastNetwork();
        } finally {
          setBtnBusy(resetBtn, false);
        }
      });
    }
    bindMonthYear('office', () => renderOfficeTraderTab());
    bindChartYear('office', () => renderOfficeTraderTab(), chartYearPoints(st));
    updateBoardScrollHints(box);
    return;
  }
  if (S.officeTraderTab === 'profil') {
    const tr = S.trader;
    // R106: Profil satu kolom, urutan: identitas, Saldo,
    // Langganan (dulu .cols dua kolom: kiri identitas, kanan
    // Saldo + Langganan).
    box.innerHTML = `<div>`
      + traderIdentityCardHtml()
      + balanceCardHtml()
      // R113: submenu Skor tepat di bawah kartu Saldo, sebelum Langganan.
      + scoreSubmenuHtml(S.user.id, true, levelOfProgress(progressOf(tr)))
      + `<div class="subcard"><h3>${esc(t('officeTraderTabSubs'))}</h3>`
      + `<div id="subs-price-slot">${skelPriceHtml()}</div>`
      + `<div id="subs-list">${skelSubsHtml()}</div></div>`
      + `</div>`;
    loadScoreSubmenu(box);
    loadSubscriptionPriceForm(box, levelOfProgress(progressOf(tr)));
    loadSubscribers(box);
    bindPhotoInput('trader-photo-input', 'trader');
    const trShare = $('#trader-share-btn');
    if (trShare) {
      // R9-5 (B-05): bagikan kartu PNG portofolio (dulu hanya teks).
      trShare.addEventListener('click', () => shareBusy(trShare, () => downloadPortfolioCard(tr)));
    }
    const trDel = $('#trader-photo-del');
    if (trDel) {
      trDel.addEventListener('click', () => {
        S.photoDraft.trader = true;
        renderOfficeTraderTab();
      });
    }
    const trDone = $('#trader-photo-done');
    if (trDone) {
      trDone.addEventListener('click', async () => {
        if (!setBtnBusy(trDone, true)) return;
        try {
          if (S.photoUploadDraft.trader) {
            // Terapkan foto yang di-stage (hapus file lama setelah
            // unggahan baru berhasil — A-05).
            const oldUrl = S.trader?.trader_avatar_url || null;
            await api.uploadAvatar(S.photoUploadDraft.trader, S.user.id, { target: 'trader', oldUrl });
            S.photoUploadDraft.trader = null;
            if (S.photoUploadPreview.trader) { URL.revokeObjectURL(S.photoUploadPreview.trader); S.photoUploadPreview.trader = ''; }
            toast(t('photoUploaded'));
          } else if (S.photoDraft.trader) {
            await api.deleteAvatar(S.user.id, { target: 'trader' });
            S.photoDraft.trader = false;
            toast(t('photoRemoveTrader'));
          }
          await refreshIdentity();
          await refreshTraders(); // A-01: foto baru tampil di feed/Cari/Peringkat
          renderOfficeTraderTab();
        } catch (e) {
          toast(t('photoError'), true);
        } finally {
          setBtnBusy(trDone, false);
        }
      });
    }
    // A-04: draft (upload maupun hapus) bisa dibatalkan.
    const trCancel = $('#trader-photo-cancel');
    if (trCancel) {
      trCancel.addEventListener('click', () => {
        if (S.photoUploadPreview.trader) { URL.revokeObjectURL(S.photoUploadPreview.trader); S.photoUploadPreview.trader = ''; }
        S.photoUploadDraft.trader = null;
        S.photoDraft.trader = false;
        renderOfficeTraderTab();
      });
    }
    const balGuide = $('#bal-guide-link');
    if (balGuide) balGuide.addEventListener('click', () => openGuideSection('level'));
    updateBoardScrollHints(box);
    return;
  }
  const openCount = S.mySignals.filter((s) => s.status === 'PENDING' || s.status === 'AKTIF').length;
  const doneCount = S.mySignals.filter((s) => ['WIN', 'LOSS', 'CANCELLED', 'EXPIRED'].includes(s.status)).length; // B2-07: hanya WIN/LOSS (daftar Riwayat tidak menampilkan CANCELLED/EXPIRED); Ronde 84: Riwayat diperluas ke CANCELLED/EXPIRED
  const lastPost = S.mySignals.length
    ? S.mySignals.reduce((a, b) => (new Date(a.created_at) > new Date(b.created_at) ? a : b))
    : null;
  const daysSincePost = lastPost ? Math.floor((Date.now() - new Date(lastPost.created_at).getTime()) / 86400000) : null;
  const lastPostTxt = !lastPost ? t('lastPostNever')
    : (daysSincePost === 0 ? t('lastPostToday') : t('lastPostDays', { n: daysSincePost }));
  const inactWarnHtml = daysSincePost !== null && daysSincePost >= 23
    ? ` <span class="inact-warn">${esc(t('inactWarn', { d: 30 - daysSincePost }))}</span>` : '';
  const chip = (val, label, n) => `<button class="chip" type="button" data-olist="${val}" aria-pressed="${S.officeTab === val}">${esc(label)}${n !== undefined ? ` (${n})` : ''}</button>`;
  // R114: subtab Sinyal tinggal daftar sinyal trader; form posting
  // ada di subtab Posting.
  let html = `<h2 style="font-size:16px; margin: 6px 0 10px;">${esc(t('officeMySignalsTitle'))}</h2>`;
  html += `<p class="sub">${esc(t('lastPostLabel'))}: ${esc(lastPostTxt)}${inactWarnHtml}</p>`;
  html += `<div class="pfilters">${chip('ALL', t('pfAll', { n: openCount }))}${chip('PENDING', t('pfPending'))}${chip('AKTIF', t('pfActive'))}<button class="chip hist-tab" type="button" data-olist="HISTORY" aria-pressed="${S.officeTab === 'HISTORY'}">${esc(t('tabHistory'))} (${doneCount})</button></div>`;
  html += `<div id="office-list"><div class="feed-grid">${skelSignalCardsHtml(2)}</div></div>`;
  box.innerHTML = html;
  $$('#office-trader-body [data-olist]').forEach((b) => {
    b.addEventListener('click', () => {
      S.officeTab = b.dataset.olist;
      $$('#office-trader-body [data-olist]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.olist === S.officeTab)));
      renderOfficeList();
    });
  });
  renderOfficeList();
}

async function renderOfficeList() {
  const list = $('#office-list');
  if (!list) return;
  try {
    S.mySignals = await api.listMySignals(S.user.id);
  } catch (e) {
    list.innerHTML = emptyNetErrHtml();
    return;
  }
  paintOfficeList();
}
// R104g: render daftar "Sinyal saya" dari cache (tanpa fetch), cermin
// renderHomeList / renderTraderProfileBody. Dipakai poll harga 1 menit
// (refreshVisibleSignalLists); semua pemanggil lama tetap memakai
// renderOfficeList di atas, perilakunya tidak berubah.
function paintOfficeList() {
  const list = $('#office-list');
  if (!list) return;
  const filtered = S.mySignals.filter((s) => {
    if (S.officeTab === 'PENDING') return s.status === 'PENDING';
    if (S.officeTab === 'AKTIF') return s.status === 'AKTIF';
    if (S.officeTab === 'HISTORY') return ['WIN', 'LOSS', 'CANCELLED', 'EXPIRED'].includes(s.status); // Ronde 84
    return s.status === 'PENDING' || s.status === 'AKTIF'; // ALL = sinyal terbuka
  });
  if (S.officeTab === 'HISTORY') {
    // Riwayat sebagai jurnal (tanpa judul tambahan) + chip rentang tanggal.
    const range = S.officeRange;
    const sorted = filtered.slice().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    const shown = sorted.filter((s) => withinHistRange(s.closed_at || s.created_at, range, S.officeCustom));
    list.innerHTML = `<div class="pfilters"><button class="chip" type="button" data-orng="ALL" aria-pressed="${range === 'ALL'}">${esc(t('rangeAll'))}</button>${dateFilterBarHtml('office')}</div>`
      + (shown.length
        ? `<div class="hist journal-scroll tall" tabindex="0">` + shown.map((s) => journalRowHtml(s, { mine: true })).join('') + `</div>`
        : `<div class="empty"><strong>${esc(range === 'ALL' ? t('officeEmptyHistory') : t('histEmptyRange'))}</strong></div>`);
    $$('[data-orng]', list).forEach((b) => {
      b.addEventListener('click', () => {
        S.officeRange = b.dataset.orng;
        renderOfficeList();
      });
    });
    bindDateFilter(list, 'office', () => renderOfficeList());
    bindJournalRows(list);
    return;
  }
  if (filtered.length === 0) {
    // D44: kosong tanpa sinyal sama sekali -> officeNoSignals; ada sinyal
    // tapi tidak ada yang terbuka -> officeNoOpenSignals; ada sinyal terbuka
    // tapi tidak cocok filter -> profNoFilter.
    const anyOpen = S.mySignals.some((s) => s.status === 'PENDING' || s.status === 'AKTIF');
    const emptyKey = S.mySignals.length === 0 ? 'officeNoSignals'
      : !anyOpen ? 'officeNoOpenSignals' : 'profNoFilter';
    list.innerHTML = `<div class="empty"><strong>${t(emptyKey)}</strong></div>`;
    return;
  }
  // R20: feed Trader 2 kolom di web (seperti Beranda) — bungkus
  // .feed-grid; Riwayat (jurnal) tidak disentuh.
  list.innerHTML = `<div class="feed-grid">` + filtered.map(signalCardHtml).join('') + `</div>`;
  bindSignalCards(list);
}

// ---------------------------------------------------------- Follower ---
async function renderOfficeFollower(box) {
  // Ronde 94: tampilkan skeleton bila badan masih kosong (buka pertama;
  // konten lama tetap tampil bila sudah ada, tanpa kedip).
  if (!box.innerHTML.trim()) box.innerHTML = skelOfficeFollowerHtml();
  try {
    const [follows, copies, subs] = await Promise.all([
      api.listMyFollows(S.user.id),
      api.listMyCopies(S.user.id),
      api.listMySubscriptions(S.user.id),
      api.listTraders().then((rows) => { S.traders = rows; }).catch(() => {}),
      ensureAllSignals(),
    ]);
    S.myFollows = follows;
    S.myCopies = copies;
    S.mySubs = subs;
  } catch (e) {
    box.innerHTML = emptyNetErrHtml();
    return;
  }
  // Ronde 39: ruang kerja follower jadi 2 sub-menu (gaya tab Ruang Kerja
  // Trader): Sinyal (default) + Hubungkan Akun.
  // Tab Jurnal sudah dihapus Ronde 36 - tidak kembali.
  // R102: tambah sub-menu ketiga, Binance (referral + Hubungkan).
  // R114: salinan aktif subtab sendiri "Salinan" sesudah Sinyal
  // (perintah user; membalik R102-fix2 yang menempelkannya di Sinyal).
  const html = `<div class="subtabs" role="tablist">
    <button class="subtab" role="tab" data-ftab="signals" aria-selected="${S.followerTab === 'signals'}">${esc(t('profTabSignals'))}</button>
    <button class="subtab" role="tab" data-ftab="copies" aria-selected="${S.followerTab === 'copies'}">${esc(t('profTabCopies'))}</button>
    <button class="subtab" role="tab" data-ftab="auto" aria-selected="${S.followerTab === 'auto'}">${esc(t('acTab'))}</button>
    <button class="subtab" role="tab" data-ftab="binance" aria-selected="${S.followerTab === 'binance'}">${esc(t('officeBinanceTab'))}</button>
  </div><div id="office-follower-body"></div>`;
  box.innerHTML = html;
  $$('[data-ftab]', box).forEach((b) => {
    b.addEventListener('click', () => {
      S.followerTab = b.dataset.ftab;
      renderOfficeFollowerTab();
      // R173: tab async (Auto Salin, Hubungkan Akun) tidak di-fade
      // saat klik, fade itu menenggelamkan skeleton memuat.
      // Animasi masuknya dipasang render tab sesudah data datang.
      if (S.followerTab !== 'auto' && S.followerTab !== 'binance') {
        enterAnim($('#office-follower-body'));
      }
    });
  });
  renderOfficeFollowerTab();
}
function renderOfficeFollowerTab() {
  const box = $('#office-follower-body');
  if (!box) return;
  // Perbarui aria-selected subtab.
  $$('[data-ftab]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.ftab === S.followerTab)));
  const followedIds = new Set(S.myFollows.map((x) => x.trader_id));
  const followedSignals = S.allSignals
    .filter((s) => followedIds.has(s.trader_id))
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  if (S.followerTab === 'binance') {
    // R102: sub-tab Binance - kartu referral + Hubungkan Binance
    // (Vault, testnet-only). Dialog Salin R103a: salinan tercatat;
    // order ke Binance dikirim otomatis sejak R103b.
    renderBinanceTab(box);
    return;
  }
  if (S.followerTab === 'auto') {
    // R104c: sub-tab Auto Salin - daftar "Langganan kamu" + log
    // sinyal dilewati. Data dimuat segar tiap buka tab.
    renderAutoCopyTab(box);
    return;
  }
  if (S.followerTab === 'copies') {
    // R114: subtab Salinan - jurnal salinan aktif. R116: riwayat
    // salinan selesai pindah ke sini dari chip Riwayat tab Sinyal
    // (keputusan user: riwayat sinyal diikuti tidak perlu, yang
    // perlu riwayat sinyal yang disalin). Chip Salinan aktif /
    // Riwayat; isi kedua daftar sama persis seperti sebelumnya,
    // salinan 'revoked' hanya di Riwayat (R103b Q3), baris jurnal
    // menerima objek copy penuh untuk status order + label dicabut.
    const activeCopies = S.myCopies
      .map((c) => ({ sig: one(c.signals) || c.signal_snapshot, copy: c, copyId: c.id, copyStatus: c.status, copyCreatedAt: c.created_at }))
      .filter((x) => x.sig && x.copy.status !== 'revoked' && (x.sig.status === 'PENDING' || x.sig.status === 'AKTIF'));
    // B2-02: Riwayat hanya salinan yang SUDAH selesai (WIN/LOSS),
    // Ronde 84: + CANCELLED/EXPIRED. Ronde 103b (Q3): salinan
    // 'revoked' ikut Riwayat apa pun status sinyalnya.
    const doneCopies = S.myCopies
      .map((c) => ({ sig: one(c.signals) || c.signal_snapshot, copy: c }))
      .filter((x) => x.sig && (['WIN', 'LOSS', 'CANCELLED', 'EXPIRED'].includes(x.sig.status) || x.copy.status === 'revoked'));
    const cf = S.copyFilter;
    const cchip = (val, label, n) => `<button class="chip${val === 'HISTORY' ? ' hist-tab' : ''}" type="button" data-cfilter="${val}" aria-pressed="${cf === val}">${esc(label)} (${n})</button>`;
    let html = `<div class="pfilters">${cchip('ACTIVE', t('officeActiveCopies'), activeCopies.length)}${cchip('HISTORY', t('tabHistory'), doneCopies.length)}</div>`;
    if (cf === 'HISTORY') {
      // Filter tanggal seperti Riwayat trader; rentang memakai
      // waktu salin (prototipe).
      const range = S.followerRange;
      const shown = doneCopies.filter((x) => withinHistRange(x.copy.created_at, range, S.followerCustom));
      html += `<div class="pfilters"><button class="chip" type="button" data-frng="ALL" aria-pressed="${range === 'ALL'}">${esc(t('rangeAll'))}</button>${dateFilterBarHtml('follower')}</div>`;
      html += shown.length
        ? `<div class="hist journal-scroll tall" tabindex="0">` + shown.map((x) => journalRowHtml(x.sig, { showTrader: true, isCopy: true, copy: x.copy, copyId: x.copy.id, copyStatus: x.copy.status, copyCreatedAt: x.copy.created_at })).join('') + `</div>`
        : `<div class="empty"><strong>${esc(range === 'ALL' ? t('officeCopyHistoryEmpty') : t('histEmptyRange'))}</strong></div>`;
    } else {
      html += activeCopies.length
        ? `<div class="hist journal-scroll" tabindex="0">` + activeCopies.map((x) => journalRowHtml(x.sig, { showTrader: true, isCopy: true, copy: x.copy, copyId: x.copyId, copyStatus: x.copyStatus, copyCreatedAt: x.copyCreatedAt })).join('') + `</div>`
        : `<div class="empty"><strong>${S.myCopies.length === 0 ? t('jrnlEmpty') : t('jrnlNoActive')}</strong></div>`;
    }
    box.innerHTML = html;
    $$('[data-cfilter]', box).forEach((b) => {
      b.addEventListener('click', () => {
        S.copyFilter = b.dataset.cfilter;
        renderOfficeFollowerTab();
      });
    });
    $$('[data-frng]', box).forEach((b) => {
      b.addEventListener('click', () => {
        S.followerRange = b.dataset.frng;
        renderOfficeFollowerTab();
      });
    });
    bindDateFilter(box, 'follower', () => renderOfficeFollowerTab());
    bindSignalCards(box);
    bindJournalRows(box);
    return;
  }
  // R39: tab Sinyal (default) - sinyal terbuka dari trader yang diikuti
  // (chip Semua/Pending/Aktif). R116: chip Riwayat dihapus atas
  // keputusan user (riwayat sinyal diikuti tidak perlu); riwayat
  // salinan selesai ada di subtab Salinan.
  // (Ronde 15 #2: sub-tab "Diikuti" dihapus - daftar trader yang diikuti
  // kini di Cari lewat filter "Diikuti saja"; daftar langganan tidak
  // lagi punya tampilan sendiri, data/fungsi langganan tetap utuh.)
  const f = S.followFilter;
  const openSigs = followedSignals.filter((s) => s.status === 'PENDING' || s.status === 'AKTIF');
  const fchip = (val, label, n) => `<button class="chip" type="button" data-ffilter="${val}" aria-pressed="${f === val}">${esc(label)}${n !== undefined ? ` (${n})` : ''}</button>`;
  let html = `<h2 style="font-size:16px; margin: 6px 0 10px;">${esc(t('officeFollowSignals'))}</h2>`;
  html += `<div class="pfilters">${fchip('ALL', t('pfAll', { n: openSigs.length }))}${fchip('PENDING', t('pfPending'))}${fchip('AKTIF', t('pfActive'))}</div>`;
  const shown = f === 'ALL' ? openSigs : openSigs.filter((s) => s.status === f);
  if (!S.myFollows.length) {
    html += `<div class="empty"><strong>${t('officeFollowedEmpty')}</strong></div>`;
  } else if (!shown.length) {
    html += `<div class="empty"><strong>${esc(t('officeFollowSignalsEmpty'))}</strong></div>`;
  } else {
    // Ronde 15 (#4): daftar sinyal diikuti sebagai grid 2 kolom di web.
    html += `<div class="feed-grid">` + shown.map(signalCardHtml).join('') + `</div>`;
  }
  box.innerHTML = html;
  $$('[data-ffilter]', box).forEach((b) => {
    b.addEventListener('click', () => {
      S.followFilter = b.dataset.ffilter;
      renderOfficeFollowerTab();
    });
  });
  bindSignalCards(box);
}

// R104c: label alasan sinyal dilewati (auto_copy_skips). Kode yang
// sudah ada di peta sendErrorMessage dipakai ulang lewat
// orderErrorMessage (satu sumber kebenaran fix50); 7 kode sisanya
// punya kunci i18n acSkip* sendiri; kode tak dikenal -> generik.
function acSkipReasonLabel(code) {
  switch (code) {
    case 'risk': case 'minnotional': case 'leverage': case 'maxleverage':
    case 'invalid': case 'not_connected':
      return orderErrorMessage(code);
    case 'not_pending': return t('acSkipNotPending');
    case 'duplicate': return t('acSkipDuplicate');
    case 'auto_off': return t('acSkipAutoOff');
    case 'no_subscription': return t('acSkipNoSub');
    case 'pair_quota': return t('acSkipPairQuota');
    case 'brackets': return t('acSkipBrackets');
    case 'send_failed': return t('acSkipSendFailed');
    default: return t('binErrUnknown');
  }
}

// R112 (temuan 3): satu baris log sinyal dilewati. Label pair/arah
// dari snapshot baris skip (sql/67), fallback join signals_public
// untuk baris sebelum backfill; sinyal yang sudah dibatalkan/
// kedaluwarsa hilang dari view tetapi labelnya tetap tampil.
// Tombol Salin manual hanya bila sinyal masih terlihat dan PENDING
// (selain itu salin manual memang tidak mungkin).
function acSkipRowHtml(s) {
  const sig = s.signal;
  const pair = s.pair || sig?.pair || '';
  const direction = s.direction || sig?.direction || '';
  const pairTxt = pair
    ? `${esc(pair)} <span class="dir ${direction === 'BUY' ? 'buy' : 'sell'}" style="display:inline-block;font-size:11px;padding:3px 9px">${esc(direction)}</span>`
    : '';
  const canCopy = !S.adminRole && sig && sig.status === 'PENDING';
  return `<div class="bin-perm-row" data-ac-skip="${esc(s.id)}">
        <div><b>${pairTxt}</b><span>${esc(acSkipReasonLabel(s.reason_code))} · ${esc(fmtDate(s.created_at))}</span></div>
        ${canCopy ? `<button class="btn" type="button" data-ac-copy="${esc(s.signal_id)}" style="min-height:34px;padding:6px 12px;font-size:12.5px;">${esc(t('acManualCopy'))}</button>` : ''}
      </div>`;
}

// R104c: teks persen risiko ("0,5%" ID / "0.5%" EN), maks 2 desimal.
function acPctText(pct) {
  const v = Math.round(Number(pct) * 100) / 100;
  const s = String(Number.isFinite(v) ? v : 0);
  return (getLang() === 'en' ? s : s.replace('.', ',')) + '%';
}

// R104c: sub-tab Auto Salin - daftar "Langganan kamu" (langganan aktif
// berbayar + gratis + akun sendiri) + log sinyal dilewati.
// Sumber daftar adalah tabel subscriptions (bukan follows): trader yang
// hanya diikuti tidak pernah masuk. Sinyal sendiri selalu bisa auto
// salin tanpa paywall (keputusan 5).
async function renderAutoCopyTab(box) {
  box.innerHTML = skelAutoCopyHtml();
  let subs = [];
  let ownTrader = null;
  let settings = [];
  let skips = [];
  try {
    [subs, ownTrader, settings, skips] = await Promise.all([
      api.listMySubscriptions(S.user.id),
      api.getMyTrader(S.user.id).catch(() => null),
      api.listAutoCopySettings(S.user.id),
      api.listAutoCopySkips(S.user.id, 30),
    ]);
  } catch (e) {
    box.innerHTML = emptyNetErrHtml();
    enterAnim(box);
    return;
  }
  const activeSubs = (subs || []).filter(isActiveSubscription);
  const settingsByTrader = new Map((settings || []).map((s) => [s.trader_id, s]));
  const riskOf = (traderId) => {
    const st = settingsByTrader.get(traderId);
    const ref = Number(st?.ref_balance_usd) || Number(S.profile?.follower_ref_balance_usd) || COPY_REF_DEFAULT;
    const frac = Number(st?.risk_pct);
    const pct = Number.isFinite(frac) && frac > 0 ? frac * 100 : 1;
    return { ref, pct, usd: ref * (pct / 100) };
  };
  const rowHtml = (traderId, username, isSelf, priceUsd) => {
    const st = settingsByTrader.get(traderId);
    const r = riskOf(traderId);
    const badge = isSelf ? t('acSelf') : (Number(priceUsd) > 0 ? t('acPaid') : t('acFree'));
    return `<div class="bin-perm-row" data-ac-row="${esc(traderId)}">
      <div><b>@${esc(username)}</b><span>${esc(badge)} · ${esc(acPctText(r.pct))} · ${esc(fmtUsd(r.usd))}</span></div>
      <div style="display:flex;align-items:center;gap:10px;">
        ${S.adminRole ? '' : iconBtnHtml(`data-ac-edit="${esc(traderId)}" data-ac-name="${esc(username)}"`, ICONS.edit, t('acEditRisk'), 'edit')}
        <label class="switch"><input type="checkbox" data-ac-toggle="${esc(traderId)}"${st?.enabled ? ' checked' : ''}${S.adminRole ? ' disabled' : ''} aria-label="${esc(t('acTab'))} @${esc(username)}"><span class="track"></span></label>
      </div>
    </div>`;
  };
  let listHtml = '';
  if (ownTrader) {
    listHtml += rowHtml(ownTrader.profile_id, ownTrader.username || ownTrader.trader_display_name || 'kamu', true, 0);
  }
  listHtml += activeSubs.map((s) => {
    const tr = s.traders || {};
    return rowHtml(s.trader_id, tr.username || tr.trader_display_name || '', false, s.price_usd);
  }).join('');
  const logHtml = (skips || []).length
    ? (skips || []).map(acSkipRowHtml).join('')
    : `<div class="empty"><strong>${esc(t('acLogEmpty'))}</strong></div>`;
  box.innerHTML = `<div class="subcard"><h3>${esc(t('acTitle'))}</h3>`
    + (listHtml || `<div class="empty"><strong>${esc(t('acEmpty'))}</strong></div>`)
    + `</div><div class="subcard"><h3>${esc(t('acLogTitle'))}</h3>${logHtml}</div>`;
  enterAnim(box);
  $$('[data-ac-toggle]', box).forEach((el) => {
    el.addEventListener('change', async () => {
      const traderId = el.dataset.acToggle;
      const want = el.checked;
      el.disabled = true;
      el.setAttribute('aria-busy', 'true');
      let res = null;
      try { res = await api.setAutoCopyEnabled(traderId, want); } catch (e) { res = null; }
      if (!res || res.ok !== true) {
        el.checked = !want;
        toast((res && res.message) || t('errNetwork'), true);
      }
      el.disabled = false;
      el.removeAttribute('aria-busy');
    });
  });
  $$('[data-ac-edit]', box).forEach((b) => {
    b.addEventListener('click', () => {
      const r = riskOf(b.dataset.acEdit);
      openAutoCopyRiskEditor(b.dataset.acEdit, b.dataset.acName || '', r.ref, r.pct);
    });
  });
  $$('[data-ac-copy]', box).forEach((b) => {
    b.addEventListener('click', () => {
      const sig = findSignal(b.dataset.acCopy);
      if (!sig) { toast(t('acSigGone'), true); return; }
      openCopyDialog(b.dataset.acCopy);
    });
  });
}

// R104c: editor "Ubah risiko" auto salin per trader. Overlay kecil
// dengan 2 field saja (bukan openCopyForm: dialog itu untuk
// notional/leverage). Pratinjau live USD, validasi maks 1%, Simpan
// nonaktif saat tidak valid, galat submit bertahan ala fix55.
function openAutoCopyRiskEditor(traderId, username, refDefault, pctDefault) {
  if (!S.user) { showAuth(); return; }
  openOverlay(`<div class="overlay-head"><h2>${esc(t('acEditorTitle'))} @${esc(username)}</h2><span class="spacer"></span>${iconBtnHtml('id="ac-close"', ICONS.x, t('close'))}</div>`
    + `<div class="field"><label for="ac-ref">${esc(t('acRefLbl'))}</label><input id="ac-ref" type="number" min="${COPY_REF_MIN}" max="${COPY_REF_MAX}" step="any" inputmode="decimal" value="${esc(String(refDefault))}"><div class="cp-hint">${esc(t('cpRefHint'))}</div></div>`
    + `<div class="field"><label for="ac-risk">${esc(t('acRiskPctLbl'))}</label><input id="ac-risk" type="number" min="0.01" max="1" step="any" inputmode="decimal" value="${esc(String(pctDefault))}"></div>`
    + `<div class="cp-hint" id="ac-preview"></div>`
    + `<div class="cp-hint">${esc(t('acNextOnly'))}</div>`
    + `<ul class="sf-errors" id="ac-errors"></ul>`
    + `<div class="detail-actions"><button class="btn compact" id="ac-cancel" type="button">${esc(t('close'))}</button><button class="btn primary" id="ac-save" type="button">${esc(t('acSave'))}</button></div>`);
  const refInput = $('#ac-ref');
  const pctInput = $('#ac-risk');
  const saveBtn = $('#ac-save');
  const errList = $('#ac-errors');
  const previewEl = $('#ac-preview');
  let submitErr = '';
  const paint = () => {
    const v = validateAutoCopyRisk({ refBalanceUsd: refInput.value, riskPct: pctInput.value });
    const msgs = [];
    if (v.errors.includes('empty')) msgs.push(t('acErrEmpty'));
    if (v.errors.includes('ref')) msgs.push(t('acErrRefRange'));
    if (v.errors.includes('risk')) msgs.push(t('acErrRiskRange'));
    if (submitErr) msgs.push(submitErr);
    errList.innerHTML = msgs.map((m) => `<li>${esc(m)}</li>`).join('');
    const ref = Number(refInput.value);
    const pct = Number(pctInput.value);
    previewEl.textContent = (Number.isFinite(ref) && Number.isFinite(pct))
      ? t('acRiskPreview', { usd: fmtUsd(ref * (pct / 100)) })
      : '';
    saveBtn.disabled = !v.ok;
    return v;
  };
  $('#ac-close').onclick = closeOverlay;
  $('#ac-cancel').onclick = closeOverlay;
  [refInput, pctInput].forEach((el) => {
    el.addEventListener('input', () => { submitErr = ''; paint(); });
  });
  saveBtn.addEventListener('click', async () => {
    const v = paint();
    if (!v.ok) return;
    if (!setBtnBusy(saveBtn, true)) return;
    let res = null;
    try {
      res = await api.setAutoCopyRisk(traderId, Number(refInput.value), Number(pctInput.value));
    } catch (e) { res = null; }
    if (!res || res.ok !== true) {
      submitErr = (res && res.message) || t('errNetwork');
      setBtnBusy(saveBtn, false);
      paint();
      return;
    }
    toast(t('acSaved'));
    closeOverlay();
    renderAutoCopyTab($('#office-follower-body'));
  });
  paint();
}

// R102: sub-tab Binance - kartu referral + Hubungkan Binance
// (testnet-only, Q6/Q19). Key/secret dikirim SEKALI lewat HTTPS ke
// Edge Function binance-connect, disimpan di Supabase Vault (Q5),
// TIDAK PERNAH disimpan di localStorage/sessionStorage/DOM, dan
// TIDAK PERNAH ditampilkan kembali. Status dibaca dari
// binance_connections (RLS owner-only). Dialog Salin (R103a) +
// kirim order (R103b) memanggil Edge Function binance-send-order.
async function renderBinanceTab(box) {
  box.innerHTML = skelBinanceHtml();
  let status = null;
  try {
    status = await api.getBinanceStatus();
  } catch (e) {
    box.innerHTML = emptyNetErrHtml();
    enterAnim(box);
    return;
  }
  // R103a: simpan status koneksi untuk label status salinan.
  S.binanceConnected = !!status;
  const referralHtml = `<div class="subcard bin-reg">
    <h3>${esc(t('binReferralTitle'))}</h3>
    <p>${esc(t('binReferralText'))}</p>
    <a class="btn primary compact" href="https://www.bmwweb.biz/register?ref=99723974" target="_blank" rel="noopener">${esc(t('binReferralBtn'))}</a>
    <div class="note">${esc(t('binReferralNote'))}</div>
  </div>`;
  // Baris checklist izin: nilai 'unknown' | 'on' | 'off' | 'ip-ok'.
  // Sebelum tes semua 'unknown' (tidak ada klaim palsu); sesudah tes
  // diisi dari respons Binance asli (canTrade / canWithdraw).
  const permRowsHtml = (perm) => {
    const pill = (v) => {
      const cls = v === 'on' ? 'on' : v === 'off' ? 'off' : v === 'ip-ok' ? 'on' : '';
      const label = v === 'on' ? t('binPermOn') : v === 'off' ? t('binPermOff')
        : v === 'ip-ok' ? t('binPermIpOk') : t('binPermUnknown');
      return `<span class="bin-pill ${cls}">${esc(label)}</span>`;
    };
    return `<div class="bin-perm">
      <div class="bin-perm-title">${esc(t('binPermTitle'))}</div>
      <div class="bin-perm-row"><div><b>${esc(t('binPermTrading'))}</b><span>${esc(t('binPermTradingSub'))}</span></div>${pill(perm.trading)}</div>
      <div class="bin-perm-row"><div><b>${esc(t('binPermWithdraw'))}</b><span>${esc(t('binPermWithdrawSub'))}</span></div>${pill(perm.withdraw)}</div>
      <div class="bin-perm-row"><div><b>${esc(t('binPermIp'))}</b><span>${esc(t('binPermIpSub'))}</span></div>${pill(perm.ip)}</div>
    </div>`;
  };
  const safetyHtml = `<div class="bin-safety"><b>${esc(t('binSafetyHead'))}</b><span>${esc(t('binSafety'))}</span></div>`;
  if (status) {
    // Tersambung: tampilkan lingkungan + tanggal, TANPA nilai key.
    // Izin yang tampil adalah yang terverifikasi saat tes koneksi.
    box.innerHTML = referralHtml + `<div class="subcard">
      <h3>${esc(t('binConnected'))}</h3>
      <p>${esc(t('binConnectedSub', { date: fmtDate(status.connected_at) }))}</p>
      ${permRowsHtml({ trading: 'on', withdraw: 'off', ip: 'ip-ok' })}
      <button class="btn" type="button" id="bin-disconnect"${S.adminRole ? ' disabled' : ''}>${esc(t('binDisconnect'))}</button>
      ${safetyHtml}
    </div>`;
    enterAnim(box);
    $('#bin-disconnect', box).addEventListener('click', async (e) => {
      if (!setBtnBusy(e.currentTarget, true)) return;
      try {
        await api.disconnectBinance();
        toast(t('binDisconnectDone'));
      } catch (e) { toastNetwork(); }
      renderBinanceTab(box);
    });
    return;
  }
  // Belum terhubung: form Hubungkan.
  box.innerHTML = referralHtml + `<div class="subcard">
    <h3>${esc(t('binConnectTitle'))}</h3>
    <p>${esc(t('binConnectDesc'))}</p>
    <div class="dir-toggle" role="group" aria-label="${esc(t('binConnectTitle'))}">
      <button type="button" id="bin-acct-testnet" aria-pressed="true">${esc(t('binAcctTestnet'))}<span>${esc(t('binAcctTestnetSub'))}</span></button>
      <button type="button" id="bin-acct-live" aria-pressed="false" disabled>${esc(t('binAcctLive'))}<span>${esc(t('binAcctLiveSub'))}</span><span class="bin-soon">${esc(t('binAcctLiveSoon'))}</span></button>
    </div>
    <div class="field">
      <label for="bin-api-key">${esc(t('binApiKeyLbl'))}</label>
      <input id="bin-api-key"${S.adminRole ? ' disabled' : ''} type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(t('binApiKeyPh'))}">
    </div>
    <div class="field">
      <label for="bin-api-secret">${esc(t('binApiSecretLbl'))}</label>
      ${secretInputHtml(`<input id="bin-api-secret"${S.adminRole ? ' disabled' : ''} type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(t('binApiSecretPh'))}">`, 'binShow', 'binHide')}
      <span class="hint">${esc(t('binKeyHint'))}</span>
    </div>
    ${permRowsHtml({ trading: 'unknown', withdraw: 'unknown', ip: 'unknown' })}
    <button class="btn primary" type="button" id="bin-test"${S.adminRole ? ' disabled' : ''}>${esc(t('binTestBtn'))}</button>
    <div class="bin-result" id="bin-result" aria-live="polite"></div>
    ${safetyHtml}
  </div>`;
  enterAnim(box);
  const secretInput = $('#bin-api-secret', box);
  const testBtn = $('#bin-test', box);
  testBtn.addEventListener('click', async () => {
    const result = $('#bin-result', box);
    const key = $('#bin-api-key', box).value.trim();
    const secret = secretInput.value.trim();
    if (!key || !secret) {
      result.innerHTML = `<div class="bin-result-err"><b>${esc(t('binTestIncomplete'))}</b><span>${esc(t('binTestIncompleteSub'))}</span></div>`;
      return;
    }
    if (!setBtnBusy(testBtn, true)) return;
    result.innerHTML = '';
    let res = null;
    try {
      res = await api.connectBinance(key, secret);
    } catch (e) {
      res = { ok: false, code: 'network' };
    }
    // Kosongkan field segera sesudah terkirim (apa pun hasilnya) -
    // nilai key tidak pernah menetap di DOM.
    $('#bin-api-key', box).value = '';
    clearSecrets(box);
    setBtnBusy(testBtn, false);
    if (res && res.ok) {
      // Sukses: muat ulang tab sebagai kartu Tersambung.
      renderBinanceTab(box);
      return;
    }
    result.innerHTML = `<div class="bin-result-err"><b>${esc(binanceErrorText(res))}</b></div>`;
  });
}

// R102: pesan galat Hubungkan Binance dari kode Edge Function.
function binanceErrorText(res) {
  const map = {
    withdraw_on: 'binErrWithdrawOn', no_trade: 'binErrNoTrade',
    invalid_key: 'binErrInvalidKey', invalid_permissions: 'binErrInvalidPerm',
    network: 'binErrNetwork', invalid: 'binErrInvalidKey',
    rate_limited: 'binErrRateLimited',
  };
  if (res && res.code && map[res.code]) return t(map[res.code]);
  return t('binErrUnknown');
}

// ------------------------------------------------------------- KYC (Zyphe) ---
// D20: struktur alur 4 langkah prototipe (dokumen → KTP → selfie/liveness
// → memverifikasi). Backend verifikasi Zyphe belum ada — langkah terakhir
// menampilkan pesan "menyusul" yang jujur; TIDAK ada keberhasilan palsu.
function openKycFlow() {
  const f = S.kycFlow;
  const step = f.step;
  const steps = [t('kycStepDoc'), t('kycStepKtp'), t('kycStepSelfie'), t('kycStepVerify')];
  // R57 arah C (pilihan user 2026-11-27): daftar 4 nama langkah dihapus, yang
  // tampil hanya nama langkah SAAT INI (besar, = penjelasan langkah itu) +
  // 4 titik progres. Nama besar tanpa awalan nomor: pill di header sudah
  // membawa "Langkah n dari 4".
  let body = `<div class="kyc-current"><div class="kyc-cur-name">${esc(steps[step - 1])}</div><div class="kyc-dots" aria-hidden="true">${steps.map((_, i) => `<span class="kyc-dot${i + 1 < step ? ' done' : i + 1 === step ? ' cur' : ''}"></span>`).join('')}</div></div>`;
  if (step === 1) {
    body += `<div class="field"><label for="kyc-name">${esc(t('kycNameLbl'))}</label><input id="kyc-name" maxlength="80" value="${esc(f.name || S.profile?.display_name || '')}" placeholder="${esc(t('kycNamePh'))}"></div>`;
    body += `<div class="detail-actions"><button class="btn primary" id="kyc-next" type="button">${esc(t('kycNext'))}</button></div>`;
  } else if (step === 2) {
    // R57: lead-sm dihapus, teksnya identik dengan nama besar di atas
    // (t('kycStepKtp')); nama besar kini menjadi penjelasannya. Isi lain tetap.
    body += `<div class="detail-actions"><button class="btn" id="kyc-demo-ktp" type="button">${esc(t('kycDemoKtp'))}</button></div>`
      + (f.ktpAttached ? `<p class="note ok">${esc(t('kycKtpAttached'))}</p>` : '')
      + `<div class="detail-actions"><button class="btn compact" id="kyc-back" type="button">${esc(t('back'))}</button><button class="btn primary" id="kyc-next" type="button" ${f.ktpAttached ? '' : 'disabled'}>${esc(t('kycNext'))}</button></div>`;
  } else if (step === 3) {
    // R57: lead-sm dihapus, identik dengan nama besar (t('kycStepSelfie')).
    body += `<div class="detail-actions"><button class="btn compact" id="kyc-back" type="button">${esc(t('back'))}</button><button class="btn primary" id="kyc-next" type="button">${esc(t('kycNext'))}</button></div>`;
  } else {
    body += `<p class="lead-sm">${esc(t('kycSoon'))}</p>`
      + `<p class="note">${esc(t('kycDocsNote'))}</p>`
      + `<div class="detail-actions"><button class="btn primary" id="kyc-close" type="button">${esc(t('close'))}</button></div>`;
  }
  openOverlay(`<div class="overlay-head"><h2>${esc(t('kycTitle'))}</h2><span class="spacer"></span><span class="pill">${esc(t('kycStepLbl', { step, total: 4 }))}</span></div>${body}`);
  const next = $('#kyc-next');
  if (next) {
    next.addEventListener('click', () => {
      if (f.step === 1) f.name = $('#kyc-name')?.value?.trim() || f.name;
      f.step = Math.min(4, f.step + 1);
      openKycFlow();
    });
  }
  const back = $('#kyc-back');
  if (back) back.addEventListener('click', () => { f.step = Math.max(1, f.step - 1); openKycFlow(); });
  const demo = $('#kyc-demo-ktp');
  if (demo) demo.addEventListener('click', () => { f.ktpAttached = true; openKycFlow(); });
  const close = $('#kyc-close');
  if (close) close.addEventListener('click', () => { f.step = 1; f.ktpAttached = false; closeOverlay(); });
}

// -------------------------------------------------------------- Profil ---
// R24: susunan mengikuti preview yang disetujui (Pratinjau_Klik_Hidup.html):
// kepala profil (avatar + nama + "@username · Wilayah") lalu baris-baris
// menu (.prow): Verifikasi KYC + Detail akun, Pengaturan, Bantuan & Panduan.
// R103b-fix51: panel kanan Profil (Kartu Bagikan + Ringkasan Level) dihapus
// atas perintah user; fungsi + binding + kuncinya ikut dihapus (dead code).

// Status KYC TIDAK hilang — jadi baris pertama. Baris Keluar tetap
// hanya <900px (class logout-mobile). Pengaturan adalah sub-halaman sendiri
// (view-settings), bukan tumpukan kartu di sini.
// R25: Verifikasi KYC + Detail akun juga sub-halaman (S.profileSub),
// bukan panel lipat — klik baris masuk ke dalam, tombol kembali ke Profil.
async function renderProfile() {
  const body = $('#profile-body');
  const p = S.profile || {};
  const username = S.adminUsername ? '@' + esc(S.adminUsername)
    : p.username ? '@' + esc(p.username) : esc(t('usernameNotSet'));
  const displayName = p.display_name || p.username || S.user?.email || '—';
  const kycStatus = p.kyc_status || 'none';
  const kycVerified = kycStatus === 'verified';
  const kycSub = kycVerified ? t('kycVerified') : kycStatus === 'rejected' ? t('kycRejected') : t('kycNotVerified');
  // D63: ID akun SM-XXXX-XXXX (4 + 4 karakter dari UUID tanpa tanda hubung).
  const uidHex = String(S.user?.id || '').replace(/-/g, '').toUpperCase();
  const uid = 'SM-' + uidHex.slice(0, 4) + '-' + uidHex.slice(4, 8);
  // R25: sub-halaman Profil — klik baris KYC / Detail akun masuk ke dalam
  // (seperti Pengaturan), bukan membuka panel ke bawah.
  if (S.profileSub === 'kyc' || S.profileSub === 'detail') {
    const isKyc = S.profileSub === 'kyc';
    const kycBody = `<div class="kyc-row">${kycVerified
      ? `<span class="stchip ok">${esc(t('kycVerified'))}</span>${p.kyc_full_name ? `<span>${esc(p.kyc_full_name)}</span>` : ''}${p.kyc_reference ? `<span class="kyc-ref mono">${esc(t('kycRef'))} ${esc(p.kyc_reference)}</span>` : ''}`
      : kycStatus === 'rejected'
        ? `<span class="stchip bad">${esc(t('kycRejected'))}</span>${p.kyc_reject_reason ? `<span>${esc(t('kycRejectReason', { reason: p.kyc_reject_reason }))}</span>` : ''}<button class="btn" type="button" id="kyc-start-btn">${esc(t('kycRetry'))}</button>`
        : `<span style="color:var(--muted);">${esc(t('kycNotVerified'))}</span><button class="btn" type="button" id="kyc-start-btn">${esc(t('kycVerifyBtn'))}</button>`}</div>`
      + (kycVerified ? `<p>${esc(t('kycNameLocked'))}</p><p class="note">${esc(t('kycDocsNote'))}</p>` : '');
    const detailBody = `<div class="menurow"><span class="grow"><span class="t">${esc(t('uid'))}</span><span class="d">${esc(uid)}</span></span></div>`
      + `<div class="menurow"><span class="grow"><span class="t">${esc(t('profileName'))}</span><span class="d">${esc(p.display_name || '—')}</span></span></div>`
      + `<div class="menurow"><span class="grow"><span class="t">${esc(t('username'))}</span><span class="d">${username}</span></span></div>`
      + `<div class="menurow"><span class="grow"><span class="t">${esc(t('region'))}</span><span class="d">${esc(regionName(p.region))}</span></span></div>`;
    body.innerHTML = iconBtnHtml('id="profile-sub-back"', ICONS.chevL, t('backProfile'), 'backbtn')
      + `<div class="page-head"><h2>${esc(isKyc ? t('kycTitle') : t('accountDetail'))}</h2></div>`
      + `<div class="subcard">${isKyc ? kycBody : detailBody}</div>`;
    $('#profile-sub-back').addEventListener('click', () => { S.profileSub = null; renderProfile(); enterAnim($('#profile-body')); });
    const kycBtn = $('#kyc-start-btn');
    if (kycBtn) kycBtn.addEventListener('click', () => openKycFlow());
    return;
  }
  // R41: Tampilan / Notifikasi / Bahasa pindah dari Pengaturan ke Profil:
  // pakai ulang renderer Pengaturan yang sama; kembali ke Profil (bukan
  // Pengaturan). State Pengaturan dibersihkan supaya tombol kembali tidak
  // salah lompat ke sub-halaman Pengaturan yang sudah ditinggalkan.
  if (S.profileSub === 'appearance' || S.profileSub === 'notifications' || S.profileSub === 'language') {
    S.settingsOrigin = 'profile';
    S.settingsSub = null; S.acctPage = null; S.secPage = null;
    // R103b-fix51: panel kanan Profil dihapus; hanya kolom kiri.
    body.innerHTML = `<div id="profile-sub-left"></div>`;
    const left = $('#profile-sub-left');
    if (S.profileSub === 'appearance') renderSettingsAppearance(left);
    else if (S.profileSub === 'notifications') renderSettingsNotifications(left);
    else renderSettingsLanguage(left);
    return;
  }
  // R103b-fix51: panel kanan Profil dihapus; menu menjadi lebar penuh.
  // Isi menu tidak berubah.
  body.innerHTML = `<div class="card profile-menu-card">
    <div class="profile-head">
      ${avatarImg(displayName, S.user.id, S.photoDraft.profile ? null : (S.photoUploadPreview.profile || p.avatar_url), 'avatar-lg')}
      <div class="profile-id">
        <div class="profile-name">${esc(displayName)}</div>
        <div class="profile-user">${username} · Indonesia</div>
      </div>
      <button class="iconbtn" id="profile-photo-btn" type="button" aria-label="${esc(t('photoChange'))}">${ICONS.camera}</button>
      <input type="file" id="profile-photo-input" accept="image/jpeg,image/png,image/webp,image/gif" hidden />
      ${p.avatar_url && !S.photoDraft.profile && !S.photoUploadDraft.profile ? `<button class="iconbtn trashbtn" id="profile-photo-del" type="button" aria-label="${esc(t('photoRemove'))}" title="${esc(t('photoRemove'))}">${ICONS.trash}</button>` : ''}
    </div>
    ${S.photoUploadDraft.profile || S.photoDraft.profile ? `<div class="avatar-edit" style="margin-top:10px;">${S.photoDraft.profile ? `<span class="note">${esc(t('photoRemoveDraft'))}</span>` : ''}<button class="btn primary compact" id="profile-photo-done" type="button">${esc(t('doneBtn'))}</button><button class="btn compact" id="profile-photo-cancel" type="button">${esc(t('cancel'))}</button></div>` : ''}
    <button type="button" class="prow" id="prow-kyc"><span class="ic">${ICONS.lock}</span><span class="lbl">${esc(t('kycTitle'))}</span><span class="val">${esc(kycSub)}</span><span class="ch">${ICONS.chevR}</span></button>
    <button type="button" class="prow" id="prow-detail"><span class="ic">${ICONS.user}</span><span class="lbl">${esc(t('accountDetail'))}</span><span class="ch">${ICONS.chevR}</span></button>
    <button type="button" class="prow" id="prow-appearance"><span class="ic">${ICONS.sun}</span><span class="lbl">${esc(t('theme'))}</span><span class="ch">${ICONS.chevR}</span></button>
    <button type="button" class="prow" id="prow-notifications"><span class="ic">${ICONS.bell}</span><span class="lbl">${esc(t('setNotif'))}</span><span class="ch">${ICONS.chevR}</span></button>
    <button type="button" class="prow" id="prow-language"><span class="ic">${ICONS.globe}</span><span class="lbl">${esc(t('language'))}</span><span class="ch">${ICONS.chevR}</span></button>
    <button type="button" class="prow" id="menu-settings"><span class="ic">${ICONS.sliders}</span><span class="lbl">${esc(t('settings'))}</span><span class="ch">${ICONS.chevR}</span></button>
    <button type="button" class="prow" id="menu-helpguide"><span class="ic">${ICONS.book}</span><span class="lbl">${esc(t('menuHelpGuide'))}</span><span class="ch">${ICONS.chevR}</span></button>
    <button type="button" class="prow danger logout-mobile" id="menu-logout"><span class="ic">${ICONS.logout}</span><span class="lbl">${esc(t('logout'))}</span></button></div>`;
  bindPhotoInput('profile-photo-input', 'profile');
  const photoDel = $('#profile-photo-del');
  if (photoDel) {
    photoDel.addEventListener('click', () => {
      S.photoDraft.profile = true;
      renderProfile();
    });
  }
  const photoDone = $('#profile-photo-done');
  if (photoDone) {
    photoDone.addEventListener('click', async () => {
      if (!setBtnBusy(photoDone, true)) return;
      try {
        if (S.photoUploadDraft.profile) {
          const oldUrl = S.profile?.avatar_url || null;
          await api.uploadAvatar(S.photoUploadDraft.profile, S.user.id, { target: 'profile', oldUrl });
          S.photoUploadDraft.profile = null;
          if (S.photoUploadPreview.profile) { URL.revokeObjectURL(S.photoUploadPreview.profile); S.photoUploadPreview.profile = ''; }
          toast(t('photoUploaded'));
        } else if (S.photoDraft.profile) {
          await api.deleteAvatar(S.user.id, { target: 'profile' });
          S.photoDraft.profile = false;
          toast(t('photoRemoved'));
        }
        await refreshIdentity();
        await refreshTraders(); // A-01
        renderProfile();
      } catch (e) {
        toast(t('photoError'), true);
      } finally {
        setBtnBusy(photoDone, false);
      }
    });
  }
  // A-04: draft (upload maupun hapus) bisa dibatalkan.
  const photoCancel = $('#profile-photo-cancel');
  if (photoCancel) {
    photoCancel.addEventListener('click', () => {
      if (S.photoUploadPreview.profile) { URL.revokeObjectURL(S.photoUploadPreview.profile); S.photoUploadPreview.profile = ''; }
      S.photoUploadDraft.profile = null;
      S.photoDraft.profile = false;
      renderProfile();
    });
  }
  const photoBtn = $('#profile-photo-btn');
  if (photoBtn) photoBtn.addEventListener('click', () => { const inp = $('#profile-photo-input'); if (inp) inp.click(); });
  $('#menu-settings').addEventListener('click', () => { S.settingsSub = null; S.settingsOrigin = 'settings'; showView('settings'); });
  $('#menu-helpguide').addEventListener('click', () => { S.guideSub = null; S.helpGuideTab = 'guide'; showView('helpguide'); });
  $('#menu-logout').addEventListener('click', (e) => doLogout(e.currentTarget));
  const prowKyc = $('#prow-kyc');
  if (prowKyc) prowKyc.addEventListener('click', () => { S.profileSub = 'kyc'; renderProfile(); enterAnim($('#profile-body')); });
  const prowDetail = $('#prow-detail');
  if (prowDetail) prowDetail.addEventListener('click', () => { S.profileSub = 'detail'; renderProfile(); enterAnim($('#profile-body')); });
  const prowAppearance = $('#prow-appearance');
  if (prowAppearance) prowAppearance.addEventListener('click', () => { S.profileSub = 'appearance'; renderProfile(); enterAnim($('#profile-body')); });
  const prowNotifications = $('#prow-notifications');
  if (prowNotifications) prowNotifications.addEventListener('click', () => { S.profileSub = 'notifications'; renderProfile(); enterAnim($('#profile-body')); });
  const prowLanguage = $('#prow-language');
  if (prowLanguage) prowLanguage.addEventListener('click', () => { S.profileSub = 'language'; renderProfile(); enterAnim($('#profile-body')); });
}


// R142: satu komponen kolom kode email untuk semua permukaan.
// Ambil kode di dalam kolom kanan seperti Ubah Email R141, hitung
// mundur 60 detik sesudah kode berhasil diminta supaya tidak spam;
// aturan server tidak berubah.
const codeCooldownUntil = {};
let codeCooldownTimer = null;
function codeInputHtml(id, btnId, label, cooldownKey, hint = '', hintId = '') {
  const hints = (Array.isArray(hint) ? hint : [hint]).filter(Boolean);
  return `<div class="field"><label for="${id}">${esc(label)}</label>`
    + `<div class="code-input"><input id="${id}" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" />`
    + `<button class="code-input-btn" type="button" id="${btnId}" data-code-cooldown="${esc(cooldownKey)}">${esc(t('codeGet'))}</button></div>`
    + hints.map((h, i) => `<span class="hint"${i === 0 && hintId ? ` id="${esc(hintId)}"` : ''}>${esc(h)}</span>`).join('')
    + `</div>`;
}
function maskEmail(email = '') {
  const value = String(email).trim();
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) return '';
  const local = Array.from(value.slice(0, at));
  const domain = value.slice(at + 1);
  if (local.length === 1) return `***@${domain}`;
  const keepStart = local.length >= 8 ? 3 : local.length >= 5 ? 2 : 1;
  const keepEnd = local.length >= 8 ? 2 : 1;
  if (local.length <= keepStart + keepEnd) return `${local[0]}***@${domain}`;
  return `${local.slice(0, keepStart).join('')}***${local.slice(-keepEnd).join('')}@${domain}`;
}
function codeDestinationHint(email = '') {
  const masked = maskEmail(email);
  return masked
    ? t('codeDestination', { email: masked })
    : t('codeDestinationAccount');
}
function refreshCodeCooldowns() {
  let active = false;
  $$('[data-code-cooldown]').forEach((btn) => {
    const left = Math.ceil(((codeCooldownUntil[btn.dataset.codeCooldown] || 0) - Date.now()) / 1000);
    if (left > 0) {
      active = true;
      btn.disabled = true;
      btn.textContent = t('codeResendIn', { s: left });
    } else if (btn.dataset.cooling) {
      btn.disabled = false;
      btn.textContent = t('codeGet');
      delete btn.dataset.cooling;
    }
    if (left > 0) btn.dataset.cooling = '1';
  });
  if (active && !codeCooldownTimer) {
    codeCooldownTimer = setInterval(refreshCodeCooldowns, 500);
  } else if (!active && codeCooldownTimer) {
    clearInterval(codeCooldownTimer);
    codeCooldownTimer = null;
  }
}
function startCodeCooldown(key) {
  codeCooldownUntil[key] = Date.now() + 60000;
  refreshCodeCooldowns();
}

// ------------------------------------------------- R117 Wallet terdaftar --
// Satu daftar wallet per orang (dua peran), tempatnya di Pengaturan >
// Akun Penarikan (R118, keputusan user 2026-12-13). Tambah/hapus/
// buka beku wajib kode email (Edge Function wallet-email); ganti
// utama bebas. Keadaan dari get_my_wallet_state, satu sumber server.
// Satu jalan masuk untuk semua pemanggil (Dompet, notifikasi,
// tautan email): jangan menyetel profileSub, showView('profile')
// mengosongkannya sebelum render.
function openWithdrawSettings() {
  S.settingsSub = 'withdraw';
  S.settingsOrigin = 'settings';
  S.secPage = null;
  S.acctPage = null;
  showView('settings');
}
async function loadWalletState() {
  S.walletLoading = true;
  S.walletError = false;
  try {
    const st = await api.getMyWalletState();
    if (!st || !st.ok) throw new Error('wallet-state');
    S.walletState = st;
  } catch (e) {
    S.walletError = true;
  }
  S.walletLoading = false;
  if (S.view === 'settings' && S.settingsSub === 'withdraw') renderSettings();
}
function walletErrText(res) {
  if (res && res.code === 'email_not_configured') return t('walEmailNotConfigured');
  return (res && res.message) || t('errNetwork');
}
function renderSettingsWithdraw(body) {
  const st = S.walletState;
  let inner = '';
  // R123: kepala kartu, teks Wallet kiri dan ikon tambah kanan sejajar.
  let addBtn = '';
  if (S.walletLoading && !st) {
    inner = skelWalletHtml();
  } else if (S.walletError && !st) {
    inner = `<div class="empty">${esc(t('walLoadError'))}</div>`
      + `<div class="detail-actions"><button type="button" class="btn" id="wal-retry">${esc(t('walRetry'))}</button></div>`;
  } else if (st) {
    const frozen = !!st.frozen;
    const pending = st.pending || null;
    // R142: tambah/hapus/buka beku satu form kode fokus pola Ambil
    // kode R141. Daftar wallet disembunyikan selama form terbuka
    // (R140). Permintaan server yang sudah ada membuka form yang
    // sama, Ambil kode di situ berarti kirim ulang kode baru.
    const action = pending ? pending.action
      : (S.walletCodeAction && S.walletCodeAction.kind)
        || (S.walletAddOpen ? 'add' : null);
    const focused = !!action && (action === 'unfreeze' ? frozen : !frozen)
      && (action !== 'add' || pending || st.wallets.length < (st.max_wallets || 3));
    if (frozen) {
      inner += `<div class="notice err"><strong>${esc(t('walFrozen'))}</strong><br>${esc(t('walFrozenDesc'))}</div>`;
      if (st.unfreeze_scheduled_at) {
        inner += `<p class="lead-sm">${esc(t('walUnfreezeScheduled', { time: fmtDate(st.unfreeze_scheduled_at) }))}</p>`
          + `<div class="detail-actions"><button type="button" class="btn compact" id="wal-cancel-unfreeze">${esc(t('walCancelUnfreeze'))}</button></div>`;
      } else if (st.password_change_required) {
        inner += `<p class="lead-sm">${esc(t('walPwRequired'))}</p>`
          + `<form id="wal-pw-form"><div class="field"><label for="wal-pw">${esc(t('walNewPassword'))}</label>`
          + secretInputHtml('<input id="wal-pw" type="password" required autocomplete="new-password" minlength="8" />') + `</div>`
          + `<div class="detail-actions"><button type="submit" class="btn primary">${esc(t('walChangePw'))}</button></div></form>`;
      } else if (!focused) {
        inner += `<div class="detail-actions"><button type="button" class="btn primary" id="wal-request-unfreeze">${esc(t('walRequestUnfreeze'))}</button></div>`;
      }
    } else if (!focused && st.withdrawal && st.withdrawal.blocked && st.withdrawal.reason === 'cooldown') {
      inner += `<div class="notice">${esc(t('walLockCooldown', { time: fmtDate(st.withdrawal.until) }))}</div>`;
    }
    if (focused) {
      const selected = action === 'remove'
        ? st.wallets.find((w) => w.id === ((pending && pending.wallet_id)
          || (S.walletCodeAction && S.walletCodeAction.walletId))) : null;
      const address = pending ? pending.address_display
        : selected ? selected.address_display : '';
      const label = pending
        ? (action === 'add' ? t('walPendingAdd', { address: shortAddress(address) })
          : action === 'remove' ? t('walPendingRemove', { address: shortAddress(address) })
            : t('walPendingUnfreeze')) + ' ' + t('walCodeSent')
        : action === 'add' ? t('walAddHint')
          : action === 'remove' ? t('walRemoveHint')
            : t('walUnfreezeHint');
      inner += `<form id="wal-code-form" novalidate>`
        + (action === 'unfreeze' ? '' : `<div class="field"><label for="wal-address">${esc(t('walAddress'))}</label>`
          + `<input id="wal-address" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(t('walAddressPh'))}" value="${esc(address)}" ${pending || action === 'remove' ? 'readonly' : ''} /></div>`)
        + `<p class="lead-sm">${esc(label)}</p>`
        + codeInputHtml('wal-code', 'wal-get-code', t('walCode'), 'wallet-' + action,
          codeDestinationHint(S.user?.email))
        + `<div class="notice err" id="wal-code-err" hidden></div>`
        + `<div class="detail-actions"><button type="submit" class="btn primary">${esc(t('walConfirm'))}</button>`
        + `<button type="button" class="btn compact" id="wal-code-cancel">${esc(pending ? t('walCancelRequest') : t('cancel'))}</button></div></form>`;
    } else if (!st.wallets.length) {
      inner += `<div class="empty">${esc(t('walEmpty'))}</div>`;
    } else {
      inner += st.wallets.map((w) => `<div class="menurow wal-row" style="cursor:default;">`
        + `<span class="grow"><span class="t mono wal-addr">${esc(w.address_display)}</span>`
        + `<span class="d">${w.is_main ? esc(t('walMain')) : ''}</span></span>`
        + (w.is_main || frozen ? '' : iconBtnHtml(`data-wal-main="${esc(w.id)}"`, ICONS.star, t('walMakeMain')))
        + (frozen ? '' : iconBtnHtml(`data-wal-remove="${esc(w.id)}"`, ICONS.trash, t('walRemove'), 'danger'))
        + `</div>`).join('');
    }
    if (!focused && !frozen && !pending && st.wallets.length < (st.max_wallets || 3)) {
      addBtn = iconBtnHtml('id="wal-add-open"', ICONS.plus, t('walAdd'), 'primary');
    }
  }
  body.innerHTML = settingsBackButton()
    + `<div class="page-head"><h2>${esc(t('setWithdraw'))}</h2></div>`
    + `<div class="subcard"><div class="wal-head"><span class="wal-head-title">${esc(t('walTitle'))}</span>${addBtn}</div>${inner}</div>`;
  bindSettingsBack();
  refreshCodeCooldowns();
  if (!st && !S.walletLoading) loadWalletState();
  const retry = $('#wal-retry');
  if (retry) retry.addEventListener('click', () => { if (setBtnBusy(retry, true)) { loadWalletState(); renderSettings(); } });
  const addOpen = $('#wal-add-open');
  if (addOpen) addOpen.addEventListener('click', () => {
    S.walletAddOpen = true;
    S.walletCodeAction = { kind: 'add' };
    renderSettings();
  });
  const closeCodeForm = () => {
    // Permintaan tertunda kedaluwarsa sendiri 15 menit; permintaan
    // baru membatalkannya di server. Di sini cukup tutup form kode.
    if (S.walletState) S.walletState.pending = null;
    S.walletAddOpen = false;
    S.walletCodeAction = null;
    renderSettings();
  };
  const codeCancel = $('#wal-code-cancel');
  if (codeCancel) codeCancel.addEventListener('click', closeCodeForm);
  const getCode = $('#wal-get-code');
  if (getCode) getCode.addEventListener('click', async () => {
    const pending = S.walletState && S.walletState.pending;
    const kind = pending ? pending.action
      : S.walletCodeAction && S.walletCodeAction.kind;
    if (!kind || getCode.disabled) return;
    const errBox = $('#wal-code-err');
    errBox.hidden = true;
    let opts = {};
    if (kind === 'add') {
      const v = validateWalletAddress($('#wal-address').value);
      if (!v.ok) {
        errBox.textContent = t(v.code === 'checksum' ? 'walBadChecksum' : 'walBadFormat');
        errBox.hidden = false;
        return;
      }
      opts = { address: v.display };
    } else if (kind === 'remove') {
      opts = { walletId: (pending && pending.wallet_id)
        || (S.walletCodeAction && S.walletCodeAction.walletId) };
    }
    if (!setBtnBusy(getCode, true)) return;
    const res = await api.requestWalletChange(kind, opts);
    setBtnBusy(getCode, false);
    if (res && res.ok) {
      S.walletCodeAction = { kind, walletId: opts.walletId || null };
      startCodeCooldown('wallet-' + kind);
      toast(t('walCodeSent'));
      await loadWalletState();
    } else {
      errBox.textContent = walletErrText(res);
      errBox.hidden = false;
      refreshCodeCooldowns();
    }
  });
  $$('[data-wal-main]', body).forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!setBtnBusy(btn, true)) return;
      const res = await api.setMainWallet(btn.dataset.walMain);
      setBtnBusy(btn, false);
      if (res && res.ok) { toast(t('walMainChanged')); await loadWalletState(); }
      else toast(walletErrText(res), true);
    });
  });
  $$('[data-wal-remove]', body).forEach((btn) => {
    btn.addEventListener('click', () => {
      S.walletCodeAction = { kind: 'remove', walletId: btn.dataset.walRemove };
      renderSettings();
    });
  });
  const codeForm = $('#wal-code-form');
  if (codeForm) codeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pending = S.walletState && S.walletState.pending;
    const errBox = $('#wal-code-err');
    if (!pending) {
      errBox.textContent = t('walGetCodeFirst');
      errBox.hidden = false;
      return;
    }
    const submitBtn = codeForm.querySelector('button[type="submit"]');
    if (!setBtnBusy(submitBtn, true)) return;
    const res = await api.confirmWalletChange(pending.id, $('#wal-code').value.trim());
    setBtnBusy(submitBtn, false);
    if (res && res.ok) {
      S.walletAddOpen = false;
      S.walletCodeAction = null;
      toast(res.action === 'add' ? t('walAdded') : res.action === 'remove' ? t('walRemoved') : t('walUnfreezeScheduled', { time: fmtDate(res.unfreeze_scheduled_at) }));
      await loadWalletState();
      loadNotifications();
    } else {
      toast(walletErrText(res), true);
      await loadWalletState();
    }
  });
  const pwForm = $('#wal-pw-form');
  if (pwForm) pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pw = $('#wal-pw').value;
    if (!passwordValid(pw)) { toast(t('authErrWeak'), true); return; }
    const submitBtn = pwForm.querySelector('button[type="submit"]');
    if (!setBtnBusy(submitBtn, true)) return;
    try {
      await api.updatePassword(pw);
      clearSecrets();
      toast(t('walPwChanged'));
      await loadWalletState();
    } catch (err) {
      toastNetwork();
    } finally {
      setBtnBusy(submitBtn, false);
    }
  });
  const reqUnfreeze = $('#wal-request-unfreeze');
  if (reqUnfreeze) reqUnfreeze.addEventListener('click', () => {
    S.walletCodeAction = { kind: 'unfreeze' };
    renderSettings();
  });
  const cancelUnfreeze = $('#wal-cancel-unfreeze');
  if (cancelUnfreeze) cancelUnfreeze.addEventListener('click', async () => {
    if (!setBtnBusy(cancelUnfreeze, true)) return;
    const res = await api.cancelUnfreezeWallet();
    setBtnBusy(cancelUnfreeze, false);
    if (res && res.ok) { toast(t('walUnfreezeCancelled')); await loadWalletState(); }
    else toast(walletErrText(res), true);
  });
}
// Tautan email "Ini bukan saya": #wallet-notme/<request_id>.<kode>.
// Hanya jalan sesudah login (RPC menuntut pemilik), hash dibersihkan
// supaya kode tidak tertinggal di riwayat alamat.
let __walletNotMeDone = '';
async function openWalletNotMeFromHash() {
  const m = String(window.location.hash || '')
    .match(/^#wallet-notme\/([0-9a-f-]{36})\.([0-9a-f]{32})$/i);
  if (!m || __walletNotMeDone === m[1]) return false;
  __walletNotMeDone = m[1];
  history.replaceState(null, '', window.location.pathname + window.location.search);
  const yes = await confirmDialog(t('walNotMe'), t('walNotMeConfirm'), t('walNotMe'));
  if (!yes) return true;
  const res = await api.confirmWalletChange(m[1], m[2]);
  if (res && res.ok) {
    toast(t('walNotMeDone'));
    S.walletState = null;
    openWithdrawSettings();
  } else {
    toast(walletErrText(res), true);
  }
  return true;
}


// ------------------------------------------------- R128 Tiket + dompet --
// Dialog bayar langganan berbayar: tiket jumlah unik USDT BEP20 atau
// bayar penuh dari dompet. Keadaan dari get_payment_state, satu sumber
// server. Alamat platform belum diatur tampil jujur, tiket tidak bisa
// dibuat. QR lokal js/qrcode.js yang sudah ada, tanpa layanan luar.
function fmtUsdtAmount(n) {
  const v = Number(n) || 0;
  const s = v.toFixed(6).replace(/\.?0+$/, '');
  return ds(s === '-0' ? '0' : s) + ' USDT';
}
function payQrSvg(ticket) {
  try {
    const qlib = window.qrcode;
    if (!qlib) return '';
    const micro = BigInt(Math.round(Number(ticket.amount_due_usdt) * 1000000));
    const wei = (micro * (10n ** 12n)).toString();
    const payload = 'ethereum:' + ticket.token_contract + '@' + ticket.chain_id
      + '/transfer?address=' + ticket.platform_address + '&uint256=' + wei;
    const qr = qlib(0, 'M');
    qr.addData(payload);
    qr.make();
    const n = qr.getModuleCount();
    let path = '';
    for (let r = 0; r < n; r++) {
      let c = 0;
      while (c < n) {
        if (!qr.isDark(r, c)) { c++; continue; }
        let w = 1;
        while (c + w < n && qr.isDark(r, c + w)) w++;
        path += `M${c + 4} ${r + 4}h${w}v1h-${w}z`;
        c += w;
      }
    }
    return `<svg class="pay-qr" viewBox="0 0 ${n + 8} ${n + 8}" role="img" aria-label="QR"><rect width="${n + 8}" height="${n + 8}" fill="#fff"/><path d="${path}" fill="#0A1128"/></svg>`;
  } catch (e) { return ''; }
}
function openPayDialog(traderId) {
  S.pay = {
    traderId, loading: true, error: false, state: null,
    useDompet: false, busy: false, expired: false, successEndsAt: null,
  };
  openOverlay(`<div class="overlay-head"><h2>${esc(t('payTitle'))}</h2><span class="spacer"></span>${iconBtnHtml('id="ov-close2"', ICONS.x, t('close'))}</div><div id="pay-body"></div>`);
  $('#ov-close2').onclick = closeOverlay;
  paintPayDialog();
  loadPayState();
}
async function loadPayState() {
  const pay = S.pay;
  if (!pay) return;
  try {
    const st = await api.getPaymentState(pay.traderId);
    if (S.pay !== pay) return;
    if (!st || !st.ok) throw new Error('pay-state');
    const hadTicket = !!(pay.state && pay.state.ticket);
    pay.state = st;
    pay.loading = false;
    pay.error = false;
    if (!pay.touchedToggle) pay.useDompet = Number(st.dompet_balance_usdt) > 0;
    if (hadTicket && !st.ticket && st.subscription_ends_at
        && !pay.expired && !pay.cancelled) {
      pay.successEndsAt = st.subscription_ends_at;
      try { S.mySubs = await api.listMySubscriptions(S.user.id); } catch (e) { /* abaikan */ }
    }
  } catch (e) {
    if (S.pay !== pay) return;
    pay.loading = false;
    pay.error = true;
  }
  paintPayDialog();
}
function payRowHtml(label, valueHtml) {
  return `<div class="setrow"><span class="grow"><span class="d">${esc(label)}</span><span class="t mono pay-break">${valueHtml}</span></span></div>`;
}
function paintPayDialog() {
  const pay = S.pay;
  const body = $('#pay-body');
  if (!pay || !body) return;
  const tr = S.traders.find((x) => x.profile_id === pay.traderId);
  const name = traderHandle(tr || { profile_id: pay.traderId });
  if (pay.loading && !pay.state) {
    body.innerHTML = skelPayHtml();
    return;
  }
  if (pay.error && !pay.state) {
    body.innerHTML = `<div class="empty">${esc(t('payLoadError'))}</div>`
      + `<div class="detail-actions"><button type="button" class="btn compact" id="pay-close">${esc(t('close'))}</button>`
      + `<button type="button" class="btn primary" id="pay-retry">${esc(t('walRetry'))}</button></div>`;
    $('#pay-close').onclick = closeOverlay;
    $('#pay-retry').onclick = (e) => { if (!setBtnBusy(e.currentTarget, true)) return; pay.loading = true; pay.error = false; paintPayDialog(); loadPayState(); };
    return;
  }
  const st = pay.state;
  const price = Number(st.price_usd ?? subPriceOfTrader(pay.traderId)) || 0;
  let html = `<p class="lead-sm"><strong>${esc(t('paySummary', { name, price: fmtUsdtAmount(price) }))}</strong></p>`;
  if (st.mode === 'testnet') html += `<div class="notice err">${esc(t('payTestnet'))}</div>`;
  if (pay.successEndsAt) {
    html += `<div class="notice">${esc(t('paySuccess', { time: fmtDate(pay.successEndsAt) }))}</div>`
      + `<div class="detail-actions"><button type="button" class="btn primary" id="pay-close">${esc(t('close'))}</button></div>`;
    body.innerHTML = html;
    $('#pay-close').onclick = closeOverlay;
    return;
  }
  if (!st.eligible) {
    const noWallet = st.eligibility_code === 'no_main_wallet';
    html += `<div class="notice err">${esc(noWallet ? t('payNoWallet') : (st.eligibility_message || t('errNetwork')))}</div>`
      + `<div class="detail-actions"><button type="button" class="btn compact" id="pay-close">${esc(t('close'))}</button>`
      + (noWallet ? `<button type="button" class="btn primary" id="pay-go-withdraw">${esc(t('payGoWithdraw'))}</button>` : '')
      + `</div>`;
    body.innerHTML = html;
    $('#pay-close').onclick = closeOverlay;
    const go = $('#pay-go-withdraw');
    if (go) go.onclick = () => { closeOverlay(); openWithdrawSettings(); };
    return;
  }
  if (st.subscription_ends_at) {
    html += `<p class="lead-sm">${esc(t('payActiveUntil', { time: fmtDate(st.subscription_ends_at) }))}</p>`;
  }
  const ticket = st.ticket;
  if (ticket) {
    html += `<div class="pay-ticket">${payQrSvg(ticket)}<div class="pay-ticket-rows">`
      + payRowHtml(t('payTicketId'), esc(ticket.ticket_code))
      + payRowHtml(t('payAmountDue'), esc(fmtUsdtAmount(ticket.amount_due_usdt)))
      + (Number(ticket.dompet_applied_usdt) > 0
        ? payRowHtml(t('payDompetApplied'), esc(fmtUsdtAmount(ticket.dompet_applied_usdt))) : '')
      + payRowHtml(t('payNetwork'), esc(ticket.mode === 'testnet' ? 'BSC Testnet (97)' : ticket.network))
      + payRowHtml(t('payPlatformAddress'), esc(ticket.platform_address))
      + payRowHtml(t('paySender'), esc(shortAddress(ticket.sender_address)))
      + `</div></div>`
      + `<div class="notice">${esc(t('payWarnExact'))}</div>`
      + `<p class="lead-sm" id="pay-countdown"></p>`
      + `<p class="lead-sm">${esc(t('payWaiting'))}</p>`
      + `<div class="detail-actions"><button type="button" class="btn compact" id="pay-cancel-ticket">${esc(t('payCancelTicket'))}</button>`
      + `<button type="button" class="btn" id="pay-copy-address">${esc(t('payCopyAddress'))}</button>`
      + `<button type="button" class="btn" id="pay-copy-amount">${esc(t('payCopyAmount'))}</button></div>`;
    body.innerHTML = html;
    const copyText = async (txt) => {
      try { await navigator.clipboard.writeText(txt); toast(t('payCopied')); }
      catch (e) { toast(txt); }
    };
    $('#pay-copy-address').onclick = () => copyText(ticket.platform_address);
    $('#pay-copy-amount').onclick = () => copyText(String(ticket.amount_due_usdt));
    $('#pay-cancel-ticket').onclick = async (e) => {
      if (pay.busy || !setBtnBusy(e.currentTarget, true)) return;
      pay.busy = true;
      pay.cancelled = true;
      const res = await api.cancelPaymentTicket(ticket.id).catch(() => null);
      pay.busy = false;
      setBtnBusy(e.currentTarget, false);
      if (res && res.ok) { pay.expired = false; await loadPayState(); }
      else toast((res && res.message) || t('errNetwork'), true);
    };
    startPayCountdown(ticket);
    return;
  }
  const balance = Number(st.dompet_balance_usdt) || 0;
  const applied = pay.useDompet ? Math.floor(balance * 100) / 100 : 0;
  const covers = pay.useDompet && balance >= price;
  if (pay.expired) html += `<div class="notice err">${esc(t('payExpired'))}</div>`;
  html += `<div class="setrow"><span class="grow"><span class="t">${esc(t('payUseDompet'))}</span>`
    + `<span class="d">${esc(t('payDompetBalance', { amount: fmtUsdtAmount(balance) }))}</span></span>`
    + `<input type="checkbox" id="pay-use-dompet" ${pay.useDompet ? 'checked' : ''} ${balance > 0 ? '' : 'disabled'} aria-label="${esc(t('payUseDompet'))}"></div>`;
  if (covers) html += `<p class="lead-sm">${esc(t('payDompetCovers'))}</p>`;
  else if (pay.useDompet && applied > 0) {
    html += `<p class="lead-sm">${esc(t('payDompetShort', { applied: fmtUsdtAmount(applied) }))}</p>`;
  }
  if (st.main_wallet_address_display) {
    html += payRowHtml(t('payMainWallet'), esc(shortAddress(st.main_wallet_address_display)));
  }
  if (!st.platform_configured && !covers) {
    html += `<div class="notice err">${esc(t('payNotOpen'))}</div>`;
  }
  const primary = covers
    ? `<button type="button" class="btn primary" id="pay-from-dompet" ${pay.busy ? 'disabled' : ''}>${esc(t('payFromDompet'))}</button>`
    : `<button type="button" class="btn primary" id="pay-create" ${pay.busy || !st.platform_configured ? 'disabled' : ''}>${esc(pay.expired ? t('payNewTicket') : t('payCreateTicket'))}</button>`;
  html += `<div class="detail-actions"><button type="button" class="btn compact" id="pay-close">${esc(t('close'))}</button>${primary}</div>`;
  body.innerHTML = html;
  $('#pay-close').onclick = closeOverlay;
  const toggle = $('#pay-use-dompet');
  if (toggle) toggle.onchange = () => {
    pay.useDompet = toggle.checked;
    pay.touchedToggle = true;
    paintPayDialog();
  };
  const create = $('#pay-create');
  if (create) create.onclick = async () => {
    if (pay.busy || !setBtnBusy(create, true)) return;
    pay.busy = true;
    pay.cancelled = false;
    const res = await api.createPaymentTicket(pay.traderId, pay.useDompet).catch(() => null);
    pay.busy = false;
    setBtnBusy(create, false);
    if (res && res.ok) { pay.expired = false; await loadPayState(); }
    else if (res && res.code === 'dompet_covers') { pay.useDompet = true; paintPayDialog(); }
    else { toast((res && res.message) || t('errNetwork'), true); paintPayDialog(); }
  };
  const fromDompet = $('#pay-from-dompet');
  if (fromDompet) fromDompet.onclick = async () => {
    if (pay.busy || !setBtnBusy(fromDompet, true)) return;
    pay.busy = true;
    const res = await api.paySubscriptionFromDompet(pay.traderId).catch(() => null);
    pay.busy = false;
    setBtnBusy(fromDompet, false);
    if (res && res.ok) {
      pay.successEndsAt = res.ends_at;
      try { S.mySubs = await api.listMySubscriptions(S.user.id); } catch (e) { /* abaikan */ }
      paintPayDialog();
    } else {
      toast((res && res.message) || t('errNetwork'), true);
      paintPayDialog();
    }
  };
}
let payTimer = null;
function startPayCountdown(ticket) {
  if (payTimer) clearInterval(payTimer);
  let polls = 0;
  const tick = () => {
    const el = $('#pay-countdown');
    if (!el || !S.pay || !S.pay.state || !S.pay.state.ticket
        || S.pay.state.ticket.id !== ticket.id) {
      clearInterval(payTimer);
      payTimer = null;
      return;
    }
    const ms = new Date(ticket.expires_at).getTime() - Date.now();
    if (ms <= 0) {
      clearInterval(payTimer);
      payTimer = null;
      S.pay.expired = true;
      loadPayState();
      return;
    }
    const mm = String(Math.floor(ms / 60000)).padStart(2, '0');
    const ss = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
    el.textContent = t('payExpiresIn', { time: `${mm}:${ss}` });
    polls++;
    if (polls % 15 === 0) loadPayState();
  };
  tick();
  payTimer = setInterval(tick, 1000);
}

// ----------------------------------------------------------- Pengaturan ---
// Sub-halaman Pengaturan: Akun, Akun Penarikan, Kata sandi dan keamanan.
// R41: Tampilan / Notifikasi / Bahasa PINDAH ke menu Profil (S.profileSub);
// renderer ketiganya tetap di sini dan dipakai ulang dari Profil.
function renderSettings() {
  const body = $('#settings-body');
  if (!body) return;
  if (S.settingsSub !== 'account') S.acctPage = null; // R41: keluar Akun menutup halaman ubahnya
  if (S.settingsSub === 'account') { renderSettingsAccount(body); return; }
  if (S.settingsSub === 'security') { renderSettingsSecurity(body); return; }
  if (S.settingsSub === 'appearance') { renderSettingsAppearance(body); return; }
  if (S.settingsSub === 'notifications') { renderSettingsNotifications(body); return; }
  if (S.settingsSub === 'language') { renderSettingsLanguage(body); return; }
  if (S.settingsSub === 'withdraw') { renderSettingsWithdraw(body); return; }
  const rows = [
    ['account', t('setAccount'), ICONS.user],
    ['withdraw', t('setWithdraw'), ICONS.wallet],
    ['security', t('securityTitle'), ICONS.lock],
  ];
  body.innerHTML = iconBtnHtml('id="set-back-profile"', ICONS.chevL, t('backProfile'), 'backbtn')
    + `<div class="page-head"><h2>${esc(t('settings'))}</h2></div>`
    // R154: kartu putih seperti menu Profil, ikon kiri + chevron kanan.
    + `<div class="card profile-menu-card">`
    + rows.map(([key, title, icon]) =>
    `<button type="button" class="prow" data-setsub="${key}"><span class="ic">${icon}</span><span class="lbl">${esc(title)}</span><span class="ch">${ICONS.chevR}</span></button>`
  ).join('') + `</div>`;
  $('#set-back-profile').addEventListener('click', () => showView('profile'));
  $$('[data-setsub]', body).forEach((b) => {
    b.addEventListener('click', () => { S.settingsSub = b.dataset.setsub; S.settingsOrigin = 'settings'; S.secPage = null; S.acctPage = null; renderSettings(); enterAnim($('#settings-body')); });
  });
}
function settingsBackButton() {
  return iconBtnHtml('id="set-sub-back"', ICONS.chevL, t('backShort'), 'backbtn');
}
function bindSettingsBack() {
  const b = $('#set-sub-back');
  if (!b) return;
  // Di sub-halaman Kata sandi, tombol kembali menutup halaman Ubah
  // (Kata Sandi / Email) dulu; di sub-halaman lain kembali ke daftar.
  b.addEventListener('click', () => {
    if (S.settingsSub === 'security' && S.secPage) { S.secPage = null; renderSettings(); enterAnim($('#settings-body')); return; }
    if (S.settingsSub === 'account' && S.acctPage) { S.acctPage = null; renderSettings(); enterAnim($('#settings-body')); return; }
    // R41: sub-halaman yang dibuka dari Profil (Tampilan / Notifikasi /
    // Bahasa) kembali ke Profil, bukan ke daftar Pengaturan.
    if (S.settingsOrigin === 'profile') { S.profileSub = null; S.settingsOrigin = 'settings'; renderProfile(); enterAnim($('#profile-body')); return; }
    S.settingsSub = null; renderSettings(); enterAnim($('#settings-body'));
  });
}
// R41: render ulang sub-halaman Pengaturan yang sedang terbuka, di wadah
// asalnya: Profil bila dibuka dari Profil, Pengaturan bila dari Pengaturan.
function rerenderSettingsSub() {
  if (S.settingsOrigin === 'profile') { renderProfile(); return; }
  renderSettings();
}
// R41: +1 bulan kalender (sama seperti interval '1 month' server di RPC).
function addOneMonth(iso) {
  const d = new Date(iso);
  return new Date(d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
}
function acctTitleKey(kind) {
  return kind === 'name' ? 'acctChangeName' : kind === 'trader' ? 'acctChangeTrader' : 'acctChangeFollower';
}
function acctUsernameChangedAt(kind) {
  if (kind === 'trader') return S.trader ? S.trader.username_changed_at || null : null;
  return S.profile ? S.profile.username_changed_at || null : null;
}
function renderSettingsAccount(body) {
  if (S.acctPage) { renderSettingsAcctEdit(body, S.acctPage); return; }
  const p = S.profile || {};
  // R41: daftar TEPAT 3 baris (nama, username follower, username trader),
  // nilai sebagai teks polos + SATU tombol pensil per baris, pola yang
  // sama seperti daftar Kata sandi dan keamanan. Tanpa baris foto (ganti
  // foto tetap hanya di menu Profil), tanpa subjudul, tanpa catatan KYC
  // (aturan KYC tetap, penjelasannya sudah ada di Panduan).
  const rows = [
    ['name', t('profileName'), p.display_name || '—'],
    ['follower', t('usernameFollowerLbl'), p.username ? '@' + p.username : '—'],
  ];
  if (S.trader) rows.push(['trader', t('usernameTraderLbl'), S.trader.username ? '@' + S.trader.username : '—']);
  body.innerHTML = settingsBackButton()
    + `<div class="page-head"><h2>${esc(t('setAccount'))}</h2></div>`
    + `<div class="subcard">`
    + rows.map(([kind, label, value]) =>
      `<div class="menurow" style="cursor:default;"><span class="grow"><span class="t">${esc(label)}</span><span class="d">${esc(value)}</span></span><button type="button" class="iconbtn edit" id="acct-open-${kind}" aria-label="${esc(t(acctTitleKey(kind)))}">${ICONS.edit}</button></div>`
    ).join('')
    + `</div>`;
  bindSettingsBack();
  rows.forEach(([kind]) => {
    const b = $('#acct-open-' + kind);
    if (b) b.addEventListener('click', () => { openAcctEdit(kind); S.acctPage = kind; renderSettings(); });
  });
}
// R41: siapkan state edit (draft = nilai saat ini, tanpa konfirmasi pending).
function openAcctEdit(kind) {
  if (kind === 'name') return;
  const ui = S.usernameUI[kind];
  const cur = kind === 'trader' ? (S.trader?.username || '') : (S.profile?.username || '');
  clearTimeout(ui.timer);
  ui.draft = cur;
  ui.res = null;
  ui.pending = null;
}
function renderSettingsAcctEdit(body, kind) {
  if (kind === 'name') { renderSettingsAcctNameEdit(body); return; }
  renderSettingsAcctUsernameEdit(body, kind);
}
function renderSettingsAcctNameEdit(body) {
  const p = S.profile || {};
  const kycVerified = p.kyc_status === 'verified';
  const cur = p.display_name || '';
  const nextChange = p.display_name_changed_at ? addOneMonth(p.display_name_changed_at) : null;
  const inCooldown = !!nextChange && nextChange > new Date();
  // Terkunci (cooldown/KYC): input nonaktif; tombol Simpan TIDAK dirender
  // saat KYC (kunci permanen) dan nonaktif saat cooldown, tanggal alasan
  // tampil di baris yang sama, jadi tidak ada tombol yang tampak bisa
  // diklik tapi mati.
  const locked = kycVerified || inCooldown;
  body.innerHTML = settingsBackButton()
    + `<div class="page-head"><h2>${esc(t('acctChangeName'))}</h2></div>`
    + `<div class="subcard"><form id="acct-name-form" novalidate><div class="field"><label for="acct-name-input">${esc(t('profileName'))}</label><input id="acct-name-input" type="text" maxlength="80" value="${esc(cur)}"${locked ? ' disabled' : ''} />${inCooldown ? `<div class="hint">${esc(t('nameCooldown', { date: fmtDateShort(nextChange.toISOString()) }))}</div>` : ''}</div><div class="form-err" id="acct-name-err" role="alert"></div><div class="detail-actions">${kycVerified ? '' : `<button class="btn primary" type="submit" id="acct-name-save" disabled>${esc(t('save'))}</button>`}<button class="btn compact" type="button" id="acct-name-cancel">${esc(t('cancel'))}</button></div></form></div>`;
  bindSettingsBack();
  const input = $('#acct-name-input');
  const saveBtn = $('#acct-name-save');
  const cancel = () => { S.acctPage = null; renderSettings(); };
  $('#acct-name-cancel').addEventListener('click', cancel);
  $('#acct-name-form').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } });
  if (locked || !input || !saveBtn) return;
  const refresh = () => { saveBtn.disabled = !input.value.trim() || input.value.trim() === cur; };
  input.addEventListener('input', refresh);
  $('#acct-name-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const v = input.value.trim();
    if (!v || v === cur) return;
    const errBox = $('#acct-name-err');
    errBox.textContent = '';
    if (!setBtnBusy(saveBtn, true)) return;
    try {
      const res = await api.setProfileName(v);
      if (!res.ok) {
        errBox.textContent = (res && res.message) || rpcErrorMessage(res) || t('errNetwork');
        setBtnBusy(saveBtn, false);
        refresh();
        return;
      }
      toast(t('nameSaved'));
      await refreshIdentity();
      S.acctPage = null;
      renderSettings();
    } catch (err) {
      showNetErr(errBox);
      setBtnBusy(saveBtn, false);
      refresh();
    }
  });
}
function renderSettingsAcctUsernameEdit(body, kind) {
  const isTrader = kind === 'trader';
  const cur = isTrader ? (S.trader?.username || '') : (S.profile?.username || '');
  const label = isTrader ? t('usernameTraderLbl') : t('usernameFollowerLbl');
  const changedAt = acctUsernameChangedAt(kind);
  const nextChange = changedAt ? addOneMonth(changedAt) : null;
  const inCooldown = !!nextChange && nextChange > new Date();
  body.innerHTML = settingsBackButton()
    + `<div class="page-head"><h2>${esc(t(acctTitleKey(kind)))}</h2></div>`
    + `<div class="subcard"><form class="wal-panel" data-username-form="${kind}" novalidate><div class="field"><label for="acct-uname-input">${esc(label)}</label><input id="acct-uname-input" data-username-input="${kind}" maxlength="30" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(cur)}"><div class="hint">${esc(t('usernameHint'))}</div>${inCooldown ? `<div class="hint">${esc(t('usernameCheckCooldown', { date: fmtDateShort(nextChange.toISOString()) }))}</div>` : ''}<div class="hint" data-username-status="${kind}"></div></div><div id="acct-uname-suggest" style="display:flex;gap:8px;flex-wrap:wrap;"></div><div class="form-err" data-username-err="${kind}" role="alert"></div><div class="detail-actions"><button type="submit" class="btn primary" data-username-submit="${kind}" disabled>${esc(t('save'))}</button><button type="button" class="btn compact" id="acct-uname-cancel">${esc(t('cancel'))}</button></div></form></div>`;
  bindSettingsBack();
  bindAcctUsernameEdit(body, kind, inCooldown);
}
// R41: binder halaman ubah username di Akun: cek ketersediaan langsung
// (debounce seperti bindUsernameForm) + simpan SATU langkah (tanpa
// konfirmasi ui.pending). Dipakai HANYA di halaman Akun; alur setup
// pertama kali di renderTraderWork tetap memakai bindUsernameForm.
function bindAcctUsernameEdit(root, kind, inCooldown) {
  const ui = S.usernameUI[kind];
  const input = root.querySelector('[data-username-input]');
  const statusEl = root.querySelector('[data-username-status]');
  const suggestEl = root.querySelector('#acct-uname-suggest');
  const curOf = () => (kind === 'trader' ? (S.trader?.username || '') : (S.profile?.username || ''));
  const paint = () => {
    paintUsernameStatus(kind, root);
    // Cooldown: tanggal sudah tampil sebagai baris statis di atas, jangan
    // ulangi pesan yang sama di baris status.
    if (ui.res && ui.res.code === 'cooldown' && inCooldown && statusEl) { statusEl.textContent = ''; statusEl.classList.remove('ok', 'bad'); }
    if (suggestEl) {
      if (ui.res && ui.res.code === 'taken') {
        const v = (ui.draft || '').trim().replace(/^@+/, '');
        const cands = [v + '1', v + '2', v + '_id'].filter((c) => c.length <= 30 && c !== curOf() && c !== v);
        suggestEl.innerHTML = cands.map((c) => `<button type="button" class="btn" data-suggest="${esc(c)}">@${esc(c)}</button>`).join('');
        suggestEl.querySelectorAll('[data-suggest]').forEach((b) => b.addEventListener('click', () => {
          input.value = b.dataset.suggest;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.focus();
        }));
      } else {
        suggestEl.innerHTML = '';
      }
    }
  };
  const cancel = () => { clearTimeout(ui.timer); ui.draft = ''; ui.res = null; ui.pending = null; S.acctPage = null; renderSettings(); };
  const cancelBtn = root.querySelector('#acct-uname-cancel');
  if (cancelBtn) cancelBtn.addEventListener('click', cancel);
  const form = root.querySelector('[data-username-form]');
  if (form) form.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } });
  if (input) {
    input.addEventListener('input', () => {
      const v = input.value.trim().replace(/^@+/, '');
      ui.draft = v;
      ui.res = null;
      paint();
      clearTimeout(ui.timer);
      if (!v) return;
      if (v === curOf()) return;
      if (statusEl) { statusEl.textContent = t('usernameChecking'); statusEl.classList.remove('ok', 'bad'); }
      ui.timer = setTimeout(async () => {
        try {
          const r = await api.checkUsername(kind, v);
          if (ui.draft !== v) return;
          ui.res = r;
        } catch (e) {
          ui.res = null;
        }
        paint();
      }, 250);
    });
  }
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const cur = curOf();
      if (!ui.draft || ui.draft === cur) return;
      const errBox = root.querySelector('[data-username-err]');
      const submitBtn = form.querySelector('button[type="submit"]');
      if (!setBtnBusy(submitBtn, true)) return;
      try {
        const r = await api.checkUsername(kind, ui.draft);
        if (!r.ok) {
          ui.res = r;
          paint();
          if (errBox) errBox.textContent = usernameStatusMsg(r).txt;
          return;
        }
        const value = r.value || ui.draft;
        let res;
        // Ronde 70: ubah username trader ikut mengubah display name
        // (nama tampilan trader = username trader, bukan nama profil).
        if (kind === 'trader') res = await api.setupTraderIdentity(value, value);
        else res = await api.setFollowerUsername(value);
        if (!res.ok) {
          if (errBox) errBox.textContent = (res && res.message) || rpcErrorMessage(res) || t('errNetwork');
          return;
        }
        ui.draft = '';
        ui.res = null;
        ui.pending = null;
        toast((cur ? t('usernameChanged') : t('usernameSet')) + '@' + value);
        await refreshIdentity();
        S.acctPage = null;
        renderSettings();
      } catch (err) {
        if (errBox) errBox.textContent = t('errNetwork');
      } finally {
        setBtnBusy(submitBtn, false);
        paint();
      }
    });
  }
}
function renderSettingsSecurity(body) {
  // Sub-halaman "Ubah Kata Sandi" / "Ubah Email", satu layar pola
  // Binance + kode email (R141/R146); ubah email memakai kata sandi
  // saat ini, ubah kata sandi tidak.
  if (S.secPage === 'pw') { renderSettingsPwForm(body); return; }
  if (S.secPage === 'email') { renderSettingsEmailForm(body); return; }
  body.innerHTML = settingsBackButton()
    + `<div class="page-head"><h2>${esc(t('securityTitle'))}</h2></div>`
    + `<div class="subcard">
      <div class="menurow" style="cursor:default;"><span class="grow"><span class="t">${esc(t('email'))}</span><span class="d">${esc(S.user?.email || '—')}</span></span><button type="button" class="iconbtn edit" id="sec-open-email" aria-label="${esc(t('secChangeEmail'))}">${ICONS.edit}</button></div>
      <div class="menurow" style="cursor:default;"><span class="grow"><span class="t">${esc(t('password'))}</span><span class="d">••••••••</span></span><button type="button" class="iconbtn edit" id="sec-open-pw" aria-label="${esc(t('secChangePw'))}">${ICONS.edit}</button></div>
    </div>`;
  bindSettingsBack();
  $('#sec-open-pw').addEventListener('click', () => { S.secPage = 'pw'; renderSettings(); });
  $('#sec-open-email').addEventListener('click', () => { S.secPage = 'email'; renderSettings(); });
}
function renderSettingsPwForm(body) {
  // Satu layar pola Ubah Email R141 (R146), tanpa kolom kata sandi
  // saat ini atas perintah user. Ambil kode meminta server mengirim
  // kode ke email akun; Kirim memverifikasi kode di server dan
  // menolak kata sandi baru yang sama dengan kata sandi akun.
  // Kata sandi tidak disimpan ke state.
  body.innerHTML = settingsBackButton()
    + `<div class="page-head"><h2>${esc(t('secChangePw'))}</h2></div>`
    + `<div class="subcard">
      <form id="pw-form" novalidate>
        <div class="notice">${esc(t('secPwWithdrawWarn'))}</div>
        <div class="field">
          <label for="pw-new">${esc(t('secPwNew'))}</label>
          ${secretInputHtml('<input id="pw-new" type="password" autocomplete="new-password" />')}
          ${pwMeterHtml('pw')}
        </div>
        <div class="field">
          <label for="pw-confirm">${esc(t('secPwRepeat'))}</label>
          ${secretInputHtml('<input id="pw-confirm" type="password" autocomplete="new-password" />')}
          <div class="hint match-hint" id="pw-match-hint"></div>
        </div>
        ${codeInputHtml('pw-code', 'pw-get-code', t('secVerifyCode'), 'password',
          codeDestinationHint(S.user?.email))}
        <div class="notice err" id="pw-err" hidden></div>
        <div class="detail-actions"><button class="btn primary" type="submit" id="pw-send">${esc(t('secEmailSubmit'))}</button></div>
      </form></div>`;
  bindSettingsBack();
  refreshCodeCooldowns();
  let requestId = '';
  let busy = false;
  const showErr = (msg) => {
    const errBox = $('#pw-err');
    errBox.textContent = msg;
    errBox.hidden = false;
  };
  const pwNew = $('#pw-new');
  const pwCf = $('#pw-confirm');
  const pwMatchHint = $('#pw-match-hint');
  const refreshPwHint = () => {
    pwMatchHint.classList.remove('ok', 'bad');
    if (!pwCf.value) { pwMatchHint.textContent = ''; return; }
    if (pwNew.value === pwCf.value) {
      pwMatchHint.textContent = t('passwordMatch');
      pwMatchHint.classList.add('ok');
    } else {
      pwMatchHint.textContent = t('passwordMismatch');
      pwMatchHint.classList.add('bad');
    }
  };
  pwNew.addEventListener('input', () => {
    refreshPwHint();
    refreshPwMeter('pw', pwNew.value);
  });
  pwCf.addEventListener('input', refreshPwHint);
  const readPwForm = () => {
    $('#pw-err').hidden = true;
    if (!passwordValid(pwNew.value)) {
      showErr(t('authErrWeak'));
      return false;
    }
    if (pwNew.value !== pwCf.value) {
      showErr(t('passwordMismatch'));
      return false;
    }
    return true;
  };
  let busyBtn = null;
  const setBusy = (v, btn) => {
    busy = v;
    if (v) {
      busyBtn = btn;
      [$('#pw-get-code'), $('#pw-send')].forEach((b) => {
        if (b && b !== btn) b.disabled = true;
      });
      setBtnBusy(btn, true);
    } else {
      setBtnBusy(busyBtn, false);
      busyBtn = null;
      [$('#pw-get-code'), $('#pw-send')].forEach((b) => {
        if (b) b.disabled = false;
      });
      refreshCodeCooldowns();
    }
  };
  $('#pw-get-code').addEventListener('click', async () => {
    if (busy || !readPwForm()) return;
    setBusy(true, $('#pw-get-code'));
    try {
      const res = await api.requestPasswordChange();
      if (res && res.ok) {
        requestId = res.request_id;
        startCodeCooldown('password');
        toast(t('secPwCodeSent'));
        $('#pw-code').focus();
      } else {
        showErr((res && res.message) || t('errNetwork'));
      }
    } catch (err) {
      showErr(t('errNetwork'));
    } finally {
      setBusy(false);
    }
  });
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || !readPwForm()) return;
    if (!/^\d{6}$/.test($('#pw-code').value.trim())) {
      showErr(t('secEmailCodeInvalid'));
      return;
    }
    if (!requestId) {
      showErr(t('secEmailGetCodeFirst'));
      return;
    }
    setBusy(true, $('#pw-send'));
    try {
      const res = await api.confirmPasswordChange(
        requestId, $('#pw-code').value.trim(), pwNew.value);
      if (res && res.ok) {
        clearSecrets();
        S.walletState = null;
        S.secPage = null;
        toast(t('secPwChanged'));
        renderSettings();
        return;
      }
      showErr((res && res.message) || t('errNetwork'));
    } catch (err) {
      showErr(t('errNetwork'));
    } finally {
      if ($('#pw-send')) setBusy(false);
    }
  });
}
function renderSettingsEmailForm(body) {
  // Satu layar model Binance + kata sandi saat ini (R141). Ambil kode
  // meminta server memverifikasi kata sandi lalu mengirim kode ke
  // email baru; Kirim memverifikasi kata sandi lagi + kode di server.
  // Kata sandi tidak disimpan ke state.
  body.innerHTML = settingsBackButton()
    + `<div class="page-head"><h2>${esc(t('secChangeEmail'))}</h2></div>`
    + `<div class="subcard">
      <form id="email-form" novalidate>
        <div class="notice">${esc(t('secEmailWithdrawWarn'))}</div>
        <div class="field">
          <label for="em-password">${esc(t('secEmailCurrentPassword'))}</label>
          ${secretInputHtml('<input id="em-password" type="password" autocomplete="current-password" />')}
        </div>
        <div class="field">
          <label for="em-new">${esc(t('secEmailNew'))}</label>
          <input id="em-new" type="email" maxlength="80" autocomplete="email" />
        </div>
        ${codeInputHtml('em-code', 'em-get-code', t('secEmailCode'), 'email')}
        <div class="notice err" id="em-err" hidden></div>
        <div class="detail-actions"><button class="btn primary" type="submit" id="em-send">${esc(t('secEmailSubmit'))}</button></div>
      </form></div>`;
  bindSettingsBack();
  refreshCodeCooldowns();
  let requestId = '';
  let busy = false;
  const showErr = (msg) => {
    const errBox = $('#em-err');
    errBox.textContent = msg;
    errBox.hidden = false;
  };
  const readEmailForm = () => {
    $('#em-err').hidden = true;
    const em = $('#em-new').value.trim();
    if (!em || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) {
      showErr(t('authErrEmail'));
      return '';
    }
    if (S.user && em.toLowerCase() === String(S.user.email || '').toLowerCase()) {
      showErr(t('secEmailSame'));
      return '';
    }
    if (!$('#em-password').value) {
      showErr(t('secEmailPasswordRequired'));
      return '';
    }
    return em;
  };
  let busyBtn = null;
  const setBusy = (v, btn) => {
    busy = v;
    if (v) {
      busyBtn = btn;
      [$('#em-get-code'), $('#em-send')].forEach((b) => {
        if (b && b !== btn) b.disabled = true;
      });
      setBtnBusy(btn, true);
    } else {
      setBtnBusy(busyBtn, false);
      busyBtn = null;
      [$('#em-get-code'), $('#em-send')].forEach((b) => {
        if (b) b.disabled = false;
      });
      refreshCodeCooldowns();
    }
  };
  $('#em-get-code').addEventListener('click', async () => {
    if (busy) return;
    const em = readEmailForm();
    if (!em) return;
    setBusy(true, $('#em-get-code'));
    try {
      const res = await api.requestEmailChange(em, $('#em-password').value);
      if (res && res.ok) {
        requestId = res.request_id;
        startCodeCooldown('email');
        toast(t('secEmailCodeSent'));
        $('#em-code').focus();
      } else {
        showErr((res && res.message) || t('errNetwork'));
      }
    } catch (err) {
      showErr(t('errNetwork'));
    } finally {
      setBusy(false);
    }
  });
  $('#email-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const em = readEmailForm();
    if (!em) return;
    if (!/^\d{6}$/.test($('#em-code').value.trim())) {
      showErr(t('secEmailCodeInvalid'));
      return;
    }
    if (!requestId) {
      showErr(t('secEmailGetCodeFirst'));
      return;
    }
    setBusy(true, $('#em-send'));
    try {
      const res = await api.confirmEmailChange(
        requestId, $('#em-code').value.trim(), $('#em-password').value);
      if (res && res.ok) {
        clearSecrets();
        if (S.user) S.user.email = res.new_email || em;
        try { await api.refreshSession(); } catch (err) { /* email sudah berubah */ }
        S.walletState = null;
        S.secPage = null;
        toast(t('secEmailChanged'));
        renderSettings();
        return;
      }
      showErr((res && res.message) || t('errNetwork'));
    } catch (err) {
      showErr(t('errNetwork'));
    } finally {
      if ($('#em-send')) setBusy(false);
    }
  });
}
function renderSettingsAppearance(body) {
  const pref = getThemePref();
  body.innerHTML = settingsBackButton()
    + `<div class="page-head"><h2>${esc(t('theme'))}</h2></div>`
    + `<div class="subcard"><p>${esc(t('setAppearanceSub'))}</p>
      <div class="seg" role="group">
        <button type="button" data-theme-opt="auto" aria-pressed="${pref === 'auto'}" aria-label="${esc(t('themeAuto'))}" title="${esc(t('themeAuto'))}">${ICONS.autoTheme}</button>
        <button type="button" data-theme-opt="light" aria-pressed="${pref === 'light'}" aria-label="${esc(t('themeLight'))}" title="${esc(t('themeLight'))}">${ICONS.sun}</button>
        <button type="button" data-theme-opt="dark" aria-pressed="${pref === 'dark'}" aria-label="${esc(t('themeDark'))}" title="${esc(t('themeDark'))}">${ICONS.moon}</button>
      </div></div>`;
  bindSettingsBack();
  $$('[data-theme-opt]', body).forEach((b) => {
    b.addEventListener('click', () => {
      setThemePref(b.dataset.themeOpt);
      rerenderSettingsSub();
    });
  });
}
function renderSettingsNotifications(body) {
  const prefs = getNotifPrefs();
  const items = [
    ['newSignal', t('notifToggleNew')],
    ['tpSl', t('notifToggleTpSl')],
    ['sub', t('notifToggleSub')],
    ['edited', t('notifToggleEdited')],
    ['dup', t('notifToggleDup')],
  ];
  // Baris izin sistem: mengikuti izin browser (default / granted / denied).
  const sysPerm = ('Notification' in window) ? Notification.permission : 'unsupported';
  const sysDesc = sysPerm === 'granted' ? t('notifSysAllowed')
    : sysPerm === 'denied' ? t('notifSysDenied')
    : sysPerm === 'unsupported' ? t('notifSysUnsupported') : t('notifSysDesc');
  body.innerHTML = settingsBackButton()
    + `<div class="page-head"><h2>${esc(t('setNotif'))}</h2></div>`
    + `<div class="subcard">`
    + `<div class="setrow"><span class="grow"><span class="t">${esc(t('notifSysTitle'))}</span><span class="d">${esc(sysDesc)}</span></span><label class="switch"><input type="checkbox" id="sys-notif-cb" ${sysPerm === 'granted' ? 'checked' : ''} ${sysPerm === 'granted' || sysPerm === 'unsupported' ? 'disabled' : ''} aria-label="${esc(t('notifSysTitle'))}"><span class="slider"></span></label></div>`
    + items.map(([key, label]) => `<div class="setrow"><span class="grow"><span class="t">${esc(label)}</span></span><label class="switch"><input type="checkbox" data-notif-pref="${key}" ${prefs[key] ? 'checked' : ''} aria-label="${esc(label)}"><span class="slider"></span></label></div>`).join('')
    + `</div>`;
  bindSettingsBack();
  const sysCb = $('#sys-notif-cb');
  if (sysCb) sysCb.addEventListener('change', async () => {
    try { await Notification.requestPermission(); } catch (e) { /* abaikan */ }
    rerenderSettingsSub();
  });
  $$('[data-notif-pref]', body).forEach((cb) => {
    cb.addEventListener('change', () => {
      const next = getNotifPrefs();
      next[cb.dataset.notifPref] = cb.checked;
      saveNotifPrefs(next);
      paintNotifBadge();
      if (S.notifOpen) renderNotifPanel();
    });
  });
}

function renderSettingsLanguage(body) {
  body.innerHTML = settingsBackButton()
    + `<div class="page-head"><h2>${esc(t('language'))}</h2></div>`
    + `<div class="subcard"><p>${esc(t('setLangSub'))}</p>
      <div class="seg" role="group">
        <button type="button" data-lang-opt="id" aria-pressed="${getLang() === 'id'}">Indonesia</button>
        <button type="button" data-lang-opt="en" aria-pressed="${getLang() === 'en'}">English</button>
      </div></div>`;
  bindSettingsBack();
  $$('[data-lang-opt]', body).forEach((b) => {
    b.addEventListener('click', async () => {
      setLang(b.dataset.langOpt);
      applyI18n();
      // R41: showView('profile') mereset S.profileSub, dari Profil render
      // ulang langsung supaya tetap di sub-halaman Bahasa.
      if (S.settingsOrigin === 'profile') { renderProfile(); return; }
      showView('settings');
    });
  });
}
// ------------------------------------------------------------- Dompet ---
// R128: saldo dompet USDT asli dari get_my_dompet, riwayat mutasi +
// tiket, riwayat langganan, tombol Tarik. R191: antrean penarikan
// admin pindah ke ruang Admin. Keadaan penarikan dari
// get_my_withdrawal_state.
async function loadDompetState() {
  S.dompetLoading = true;
  S.dompetError = false;
  try {
    const [st, subs, wd] = await Promise.all([
      api.getMyDompet(),
      api.listMySubscriptions(S.user.id).catch(() => S.mySubs),
      api.getMyWithdrawalState().catch(() => null),
    ]);
    if (!st || !st.ok) throw new Error('dompet-state');
    S.dompet = st;
    S.mySubs = subs;
    if (wd && wd.ok) S.wdState = wd;
  } catch (e) {
    S.dompetError = true;
  }
  S.dompetLoading = false;
  if (S.view === 'wallet') renderWallet();
}
async function loadAdminWithdrawals() {
  S.wdAdminLoading = true;
  S.wdAdminError = false;
  try {
    const [res, hot] = await Promise.all([
      api.getAdminWithdrawals(),
      api.checkHotWallet().catch(() => null),
    ]);
    if (!res || !res.ok) throw new Error('wd-admin');
    S.wdAdmin = res;
    if (hot && hot.ok) S.wdHot = hot;
  } catch (e) {
    S.wdAdminError = true;
  }
  S.wdAdminLoading = false;
  if (S.view === 'admin' && S.adminTab === 'withdraw') renderAdmin();
}
function wdStatusLabel(status) {
  const keys = {
    pending: 'wdStatusPending', approved: 'wdStatusApproved',
    sending: 'wdStatusSending', sent: 'wdStatusSent',
    failed: 'wdStatusFailed', rejected: 'wdStatusRejected',
  };
  return t(keys[status] || 'wdStatusPending');
}
function wdStatusText() {
  const wd = S.wdState;
  if (!wd) return t('walletLead');
  const block = wd.withdrawal_block || {};
  if (block.blocked && block.reason === 'frozen') return t('wdStatusFrozen');
  if (block.blocked) {
    return t('wdStatusCooldown', { time: fmtDate(block.until) });
  }
  if (wd.kyc_required) return t('walletKycLock');
  if (wd.active_withdrawal_id) return t('wdStatusActive');
  if (wd.monthly_used) return t('wdStatusMonthly');
  return t('wdStatusReady', {
    amount: fmtUsdtAmount(wd.total_available_usdt),
  });
}
function dompetKindLabel(kind) {
  const keys = {
    subscription_payment: 'dompetKindPayment',
    late_payment_credit: 'dompetKindLate',
    wrong_amount_credit: 'dompetKindWrong',
    prorata_refund: 'dompetKindProrata',
    withdrawal: 'dompetKindWithdrawal',
  };
  return t(keys[kind] || 'dompetKindPayment');
}
function ticketStatusLabel(status) {
  const keys = {
    pending: 'ticketStatusPending', paid: 'ticketStatusPaid',
    expired: 'ticketStatusExpired', cancelled: 'ticketStatusCancelled',
  };
  return t(keys[status] || 'ticketStatusPending');
}
function dompetRowsHtml(tab, range, custom) {
  const st = S.dompet;
  if (!st) return '';
  if (tab === 'subs') {
    const rows = (S.mySubs || [])
      .filter((x) => withinHistRange(x.created_at || x.started_at, range, custom));
    if (!rows.length) return `<div class="empty"><strong>${esc(t('walletSubsEmpty'))}</strong></div>`;
    S.subDetailRows = rows;
    return rows.map((x, i) => {
      const emb = x.traders && !Array.isArray(x.traders) ? x.traders : null;
      const name = emb && emb.username ? '@' + emb.username
        : traderHandle(S.traders.find((tr) => tr.profile_id === x.trader_id) || {});
      return `<button class="menurow" type="button" data-subdetail="${i}"><span class="grow">`
        + `<span class="t">${esc(t('dompetSubRow', { name }))}</span>`
        + `<span class="d">${esc(t('dompetSubUntil', { time: fmtDate(x.ends_at) }))}</span></span>`
        + `<span class="mono">${esc(fmtUsdtAmount(x.price_usd))}</span>`
        + `<span class="marrow">${ICONS.chevR}</span></button>`;
    }).join('');
  }
  const ledger = (st.ledger || [])
    .filter((l) => l.kind !== 'withdrawal')
    .map((l) => ({
    detailKind: 'ledger', detail: l,
    at: l.created_at,
    label: dompetKindLabel(l.kind)
      + (l.trader_username ? ' @' + l.trader_username : ''),
    sub: fmtDate(l.created_at),
    amount: Number(l.amount_usdt) || 0,
  }));
  const tickets = (st.tickets || []).map((x) => ({
    detailKind: 'ticket', detail: x,
    at: x.created_at,
    label: t('dompetTicketRow', { code: x.ticket_code })
      + (x.trader_username ? ' @' + x.trader_username : ''),
    sub: ticketStatusLabel(x.status) + ' · ' + fmtDate(x.created_at),
    amount: -(Number(x.amount_due_usdt) || 0),
    ticket: true,
  }));
  const withdrawals = ((S.wdState && S.wdState.withdrawals) || [])
    .map((w) => ({
      detailKind: 'withdrawal', detail: w,
      at: w.created_at,
      label: dompetKindLabel('withdrawal'),
      sub: wdStatusLabel(w.status) + ' \u00b7 ' + fmtDate(w.created_at),
      amount: -(Number(w.amount_usdt) || 0),
    }));
  const rows = [...ledger, ...tickets, ...withdrawals]
    .filter((r) => withinHistRange(r.at, range, custom))
    .sort((a, b) => new Date(b.at) - new Date(a.at));
  if (!rows.length) return `<div class="empty"><strong>${esc(t('dompetEmptyTx'))}</strong></div>`;
  S.txDetailRows = rows;
  return rows.map((r, i) => `<button class="menurow" type="button" data-txdetail="${i}"><span class="grow">`
    + `<span class="t">${esc(r.label)}</span>`
    + `<span class="d">${esc(r.sub)}</span></span>`
    + `<span class="mono">${r.ticket ? '' : (r.amount > 0 ? '+' : '')}${esc(fmtUsdtAmount(r.amount))}</span>`
    + `<span class="marrow">${ICONS.chevR}</span></button>`).join('');
}
// R134: daftar pelanggan trader pemilik (RPC get_my_subscribers).
async function loadSubscribers(box) {
  const el = $('#subs-list', box);
  if (!el) return;
  try {
    const res = await api.getMySubscribers();
    if (!res || !res.ok) throw new Error('subs');
    const rows = res.subscribers || [];
    if (!rows.length) {
      el.innerHTML = `<div class="empty"><strong>${esc(t('officeSubsEmpty'))}</strong>${esc(t('officeSubsNote'))}</div>`;
      return;
    }
    el.innerHTML = rows.map((x) => {
      const st = x.status === 'active' ? t('subsActive')
        : x.status === 'cancelled' ? t('subsCancelled') : t('subsExpired');
      const meta = t('subsRowMeta', {
        start: fmtDateShort(x.started_at), end: fmtDateShort(x.ends_at) });
      const earn = Number(x.trader_share_usdt) > 0
        ? ' \u00b7 ' + t('subsEarning', { amount: fmtUsdtAmount(x.trader_share_usdt) })
          + (Number(x.payments) > 1 ? ' (' + t('subsPayments', { n: x.payments }) + ')' : '')
        : '';
      return `<div class="menurow" style="cursor:default;"><span class="grow">`
        + `<span class="t">@${esc(x.follower_username || '-')} <span class="pill${x.status === 'active' ? ' gold' : ''}">${esc(st)}</span></span>`
        + `<span class="d">${esc(meta)}${esc(earn)}</span></span>`
        + `<span class="mono">${esc(fmtUsdtAmount(x.price_usd))}</span></div>`;
    }).join('');
  } catch (e) {
    el.innerHTML = `<div class="empty"><strong>${esc(t('subsLoadError'))}</strong></div>`;
  }
}
// R134: detail transaksi dompet dari baris riwayat yang diklik.
function txDetailRow(label, value, mono) {
  if (value === null || value === undefined || value === '') return '';
  return `<div class="tx-detail-row"><span class="tx-detail-label">${esc(label)}</span>`
    + `<span class="tx-detail-value${mono ? ' mono' : ''}">${esc(value)}</span></div>`;
}
function openTxDetail(kind, data) {
  const mode = data.mode || (S.dompet && S.dompet.mode) || 'testnet';
  const explorer = data.tx_hash
    ? (mode === 'mainnet' ? 'https://bscscan.com/tx/' : 'https://testnet.bscscan.com/tx/')
      + data.tx_hash : null;
  let rows = '';
  if (kind === 'ticket') {
    rows = txDetailRow(t('txTicket'), data.ticket_code, true)
      + txDetailRow(t('txTrader'), data.trader_username ? '@' + data.trader_username : '')
      + txDetailRow(t('txStatus'), ticketStatusLabel(data.status))
      + txDetailRow(t('txPrice'), fmtUsdtAmount(data.price_usd))
      + txDetailRow(t('txDompetApplied'), Number(data.dompet_applied_usdt) > 0 ? fmtUsdtAmount(data.dompet_applied_usdt) : '')
      + txDetailRow(t('txUniqueAmount'), fmtUsdtAmount(data.amount_due_usdt))
      + txDetailRow(t('txNetwork'), 'BEP20 \u00b7 ' + mode)
      + txDetailRow(t('txSender'), data.sender_address, true)
      + txDetailRow(t('txPlatform'), data.platform_address, true)
      + txDetailRow(t('txTime'), fmtDate(data.created_at))
      + txDetailRow(t('txExpires'), fmtDate(data.expires_at))
      + txDetailRow(t('txPaidAt'), data.paid_at ? fmtDate(data.paid_at) : '')
      + txDetailRow(t('txHash'), data.tx_hash, true);
  } else {
    rows = txDetailRow(t('txKind'), dompetKindLabel(data.kind))
      + txDetailRow(t('txTrader'), data.trader_username ? '@' + data.trader_username : '')
      + txDetailRow(t('txAmount'), (Number(data.amount_usdt) > 0 ? '+' : '') + fmtUsdtAmount(data.amount_usdt))
      + txDetailRow(t('txBalanceAfter'), fmtUsdtAmount(data.balance_after_usdt))
      + txDetailRow(t('txTicket'), data.ticket_code, true)
      + txDetailRow(t('txTime'), fmtDate(data.created_at))
      + txDetailRow(t('txNote'), data.note)
      + txDetailRow(t('txHash'), data.tx_hash, true);
  }
  openOverlay(`<div class="overlay-head"><h2>${esc(t('txDetailTitle'))}</h2><span class="spacer"></span>${iconBtnHtml('id="ov-close"', ICONS.x, t('close'))}</div>`
    + rows
    + (explorer ? `<div class="detail-actions"><a class="btn" href="${esc(explorer)}" target="_blank" rel="noopener">${esc(t('txExplorer'))}</a></div>` : ''));
  const close = $('#ov-close');
  if (close) close.addEventListener('click', closeOverlay);
}
// R145: detail riwayat langganan dari baris yang diklik. Data existing:
// langganan saya + tiket dompet yang subscription_id-nya sama.
function openSubDetail(x) {
  const emb = x.traders && !Array.isArray(x.traders) ? x.traders : null;
  const name = emb && emb.username ? '@' + emb.username
    : traderHandle(S.traders.find((tr) => tr.profile_id === x.trader_id) || {});
  const active = x.status !== 'cancelled' && new Date(x.ends_at) > new Date();
  const status = x.status === 'cancelled' ? t('subsCancelled')
    : active ? t('subsActive') : t('subsExpired');
  const daysLeft = active
    ? Math.max(0, Math.ceil((new Date(x.ends_at) - Date.now()) / 86400000)) : 0;
  const codes = ((S.dompet && S.dompet.tickets) || [])
    .filter((tk) => tk.subscription_id && tk.subscription_id === x.id)
    .map((tk) => tk.ticket_code);
  const rows = txDetailRow(t('txTrader'), name)
    + txDetailRow(t('txStatus'), status)
    + txDetailRow(t('subStarted'), fmtDate(x.started_at))
    + txDetailRow(t('subEnds'), fmtDate(x.ends_at))
    + txDetailRow(t('subDaysLeft'), t('subDays', { n: daysLeft }))
    + txDetailRow(t('txPrice'), fmtUsdtAmount(x.price_usd))
    + txDetailRow(t('txTicket'), codes.join(', '), true);
  openOverlay(`<div class="overlay-head"><h2>${esc(t('subDetailTitle'))}</h2><span class="spacer"></span>${iconBtnHtml('id="ov-close"', ICONS.x, t('close'))}</div>`
    + rows);
  const close = $('#ov-close');
  if (close) close.addEventListener('click', closeOverlay);
}
// R150: detail penarikan label-nilai pola openTxDetail. Dipakai baris
// riwayat pengguna dan baris antrean/riwayat admin (admin=true
// menambah pengguna + tombol Setujui/Tolak/Kirim ulang).
function openWithdrawalDetail(w, admin) {
  const mode = (admin ? S.wdAdmin && S.wdAdmin.mode
    : S.wdState && S.wdState.mode) || 'testnet';
  const explorer = w.tx_hash
    ? (mode === 'mainnet' ? 'https://bscscan.com/tx/'
      : 'https://testnet.bscscan.com/tx/') + w.tx_hash : null;
  const name = w.trader_username ? '@' + w.trader_username
    : w.follower_username ? '@' + w.follower_username : '';
  const rows = (admin ? txDetailRow(t('wdUser'), name) : '')
    + txDetailRow(t('txStatus'), wdStatusLabel(w.status))
    + txDetailRow(t('txAmount'), fmtUsdtAmount(w.amount_usdt))
    + (Number(w.earnings_amount_usdt) > 0
      ? txDetailRow(t('wdFromEarnings'), fmtUsdtAmount(w.earnings_amount_usdt)) : '')
    + (Number(w.dompet_amount_usdt) > 0
      ? txDetailRow(t('wdFromDompet'), fmtUsdtAmount(w.dompet_amount_usdt)) : '')
    + txDetailRow(t('walletMain'), w.destination_display, true)
    + txDetailRow(t('txTime'), fmtDate(w.created_at))
    + (w.sent_at ? txDetailRow(t('wdSentAt'), fmtDate(w.sent_at)) : '')
    + (w.failure_kind
      ? txDetailRow(t('wdFailure'),
        w.failure_kind + (w.failure_detail ? ' · ' + w.failure_detail : '')) : '')
    + txDetailRow(t('txHash'), w.tx_hash, true);
  const wdOpen = admin && ['pending','approved','failed'].includes(w.status);
  const canAct = admin && adminCanAct(w);
  const canApprove = canAct && w.status === 'pending';
  const canResend = canAct && (w.status === 'approved' || w.status === 'failed'
    || w.status === 'sending');
  const canReject = canAct && (w.status === 'pending' || w.status === 'approved'
    || (w.status === 'failed' && w.failure_kind !== 'unknown'));
  openOverlay(`<div class="overlay-head"><h2>${esc(t('wdDetailTitle'))}</h2><span class="spacer"></span>${admin ? adminTaskBtnHtml('withdrawal', w, wdOpen) : ''}${iconBtnHtml('id="ov-close"', ICONS.x, t('close'))}</div>`
    + rows + (admin ? adminClaimHtml('withdrawal', w, wdOpen) : '')
    + `<div class="detail-actions">`
    + (explorer ? `<a class="btn" href="${esc(explorer)}" target="_blank" rel="noopener">${esc(t('txExplorer'))}</a>` : '')
    + (canReject ? `<button type="button" class="btn" id="wd-reject">${esc(t('wdReject'))}</button>` : '')
    + (canApprove ? `<button type="button" class="btn primary" id="wd-approve">${esc(t('wdApprove'))}</button>` : '')
    + (canResend ? `<button type="button" class="btn primary" id="wd-approve">${esc(t('wdResend'))}</button>` : '')
    + `</div>`);
  $('#ov-close').addEventListener('click', closeOverlay);
  bindAdminClaimButtons($('#overlay-sheet'), w, () => openWithdrawalDetail(w, true));
  const approveBtn = $('#wd-approve');
  if (approveBtn) approveBtn.addEventListener('click', async () => {
    if (!setBtnBusy(approveBtn, true)) return;
    const rejectBtn = $('#wd-reject');
    if (rejectBtn) rejectBtn.disabled = true;
    const approved = await api.approveWithdrawal(w.id).catch(() => null);
    if (!approved || !approved.ok) {
      toast(walletErrText(approved), true);
      setBtnBusy(approveBtn, false);
      if (rejectBtn) rejectBtn.disabled = false;
      return;
    }
    const sent = await api.sendWithdrawal(w.id).catch(() => null);
    if (sent && sent.ok) toast(t('wdApprovedSent'));
    else toast((sent && sent.message) || t('wdSendFailed'), true);
    closeOverlay();
    loadAdminWithdrawals();
    loadDompetState();
    loadNotifications();
  });
  const rejectBtn = $('#wd-reject');
  if (rejectBtn) rejectBtn.addEventListener('click', async () => {
    if (!setBtnBusy(rejectBtn, true)) return;
    const approveBtn2 = $('#wd-approve');
    if (approveBtn2) approveBtn2.disabled = true;
    const res = await api.rejectWithdrawal(w.id).catch(() => null);
    if (res && res.ok) {
      toast(t('wdRejected'));
      closeOverlay();
      loadAdminWithdrawals();
      loadDompetState();
    } else {
      toast(walletErrText(res), true);
      setBtnBusy(rejectBtn, false);
      if (approveBtn2) approveBtn2.disabled = false;
    }
  });
}
// R150: form Tarik. Jumlah string desimal persis, rincian sumber
// penghasilan dulu lalu dompet tampil langsung, kode email pola
// codeInputHtml + kisi email tersamar existing.
function openWithdrawForm() {
  const wd = S.wdState;
  if (!wd) return;
  let requestId = null;
  let amountAtCode = '';
  const total = Number(wd.total_available_usdt) || 0;
  const earningsAvail = Number(wd.earnings_available_usdt) || 0;
  const defaultAmount = String(total).replace(/\.?0+$/, '') || '0';
  openOverlay(`<div class="overlay-head"><h2>${esc(t('walletWithdraw'))}</h2><span class="spacer"></span>${iconBtnHtml('id="ov-close"', ICONS.x, t('close'))}</div>`
    + `<form id="wd-form" novalidate>`
    + `<div class="field"><label for="wd-amount">${esc(t('wdAmount'))}</label>`
    + `<input id="wd-amount" type="text" inputmode="decimal" autocomplete="off" value="${esc(defaultAmount)}" />`
    + `<span class="hint">${esc(t('wdAvailable', { amount: fmtUsdtAmount(total) }))}</span></div>`
    + `<div id="wd-split"></div>`
    + txDetailRow(t('walletMain'), wd.main_wallet_address_display || '', true)
    + codeInputHtml('wd-code', 'wd-get-code', t('walCode'), 'withdrawal',
      codeDestinationHint(S.user?.email))
    + `<div class="notice err" id="wd-err" hidden></div>`
    + `<div class="detail-actions"><button type="button" class="btn compact" id="wd-cancel">${esc(t('cancel'))}</button>`
    + `<button type="submit" class="btn primary" id="wd-submit">${esc(t('wdSubmit'))}</button></div></form>`);
  $('#ov-close').addEventListener('click', closeOverlay);
  $('#wd-cancel').addEventListener('click', closeOverlay);
  refreshCodeCooldowns();
  const amountInput = $('#wd-amount');
  const errBox = $('#wd-err');
  const readAmount = () => {
    let text = amountInput.value.trim();
    if (text.includes(',') && !text.includes('.')) text = text.replace(',', '.');
    return text;
  };
  const paintSplit = () => {
    const amount = Number(readAmount()) || 0;
    const earnPart = Math.min(amount, earningsAvail);
    const dompetPart = Math.max(0, amount - earnPart);
    $('#wd-split').innerHTML =
      (earnPart > 0 ? txDetailRow(t('wdFromEarnings'), fmtUsdtAmount(earnPart)) : '')
      + (dompetPart > 0 ? txDetailRow(t('wdFromDompet'), fmtUsdtAmount(dompetPart)) : '');
    if (requestId && readAmount() !== amountAtCode) requestId = null;
  };
  amountInput.addEventListener('input', paintSplit);
  paintSplit();
  const validAmount = () => {
    const text = readAmount();
    if (!/^\d+(\.\d{1,6})?$/.test(text)) return null;
    const value = Number(text);
    if (value < 5 || value > total) return null;
    return text;
  };
  $('#wd-get-code').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    errBox.hidden = true;
    const amount = validAmount();
    if (!amount) {
      errBox.textContent = t('wdAmountInvalid');
      errBox.hidden = false;
      return;
    }
    if (!setBtnBusy(btn, true)) return;
    const res = await api.requestWithdrawalCode(amount).catch(() => null);
    setBtnBusy(btn, false);
    if (res && res.ok) {
      requestId = res.request_id;
      amountAtCode = amount;
      startCodeCooldown('withdrawal');
      toast(t('walCodeSent'));
    } else {
      errBox.textContent = walletErrText(res);
      errBox.hidden = false;
      refreshCodeCooldowns();
    }
  });
  $('#wd-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    errBox.hidden = true;
    if (!requestId) {
      errBox.textContent = t('wdGetCodeFirst');
      errBox.hidden = false;
      return;
    }
    const submit = $('#wd-submit');
    if (!setBtnBusy(submit, true)) return;
    const res = await api.confirmWithdrawal(
      requestId, $('#wd-code').value.trim()).catch(() => null);
    setBtnBusy(submit, false);
    if (res && res.ok) {
      toast(t('wdSubmitted'));
      closeOverlay();
      loadDompetState();
      loadNotifications();
    } else {
      errBox.textContent = walletErrText(res);
      errBox.hidden = false;
    }
  });
}

// R191 klaim tugas: satu admin menangani, admin lain terkunci.
// Kepala admin tetap bisa bertindak dan melepas klaim siapa pun.
function adminClaimMine(row) {
  return !!(row && (row.claimed_by_me || (row.claimed_by && row.claimed_by === S.user?.id)));
}
function adminCanAct(row) {
  return S.adminRole === 'head' || adminClaimMine(row);
}
function adminClaimLabel(row) {
  if (!row || !row.claimed_by) return '';
  return adminClaimMine(row) ? t('adminClaimMine')
    : t('adminClaimBy', { user: row.claimed_by_username || '' });
}
function adminClaimHtml(type, row, open) {
  if (!open || !row.claimed_by) return '';
  const locked = !adminClaimMine(row) && S.adminRole !== 'head';
  return `<div class="tx-detail-row"><span class="tx-detail-label">${esc(adminClaimLabel(row))}</span>`
    + (locked ? `<span class="tx-detail-value">${esc(t('adminClaimLocked', { user: row.claimed_by_username || '' }))}</span>` : '')
    + `</div>`;
}
// R191 revisi3: Ambil tugas dan Lepas tugas sama-sama di atas,
// sebelah kiri tombol Tutup pada kepala detail laporan/penarikan.
function adminTaskBtnHtml(type, row, open) {
  if (!open) return '';
  if (!row.claimed_by) {
    return `<button type="button" class="btn primary compact" data-claim-task="${type}" data-claim-id="${esc(row.id)}">${esc(t('adminClaim'))}</button>`;
  }
  if (!(adminClaimMine(row) || S.adminRole === 'head')) return '';
  return `<button type="button" class="btn compact" data-release-task="${type}" data-claim-id="${esc(row.id)}">${esc(t('adminRelease'))}</button>`;
}
function bindAdminClaimButtons(root, row, reopen) {
  if (!root) return;
  $$('[data-claim-task],[data-release-task]', root).forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!setBtnBusy(btn, true)) return;
      const release = !!btn.dataset.releaseTask;
      const type = btn.dataset.claimTask || btn.dataset.releaseTask;
      try {
        const res = release ? await api.releaseAdminTask(type, row.id)
          : await api.claimAdminTask(type, row.id);
        if (!res || !res.ok) {
          if (res && res.claim) Object.assign(row, res.claim);
          toast(t('adminClaimFailed')); reopen(); return;
        }
        if (release) { row.claimed_by = null; row.claimed_by_username = null; row.claimed_by_me = false; }
        else if (res.claim) Object.assign(row, res.claim);
        toast(t(release ? 'adminReleaseToast' : 'adminClaimToast'));
        reopen();
      } catch { toast(t('adminClaimFailed')); }
      finally { setBtnBusy(btn, false); }
    });
  });
}

// R150: panel Admin, antrean + riwayat baris klik detail.
function wdAdminRowsHtml(rows, emptyKey) {
  if (!rows.length) {
    return `<div class="empty"><strong>${esc(t(emptyKey))}</strong></div>`;
  }
  return rows.map((w) => {
    const i = S.wdAdminRows.indexOf(w);
    const name = w.trader_username ? '@' + w.trader_username
      : w.follower_username ? '@' + w.follower_username : w.user_id;
    return `<button class="menurow" type="button" data-wdadmin="${i}"><span class="grow">`
      + `<span class="t">${esc(name)}</span>`
      + `<span class="d">${esc(wdStatusLabel(w.status))} · ${esc(fmtDate(w.created_at))}${adminClaimLabel(w) ? ' · ' + esc(adminClaimLabel(w)) : ''}</span></span>`
      + `<span class="mono">${esc(fmtUsdtAmount(w.amount_usdt))}</span>`
      + `<span class="marrow">${ICONS.chevR}</span></button>`;
  }).join('');
}
// R191: panel penarikan admin pindah dari Dompet ke ruang Admin.
function adminWithdrawalsHtml() {
  const adm = S.wdAdmin;
  let inner;
  if (S.wdAdminLoading && !adm) {
    inner = skelAdminHtml();
  } else if (S.wdAdminError && !adm) {
    inner = `<div class="empty">${esc(t('wdAdminError'))}</div>`
      + `<div class="detail-actions"><button type="button" class="btn" id="wd-admin-retry">${esc(t('walRetry'))}</button></div>`;
  } else if (adm) {
    S.wdAdminRows = [...(adm.queue || []), ...(adm.history || [])];
    // R192: saldo hot wallet jadi kartu seperti saldo Dompet
    // (badge jaringan, label, angka besar) supaya terbaca.
    inner = (S.wdHot
      ? `<div class="wal-hero"><span class="demo-badge">${esc(t('walletHeroBadge'))}</span>`
        + `<div class="wal-bal-label">${esc(t('wdHotWallet'))}</div>`
        + `<div class="wal-bal-value mono" style="margin-bottom:0;">${esc(fmtUsdtAmount(S.wdHot.balance_usdt))}</div></div>` : '')
      + `<div class="wd-admin-grid">`
      + `<div class="card"><h3 class="section">${esc(t('wdQueue'))}</h3>`
      + wdAdminRowsHtml(adm.queue || [], 'wdQueueEmpty') + `</div>`
      + `<div class="card"><h3 class="section">${esc(t('wdHistory'))}</h3>`
      + wdAdminRowsHtml(adm.history || [], 'wdHistoryEmpty') + `</div></div>`;
  } else inner = skelAdminHtml();
  if (!adm && !S.wdAdminLoading) loadAdminWithdrawals();
  return adm || !S.wdAdminError ? inner : `<div class="card">${inner}</div>`;
}
function bindAdminWithdrawals(body) {
  const retry = $('#wd-admin-retry', body);
  if (retry) retry.addEventListener('click', () => {
    if (!setBtnBusy(retry, true)) return;
    loadAdminWithdrawals();
    renderAdmin();
  });
  $$('[data-wdadmin]', body).forEach((b) => {
    b.addEventListener('click', () => {
      const w = (S.wdAdminRows || [])[Number(b.dataset.wdadmin)];
      if (w) openWithdrawalDetail(w, true);
    });
  });
}
function renderWallet() {
  const body = $('#wallet-body');
  if (!body) return;
  const tab = S.walletTab === 'subs' ? 'subs' : 'tx';
  const range = S.walletRange;
  const st = S.dompet;
  if (S.dompetLoading && !st) {
    body.innerHTML = skelDompetHtml();
    return;
  }
  let listHtml;
  if (S.dompetError && !st) {
    listHtml = `<div class="empty">${esc(t('dompetLoadError'))}</div>`
      + `<div class="detail-actions"><button type="button" class="btn" id="dompet-retry">${esc(t('walRetry'))}</button></div>`;
  } else listHtml = dompetRowsHtml(tab, range, S.walletCustom);
  const mainWallet = st && st.main_wallet_address_display;
  // R131: saldo dompet kolom kiri, riwayat kanan; urutan DOM ini juga
  // membuat saldo tampil duluan di atas saat kolom menumpuk di HP.
  body.innerHTML = `<div class="cols cols-wallet"><div>`
    + `<div class="wal-hero"><span class="demo-badge">${esc(t('walletHeroBadge'))}</span>`
    + `<div class="wal-bal-label">${esc(t('walletBalLabel'))}</div><div class="wal-bal-value mono">${esc(fmtUsdtAmount(st ? st.balance_usdt : 0))}</div>`
    + `<div class="wal-actions"><button type="button" class="btn" id="wallet-withdraw-btn" ${S.wdState && !S.adminRole ? '' : 'disabled'}>${esc(t('walletWithdraw'))}</button></div>`
    // R133: wallet utama + aturan/status penarikan di dalam kartu saldo
    // yang sama, tiap baris bertumpuk rata kiri label di atas nilai.
    + `<div class="wal-info">`
    + (mainWallet
      ? `<div class="wal-info-row"><span class="wal-info-label">${esc(t('walletMain'))}</span>`
        + `<span class="wal-info-value wal-addr-value"><span class="mono" title="${esc(mainWallet)}">${esc(shortAddress(mainWallet))}</span>`
        + iconBtnHtml('id="wallet-copy-main"', ICONS.copy, t('payCopyAddress'), 'wal-copy-btn')
        + `</span></div>`
      : `<div class="wal-info-row"><span class="wal-info-label">${esc(t('walletMain'))}</span>`
        + `<span class="wal-info-value"><b>${esc(t('walletNoAcc'))}</b>${S.adminRole ? '' : ` <button type="button" class="linkbtn" id="wallet-add-acc">${esc(t('walletAddAcc'))}</button> ${esc(t('walletNoAccSuffix'))}`}</span></div>`)
    + `<div class="wal-info-row"><span class="wal-info-label">${esc(t('walletWithdrawLabel'))}</span>`
    + `<span class="wal-info-value">${esc(t('walletLead'))}</span></div>`
    + `<div class="wal-info-row"><span class="wal-info-label">${esc(t('walletStatus'))}</span>`
    + `<span class="wal-info-value wal-status-value"><span class="wal-status-line">${esc(wdStatusText())}</span>`
    + `</span></div></div></div>`
    + `</div><div class="card">`
    + `<div class="subtabs" role="tablist" aria-label="${esc(t('walletTitle'))}">`
    + `<button type="button" class="subtab" role="tab" data-waltab="tx" aria-selected="${tab === 'tx'}">${esc(t('walletHistTx'))}</button>`
    + `<button type="button" class="subtab" role="tab" data-waltab="subs" aria-selected="${tab === 'subs'}">${esc(t('walletHistSubs'))}</button></div>`
    + `<h3 class="section">${esc(tab === 'tx' ? t('walletHistTx') : t('walletHistSubs'))}</h3>`
    + `<div class="row df-row" style="margin-bottom:12px;"><button type="button" class="chip" data-waltx="all" aria-pressed="${range === 'ALL'}">${esc(t('rangeAll'))}</button>${dateFilterBarHtml('wallet')}</div>`
    + listHtml
    + `</div></div>`;
  const withdrawBtn = $('#wallet-withdraw-btn');
  if (withdrawBtn) withdrawBtn.addEventListener('click', openWithdrawForm);
  const addAcc = $('#wallet-add-acc');
  if (addAcc) addAcc.addEventListener('click', () => openWithdrawSettings());
  const copyMain = $('#wallet-copy-main');
  if (copyMain) copyMain.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(mainWallet); toast(t('payCopied')); }
    catch (e) { toast(mainWallet); }
  });
  const retry = $('#dompet-retry');
  if (retry) retry.addEventListener('click', () => { if (setBtnBusy(retry, true)) { loadDompetState(); renderWallet(); } });
  const waltxAll = $('[data-waltx="all"]', body);
  if (waltxAll) waltxAll.addEventListener('click', () => { S.walletRange = 'ALL'; renderWallet(); });
  $$('[data-waltab]', body).forEach((b) => {
    b.addEventListener('click', () => { S.walletTab = b.dataset.waltab; renderWallet(); enterAnim($('#wallet-body')); });
  });
  bindDateFilter(body, 'wallet', () => renderWallet());
  $$('[data-txdetail]', body).forEach((b) => {
    b.addEventListener('click', () => {
      const r = (S.txDetailRows || [])[Number(b.dataset.txdetail)];
      if (r && r.detailKind === 'withdrawal') openWithdrawalDetail(r.detail, false);
      else if (r) openTxDetail(r.detailKind, r.detail);
    });
  });
  $$('[data-subdetail]', body).forEach((b) => {
    b.addEventListener('click', () => {
      const x = (S.subDetailRows || [])[Number(b.dataset.subdetail)];
      if (x) openSubDetail(x);
    });
  });
  if (!st && !S.dompetLoading) loadDompetState();
}

// Ronde 15 (#3): tampilan gabungan "Bantuan & Panduan" — satu baris menu
// Profil membuka satu view dengan dua sub-tab (Panduan | Bantuan). Kedua
// isi dirender utuh oleh renderGuide()/renderHelp() yang sudah ada; di
// sini hanya sub-tab + visibilitas yang diatur.
function renderHelpGuide() {
  const tabs = $('#helpguide-tabs');
  if (tabs) {
    tabs.innerHTML = `<div class="subtabs" role="tablist">
      <button class="subtab" role="tab" data-hgtab="guide" aria-selected="${S.helpGuideTab === 'guide'}">${esc(t('guide'))}</button>
      <button class="subtab" role="tab" data-hgtab="help" aria-selected="${S.helpGuideTab === 'help'}">${esc(t('helpGuideTabHelp'))}</button>
    </div>`;
    $$('[data-hgtab]', tabs).forEach((b) => {
      b.addEventListener('click', () => { S.helpGuideTab = b.dataset.hgtab; renderHelpGuide(); enterAnim($('#helpguide-guide')); enterAnim($('#helpguide-help')); });
    });
  }
  // R30: label tombol kembali mengikuti konteks — di halaman detail
  // Panduan, tombol kembali mengarah ke daftar Panduan.
  syncHelpGuideBack();
  const g = $('#helpguide-guide');
  if (g) g.hidden = S.helpGuideTab !== 'guide';
  const h = $('#helpguide-help');
  if (h) h.hidden = S.helpGuideTab !== 'help';
  // Render keduanya (yang tersembunyi tetap dirender supaya isi lengkap
  // saat tab dibuka); petunjuk scroll tabel dihitung saat tab terlihat.
  renderGuide();
  renderHelp();
}

// R30: label tombol kembali tampilan Bantuan & Panduan mengikuti konteks
// (daftar -> "Kembali ke Profil", detail seksi -> "Kembali ke Panduan").
// Dipanggil dari renderHelpGuide() DAN renderGuide() — perubahan guideSub
// terjadi lewat renderGuide() (klik baris / tombol kembali detail), jadi
// sinkronisasi hanya di renderHelpGuide() tidak cukup.
function syncHelpGuideBack() {
  // R119: tombol kembali ikon saja, tujuan persisnya di tooltip.
  const hgBack = $('#btn-helpguide-back');
  if (!hgBack) return;
  const label = (S.helpGuideTab === 'guide' && S.guideSub) ? t('backGuide') : t('backProfile');
  hgBack.setAttribute('aria-label', label);
  hgBack.setAttribute('title', label);
}

function reportReasonLabel(code) {
  const map = { manipulated_signal: 1, suspected_fraud: 2, unrealistic_claims: 3, other: 4 };
  return t('helpReportReason' + (map[code] || 4));
}
function reportStatusLabel(status) {
  return t(status === 'reviewed' ? 'helpReportReviewed' : status === 'closed' ? 'helpReportClosed' : status === 'rejected' ? 'helpReportRejected' : 'helpReportReceived');
}
function reportRowHtml(r, admin) {
  const who = admin && r.reporter_username ? ` · @${esc(r.reporter_username)}` : '';
  const doneBtn = '';
  return `<button type="button" class="hist-row report-row" data-report-detail="${esc(r.id)}" aria-label="${esc(t('helpReportDetailTitle'))} @${esc(r.trader_username || '')}"><span class="p mono">@${esc(r.trader_username || '')}${who}</span><span class="pill">${esc(reportReasonLabel(r.reason))}</span><span style="color:var(--muted)">${esc(fmtDate(r.created_at))}</span><span class="pill ok">${esc(reportStatusLabel(r.status))}</span>${admin && adminClaimLabel(r) ? `<span class="pill">${esc(adminClaimLabel(r))}</span>` : ''}</button>`
    + doneBtn;
}
// R188 revisi4: klik baris laporan membuka detail pesan lengkap,
// pola overlay label-nilai yang sama dengan detail transaksi.
// Admin melihat pelapor dan bisa menandai selesai dari detail;
// pengguna melihat laporannya sendiri tanpa pelapor.
function openReportDetail(r, admin, replyMode = '') {
  const open = admin && r.status !== 'closed' && r.status !== 'rejected';
  const canAct = open && adminCanAct(r);
  // R188 revisi10: dropdown Sanksi admin sebaris di kanan baris
  // Trader pada detail laporan. Beku 1/7/30 hari atau banned
  // permanen; memilih durasi tetap membuka konfirmasi.
  const traderRow = canAct
    ? `<div class="tx-detail-row report-trader-row"><span class="report-trader-main">`
      + `<span class="tx-detail-label">${esc(t('helpReportTrader'))}</span>`
      + `<span class="tx-detail-value">${esc(r.trader_username ? '@' + r.trader_username : '')}</span></span>`
      + sanctionDropdownHtml('report-sanction', 'report-sanction') + `</div>`
    : txDetailRow(t('helpReportTrader'), r.trader_username ? '@' + r.trader_username : '');
  const rows = (admin ? txDetailRow(t('helpReportReporter'), r.reporter_username ? '@' + r.reporter_username : '') : '')
    + traderRow
    + txDetailRow(t('helpReportReason'), reportReasonLabel(r.reason))
    + txDetailRow(t('txStatus'), reportStatusLabel(r.status))
    + txDetailRow(t('txTime'), fmtDate(r.created_at))
    + `<div class="tx-detail-row"><span class="tx-detail-label">${esc(t('helpReportMessage'))}</span>`
    + `<span class="tx-detail-value" style="white-space:pre-wrap;">${esc(r.description || '')}</span></div>`;
  // R188 revisi11-13: balasan admin nempel di detail laporan yang
  // sama. Awalnya kolom balasan sembunyi, hanya tombol Kirim
  // balasan yang tampil bersama Tolak/Tandai. Klik Kirim balasan
  // atau Edit balasan membuka kolom dan menyembunyikan
  // Tolak/Tandai; sesudah Simpan balasan kolom sembunyi lagi dan
  // Tolak/Tandai tampil kembali.
  const replies = Array.isArray(r.replies) ? r.replies : [];
  const lastReply = replies.length ? replies[replies.length - 1] : null;
  const editing = admin && replyMode === 'edit' && !!lastReply;
  const composing = admin && replyMode === 'compose' && !lastReply;
  const replyFormOpen = editing || composing;
  const doneBtn = canAct && !replyFormOpen
    ? `<div class="detail-actions report-actions"><button type="button" class="btn danger compact" data-report-reject="${esc(r.id)}" data-report-trader="${esc(r.trader_username || '')}">${esc(t('helpReportReject'))}</button><button type="button" class="btn primary compact" data-report-done="${esc(r.id)}">${esc(t('helpReportMarkDone'))}</button></div>`
    : '';
  const visibleReplies = editing ? replies.slice(0, -1) : replies;
  const repliesHtml = visibleReplies.map((x) =>
    `<div class="tx-detail-row report-reply"><span class="tx-detail-label">${esc(t('helpReportReply'))} · ${esc(fmtDate(x.updated_at || x.created_at))}</span>`
    + `<span class="tx-detail-value" style="white-space:pre-wrap;">${esc(x.message || '')}</span></div>`).join('');
  const replyArea = !canAct ? ''
    : replyFormOpen
      ? `<form id="report-reply-form" novalidate><div class="field"><label for="report-reply-text">${esc(t(editing ? 'helpReportReplyEdit' : 'helpReportReply'))}</label>`
        + `<textarea id="report-reply-text" maxlength="500" rows="3" placeholder="${esc(t('helpReportReplyWrite'))}">${esc(editing ? lastReply.message || '' : '')}</textarea></div>`
        + `<div class="detail-actions"><button type="button" class="btn compact" id="report-reply-cancel">${esc(t('cancel'))}</button>`
        + `<button type="submit" class="btn primary compact">${esc(t('helpReportReplySave'))}</button></div></form>`
      : !lastReply
        ? `<div class="detail-actions"><button type="button" class="btn primary compact" id="report-reply-open">${esc(t('helpReportReplySend'))}</button></div>`
        : `<div class="detail-actions"><button type="button" class="btn compact" id="report-reply-edit">${esc(t('helpReportReplyEdit'))}</button></div>`;
  openOverlay(`<div class="overlay-head"><h2>${esc(t('helpReportDetailTitle'))}</h2><span class="spacer"></span>${adminTaskBtnHtml('report', r, open)}${iconBtnHtml('id="ov-close"', ICONS.x, t('close'))}</div>`
    + rows + (admin ? adminClaimHtml('report', r, open) : '') + repliesHtml + replyArea + doneBtn);
  const close = $('#ov-close');
  if (close) close.addEventListener('click', closeOverlay);
  bindAdminReportButtons($('#overlay-sheet'), true);
  bindAdminClaimButtons($('#overlay-sheet'), r, () => openReportDetail(r, true));
  const openReplyForm = (mode) => {
    openReportDetail(r, true, mode);
    const textEl = $('#report-reply-text');
    if (textEl) {
      textEl.focus();
      textEl.setSelectionRange(textEl.value.length, textEl.value.length);
    }
  };
  const openReplyBtn = $('#report-reply-open');
  if (openReplyBtn) openReplyBtn.addEventListener('click', () => openReplyForm('compose'));
  const editReplyBtn = $('#report-reply-edit');
  if (editReplyBtn) editReplyBtn.addEventListener('click', () => openReplyForm('edit'));
  const cancelReplyBtn = $('#report-reply-cancel');
  if (cancelReplyBtn) cancelReplyBtn.addEventListener('click', () => openReportDetail(r, true));
  const replyFormEl = $('#report-reply-form');
  if (replyFormEl) replyFormEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('#report-reply-text')?.value?.trim() || '';
    if (!text) return;
    const btn = replyFormEl.querySelector('button[type="submit"]');
    if (!setBtnBusy(btn, true)) return;
    try {
      const res = editing
        ? await api.adminEditLastReportReply(r.id, text)
        : await api.adminReplyReport(r.id, text);
      if (!res || !res.ok || !res.reply) {
        toast(t(editing ? 'helpReportReplyEditFailed' : 'helpReportReplyFailed'));
        return;
      }
      r.replies = editing
        ? [...replies.slice(0, -1), res.reply]
        : [...replies, res.reply];
      toast(t(editing ? 'helpReportReplyEditedToast' : 'helpReportReplyToast'));
      openReportDetail(r, true);
    } catch (err) {
      toast(t(editing ? 'helpReportReplyEditFailed' : 'helpReportReplyFailed'));
    } finally { setBtnBusy(btn, false); }
  });
  if (canAct) bindSanctionDropdown('report-sanction', r.trader_username || '',
    (kind, days) => api.adminSanctionTrader(r.id, kind, days),
    () => openReportDetail(r, true, replyMode),
    () => { r.status = 'closed'; closeOverlay(); if (S.view === 'admin') renderAdmin(); });
}
// R188 revisi7+9: satu dropdown sanksi pola filter Peringkat
// dipakai detail laporan dan profil trader kunjungan. Pilih
// durasi membuka konfirmasi; penegakan selalu di server.
function sanctionDropdownHtml(id, cls) {
  return `<div class="field ${cls}"><label>${esc(t('helpSanctionLbl'))}</label>`
    + dropdownHtml(id, [
      ['', t('helpSanctionPick')],
      ['freeze1', t('helpFreeze1')], ['freeze7', t('helpFreeze7')],
      ['freeze30', t('helpFreeze30')], ['ban', t('helpBan')],
    ], '') + `</div>`;
}
function bindSanctionDropdown(id, username, apply, onCancelOrFail, onDone) {
  bindDropdown(id);
  const input = $('#' + id);
  if (!input) return;
  input.addEventListener('change', (e) => {
    const v = e.target.value;
    if (!v) return;
    const kind = v === 'ban' ? 'ban' : 'freeze';
    const days = v === 'ban' ? null : Number(v.replace('freeze', ''));
    confirmSanction(null, username, kind, days, apply, onCancelOrFail, onDone);
  });
}
async function confirmSanction(btn, username, kind, days, apply, onCancelOrFail, onDone) {
  const yes = await confirmDialog(
    t('helpSanctionTitle'),
    kind === 'ban'
      ? t('helpSanctionConfirmBan', { user: username })
      : t('helpSanctionConfirmFreeze', { user: username, days }),
    kind === 'ban' ? t('helpBan') : t('helpFreeze' + days));
  if (!yes) { if (onCancelOrFail) onCancelOrFail(); return; }
  if (btn && !setBtnBusy(btn, true)) return;
  try {
    const res = await apply(kind, days);
    if (!res || !res.ok) {
      toast(t('helpSanctionFailed'));
      if (onCancelOrFail) onCancelOrFail();
      return;
    }
    toast(kind === 'ban' ? t('helpSanctionToastBan') : t('helpSanctionToastFreeze', { days }));
    if (onDone) onDone();
  } catch (err) {
    toast(t('helpSanctionFailed'));
    if (onCancelOrFail) onCancelOrFail();
  } finally { if (btn) setBtnBusy(btn, false); }
}
// R188 revisi6+7: sanksi juga di profil trader kunjungan, khusus
// admin dan bukan profil sendiri. Status admin ditentukan server
// lewat get_admin_reports yang sama dengan Bantuan; pengguna biasa
// tidak melihat dropdown ini sama sekali.
function paintTraderProfileSanction() {
  const box = $('#tp-admin-sanction');
  if (!box) return;
  const traderId = S.traderProfileId;
  const tr = S.traders.find((x) => x.profile_id === traderId);
  // R191: sanksi khusus kepala + Admin Moderasi (server penegak).
  if (!['head', 'moderation'].includes(S.adminRole) || !tr || traderId === S.user?.id) {
    box.innerHTML = '';
    return;
  }
  // R188 revisi7: dropdown pola filter Peringkat (.field label +
  // dropdownHtml) di sebelah Langganan; pilih durasi membuka
  // konfirmasi yang sama, batal/gagal/selesai mengembalikan
  // dropdown ke pilihan awal.
  box.innerHTML = sanctionDropdownHtml('tp-sanction', 'tp-sanction');
  bindSanctionDropdown('tp-sanction',
    tr.username || traderHandle(tr).replace(/^@/, ''),
    (k, d) => api.adminSanctionTraderDirect(traderId, k, d),
    paintTraderProfileSanction, paintTraderProfileSanction);
}
function bindReportRows(body, admin) {
  $$('[data-report-detail]', body).forEach((btn) => {
    btn.addEventListener('click', () => {
      const rows = admin ? ((S.adminReports && S.adminReports.reports) || []) : (S.reports || []);
      const r = rows.find((x) => x.id === btn.dataset.reportDetail);
      if (r) openReportDetail(r, admin);
    });
  });
}
// R191: laporan masuk di ruang Admin. Admin menandai selesai di
// sana; status di daftar pengguna berubah jadi Selesai.
function adminReportsHtml() {
  const rows = (S.adminReports && S.adminReports.reports) || [];
  const inner = rows.length
    ? rows.map((r) => reportRowHtml(r, true)).join('')
    : `<div class="empty"><strong>${esc(t('helpReportEmpty'))}</strong></div>`;
  return `<div class="card"><h3 class="section">${esc(t('helpAdminReports'))}</h3>` + inner + `</div>`;
}

function adminRoleLabel(role) {
  if (!role) return t('adminRoleNone');
  return t(role === 'head' ? 'adminRoleHead' : role === 'finance' ? 'adminRoleFinance' : 'adminRoleModeration');
}
// R191 revisi5: tambah admin mengikuti skema tambah wallet:
// daftar admin + tombol tambah, form fokus (daftar sembunyi)
// berisi username saja + pilihan peran, Batal/Simpan. Kepala saja
// (server tetap penegak di set_admin_role). Baris admin bisa
// diedit untuk ubah peran atau melepas admin.
// R195: tiap admin membuat username khususnya sendiri satu kali.
// Kolomnya di subtab Peran admin, di atas kartu peran admin. Nama
// sementara bernomor diganti sekali, sesudah itu terkunci.
function adminOwnUsernameHtml() {
  if (!S.adminRole) return '';
  const locked = S.adminUsernameCustom;
  const value = locked && S.adminUsername ? '@' + S.adminUsername : '';
  return `<div class="card"><div class="wal-head"><span class="wal-head-title">${esc(t('adminUsernameTitle'))}</span></div>`
    + `<form id="admin-username-form" novalidate><div class="field">`
    + `<input id="au-username" name="username" aria-label="${esc(t('adminUsernameTitle'))}" autocomplete="off" spellcheck="false" placeholder="@username" value="${esc(value)}" ${locked ? 'readonly' : 'required'}>`
    + `<span class="hint">${esc(t(locked ? 'adminUsernameLocked' : 'adminUsernameHint'))}</span></div>`
    + (locked ? '' : `<div class="detail-actions"><button type="submit" class="btn primary compact">${esc(t('adminUsernameSave'))}</button></div>`)
    + `</form></div>`;
}
function bindAdminOwnUsernameForm(body) {
  const form = $('#admin-username-form', body);
  if (!form || S.adminUsernameCustom) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = form.username.value.trim().replace(/^@+/, '');
    if (!username) { toast(t('adminUsernameInvalid')); return; }
    const btn = form.querySelector('button[type=submit]');
    if (!setBtnBusy(btn, true)) return;
    try {
      const res = await api.setMyAdminUsername(username);
      if (!res || !res.ok) {
        const keys = { taken: 'adminUsernameTaken', format: 'adminUsernameInvalid',
          reserved: 'adminUsernameReserved', already_set: 'adminUsernameLocked' };
        toast(t(keys[res && res.code] || 'adminUsernameFailed'));
        if (res && res.code === 'already_set') loadAdminRole();
        return;
      }
      S.adminUsername = res.admin_username || username;
      S.adminUsernameCustom = true;
      S.adminRoles = null;
      toast(t('adminUsernameSaved'));
      renderAdmin();
    } catch { toast(t('adminUsernameFailed')); }
    finally { setBtnBusy(btn, false); }
  });
}
function adminRolesHtml() {
  if (!S.adminRoles || !S.adminRoles.is_head) return '';
  const f = S.adminRoleForm;
  const head = `<div class="wal-head"><span class="wal-head-title">${esc(t('adminRolesTitle'))}</span>`
    + (f ? '' : iconBtnHtml('id="ar-add-open"', ICONS.plus, t('adminRoleAdd'), 'primary')) + `</div>`;
  if (f) {
    const opts = [['finance', t('adminRoleFinance')], ['moderation', t('adminRoleModeration')],
      ['head', t('adminRoleHead')], ...(f.edit ? [['', t('adminRoleNone')]] : [])];
    return `<div class="card">` + head
      + `<form id="admin-role-form" novalidate><div class="wal-grid">`
      + `<div class="field"><label for="ar-username">${esc(t('adminRoleUsername'))}</label>`
      + `<input id="ar-username" name="username" autocomplete="off" spellcheck="false" placeholder="@username" value="${esc(f.username)}" ${f.edit ? 'readonly' : ''} required></div>`
      + `<div class="field"><label>${esc(t('adminRoleLabel'))}</label>${dropdownHtml('ar-role', opts, f.role)}</div></div>`
      + `<div class="detail-actions"><button type="submit" class="btn primary compact">${esc(t(f.edit ? 'adminRoleSave' : 'adminRoleAdd'))}</button>`
      + `<button type="button" class="btn compact" id="ar-cancel">${esc(t('cancel'))}</button></div></form></div>`;
  }
  const rows = (S.adminRoles.admins || []).map((a) =>
    `<div class="hist-row admin-role-row"><span class="admin-role-main"><span class="p mono">@${esc(a.username || '')}</span><span class="pill ok">${esc(adminRoleLabel(a.admin_role))}</span></span>`
    + iconBtnHtml(`data-ar-edit="${esc(a.username || '')}" data-ar-role="${esc(a.admin_role || '')}"`, ICONS.edit, t('adminRoleEdit'))
    + `</div>`).join('');
  return `<div class="card">` + head + rows + `</div>`;
}
function loadAdminRoles() {
  if (S.adminRolesLoading || S.adminRoles) return;
  S.adminRolesLoading = true;
  api.listAdminRoles().then((r) => { S.adminRoles = r; })
    .catch(() => { S.adminRoles = { is_head: false, admins: [] }; })
    .finally(() => { S.adminRolesLoading = false; if (S.view === 'admin') renderAdmin(); });
}
function bindAdminRoleForm(body) {
  const open = $('#ar-add-open', body);
  if (open) open.addEventListener('click', () => {
    S.adminRoleForm = { username: '', role: 'finance', edit: false };
    renderAdmin();
    const input = $('#ar-username'); if (input) input.focus();
  });
  $$('[data-ar-edit]', body).forEach((btn) => {
    btn.addEventListener('click', () => {
      S.adminRoleForm = { username: btn.dataset.arEdit, role: btn.dataset.arRole, edit: true };
      renderAdmin();
    });
  });
  const cancel = $('#ar-cancel', body);
  if (cancel) cancel.addEventListener('click', () => {
    S.adminRoleForm = null;
    renderAdmin();
  });
  const form = $('#admin-role-form', body);
  if (!form) return;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = form.username.value.trim().replace(/^@+/, '');
    if (!username) { toast(t('adminRoleFailed')); return; }
    const btn = form.querySelector('button[type=submit]');
    if (!setBtnBusy(btn, true)) return;
    try {
      const res = await api.setAdminRole(username, $('#ar-role').value);
      if (!res || !res.ok) {
        toast(t(res && res.code === 'not_found' ? 'adminRoleNotFound' : 'adminRoleFailed'));
        return;
      }
      toast(t(S.adminRoleForm && S.adminRoleForm.edit ? 'adminRoleSaved' : 'adminRoleAdded'));
      S.adminRoleForm = null;
      S.adminRoles = null; S.adminAudit = null;
      loadAdminRoles(); loadAdminRole();
      renderAdmin();
    } catch { toast(t('adminRoleFailed')); }
    finally { setBtnBusy(btn, false); }
  });
}
function loadAdminReports() {
  if (S.adminReportsLoading || S.adminReports) return;
  S.adminReportsLoading = true;
  api.listAdminReports()
    .then((admin) => { S.adminReports = admin; })
    .catch(() => { S.adminReports = { is_admin: false, reports: [] }; })
    .finally(() => {
      S.adminReportsLoading = false;
      if (S.view === 'admin') renderAdmin();
    });
}
function bindAdminReportButtons(body, fromDetail) {
  if (!body) return;
  const bind = (selector, status, toastKey, failKey, confirm) => {
    $$(selector, body).forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (confirm) {
          const yes = await confirmDialog(t('helpReportReject'),
            t('helpReportRejectConfirm', { user: btn.dataset.reportTrader || '' }),
            t('helpReportReject'));
          if (!yes) return;
        }
        if (!setBtnBusy(btn, true)) return;
        try {
          const id = btn.dataset.reportDone || btn.dataset.reportReject;
          const res = await api.adminUpdateReportStatus(id, status);
          if (!res || !res.ok) { toast(t(failKey)); return; }
          const row = ((S.adminReports && S.adminReports.reports) || [])
            .find((r) => r.id === id);
          if (row) row.status = status;
          toast(t(toastKey));
          if (fromDetail) closeOverlay();
          if (S.view === 'admin') renderAdmin();
        } catch (err) {
          toast(t(failKey));
        } finally { setBtnBusy(btn, false); }
      });
    });
  };
  bind('[data-report-done]', 'closed', 'helpReportDoneToast', 'helpReportDoneFailed', false);
  bind('[data-report-reject]', 'rejected', 'helpReportRejectToast', 'helpReportRejectFailed', true);
}


// R191: ruang Admin. Subtab mengikuti peran: kepala semua,
// Admin Keuangan Penarikan + Peran admin, Admin Moderasi Laporan
// + Peran admin; daftar/tambah/edit peran tetap kepala saja.
// Server tetap penegak di tiap RPC.
const ADMIN_TABS = [
  ['withdraw', 'adminTabWithdraw', ['head', 'finance']],
  ['reports', 'adminTabReports', ['head', 'moderation']],
  ['roles', 'adminRolesTitle', ['head', 'finance', 'moderation']],
  ['audit', 'adminAuditTitle', ['head']],
];
function adminTabsForRole() {
  return ADMIN_TABS.filter(([, , roles]) => roles.includes(S.adminRole));
}
function adminAuditActionLabel(action) {
  const keys = {
    withdrawal_approved: 'adminActionWithdrawalApproved',
    withdrawal_rejected: 'adminActionWithdrawalRejected',
    report_closed: 'adminActionReportClosed',
    report_rejected: 'adminActionReportRejected',
    report_replied: 'adminActionReportReplied',
    report_reply_edited: 'adminActionReportReplyEdited',
    sanction_freeze: 'adminActionSanctionFreeze',
    sanction_ban: 'adminActionSanctionBan',
    role_changed: 'adminActionRoleChanged',
  };
  return t(keys[action] || 'adminAuditTitle');
}
function adminAuditDetailText(e) {
  const d = e.detail || {};
  const parts = [];
  if (d.target_username) parts.push('@' + d.target_username);
  if (d.amount_usdt !== undefined && d.amount_usdt !== null) {
    parts.push(fmtUsdtAmount(d.amount_usdt));
  }
  if (e.action === 'role_changed') {
    parts.push(adminRoleLabel(d.from_role) + ' > ' + adminRoleLabel(d.to_role));
  }
  if (d.until) parts.push(fmtDate(d.until));
  return parts.join(' · ');
}
function adminAuditHtml() {
  if (S.adminAuditLoading && !S.adminAudit) return skelAdminCardHtml('adminAuditTitle');
  if (S.adminAuditError && !S.adminAudit) {
    return `<div class="card"><h3 class="section">${esc(t('adminAuditTitle'))}</h3>`
      + `<div class="empty">${esc(t('adminAuditError'))}</div>`
      + `<div class="detail-actions"><button type="button" class="btn" id="admin-audit-retry">${esc(t('walRetry'))}</button></div></div>`;
  }
  const rows = (S.adminAudit && S.adminAudit.entries) || [];
  const inner = rows.length ? rows.map((e) => {
    const detail = adminAuditDetailText(e);
    return `<div class="hist-row"><span class="p mono">@${esc(e.actor_username || '')}</span>`
      + `<span>${esc(adminAuditActionLabel(e.action))}${detail ? ' ' + esc(detail) : ''}</span>`
      + `<span style="color:var(--muted)">${esc(fmtDate(e.created_at))}</span></div>`;
  }).join('') : `<div class="empty"><strong>${esc(t('adminAuditEmpty'))}</strong></div>`;
  return `<div class="card"><h3 class="section">${esc(t('adminAuditTitle'))}</h3>` + inner + `</div>`;
}
function loadAdminAudit() {
  if (S.adminAuditLoading || S.adminAudit) return;
  S.adminAuditLoading = true;
  S.adminAuditError = false;
  api.listAdminAudit()
    .then((r) => { S.adminAudit = r; })
    .catch(() => { S.adminAuditError = true; })
    .finally(() => {
      S.adminAuditLoading = false;
      if (S.view === 'admin' && S.adminTab === 'audit') renderAdmin();
    });
}
function renderAdmin() {
  const body = $('#admin-body');
  if (!body) return;
  const tabs = adminTabsForRole();
  if (!S.adminRoleLoaded) {
    body.innerHTML = skelAdminRoomHtml(
      [t('adminTabWithdraw'), t('adminTabReports'),
       t('adminRolesTitle'), t('adminAuditTitle')], 0, null);
    return;
  }
  if (!tabs.length) {
    body.innerHTML = `<div class="empty"><strong>${esc(t('adminNoAccess'))}</strong></div>`;
    return;
  }
  if (!tabs.some(([id]) => id === S.adminTab)) S.adminTab = tabs[0][0];
  const tabBar = `<div class="subtabs" role="tablist" aria-label="${esc(t('navAdmin'))}">`
    + tabs.map(([id, labelKey]) =>
      `<button type="button" class="subtab" role="tab" data-admtab="${id}" aria-selected="${S.adminTab === id}">${esc(t(labelKey))}</button>`).join('')
    + `</div>`;
  let inner = '';
  if (S.adminTab === 'withdraw') {
    inner = adminWithdrawalsHtml();
  } else if (S.adminTab === 'reports') {
    if (!S.adminReports) { loadAdminReports(); inner = skelAdminCardHtml('helpAdminReports'); }
    else inner = adminReportsHtml();
  } else if (S.adminTab === 'roles') {
    inner = adminOwnUsernameHtml();
    if (S.adminRole === 'head') {
      if (!S.adminRoles) { loadAdminRoles(); inner += skelAdminCardHtml('adminRolesTitle'); }
      else inner += adminRolesHtml();
    }
  } else if (S.adminTab === 'audit') {
    if (!S.adminAudit && !S.adminAuditError) loadAdminAudit();
    inner = adminAuditHtml();
  }
  body.innerHTML = tabBar + inner;
  $$('[data-admtab]', body).forEach((b) => {
    b.addEventListener('click', () => {
      S.adminTab = b.dataset.admtab;
      renderAdmin();
      enterAnim(body);
    });
  });
  if (S.adminTab === 'withdraw') bindAdminWithdrawals(body);
  if (S.adminTab === 'reports' && S.adminReports) {
    bindReportRows(body, true);
    bindAdminReportButtons(body);
  }
  if (S.adminTab === 'roles') {
    bindAdminOwnUsernameForm(body);
    if (S.adminRoles) {
      bindAdminRoleForm(body);
      bindDropdown('ar-role');
    }
  }
  const auditRetry = $('#admin-audit-retry', body);
  if (auditRetry) auditRetry.addEventListener('click', () => {
    if (!setBtnBusy(auditRetry, true)) return;
    S.adminAudit = null;
    loadAdminAudit();
    renderAdmin();
  });
}

// R191: Bantuan untuk semua pengguna termasuk admin: form laporan
// + daftar laporan sendiri. Laporan masuk dan Peran admin pindah
// ke ruang Admin.
function renderHelp() {
  const body = $('#help-body');
  if (!body) return;
  if (!(S.traders || []).length) {
    api.listTraders().then((rows) => {
      S.traders = rows || [];
      if (S.view === 'helpguide') renderHelp();
    }).catch(() => {});
  }
  if (!S.reportsLoading && !S.reportsLoaded) {
    S.reportsLoading = true;
    api.listMyReports()
      .then((mine) => { S.reports = mine || []; })
      .catch(() => { S.reports = []; })
      .finally(() => {
        S.reportsLoading = false; S.reportsLoaded = true;
        if (S.view === 'helpguide') renderHelp();
      });
  }
  const traderOpts = (S.traders || []).filter((tr) => tr.profile_id !== S.user?.id).map((tr) => [tr.profile_id, traderHandle(tr)]);
  const reasonCodes = ['manipulated_signal', 'suspected_fraud', 'unrealistic_claims', 'other'];
  const reasonOpts = reasonCodes.map((c) => [c, reportReasonLabel(c)]);
  const list = S.reportsLoading && !S.reportsLoaded
    ? `<p class="note" style="margin-top:10px;">${esc(t('loading'))}</p>`
    : (S.reports.length
      ? `<div class="subcard">` + S.reports.map((r) => reportRowHtml(r, false)).join('') + `</div>`
      : `<p class="note" style="margin-top:10px;">${esc(t('helpReportEmpty'))}</p>`);
  body.innerHTML = `<h3 class="section">${esc(t('helpReportTitle'))}</h3>`
    + `<form class="subcard" id="help-report-form" novalidate><div class="wal-grid">
        <div class="field"><label for="rp-trader">${esc(t('helpReportTrader'))}</label>${dropdownHtml('rp-trader', traderOpts.length ? traderOpts : [['', t('helpReportPick'), true]], traderOpts.length ? traderOpts[0][0] : '')}</div>
        <div class="field"><label for="rp-reason">${esc(t('helpReportReason'))}</label>${dropdownHtml('rp-reason', reasonOpts, reasonOpts[0][0])}</div>
      </div>
      <div class="field"><label for="rp-desc">${esc(t('helpReportDesc'))}</label><textarea id="rp-desc" maxlength="500" rows="3"></textarea></div>
      <div class="form-err" id="rp-err" role="alert"></div>
      <div class="detail-actions"><button type="submit" class="btn primary compact">${esc(t('helpReportSubmit'))}</button></div>
    </form>`
    + `<h3 class="section">${esc(t('helpMyReports'))}</h3>` + list;
  const form = $('#help-report-form');
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('#rp-err');
    const traderId = $('#rp-trader')?.value;
    if (!traderId) { errBox.textContent = t('helpReportPick'); return; }
    const reason = $('#rp-reason')?.value || 'other';
    const desc = $('#rp-desc')?.value?.trim() || '';
    if (desc.length < 10) { errBox.textContent = t('helpReportDescMin'); return; }
    const btn = form.querySelector('button[type="submit"]');
    if (!setBtnBusy(btn, true)) return;
    try {
      const res = await api.submitReport(traderId, reason, desc);
      if (!res || !res.ok) { errBox.textContent = t('helpReportFailed'); return; }
      S.reportsLoaded = false;
      toast(t('helpReportSaved'));
      renderHelp();
    } catch (err) {
      errBox.textContent = t('helpReportFailed');
    } finally { setBtnBusy(btn, false); }
  });
  bindDropdown('rp-trader');
  bindDropdown('rp-reason');
  bindReportRows(body, false);
}

// -------------------------------------------------------------- Panduan ---
// R30: Panduan drill-in (pola R25 S.profileSub), daftar 10 baris seksi;
// klik baris masuk ke halaman detail seksi itu, tombol kembali ke daftar.
// Kartu "Aturan inti" dihapus (U1) — aturan lengkap sudah ada di dalam
// seksi-seksi Panduan.
// Isi yang mengandung HTML (<p>, <strong>, <ul>) dirender via innerHTML
// dari kamus tepercaya (BUKAN esc()) — pola yang sama seperti prototipe.
const GUIDE_GLOSS = [['Entry', 'entry'], ['Stop Loss (SL)', 'sl'], ['Take Profit (TP)', 'tp'], ['Status sinyal', 'status'], ['Level', 'level'], ['Risiko', 'risk'], ['Saldo simulasi', 'balance'], ['Ikuti vs Langganan', 'sub'], ['Terverifikasi', 'verified'], ['Peringkat', 'board'], ['R-multiple (R)', 'r'], ['Recovery Factor', 'rf'], ['Drawdown', 'dd'], ['Compounding', 'comp'], ['Profit Factor', 'pf'], ['Win rate', 'wr'], ['R:R (risk : reward)', 'rr'], ['Poin', 'points'], ['Streak', 'streak'], ['Holding period', 'hold'], ['Notional (USDT)', 'notional'], ['Floating', 'floating']];

// R30: daftar 9 seksi Panduan (urutan sama seperti accordion lama).
const GUIDE_SECS = [
  { id: 'signal', titleKey: 'guideSecSignal' },
  { id: 'level', titleKey: 'guideSecLevel' },
  { id: 'board', titleKey: 'guideSecBoard' },
  { id: 'risk', titleKey: 'guideSecRisk' },
  { id: 'subs', titleKey: 'guideSecSubs' },
  { id: 'copy', titleKey: 'guideSecCopy' },
  { id: 'share', titleKey: 'guideSecShare' },
  { id: 'reset', titleKey: 'guideSecReset' },
  { id: 'acct', titleKey: 'guideSecAcct' },
  { id: 'gloss', titleKey: 'guideSecGloss' },
];

// R30: isi tiap seksi Panduan — pindah utuh dari accordion ke halaman
// detail. Key isi yang berupa HTML mandiri (<p>/<ul>/<ol>) dirender tanpa
// pembungkus <p> tambahan; key teks polos dibungkus <p> di sini.
function guideSectionBody(id) {
  if (id === 'signal') {
    const flow = `<div class="flow" role="img" aria-label="PENDING → ${esc(t('flowLocked'))} → WIN / LOSS">`
      + `<span class="fstep"><b>PENDING</b><i>${esc(t('flowPendingSub'))}</i></span><span class="farr" aria-hidden="true">${ICONS.arrow}</span>`
      + `<span class="fstep"><b>${esc(t('flowLocked'))}</b><i>${esc(t('flowLockedSub'))}</i></span><span class="farr" aria-hidden="true">${ICONS.arrow}</span>`
      + `<span class="fstep win"><b>WIN / LOSS</b><i>${esc(t('flowResultSub'))}</i></span></div>`;
    return flow + `<p>${t('heroDetail1')}</p><p>${t('heroDetail2')}</p><p>${t('formLockDetail')}</p><p>${t('guideRRRule')}</p><p>${t('guideExpiry')}</p>` + t('guideDupRule');
  }
  if (id === 'level') {
    // Tangga pangkat lengkap (dihitung dari rumus tangga tetap $10.000).
    let ladderRows = '';
    for (let ln = 1; ln <= 24; ln++) {
      const refLn = levelRef(ln);
      ladderRows += `<tr><td class="lvlcell mono">L${ln}</td><td class="rankname">${esc(levelName(ln, getLang()))}</td>`
        + `<td class="num mono">${esc(fmtUsdTable(refLn))}</td><td class="num mono">${esc(fmtUsdTable(refLn - START_BALANCE_USD))}</td>`
        + `<td>${ln === 1 ? esc(t('ladStart')) : esc(t('ladRStep'))}</td></tr>`;
    }
    const ladder = `<p>${t('ladIntro')}</p>`
      + `<div class="lvltable-wrap"><table class="lvltable"><thead><tr><th>${esc(t('ladColLevel'))}</th><th>${esc(t('ladColRank'))}</th><th class="num">${esc(t('ladColRef'))}</th><th class="num">${esc(t('ladColProfit'))}</th><th>${esc(t('ladColR'))}</th></tr></thead><tbody>${ladderRows}</tbody></table></div>`
      + `<p>${t('ladBeyond', { a: levelName(25, getLang()), b: levelName(26, getLang()) })}</p>`;
    return ladder + t('boardD2') + t('boardD3') + t('boardD4') + t('lvlRulesDetail') + t('lvlRulesDetail2')
      + `<p>${t('guideOverRiskRule')}</p>` + t('boardD7') + `<p>${t('guideRefFixed')}</p><p>${t('guideMinTrades')}</p>`;
  }
  if (id === 'board') return t('boardD1');
  if (id === 'risk') return t('guideRisk1') + t('guideRisk2') + t('guideRisk3');
  if (id === 'subs') {
    return t('boardD6') + t('boardD5') + t('guideVerified') + t('guideShareSplit')
      + `<p>${t('guidePriceChange')}</p>` + t('guidePayMethod') + t('guideWithdraw') + `<p>${t('guideKycWithdraw')}</p>`;
  }
  if (id === 'copy') return t('guideCopy');
  if (id === 'share') return t('guideShareBody');
  if (id === 'reset') return t('guideResetBody') + `<p>${t('guideInactivity')}</p>`;
  if (id === 'acct') return t('guideAcctRules') + t('guideKycRules');
  if (id === 'gloss') {
    return `<p style="margin:0 0 10px;">${esc(t('guideGlossSub'))}</p><div class="gloss-grid">`
      + GUIDE_GLOSS.map(([label, g]) => `<div class="gloss-item"><b>${esc(label)}</b><span>${esc(t('gloss_' + g))}</span></div>`).join('') + '</div>';
  }
  return '';
}

// Petunjuk scroll tabel pangkat di layar kecil: bayangan tepi kanan hanya
// bila tabel benar-benar lebih lebar dari wadahnya (di layar lebar tidak muncul).
function updateLvlTableScrollHint() {
  const wrap = document.querySelector('#guide-sections .lvltable-wrap');
  if (!wrap) return;
  wrap.classList.toggle('scrollable', wrap.scrollWidth > wrap.clientWidth + 1);
}
// Pola yang sama untuk tabel statistik (bulan + per pair): bayangan tepi
// kanan hanya bila tabel lebih lebar dari wadahnya.
function updateBoardScrollHints(root = document) {
  root.querySelectorAll('.board-wrap').forEach((wrap) => {
    wrap.classList.toggle('scrollable', wrap.scrollWidth > wrap.clientWidth + 1);
  });
}
window.addEventListener('resize', () => {
  updateLvlTableScrollHint();
  updateBoardScrollHints();
});

function renderGuide() {
  const secs = $('#guide-sections');
  if (!secs) return;
  syncHelpGuideBack();
  // R30: halaman detail — isi seksi pindah utuh ke sini.
  if (S.guideSub) {
    const sec = GUIDE_SECS.find((s) => s.id === S.guideSub);
    if (sec) {
      secs.innerHTML = `<div class="page-head"><h2>${esc(t(sec.titleKey))}</h2></div>`
        + `<div class="card guide-sec"><div class="more-body">${guideSectionBody(sec.id)}</div></div>`;
      updateLvlTableScrollHint();
      return;
    }
    S.guideSub = null;
  }
  // Daftar 10 baris seksi (gaya .prow seperti menu Profil).
  secs.innerHTML = GUIDE_SECS.map((s) => `<button type="button" class="prow" data-guide-sec="${s.id}"><span class="lbl">${esc(t(s.titleKey))}</span><span class="ch">${ICONS.chevR}</span></button>`).join('');
  $$('#guide-sections [data-guide-sec]').forEach((b) => {
    b.addEventListener('click', () => { S.guideSub = b.dataset.guideSec; renderGuide(); enterAnim($('#guide-sections')); });
  });
}

// ------------------------------------------------------- verifikasi /v/ ---
// D03: tampilan verifikasi client-side untuk /v/SM-…?code=… — dibaca dari
// database (cocokkan kode FNV-1a sinyal yang ID kartunya sama). Langkah
// deploy Render yang WAJIB dilakukan terpisah (bukan kode): di dashboard
// Render → service olesignals → Redirects/Rewrites, tambah aturan
// Rewrite  /v/*  →  /index.html  (200). Tanpa aturan itu Render tetap
// mengembalikan 404 sebelum JavaScript sempat jalan.
function isVerifyPath() {
  return window.location.pathname.startsWith('/v/');
}
async function renderVerifyView() {
  const box = $('#verify-view');
  hideSplash();
  $('#app').hidden = true;
  $('#auth-view').hidden = true;
  box.hidden = false;
  window.__oleBooted = true;
  const m = window.location.pathname.match(/^\/v\/(SM-[A-Za-z0-9]+)/i);
  const code = new URLSearchParams(window.location.search).get('code') || '';
  const head = `<div class="logo" style="text-align:center; margin-bottom: 4px;">OLE <em>Signals</em></div>`
    + `<h1 style="text-align:center;">${esc(t('verifyTitle'))}</h1>`;
  const openBtn = `<div style="margin-top:16px;"><button class="btn primary" type="button" id="verify-home">${esc(t('verifyOpenApp'))}</button></div>`;
  const bindHome = () => {
    const b = $('#verify-home');
    if (b) b.addEventListener('click', () => { window.location.href = '/'; });
  };
  if (!m) {
    box.innerHTML = head + `<div class="verify-card"><p class="verify-bad">${esc(t('verifyInvalid'))}</p></div>` + openBtn;
    bindHome();
    return;
  }
  const cardId = m[1].toUpperCase();
  // Ronde 94: skeleton tanpa teks "Memeriksa…" selama kode dicek.
  box.innerHTML = head + `<div class="verify-card">${skelVerifyHtml()}</div>` + openBtn;
  bindHome();
  let sig = null;
  let failed = false;
  try {
    const all = await api.listAllSignals();
    sig = all.find((x) => shareCardId(x) === cardId) || null;
  } catch (e) {
    failed = true;
  }
  const ok = sig && verifyCode(sig).toUpperCase() === code.toUpperCase();
  let body;
  if (failed) {
    body = `<p class="verify-bad">${esc(t('verifyCheckFailed'))}</p>`;
  } else if (ok) {
    const tr = traderOf(sig);
    const d = decimalsForPair(sig.pair, registryRow(sig.pair));
    const level = levelOfSignal(sig);
    const done = (sig.status === 'WIN' || sig.status === 'LOSS') && sig.profit_usd !== null && sig.profit_usd !== undefined;
    if (isLockedOrHidden(sig)) {
      // Ronde 76: halaman /v/ tidak menampilkan pair/arah/status/entry
      // sinyal terkunci. Tautan /v/ bisa disusun siapa saja dari ID sinyal
      // (deterministik), jadi halaman ini memperlakukan sinyal terkunci
      // seperti kartu D02. Harga dari embed traders, karena S.traders
      // tidak dimuat di jalur /v/.
      const embPrice = Number(one(sig.traders)?.subscription_price_usd) || 0;
      body = `<p class="verify-ok">${ICONS.check} ${esc(t('verifyValid'))}</p>`
        + `<div class="locked-body"><span aria-hidden="true">${ICONS.lock}</span><div><div class="lt">${esc(t('lockedTitle'))}</div><div class="ld">${esc(lockedDescFor(sig.trader_id, embPrice))}</div></div></div>`
        + `<dl class="kv"><dt>${esc(t('sigShareId'))}</dt><dd class="share-id">${esc(cardId)}</dd>`
        + `<dt>${esc(t('sigShareCode'))}</dt><dd class="share-id">${esc(verifyCode(sig))}</dd>`
        + `<dt>${esc(t('username'))}</dt><dd>${esc(traderHandle(tr))}</dd>`
        + `<dt>${esc(t('level'))}</dt><dd>Level ${level} · ${esc(levelName(level, getLang()))}</dd></dl>`
        + `<p class="note">${t('riskNote')}</p>`;
    } else {
      // Ronde 96: label duplikat di halaman verifikasi publik (cabang
      // tidak terkunci saja; cabang terkunci tidak diberi label).
      const dupHtml = dupFlagHtml(sig);
      body = `<p class="verify-ok">${ICONS.check} ${esc(t('verifyValid'))}</p>`
      + dupHtml
      + `<dl class="kv"><dt>${esc(t('sigShareId'))}</dt><dd class="share-id">${esc(cardId)}</dd>`
      + `<dt>${esc(t('sigShareCode'))}</dt><dd class="share-id">${esc(verifyCode(sig))}</dd>`
      + `<dt>${esc(t('pair'))}</dt><dd><b>${esc(sig.pair)}</b> ${esc(sig.direction)} — ${esc(statusPillLabel(sig.status))}</dd>`
      + `<dt>${esc(t('username'))}</dt><dd>${esc(traderHandle(tr))}</dd>`
      + `<dt>${esc(t('level'))}</dt><dd>Level ${level} · ${esc(levelName(level, getLang()))}</dd>`
      + `<dt>${esc(t('entry'))}</dt><dd class="mono">${esc(fmtNum(sig.entry, d))}</dd>`
      + `<dt>${esc(t('stopLoss'))}</dt><dd class="mono">${esc(fmtNum(sig.stop_loss, d))}</dd>`
      + `<dt>${esc(t('takeProfit'))}</dt><dd class="mono">${esc(fmtNum(sig.take_profit, d))}</dd>`
      + `<dt>${esc(t('notional'))}</dt><dd class="mono">${sig.notional_usdt !== null && sig.notional_usdt !== undefined ? esc(fmtUsd(Number(sig.notional_usdt))) : '-'}</dd>`
      + `<dt>${esc(t('leverage'))}</dt><dd class="mono">${sig.leverage !== null && sig.leverage !== undefined ? esc(String(sig.leverage) + 'x') : '-'}</dd>`
      + `<dt>${esc(t('margin'))}</dt><dd class="mono">${sig.margin_usd !== null && sig.margin_usd !== undefined ? esc(fmtUsd(Number(sig.margin_usd))) : '-'}</dd>`
      + (done ? `<dt>${esc(t('verifyResult'))}</dt><dd>${esc(fmtUsd0(sig.profit_usd))} <span>(${sig.profit_pips !== null && sig.profit_pips !== undefined ? `${fmtPointsSigned(sig.profit_pips)} · ` : ''}${sig.r_value !== null && sig.r_value !== undefined ? esc(fmtRShort(sig.r_value)) : ''})</span></dd>` : '')
      + `<dt>${esc(t('detPosted'))}</dt><dd>${esc(fmtDate(sig.created_at))}</dd></dl>`
      + `<p class="note">${t('riskNote')}</p>`;
    }
  } else {
    body = `<p class="verify-bad">${esc(t('verifyInvalid'))}</p>`
      + `<dl class="kv"><dt>${esc(t('sigShareId'))}</dt><dd class="share-id">${esc(cardId)}</dd>`
      + `<dt>${esc(t('sigShareCode'))}</dt><dd class="share-id">${esc(code) || '—'}</dd></dl>`;
  }
  box.innerHTML = head + `<div class="verify-card">${body}</div>` + openBtn;
  bindHome();
}
function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error('session-timeout')), ms)),
  ]);
}

// ------------------------------------------------------------------ init ---
applyTheme();
applyI18n();
if (isVerifyPath()) {
  renderVerifyView();
} else {
  api.onAuthChange((event, session) => {
    // Ronde 63: jalur kedua deteksi recovery (jalur utama: baca URL di boot
    // di bawah). Dengan detectSessionInUrl:false (Ronde 64) klien tidak
    // lagi memancarkan event ini dari URL, tapi handler tetap dipertahankan
    // sebagai cadangan.
    if (event === 'PASSWORD_RECOVERY') {
      // R177: sesi recovery akun lain tidak boleh menggantikan sesi aktif.
      if (S.user && session?.user && session.user.id !== S.user.id) {
        api.signOut().catch(() => {});
        toast(t('recoveryConfirmMismatch'));
        return;
      }
      enterRecovery(session);
      return;
    }
    handleSession(session, event);
  });
  // Ronde 64: recovery DIBACA DULU dari URL sendiri, SEBELUM getSession /
  // handleSession apa pun. Dulu GoTrue mengonsumsi hash saat init klien
  // (hash dibersihkan sebelum app.js jalan) sehingga isRecoveryHash()
  // selalu false dan sesi recovery menempuh jalur normal → showApp().
  // Sekarang klien tidak memproses URL (detectSessionInUrl:false) dan boot
  // yang menukar token menjadi sesi secara eksplisit; gagal tukar = layar
  // reset dalam keadaan tidak valid, bukan layar masuk biasa.
  const recovery = readRecoveryParams();
  if (recovery && recovery.kind !== 'invalid') {
    // R177: kunci event sesi sejak awal, lalu minta konfirmasi identitas
    // sebelum token ditukar jadi sesi (beginRecovery).
    S.recoveryExchangePending = true;
    try {
      await beginRecovery(recovery);
    } catch (e) {
      console.error('init recovery', e);
      clearRecoveryUrl(recovery.kind === 'pkce');
      enterRecovery(null);
    } finally {
      S.recoveryExchangePending = false;
      window.__oleBooted = true;
    }
  } else if (recovery) {
    enterRecovery(null);
    window.__oleBooted = true;
  } else {
    try {
      // D07: getSession() yang menggantung tidak boleh membiarkan halaman
      // blank tanpa batas. Batas 10 detik, lalu tampilkan layar masuk
      // dengan pesan + tombol muat ulang di splash.
      const session = await withTimeout(api.getSession(), 10000);
      await handleSession(session, 'INITIAL_SESSION');
    } catch (e) {
      console.error('init session', e);
      showAuth();
      const errBox = $('#auth-error');
      if (errBox) {
        errBox.textContent = t('errSessionTimeout');
        errBox.hidden = false;
      }
    } finally {
      window.__oleBooted = true;
    }
  }
}

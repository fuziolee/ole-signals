// OLE Signals - kalkulasi risiko crypto client-side (Binance Futures, USDT).
// Rumus SAMA dengan server (sql/46_r102fix_maintenance_margin.sql) supaya yang
// tampil di form cocok dengan yang ditegakkan server. Server tetap yang
// memutuskan: form hanya memberi gambaran sebelum submit.
//
// Ronde 99 (migrasi Q1): forex DIHAPUS - tidak ada lagi lot, ukuran
// kontrak, konversi quote, atau pips. Ukuran posisi dalam USDT (notional),
// leverage manual, margin cross, risiko = notional x jarak
// entry-SL / entry. Jarak minimum pending dinyatakan dalam POIN
// (1 poin = 0,00275% harga pair; minimum 20 poin).
//
// Ronde 35: penyebut risiko adalah SALDO ACUAN LEVEL ref(L)
// ($10.000 x 1,05^(L-1)), BUKAN saldo simulasi aktual. ref tidak pernah
// turun (hanya naik ikut level); saldo simulasi yang naik/turun tidak
// memengaruhi batas risiko per trade.

export const CRYPTO_PAIRS = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT',
  'DOGEUSDT', 'XAUUSDT', 'XAGUSDT', 'ZECUSDT', 'HYPEUSDT',
];

// Minimum notional Binance (testnet) per pair, dari registry R98
// (sql/42 seed; Q18). Dipakai form sebagai cermin; server menegakkan
// dari tabel crypto_pairs (bukan dari konstanta ini).
export const CRYPTO_MIN_NOTIONAL = {
  BTCUSDT: 50, ETHUSDT: 20, SOLUSDT: 5, BNBUSDT: 5, XRPUSDT: 5,
  DOGEUSDT: 5, XAUUSDT: 5, XAGUSDT: 5, ZECUSDT: 5, HYPEUSDT: 5,
};

// 1 poin = 0,00275% harga pair (keputusan user 2026-12-01 00:13 WIB).
export const POINT_FRACTION = 0.0000275;
// Jarak minimum entry PENDING dari harga live: 20 poin = 0,055% harga
// (keputusan Q4, 2026-11-30 22:10 WIB). Minimum saja, tanpa maksimum.
export const MIN_PENDING_POINTS = 20;
// Maintenance margin Binance ~0,4% (keputusan user 2026-12-01
// 19:54 WIB, R102-fix): dipakai guard likuidasi + estimasi
// likuidasi, SATU sumber kebenaran - jangan tulis 0,004 mentah
// di tempat lain.
export const MAINT_MARGIN = 0.004;

// Desimal tampil per pair. Fallback = price_precision seed registry R98
// (sql/42); bila baris registry tersedia, pakai price_precision-nya.
export function decimalsForPair(pair, registryRow) {
  const fromRegistry = registryRow && Number(registryRow.price_precision);
  if (Number.isFinite(fromRegistry) && fromRegistry >= 0) return fromRegistry;
  const fallback = {
    BTCUSDT: 2, ETHUSDT: 2, SOLUSDT: 4, BNBUSDT: 3, XRPUSDT: 4,
    DOGEUSDT: 6, XAUUSDT: 2, XAGUSDT: 4, ZECUSDT: 2, HYPEUSDT: 5,
  };
  return fallback[pair] ?? 2;
}

// Desimal dari nilai step/tick (cermin _shared/binance-orders.ts
// decimalsOf, R103b-fix4): 0.0001 -> 4, 0.1 -> 1, 1 -> 0. Dipakai
// format qty terisi (R103b-fix7 D5); JANGAN hitung desimal dari
// step dengan cara lain di tempat lain.
export function decimalsOf(step) {
  const s = String(step);
  if (s.includes('e') || s.includes('E')) {
    const [mant, exp] = s.split(/[eE]/);
    const mDec = (mant.split('.')[1] || '').length;
    return Math.max(0, mDec - Number(exp));
  }
  return (s.split('.')[1] || '').length;
}

// Ukuran 1 poin dalam harga absolut, dari harga acuan (entry sinyal).
export function cryptoPointSize(price) {
  const p = Number(price);
  return Number.isFinite(p) && p > 0 ? p * POINT_FRACTION : null;
}

// Jarak entry dari harga live, dalam poin (ukuran poin dari harga live).
// null bila harga belum ada.
export function cryptoPendingDistancePoints(entry, livePrice) {
  const ps = cryptoPointSize(livePrice);
  if (ps === null || !Number.isFinite(Number(entry))) return null;
  return Math.abs(Number(entry) - Number(livePrice)) / ps;
}

export function calcRr(entry, sl, tp) {
  const risk = Math.abs(entry - sl);
  const reward = Math.abs(tp - entry);
  if (!(risk > 0)) return null;
  return reward / risk;
}

// { riskUsd, riskPct } - riskPct terhadap saldo acuan level (refBalanceUsd).
// risiko = notional x |entry - SL| / entry.
export function calcCryptoRisk({ entry, sl, notional, refBalanceUsd }) {
  const riskUsd = Math.abs(entry - sl) * notional / entry;
  const riskPct = refBalanceUsd > 0 ? (riskUsd / refBalanceUsd) * 100 : null;
  return { riskUsd, riskPct };
}

// Margin (initial margin) = notional / leverage. Sama di cross dan
// isolated: margin awal yang dikunci saat buka posisi.
export function calcCryptoMargin(notional, leverage) {
  if (!(notional > 0) || !(leverage > 0)) return null;
  return notional / leverage;
}

// Ronde fee-warning (2026-12-06): peringatan fee + NET di form posting
// dan dialog salin. User 2026-12-06 01:01 WIB: "peringatan fee penting
// untuk follower tapi hasil statistik jangan". Tarif taker reguler
// Binance yang dipublikasikan (0,05% per sisi); kedua kaki (entry +
// TP/SL) dihitung sebagai taker, karena TP maker DITOLAK user
// 2026-12-05 02:13 WIB ("Biarkan dulu"). Dipilih tarif publikasi,
// bukan tarif testnet terukur 0,04%/sisi, supaya biaya tidak pernah
// diremehkan (arah aman) dan tetap benar saat mainnet. SATU sumber
// kebenaran rumus fee: kedua permukaan memakai helper di bawah ini,
// jangan tulis 0,0005 mentah di tempat lain.
export const TAKER_FEE_RATE = 0.0005;

// Fee pulang-pergi = 2 x tarif taker x notional (0,10% dari notional).
// null bila notional tidak valid (<= 0 / bukan angka).
export function calcRoundTripFee(notional) {
  const n = Number(notional);
  if (!Number.isFinite(n) || n <= 0) return null;
  return 2 * TAKER_FEE_RATE * n;
}

// Menang/kalah bersih sesudah fee, dari risiko (USD) + RR sinyal:
// netWin = risiko x RR - fee; netLoss = -(risiko + fee). null bila
// input tak valid. HANYA memberi tahu: tidak dipakai gate mana pun.
export function calcNetOutcome(riskUsd, rr, fee) {
  const r = Number(riskUsd);
  const q = Number(rr);
  const f = Number(fee);
  if (!Number.isFinite(r) || r <= 0) return null;
  if (!Number.isFinite(q) || q <= 0) return null;
  if (!Number.isFinite(f) || f < 0) return null;
  return { netWin: r * q - f, netLoss: -(r + f) };
}

// Estimasi harga likuidasi CROSS Binance (satu posisi, tanpa posisi
// lain). Rumus resmi Binance (FAQ "How to Calculate Liquidation
// Price", one-way mode):
//   LP = (WB - TMM1 + UPNL1 + cumB - Side x Q x E) / (Q x MMR - Side x Q)
// Dengan TMM1 = UPNL1 = cumB = 0 dan MMR = MAINT_MARGIN:
//   LONG:  (Q x E - WB) / (Q x (1 - m))  = E x (N - WB) / (N x (1 - m))
//   SHORT: (Q x E + WB) / (Q x (1 + m))  = E x (N + WB) / (N x (1 + m))
// Q = qty koin, E = entry, WB = wallet balance (totalWalletBalance
// Binance), N = notional = Q x E, m = 0,004 (tier pertama).
// null bila input tak valid, WB tak diketahui, atau LP long <= 0
// (WB >= notional: posisi takkan terlikuidasi oleh gerakan harga).
// Batasan: MMR tier lebih tinggi lebih besar (estimasi memakai 0,004);
// posisi lain tidak dimodelkan; saldo adalah snapshot. Angka resmi
// Binance baru ada sesudah posisi terbuka (positionRisk).
// Guard leverage (lev < 1/(slFrac + m)) TETAP berlaku sebagai batas
// konservatif: di cross likuidasi lebih jauh daripada isolated bila
// WB > margin awal (lihat plan fix11 §1.1).
export function calcCrossLiquidationEstimate(direction, entry, qty, walletBalance) {
  if (!Number.isFinite(entry) || !(entry > 0)) return null;
  if (!Number.isFinite(qty) || !(qty > 0)) return null;
  if (!Number.isFinite(walletBalance) || !(walletBalance >= 0)) return null;
  if (direction === 'BUY') {
    const lp = (qty * entry - walletBalance) / (qty * (1 - MAINT_MARGIN));
    return lp > 0 ? lp : null;
  }
  if (direction === 'SELL') {
    return (qty * entry + walletBalance) / (qty * (1 + MAINT_MARGIN));
  }
  return null;
}

// Guard likuidasi di luar SL (Q7 + rencana §5.4, R102-fix):
// leverage harus KETAT lebih kecil dari 1 / (jarak SL + m).
// Di batas persis, likuidasi jatuh tepat di SL, jadi batas
// ditolak. Bukti kesetaraan dengan estimasi: liq LONG < SL
// <=> 1 - 1/lev + m < 1 - slFrac <=> lev < 1/(slFrac + m).
// { ok, maxLeverage, slFrac } - maxLeverage null bila SL tidak valid.
export function calcCryptoLeverageGuard({ entry, sl, leverage }) {
  const slFrac = Math.abs(entry - sl) / entry;
  if (!(slFrac > 0) || !Number.isFinite(slFrac)) return { ok: false, maxLeverage: null, slFrac: null };
  const maxLeverage = 1 / (slFrac + MAINT_MARGIN);
  return { ok: leverage < maxLeverage, maxLeverage, slFrac };
}

// Validasi client meniru aturan server (sql/45 7c2 + sql/46 guard 7c).
// Kembalikan kode error pertama yang kena, atau null bila lolos. Server
// tetap memeriksa ulang semuanya. Urutan cermin server: pair -> invalid
// -> invalid-order -> rr -> risk -> minnotional -> leverage -> brackets
// -> maxleverage -> entrytype -> distance. Kode baru R99: minnotional,
// leverage, entrytype. Kode baru R102: maxleverage (param maxLeverage =
// registry crypto_pairs.max_leverage, tier pertama leverageBracket;
// null = belum diketahui -> lolos, fail-open; guard likuidasi tetap
// jalan). Kode baru R103b-fix10: brackets (tier Binance untuk notional
// tidak bisa ditentukan -> fail-closed; param leverageBrackets +
// bracketsUpdatedAt).
// R102-fix: guard 'leverage' memakai MAINT_MARGIN (1/(slFrac + m)).
export function validateCryptoSignal({ pair, direction, entry, sl, tp, notional, leverage, entryType, refBalanceUsd, prices, maxLeverage, leverageBrackets, bracketsUpdatedAt }) {
  if (!CRYPTO_PAIRS.includes(pair)) return 'pair';
  if (direction !== 'BUY' && direction !== 'SELL') return 'invalid';
  if (![entry, sl, tp].every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)) {
    return 'invalid';
  }
  if (!(typeof notional === 'number' && Number.isFinite(notional) && notional > 0)) return 'invalid';
  // Leverage Binance bilangan bulat (step 1 di form).
  if (!(typeof leverage === 'number' && Number.isFinite(leverage) && Number.isInteger(leverage) && leverage >= 1)) return 'invalid';
  if (entryType !== 'stop' && entryType !== 'limit') return 'invalid';
  const orderOk = direction === 'BUY'
    ? (sl < entry && entry < tp)
    : (tp < entry && entry < sl);
  if (!orderOk) return 'invalid-order';
  const rr = calcRr(entry, sl, tp);
  // D-R35-1: bandingkan RR dengan pembulatan 6 desimal. Aritmetika biner JS
  // membuat RR tepat 1:1 jadi 0,9999999999999556 sehingga ditolak keliru,
  // padahal server (numeric, desimal eksak) menerima 1:1. Tanpa ini,
  // form menolak trade yang servernya sendiri akan terima.
  if (rr === null || Math.round(rr * 1e6) / 1e6 < 1) return 'rr';
  const risk = calcCryptoRisk({ entry, sl, notional, refBalanceUsd });
  // D-R35-1: bulatkan risiko ke sen sebelum membandingkan — |1.1-1.095| di
  // JS = 0,0050000000000000044 sehingga risiko tepat $100 jadi
  // $100,00000000000232 dan ditolak keliru. Server menghitung dalam numeric.
  if (refBalanceUsd > 0 && (Math.round(risk.riskUsd * 100) / 100) / refBalanceUsd > 0.01) return 'risk';
  const minNotional = CRYPTO_MIN_NOTIONAL[pair];
  if (typeof minNotional === 'number' && notional < minNotional) return 'minnotional';
  const guard = calcCryptoLeverageGuard({ entry, sl, leverage });
  if (!guard.ok) return 'leverage';
  // R102: maks leverage Binance pair itu (perintah user 2026-12-01
  // 07:48). Persis sesudah guard likuidasi, cermin server (sql/45
  // 7c2). null = registry belum terisi -> lolos (fail-open).
  // R103b-fix10: SEBELUM cek maks, tier Binance untuk notional sinyal
  // harus bisa ditentukan: tidak bisa -> 'brackets' (FAIL-CLOSED).
  // Bila tier diketahui, cap = min(tierMax, maxLeverage bila finite).
  const tierMax = isBracketsFresh(bracketsUpdatedAt)
    ? maxLeverageForNotional(leverageBrackets, notional)
    : null;
  if (tierMax === null) return 'brackets';
  if (leverage > (Number.isFinite(maxLeverage) ? Math.min(tierMax, maxLeverage) : tierMax)) return 'maxleverage';
  // Jenis entry vs sisi (Q7 + keputusan 2026-11-30 20:31 WIB): trader
  // MEMILIH Stop/Limit; server menolak sisi yang salah. Tanpa harga live,
  // fail-closed 'invalid' (server juga menolak tanpa harga).
  const mark = prices ? prices.get(pair) : undefined;
  if (typeof mark !== 'number' || !(mark > 0)) return 'invalid';
  const sideOk = entryType === 'limit'
    ? (direction === 'BUY' ? entry < mark : entry > mark)
    : (direction === 'BUY' ? entry > mark : entry < mark);
  if (!sideOk) return 'entrytype';
  // Ronde 99: jarak entry MIN 20 poin dari harga live (Q4). Tanpa harga
  // live sudah ditolak di atas. Dibulatkan ke 4 desimal sebelum
  // membandingkan, supaya 20 poin persis tidak ditolak keliru oleh
  // aritmetika biner (server menghitung dalam numeric).
  const distPts = cryptoPendingDistancePoints(entry, mark);
  if (distPts === null) return 'invalid';
  if (Math.round(distPts * 1e4) / 1e4 < MIN_PENDING_POINTS) return 'distance';
  return null;
}

// ------------------------------------------------------- Ronde 103a ------
// Dialog Salin (Q9/Q10/Q11, keputusan user 2026-12-02 23:38-23:56 WIB dan
// 2026-12-03 00:00 WIB). Satu-satunya tempat konstanta + validasi salinan
// di klien; server (sql/50) tetap yang memutuskan.

// Saldo acuan follower: min $100, maks $1.000.000, default $10.000 (Q11).
export const COPY_REF_MIN = 100;
export const COPY_REF_MAX = 1000000;
export const COPY_REF_DEFAULT = 10000;

// Ronde R104c: validasi editor "Ubah risiko" auto salin. Satu sumber
// kebenaran dengan editor di js/app.js; server (sql/62) tetap yang
// memutuskan. Kembalikan { ok, errors } dengan errors berisi kode
// ('empty' | 'ref' | 'risk'). Risiko tepat 1,00% diizinkan (maksimum,
// bukan nilai wajib); saldo acuan tepat 100 / 1.000.000 diizinkan.
export function validateAutoCopyRisk({ refBalanceUsd, riskPct }) {
  const errors = [];
  const blank = (v) => v === '' || v === null || v === undefined;
  if (blank(refBalanceUsd) || blank(riskPct)) {
    errors.push('empty');
    return { ok: false, errors };
  }
  const ref = Number(refBalanceUsd);
  const pct = Number(riskPct);
  if (!Number.isFinite(ref) || ref < COPY_REF_MIN || ref > COPY_REF_MAX) errors.push('ref');
  if (!Number.isFinite(pct) || pct < 0.01 || pct > 1.00) errors.push('risk');
  return { ok: errors.length === 0, errors };
}

// Notional efektif Q10: kuantitas dibulatkan ke BAWAH ke step_size, lalu
// notional efektif = qty x entry, dibulatkan ke sen (cermin server
// sql/50 langkah 10). stepSize null/<=0 (registry belum ada baris pair)
// -> notional yang diminta apa adanya. null bila input tidak valid.
export function calcEffectiveNotional(notional, entry, stepSize) {
  if (!(notional > 0) || !(entry > 0)) return null;
  if (!(stepSize > 0)) return Math.round(notional * 100) / 100;
  const qty = Math.floor(notional / entry / stepSize) * stepSize;
  return Math.round(qty * entry * 100) / 100;
}

// Validasi salinan meniru server (sql/50). Urutan cermin server:
// notional -> leverage -> saldo acuan -> risiko (pada EFEKTIF) ->
// min notional (pada EFEKTIF) -> guard -> maks leverage. TIDAK memeriksa
// RR, entrytype, atau jarak 20 poin: sinyal sumber sudah lolos itu saat
// posting (R-8). Kembalikan { ok, errors, effectiveNotional, riskUsd,
// riskCapUsd, riskCapRatio } - errors berisi kode ('invalid' | 'risk' |
// 'minnotional' | 'leverage' | 'maxleverage') dalam urutan server;
// riskCapRatio = risiko / batas 1% (1,0 = tepat di batas).
// R103b-fix10: param leverageBrackets + bracketsUpdatedAt (tabel tier
// Binance dari crypto_pairs). Cap leverage = min(maks tier untuk
// notional EFEKTIF, maxLeverage registry). Bila tier tidak bisa
// ditentukan (bracket kosong/basi/rusak) -> kode 'brackets'
// (FAIL-CLOSED, bukan fail-open ke maks registry). Return tambah
// tierMaxLeverage (int | null) untuk hint + atribut max di dialog.
export function validateCopySignal({ entry, stopLoss, notional, leverage, refBalanceUsd, stepSize, minNotional, maxLeverage, leverageBrackets, bracketsUpdatedAt }) {
  const errors = [];
  const pushOnce = (code) => { if (!errors.includes(code)) errors.push(code); };
  const eff = calcEffectiveNotional(notional, entry, stepSize);
  const ref = Number(refBalanceUsd);
  const refOk = Number.isFinite(ref) && ref >= COPY_REF_MIN && ref <= COPY_REF_MAX;
  const pricesOk = Number.isFinite(entry) && entry > 0 && Number.isFinite(stopLoss) && stopLoss > 0;
  if (!(typeof notional === 'number' && Number.isFinite(notional) && notional > 0)) pushOnce('invalid');
  if (!(typeof leverage === 'number' && Number.isFinite(leverage) && Number.isInteger(leverage) && leverage >= 1)) pushOnce('invalid');
  if (!refOk) pushOnce('invalid');
  if (!pricesOk) pushOnce('invalid');
  let riskUsd = null;
  const riskCapUsd = refOk ? ref * 0.01 : null;
  if (eff !== null && pricesOk && refOk) {
    riskUsd = calcCryptoRisk({ entry, sl: stopLoss, notional: eff, refBalanceUsd: ref }).riskUsd;
    // D-R35-1: bulatkan risiko ke sen sebelum membandingkan (cermin
    // validateCryptoSignal + server numeric).
    if ((Math.round(riskUsd * 100) / 100) / ref > 0.01) pushOnce('risk');
  }
  if (eff !== null && typeof minNotional === 'number' && Number.isFinite(minNotional)) {
    if (eff <= 0 || eff < minNotional) pushOnce('minnotional');
  } else if (eff !== null && eff <= 0) {
    pushOnce('minnotional');
  }
  if (pricesOk && typeof leverage === 'number' && Number.isFinite(leverage) && Number.isInteger(leverage) && leverage >= 1) {
    if (!calcCryptoLeverageGuard({ entry, sl: stopLoss, leverage }).ok) pushOnce('leverage');
  }
  // R103b-fix10: tier Binance untuk notional EFEKTIF (yang benar-benar
  // dikirim). Tier tidak bisa ditentukan -> 'brackets' (fail-closed).
  const tierMax = (eff !== null && pricesOk)
    ? (isBracketsFresh(bracketsUpdatedAt) ? maxLeverageForNotional(leverageBrackets, eff) : null)
    : null;
  if (eff !== null && pricesOk && typeof leverage === 'number' && Number.isFinite(leverage) && Number.isInteger(leverage) && leverage >= 1) {
    if (tierMax === null) {
      pushOnce('brackets');
    } else {
      const cap = Number.isFinite(maxLeverage) ? Math.min(tierMax, maxLeverage) : tierMax;
      if (leverage > cap) pushOnce('maxleverage');
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    effectiveNotional: eff,
    riskUsd,
    riskCapUsd,
    riskCapRatio: (riskUsd !== null && riskCapUsd !== null && riskCapUsd > 0) ? riskUsd / riskCapUsd : null,
    tierMaxLeverage: tierMax,
  };
}

// ------------------------------------------------------- Ronde 103b-fix10 ------
// Tabel tier leverage Binance (crypto_pairs.leverage_brackets).
// Bracket berlaku bila notionalFloor <= notional < notionalCap
// (arti field diverifikasi dari dok resmi Binance, lihat plan fix10 §1.2).

// Data bracket dianggap basi sesudah 7 hari (keputusan plan fix10 §2.3:
// tier jarang berubah; hourly refresh + 7 hari memberi tenggang bila
// cron rusak sebelum dialog terkunci fail-closed).
export const BRACKETS_STALE_MS = 7 * 24 * 3600 * 1000;

// true bila updatedAt adalah tanggal valid dan umurnya <= 7 hari.
// null / bukan tanggal / basi -> false (fail-closed).
export function isBracketsFresh(updatedAt, nowMs = Date.now()) {
  if (updatedAt === null || updatedAt === undefined) return false;
  const t = Date.parse(updatedAt);
  if (!Number.isFinite(t)) return false;
  return nowMs - t <= BRACKETS_STALE_MS;
}

// Maks leverage yang diizinkan Binance untuk satu notional, dari tabel
// tier. Kembalikan int, atau null bila: brackets bukan array tak kosong,
// ada baris tak valid, tidak urut/kontigu (floor pertama harus 0, tiap
// floor == cap sebelumnya), leverage naik seiring bracket, atau notional
// di luar semua bracket (>= cap terakhir). SATU sumber kebenaran lookup;
// dipakai validator + paint dialog + paint form posting.
export function maxLeverageForNotional(brackets, notional) {
  if (!Array.isArray(brackets) || brackets.length === 0) return null;
  if (typeof notional !== 'number' || !Number.isFinite(notional) || notional < 0) return null;
  const rows = [];
  for (const b of brackets) {
    if (!b || typeof b !== 'object') return null;
    const lev = Number(b.initialLeverage);
    const floor = Number(b.notionalFloor);
    const cap = Number(b.notionalCap);
    if (!Number.isInteger(lev) || lev < 1 || lev > 1000) return null;
    if (!Number.isFinite(floor) || floor < 0) return null;
    if (!Number.isFinite(cap) || cap <= floor) return null;
    rows.push({ lev, floor, cap });
  }
  rows.sort((a, b) => a.floor - b.floor);
  if (rows[0].floor !== 0) return null;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].floor !== rows[i - 1].cap || rows[i].lev > rows[i - 1].lev) return null;
  }
  for (const r of rows) {
    if (notional >= r.floor && notional < r.cap) return r.lev;
  }
  return null;
}

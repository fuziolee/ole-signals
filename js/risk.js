// OLE Signals - kalkulasi risiko crypto client-side (Binance Futures, USDT).
// Rumus SAMA dengan server (sql/46_r102fix_maintenance_margin.sql) supaya yang
// tampil di form cocok dengan yang ditegakkan server. Server tetap yang
// memutuskan: form hanya memberi gambaran sebelum submit.
//
// Ronde 99 (migrasi Q1): forex DIHAPUS - tidak ada lagi lot, ukuran
// kontrak, konversi quote, atau pips. Ukuran posisi dalam USDT (notional),
// leverage manual, margin isolated dikunci, risiko = notional x jarak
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

// Margin isolated = notional / leverage.
export function calcCryptoMargin(notional, leverage) {
  if (!(notional > 0) || !(leverage > 0)) return null;
  return notional / leverage;
}

// Estimasi harga likuidasi (rumus Binance, DENGAN maintenance
// margin MAINT_MARGIN - label "estimasi" wajib tampil di form;
// nilai resmi dari Binance baru ada setelah posisi terbuka, Q7).
// LONG: entry x (1 - 1/lev + m); SHORT: entry x (1 + 1/lev - m).
// null bila input tidak valid.
export function calcLiquidationEstimate(direction, entry, leverage) {
  if (!Number.isFinite(entry) || !(entry > 0)) return null;
  if (!Number.isFinite(leverage) || !(leverage > 0)) return null;
  if (direction === 'BUY') return entry * (1 - 1 / leverage + MAINT_MARGIN);
  if (direction === 'SELL') return entry * (1 + 1 / leverage - MAINT_MARGIN);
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
// -> invalid-order -> rr -> risk -> minnotional -> leverage -> maxleverage
// -> entrytype -> distance. Kode baru R99: minnotional, leverage,
// entrytype. Kode baru R102: maxleverage (param maxLeverage = registry
// crypto_pairs.max_leverage, tier pertama leverageBracket; null = belum
// diketahui -> lolos, fail-open; guard likuidasi tetap jalan).
// R102-fix: guard 'leverage' memakai MAINT_MARGIN (1/(slFrac + m)).
export function validateCryptoSignal({ pair, direction, entry, sl, tp, notional, leverage, entryType, refBalanceUsd, prices, maxLeverage }) {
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
  if (Number.isFinite(maxLeverage) && leverage > maxLeverage) return 'maxleverage';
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
export function validateCopySignal({ entry, stopLoss, notional, leverage, refBalanceUsd, stepSize, minNotional, maxLeverage }) {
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
  if (Number.isFinite(maxLeverage) && typeof leverage === 'number' && Number.isFinite(leverage) && leverage > maxLeverage) pushOnce('maxleverage');
  return {
    ok: errors.length === 0,
    errors,
    effectiveNotional: eff,
    riskUsd,
    riskCapUsd,
    riskCapRatio: (riskUsd !== null && riskCapUsd !== null && riskCapUsd > 0) ? riskUsd / riskCapUsd : null,
  };
}

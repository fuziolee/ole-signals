// OLE Signals — mesin statistik client-side (baca saja, tanpa tulis).
// Menghitung metrik trader dari sinyal TERTUTUP yang nyata di database:
// WR, total profit USD, total R, profit factor, streak, max drawdown,
// recovery factor, rata-rata R/SL/TP, statistik per pair, per bulan, dan
// deret hasil untuk grafik. Nilai yang belum bisa dihitung tampil null
// (dirender "—" oleh pemanggil), bukan angka contoh.
// R satu trade: menang = rasio TP:SL, kalah selalu -1R (aturan §5).
// Drawdown: penurunan kumulatif dari puncak saldo (awal $10.000).
// Ronde 99 (migrasi Q1): pips DIGANTI poin - 1 poin = 0,00275% harga pair
// (keputusan user 2026-12-01 00:13 WIB). Kolom profit_pips di database
// tetap bernama itu, tapi isinya kini POIN untuk semua baris pasca-migrasi.

import { START_BALANCE_USD } from './levels.js';
import { cryptoPointSize } from './risk.js';

// Ukuran 1 poin dari harga acuan (entry sinyal). Alias penanda: jarak
// SL/TP selalu diukur terhadap entry sinyal itu sendiri.
export function pointSize(price) {
  return cryptoPointSize(price);
}

export function pointsPnl(dir, entry, exit) {
  if (entry == null || exit == null) return null;
  const ps = cryptoPointSize(Number(entry));
  if (ps === null) return null;
  const diff = Number(exit) - Number(entry);
  const signed = dir === 'SELL' ? -diff : diff;
  return signed / ps;
}

export function rOfSignal(sig) {
  if (sig.r_value !== null && sig.r_value !== undefined) return Number(sig.r_value);
  if (sig.status === 'WIN') {
    const risk = Math.abs(Number(sig.entry) - Number(sig.stop_loss));
    const reward = Math.abs(Number(sig.take_profit) - Number(sig.entry));
    if (!(risk > 0)) return null;
    return reward / risk;
  }
  if (sig.status === 'LOSS') return -1;
  return null;
}

function profitOf(sig) {
  if (sig.profit_usd !== null && sig.profit_usd !== undefined) return Number(sig.profit_usd);
  if (sig.status === 'WIN' || sig.status === 'LOSS') {
    // Cadangan bila profit_usd belum diisi settlement: profit crypto =
    // jarak tutup dari entry / entry x notional (cermin sql/43).
    if (sig.close_price == null || sig.notional_usdt == null) return null;
    const diff = Number(sig.close_price) - Number(sig.entry);
    const signed = sig.direction === 'SELL' ? -diff : diff;
    return signed / Number(sig.entry) * Number(sig.notional_usdt);
  }
  return null;
}

// profit_pips menyimpan POIN pasca-migrasi R99 (nama kolom tidak berubah).
function pointsOf(sig) {
  if (sig.profit_pips !== null && sig.profit_pips !== undefined) return Number(sig.profit_pips);
  if (sig.status === 'WIN' || sig.status === 'LOSS') {
    return pointsPnl(sig.direction, sig.entry, sig.close_price);
  }
  return null;
}

// Statistik dari SATU daftar sinyal tertutup (sudah terurut kronologis).
function statsFromClosed(closed) {
  const wins = closed.filter((s) => s.status === 'WIN').length;
  const losses = closed.filter((s) => s.status === 'LOSS').length;
  let totalUSD = 0;
  let totalPoints = 0;
  let totalR = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let slSum = 0;
  let tpSum = 0;
  let slN = 0;
  let tpN = 0;
  let holdSum = 0;
  let holdN = 0;
  let longestWin = 0;
  let longestLose = 0;
  let runWin = 0;
  let runLose = 0;
  // Drawdown dari kurva saldo kumulatif (awal $10.000).
  let bal = START_BALANCE_USD;
  let peak = START_BALANCE_USD;
  let maxDdUsd = 0;
  let maxDdPct = 0;
  for (const s of closed) {
    const p = profitOf(s);
    if (p !== null && Number.isFinite(p)) {
      totalUSD += p;
      if (p > 0) grossWin += p;
      else if (p < 0) grossLoss += -p;
      bal += p;
      if (bal > peak) peak = bal;
      const dd = peak - bal;
      if (dd > maxDdUsd) {
        maxDdUsd = dd;
        maxDdPct = peak > 0 ? (dd / peak) * 100 : 0;
      }
    }
    const pp = pointsOf(s);
    if (pp !== null && Number.isFinite(pp)) totalPoints += pp;
    const r = rOfSignal(s);
    if (r !== null && Number.isFinite(r)) totalR += r;
    const slD = Math.abs(Number(s.entry) - Number(s.stop_loss)) / pointSize(Number(s.entry));
    const tpD = Math.abs(Number(s.take_profit) - Number(s.entry)) / pointSize(Number(s.entry));
    if (Number.isFinite(slD)) { slSum += slD; slN++; }
    if (Number.isFinite(tpD)) { tpSum += tpD; tpN++; }
    // R184: holding_minutes ditulis settlement (activated_at ke closed_at).
    if (s.holding_minutes !== null && s.holding_minutes !== undefined) {
      const hold = Number(s.holding_minutes);
      if (Number.isFinite(hold) && hold >= 0) { holdSum += hold; holdN++; }
    }
    if (s.status === 'WIN') { runWin++; runLose = 0; longestWin = Math.max(longestWin, runWin); }
    if (s.status === 'LOSS') { runLose++; runWin = 0; longestLose = Math.max(longestLose, runLose); }
  }
  const pf = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : null);
  const recovery = maxDdUsd > 0 ? totalUSD / maxDdUsd : (totalUSD > 0 ? Infinity : null);
  // Rata-rata R:R = rata-rata rasio TP:SL dari sinyal tertutup.
  let rrSum = 0;
  let rrN = 0;
  for (const s of closed) {
    const risk = Math.abs(Number(s.entry) - Number(s.stop_loss));
    const reward = Math.abs(Number(s.take_profit) - Number(s.entry));
    if (risk > 0 && Number.isFinite(reward / risk)) { rrSum += reward / risk; rrN++; }
  }
  return {
    closed: closed.length,
    wins,
    losses,
    wr: closed.length ? (wins / closed.length) * 100 : null,
    totalUSD,
    totalPoints,
    totalR,
    pf,
    avgSL: slN ? slSum / slN : null,
    avgTP: tpN ? tpSum / tpN : null,
    avgRR: rrN ? rrSum / rrN : null,
    streaks: { longestWin, longestLose },
    drawdown: { usd: maxDdUsd, pct: maxDdPct },
    recovery,
    avgHold: holdN ? holdSum / holdN : null,
  };
}

// Statistik lengkap satu trader dari SEMUA sinyalnya (terbuka + tertutup).
// Sinyal terbuka (PENDING/AKTIF) hanya dihitung sebagai jumlah aktif.
export function computeStats(allSignals) {
  // Ronde 96: sinyal yang ditandai duplikat tidak dihitung ke statistik
  // apa pun (level/R/profit/per-pair/per-bulan/leaderboard/chartPoints/
  // hitungan "X SINYAL"). Daftar mentah tetap menampilkannya berlabel.
  const list = (allSignals || []).filter((s) => !s.duplicate_flagged).slice().sort((a, b) =>
    new Date(a.closed_at || a.created_at) - new Date(b.closed_at || b.created_at));
  const closed = list.filter((s) => s.status === 'WIN' || s.status === 'LOSS');
  const active = list.filter((s) => s.status === 'PENDING' || s.status === 'AKTIF').length;
  const base = statsFromClosed(closed);
  // Statistik per pair (hanya pair yang punya trade tertutup).
  const byPair = {};
  for (const s of closed) {
    (byPair[s.pair] = byPair[s.pair] || []).push(s);
  }
  const perPair = Object.keys(byPair).sort().map((pair) => {
    const st = statsFromClosed(byPair[pair]);
    return { pair, trades: st.closed, ...st };
  });
  // Statistik per bulan (dari closed_at, jatuh ke created_at).
  const byMonth = {};
  for (const s of closed) {
    const d = new Date(s.closed_at || s.created_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    (byMonth[key] = byMonth[key] || []).push(s);
  }
  const months = Object.keys(byMonth).sort().map((key) => {
    const [year, month] = key.split('-').map(Number);
    const st = statsFromClosed(byMonth[key]);
    return { year, month: month - 1, trades: st.closed, profit: st.totalUSD, points: st.totalPoints, wr: st.wr };
  });
  // Titik grafik akumulasi (profit + tanggal tutup tiap trade tertutup,
  // kronologis) — R51: grafik butuh tanggal, bukan angka saja. Trade tanpa
  // tanggal valid dikeluarkan dari grafik (tidak pernah terjadi live:
  // created_at selalu ada).
  const chartPoints = [];
  for (const s of closed) {
    const profit = profitOf(s);
    if (profit === null || !Number.isFinite(profit)) continue;
    const d = new Date(s.closed_at || s.created_at);
    if (Number.isNaN(d.getTime())) continue;
    chartPoints.push({ profit, date: s.closed_at || s.created_at });
  }
  return {
    ...base,
    active,
    totalSignals: closed.length + active,
    perPair,
    months,
    chartPoints,
  };
}

// R136 faktor validitas peringkat: metrik dari sinyal sedikit belum
// terbukti, jadi jumlah peringkat 5 metrik dibagi validitas
// n/(n+20), n = sinyal tertutup pada periode peringkat. n=1 -> 0,05,
// n=9 -> 0,31, n=50 -> 0,71, n=100 -> 0,83. Skor akhir terkecil = #1,
// sehingga metrik sempurna dari 1 sinyal tidak mengalahkan metrik kuat
// dari puluhan sinyal.
export function boardValidity(closed) {
  const n = Math.max(0, Number(closed) || 0);
  return n / (n + 20);
}

// Peringkat KOMPOSIT 5 metrik (aturan §5, tanpa WR): tiap trader diranking
// 1..N pada profit, total R, drawdown terendah, profit factor, recovery
// factor; kelima peringkat dijumlahkan lalu dibagi faktor validitas
// jumlah sinyal tertutup (R136), total terkecil = #1; seri dipecah
// total profit lalu total R. Trader tanpa sinyal selesai dinilai terburuk.
export function rankedTraders(traders, statsByTrader) {
  const rows = traders.map((tr) => {
    const s = statsByTrader[tr.profile_id] || { closed: 0, totalUSD: 0, totalR: 0, drawdown: { usd: 0 }, pf: null, recovery: null };
    const has = s.closed > 0;
    return {
      tr,
      stats: s,
      profit: has ? s.totalUSD : -Infinity,
      totalR: has ? s.totalR : -Infinity,
      dd: has ? s.drawdown.usd : Infinity,
      pf: has && s.pf !== null && s.pf !== undefined ? s.pf : -Infinity,
      rf: has && s.recovery !== null && s.recovery !== undefined ? s.recovery : -Infinity,
      closed: has ? s.closed : 0,
      score: 0,
    };
  });
  function addRanks(key, lowerBetter) {
    for (const r of rows) {
      let better = 0;
      for (const o of rows) {
        if (o !== r && (lowerBetter ? o[key] < r[key] : o[key] > r[key])) better++;
      }
      r.score += better + 1;
    }
  }
  addRanks('profit', false);
  addRanks('totalR', false);
  addRanks('dd', true);
  addRanks('pf', false);
  addRanks('rf', false);
  for (const r of rows) {
    r.validity = boardValidity(r.closed);
    r.rawScore = r.score;
    r.score = r.validity > 0 ? r.rawScore / r.validity : Infinity;
  }
  rows.sort((a, b) => {
    if (a.score !== b.score) return a.score - b.score;
    if (b.profit !== a.profit) return b.profit - a.profit;
    return b.totalR - a.totalR;
  });
  return rows;
}

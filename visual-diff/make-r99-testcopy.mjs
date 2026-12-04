// Buat salinan uji ronde 99: repo + hook __r22test + stub API in-memory crypto.
// HANYA salinan uji di /tmp, repo tidak disentuh.
// Mendelegasikan ke make-r84-testcopy.mjs (yang mendelegasikan ke
// make-r77-testcopy.mjs dual-mode: api.js crypto -> stub crypto,
// api.js forex (kontrol HEAD) -> stub forex), lalu menambal cermin view
// di api.js salinan uji ke semantik R99 (sql/43: redaksi paywall juga
// menutupi notional_usdt/leverage/margin_usd) + hook crypto di app.js.
//   R99_OLD=1  -> salinan KONTROL (dipakai harness dari git archive HEAD,
//                 maker R84/R77, stub forex).
//   R99_SRC / R99_DEST seperti pola R83/R84.
// Seed harness WAJIB menyertakan BOTH `prices` (kontrol forex) dan
// `cryptoPrices`/`cryptoPairs` (baru, baris registry memakai `symbol`).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO = process.env.R99_SRC || '/home/hatch/workspace/ole-signals';
const DEST = process.env.R99_DEST || '/tmp/r99-testcopy';
const OLD = process.env.R99_OLD === '1';

const r = spawnSync('node', [path.join(REPO, 'visual-diff', 'make-r84-testcopy.mjs')], {
  stdio: 'inherit',
  env: { ...process.env, R84_SRC: REPO, R84_DEST: DEST, R84_OLD: OLD ? '1' : '0' },
});
if (r.status !== 0) process.exit(r.status || 1);

// ---- Patch cermin view di api.js salinan uji (hanya baru) ----
// Redaksi paywall sql/43: notional/leverage/margin ikut disembunyikan
// seperti entry/SL/TP/lot/entry_type.
if (!OLD) {
  const apiPath = path.join(DEST, 'js', 'api.js');
  let api = fs.readFileSync(apiPath, 'utf8');
  const redactOldLine = `    return { ...s, entry: null, stop_loss: null, take_profit: null, lot_size: null, entry_type: null };`;
  if (!api.includes(redactOldLine)) throw new Error('baris __redactView tidak ditemukan di api.js salinan uji');
  api = api.replace(redactOldLine,
    `    return { ...s, entry: null, stop_loss: null, take_profit: null, lot_size: null, entry_type: null, notional_usdt: null, leverage: null, margin_usd: null }; // Ronde 99: redaksi crypto (sql/43)`);
  fs.writeFileSync(apiPath, api);

  // ---- Hook tambahan ronde 99 di app.js salinan uji (kondisional) ----
  const appPath = path.join(DEST, 'js', 'app.js');
  const hook99 = `
 // ---- hook tambahan ronde 99 (hanya salinan uji) ----
if (typeof validateCryptoSignal !== 'undefined') window.__r22test.validateCryptoSignal = validateCryptoSignal;
if (typeof calcCryptoRisk !== 'undefined') window.__r22test.calcCryptoRisk = calcCryptoRisk;
if (typeof calcCryptoMargin !== 'undefined') window.__r22test.calcCryptoMargin = calcCryptoMargin;
if (typeof calcCrossLiquidationEstimate !== 'undefined') window.__r22test.calcCrossLiquidationEstimate = calcCrossLiquidationEstimate;
if (typeof cryptoPendingDistancePoints !== 'undefined') window.__r22test.cryptoPendingDistancePoints = cryptoPendingDistancePoints;
if (typeof CRYPTO_PAIRS !== 'undefined') window.__r22test.CRYPTO_PAIRS = CRYPTO_PAIRS;
if (typeof CRYPTO_MIN_NOTIONAL !== 'undefined') window.__r22test.CRYPTO_MIN_NOTIONAL = CRYPTO_MIN_NOTIONAL;
if (typeof decimalsForPair !== 'undefined') window.__r22test.decimalsForPair = decimalsForPair;
if (typeof pointSize !== 'undefined') window.__r22test.pointSize = pointSize;
if (typeof pointsPnl !== 'undefined') window.__r22test.pointsPnl = pointsPnl;
`;
  fs.appendFileSync(appPath, hook99);
}
console.log('testcopy dibuat:', DEST, OLD ? '(KONTROL)' : '(baru)');

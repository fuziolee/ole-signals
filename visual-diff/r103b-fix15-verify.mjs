// Harness ronde R103b-fix15: pemetaan -2021 -> trigger_passed.
// Self-contained, node saja (tanpa server/browser/DB). Membaca file
// kerja repo ASLI (bukan salinan), mengekstrak pemetaan nyata lalu
// mengevaluasinya. Keluar bukan-nol bila ada pemeriksaan yang gagal.
import fs from "node:fs";
import { execSync } from "node:child_process";

const ROOT = new URL("../", import.meta.url).pathname;
const read = (p) => fs.readFileSync(ROOT + p, "utf8");

let pass = 0;
let fail = 0;
function check(id, cond, detail = "") {
  if (cond) { pass++; console.log(`PASS ${id}${detail ? " - " + detail : ""}`); }
  else { fail++; console.log(`FAIL ${id}${detail ? " - " + detail : ""}`); }
}

// ---- S1/S2/S3: ekstrak BINANCE_CODE_MAP + mapBinanceCode dari file asli.
const shared = read("supabase/functions/_shared/binance-orders.ts");
const mapSrc = shared.match(/const BINANCE_CODE_MAP: Record<number, string> = \{([\s\S]*?)\};/);
if (!mapSrc) { check("S0-map-extract", false, "BINANCE_CODE_MAP tidak ditemukan"); }
const fnSrc = shared.match(/export function mapBinanceCode\(code: number, msg\?: string\): string \{([\s\S]*?)\n\}/);
if (!fnSrc) { check("S0-fn-extract", false, "mapBinanceCode tidak ditemukan"); }
let mapBinanceCode = null;
if (mapSrc && fnSrc) {
  const BINANCE_CODE_MAP = eval(`({${mapSrc[1]}})`);
  mapBinanceCode = eval(`(function (code, msg) {${fnSrc[1]}})`);
  // S1: kode baru.
  check("S1-2021", mapBinanceCode(-2021) === "trigger_passed",
    `mapBinanceCode(-2021) = ${mapBinanceCode(-2021)}`);
  // S2: semua pemetaan lama tidak berubah + kasus khusus -2010.
  const legacy = {
    "-2014": "invalid_key", "-2015": "invalid_permissions",
    "-1021": "timestamp", "-1022": "signature",
    "-1003": "rate_limit", "-1013": "invalid_order",
    "-1104": "params_not_read", "-1111": "precision",
    "-2010": "order_rejected", "-2018": "insufficient_balance",
    "-2019": "margin_insufficient", "-2022": "reduce_only_rejected",
    "-2011": "order_not_found", "-4120": "algo_order_required",
  };
  let legacyOk = true;
  for (const [code, want] of Object.entries(legacy)) {
    if (mapBinanceCode(Number(code)) !== want) {
      legacyOk = false;
      console.log(`  legacy mismatch: ${code} -> ${mapBinanceCode(Number(code))} (mau ${want})`);
    }
  }
  check("S2-legacy", legacyOk, "14 pemetaan lama utuh");
  check("S2-2010-msg", mapBinanceCode(-2010, "Error: Insufficient balance") === "insufficient_balance",
    "kasus khusus -2010 + pesan insufficient balance");
  check("S2-2010-plain", mapBinanceCode(-2010) === "order_rejected",
    "-2010 tanpa pesan tetap order_rejected");
  // S3: kode tak dikenal tetap "unknown".
  const unknownOk = [-9999, -2020, -2000, 0, 12345].every((c) => mapBinanceCode(c) === "unknown");
  check("S3-unknown", unknownOk, "kode tak dikenal -> unknown");
  // S1b: peta hanya bertambah satu entri (14 -> 15).
  check("S1b-count", Object.keys(BINANCE_CODE_MAP).length === 15,
    `entri peta = ${Object.keys(BINANCE_CODE_MAP).length}`);
}

// ---- S4: klien, sendErrorMessage + i18n id/en dari file asli.
const app = read("js/app.js");
const sendMapSrc = app.match(/function sendErrorMessage\(res\) \{[\s\S]*?const map = \{([\s\S]*?)\};/);
if (!sendMapSrc) { check("S4-map-extract", false, "map sendErrorMessage tidak ditemukan"); }
else {
  const pairs = {};
  for (const m of sendMapSrc[1].matchAll(/(\w+):\s*'([^']+)'/g)) pairs[m[1]] = m[2];
  check("S4-trigger-passed", pairs.trigger_passed === "cpErrSendTriggerPassed",
    `trigger_passed -> ${pairs.trigger_passed}`);
  const knownKeys = ["invalid_key", "invalid_permissions", "no_trade", "network",
    "insufficient_balance", "margin_insufficient", "order_rejected",
    "reduce_only_rejected", "not_connected", "signal_not_pending", "locked",
    "duplicate_flagged", "sending", "not_replacing", "invalid_state",
    "signal_active", "has_order", "risk", "minnotional", "leverage",
    "maxleverage", "notfound", "signature", "rate_limit", "invalid_order",
    "params_not_read", "precision", "algo_order_required",
    "leverage_rejected", "margin_type_blocked", "margin_type_rejected"];
  const missing = knownKeys.filter((k) => !(k in pairs));
  check("S4-legacy-keys", missing.length === 0,
    missing.length ? `hilang: ${missing.join(", ")}` : `${knownKeys.length} kunci lama utuh`);
}
const i18n = read("js/i18n.js");
const enAt = i18n.indexOf("\n  en: {");
const idPart = enAt === -1 ? i18n : i18n.slice(0, enAt);
const enPart = enAt === -1 ? "" : i18n.slice(enAt);
const idWant = "Harga sudah melewati trigger saat order dikirim.";
const enWant = "The price had already passed the trigger when the order was sent.";
check("S4-i18n-id", idPart.includes(`cpErrSendTriggerPassed: '${idWant}'`), "kunci + kalimat ID");
check("S4-i18n-en", enPart.includes(`cpErrSendTriggerPassed: '${enWant}'`), "kunci + kalimat EN");
const regressKeys = ["cpErrSendBalance", "cpErrSendRejected", "cpErrSendReduceOnly",
  "cpErrSendNotConnected", "binErrUnknown", "cpErrSendLeverageRejected"];
const regMissing = regressKeys.filter((k) => !idPart.includes(k + ":") || !enPart.includes(k + ":"));
check("S4-i18n-regress", regMissing.length === 0,
  regMissing.length ? `hilang: ${regMissing.join(", ")}` : "kunci lama ada di id + en");

// ---- N1: ?v index.html.
const index = read("index.html");
const cssV = index.match(/style\.css\?v=(\d+)/);
const jsV = index.match(/app\.js\?v=(\d+)/);
check("N1-v", cssV?.[1] === "131" && jsV?.[1] === "131",
  `style.css?v=${cssV?.[1]} app.js?v=${jsV?.[1]}`);

// ---- E1: 0 em dash baru pada baris yang ditambah di diff ronde.
const EM = "\u2014";
let added = "";
try {
  added = execSync("git diff -- index.html js/app.js js/i18n.js supabase/functions/_shared/binance-orders.ts",
    { cwd: ROOT, encoding: "utf8" });
} catch { /* git tidak tersedia: lewati dengan FAIL supaya terlihat */ }
const addedLines = added.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n");
const emInDiff = [...addedLines].filter((c) => c === EM).length;
// File ronde yang belum terlacak (plan + harness + report bila ada):
// seluruh isinya adalah baris baru.
let emInNew = 0;
for (const f of ["visual-diff/r103b-fix15-plan.md", "visual-diff/r103b-fix15-verify.mjs",
  "visual-diff/r103b-fix15-defect-report.md"]) {
  try { emInNew += [...read(f)].filter((c) => c === EM).length; } catch { /* belum ada */ }
}
check("E1-em-dash", emInDiff === 0 && emInNew === 0,
  `em dash di diff terlacak = ${emInDiff}, di file baru ronde = ${emInNew}`);

console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);

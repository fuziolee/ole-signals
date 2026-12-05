// R103b-fix14 verify: batalkan order Binance salinan belum terisi saat
// sinyal berakhir (V8). E1 (0 em dash baru), S1 (statis), N (Node atas
// binance-orders.ts asli + stub fetch Binance pola fix13), B (SQL scratch:
// REPRO seleksi lama vs FIX seleksi dua fase / batch tiga seleksi).
// TIDAK ADA bagian browser: ronde ini tidak mengubah klien sama sekali
// (js/css/index.html ?v tidak tersentuh), jadi tidak ada permukaan UI
// yang perlu diuji browser; ?v tetap 129 (S1).
// TIDAK ADA kontrol worktree: perubahan terbatas pada jalur batal
// (helper + 2 seleksi); regresi cabang lain helper dicakup R1-R3 di N,
// dan S1 membuktikan tidak ada file lain berubah.
// JALANKAN: node visual-diff/r103b-fix14-verify.mjs (dari repo root
// atau mana pun; ROOT absolut di bawah). Keluar 0 bila semua PASS.
// Prasyarat B: PostgreSQL 16 SISTEM (cluster 16/main, port 5432) jalan;
// harness menyalakannya bila mati (pg_ctlcluster, butuh root/sudo).
// Database scratch ole_fix14_scratch dibuat lalu dihapus tiap run.
import { execSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as fsSync from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const ROOT = '/home/hatch/workspace/ole-signals';
const ORDERS_TS = `${ROOT}/supabase/functions/_shared/binance-orders.ts`;
const EM = String.fromCharCode(0x2014);
const KNOWN_UNTRACKED_SQL = ['sql/15_share_closed_only.sql', 'sql/21_fase3_prices_grant.sql', 'sql/25_drop_balance_check.sql'];
const KNOWN_UNTRACKED_OTHER = ['supabase/.temp/'];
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

// File ronde fix14 (satu-satunya yang boleh berubah oleh ronde ini).
const ROUND_FILES = [
  'supabase/functions/_shared/binance-orders.ts',
  'supabase/functions/binance-sync-orders/index.ts',
  'supabase/functions/settle-signals/index.ts',
  'visual-diff/r103b-fix14-plan.md',
  'visual-diff/r103b-fix14-verify.mjs',
  'visual-diff/r103b-fix14-defect-report.md',
];
const FN_FILES = ROUND_FILES.slice(0, 3);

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
  const roundPresent = ROUND_FILES.every((f) => changedFiles.includes(f) || fsSync.existsSync(`${ROOT}/${f}`));
  const fnTouched = changedFiles.filter((f) => f.startsWith('supabase/functions/'));
  const fnOk = fnTouched.length === 3 && FN_FILES.every((f) => fnTouched.includes(f));
  const markersOk = FN_FILES.every((f) => fsSync.readFileSync(`${ROOT}/${f}`, 'utf8').includes('R103b-fix14'));
  const frozenOk = !changedFiles.some((f) => f.startsWith('js/') || f.startsWith('css/') || f === 'index.html')
    && !changedFiles.some((f) => f.startsWith('sql/') && !KNOWN_UNTRACKED_SQL.includes(f))
    && !changedFiles.some((f) => f.startsWith('supabase/') && !f.startsWith('supabase/functions/') && !KNOWN_UNTRACKED_OTHER.some((k) => f.startsWith(k)));
  check('S1a', roundPresent && fnOk && markersOk && frozenOk,
    `file ronde ada=${roundPresent}, fungsi tersentuh=${JSON.stringify(fnTouched)} (harap 3 file fix14), marker fix14=${markersOk}, beku tak tersentuh=${frozenOk} (harap true; perubahan visual-diff/ di luar 3 file ronde adalah sisa ronde lama, bukan ronde ini)`);
  let nodeOk = true;
  try { execSync(`node --check ${ROOT}/visual-diff/r103b-fix14-verify.mjs`, { stdio: 'pipe' }); }
  catch (e) { nodeOk = false; }
  let tsOk = true;
  const tsErr = [];
  for (const f of FN_FILES) {
    try {
      const src = await fs.readFile(`${ROOT}/${f}`, 'utf8');
      const stripped = stripTypeScriptTypes(src, { mode: 'strip' });
      const tmp = `/tmp/r103bfix14-tscheck-${f.split('/').pop()}-${f.includes('settle') ? 'settle' : f.includes('sync') ? 'sync' : 'shared'}.mjs`;
      await fs.writeFile(tmp, stripped);
      execSync(`node --check ${tmp}`, { stdio: 'pipe' });
      await fs.unlink(tmp);
    } catch (e) { tsOk = false; tsErr.push(f); }
  }
  check('S1b', nodeOk && tsOk, `node --check harness=${nodeOk}, strip-type 3 file fungsi=${tsOk} (gagal: ${JSON.stringify(tsErr)})`);
}

// --- N: batal terverifikasi di cancelOrdersForEndedSignals (fix14) --------
const N_TEST = `import { BinanceClient, verifyAlgoOrderStatus, cancelCloseLeg, cancelEntryOrder, cancelEntryOrderVerified, cancelOrdersForEndedSignals, fetchEntryState, placeMissingCloseLegs, formatSyncSummary } from "${ORDERS_TS}";
const out: string[] = [];
const ck = (id: string, ok: boolean, detail: string) => out.push((ok ? "PASS " : "FAIL ") + id + " " + detail);
const logs: string[] = [];
const origErr = console.error;
console.error = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
const fakeCreds = { apiKey: "AKIDTEST123", apiSecret: "SECRETTEST456" };
const mkRes = (ok: boolean, status: number, body: unknown) => ({ ok, status, json: async () => body });
const parseUrl = (url: string) => { const u = new URL(String(url)); return { path: u.pathname, q: Object.fromEntries(u.searchParams.entries()) }; };
let openAlgos: Array<{ algoId: number; clientAlgoId: string; side: string; symbol: string; triggerPrice: number; quantity: number; reduceOnly: boolean; algoStatus: string; type: string; getStatus?: string }> = [];
let deletedAlgos: Set<number> = new Set();
let deletedOrders: Set<number> = new Set();
let entryState: Record<string, { algoStatus: string; actualOrderId: string; actualQty: string; actualPrice: string; side: string }> = {};
let orderState: Record<string, { status: string; executedQty: string }> = {};
let failDelete: Record<number, number> = {};
let statusById: Record<number, string> = {};
let noopDelete: Record<number, boolean> = {};
const calls: Array<{ m: string; path: string; q: Record<string, string> }> = [];
const createdAlgos: Array<{ algoId: number; type: string; triggerPrice: string; clientAlgoId: string }> = [];
let nextAlgo = 9000;
async function stubFetch(url: string, init: { method?: string }) {
  const { path, q } = parseUrl(url);
  const m = init?.method || "GET";
  calls.push({ m, path, q });
  if (path === "/fapi/v1/openAlgoOrders" && m === "GET") {
    const list = openAlgos.filter((o) => o.symbol === q.symbol).map((o) => ({ algoId: o.algoId, clientAlgoId: o.clientAlgoId, side: o.side, triggerPrice: String(o.triggerPrice), quantity: String(o.quantity), reduceOnly: o.reduceOnly, algoStatus: o.algoStatus }));
    return mkRes(true, 200, list);
  }
  if (path === "/fapi/v1/algoOrder" && m === "POST") {
    nextAlgo += 1;
    const rec = { algoId: nextAlgo, clientAlgoId: q.clientAlgoId, side: q.side, symbol: q.symbol, triggerPrice: Number(q.triggerPrice), quantity: Number(q.quantity), reduceOnly: q.reduceOnly === "true", algoStatus: "NEW", type: q.type };
    openAlgos.push(rec);
    createdAlgos.push({ algoId: nextAlgo, type: q.type, triggerPrice: q.triggerPrice, clientAlgoId: q.clientAlgoId });
    return mkRes(true, 200, { algoId: nextAlgo, clientAlgoId: q.clientAlgoId, algoType: "CONDITIONAL", orderType: q.type, symbol: q.symbol, side: q.side, quantity: q.quantity, algoStatus: "NEW", triggerPrice: q.triggerPrice, reduceOnly: q.reduceOnly === "true", workingType: "MARK_PRICE", createTime: 1, updateTime: 1, triggerTime: 0, goodTillDate: 0 });
  }
  if (path === "/fapi/v1/algoOrder" && m === "GET") {
    const id = Number(q.algoId);
    if (statusById[id] !== undefined) return mkRes(true, 200, { algoId: id, algoStatus: statusById[id], orderType: "STOP_MARKET", side: "SELL", quantity: "3.3333", triggerPrice: "44615.40", actualOrderId: "", actualQty: "0", actualPrice: "0", reduceOnly: false });
    if (deletedAlgos.has(id)) return mkRes(false, 400, { code: -2011, msg: "Unknown order sent." });
    const st = entryState[q.algoId];
    if (st) return mkRes(true, 200, { algoId: id, algoStatus: st.algoStatus, orderType: "STOP_MARKET", side: st.side || "BUY", quantity: "3.3333", triggerPrice: "44615.40", actualOrderId: st.actualOrderId, actualQty: st.actualQty, actualPrice: st.actualPrice, reduceOnly: false });
    const open = openAlgos.find((o) => o.algoId === id);
    if (open) return mkRes(true, 200, { algoId: id, algoStatus: open.algoStatus, orderType: open.type, side: open.side, quantity: String(open.quantity), triggerPrice: String(open.triggerPrice), actualOrderId: "", actualQty: "0", actualPrice: "0", reduceOnly: open.reduceOnly });
    return mkRes(false, 400, { code: -2011, msg: "Unknown order sent." });
  }
  if (path === "/fapi/v1/algoOrder" && m === "DELETE") {
    const id = Number(q.algoId);
    if (failDelete[id] !== undefined) return mkRes(false, 400, { code: failDelete[id], msg: "stub cancel " + failDelete[id] });
    if (noopDelete[id]) return mkRes(true, 200, { algoId: id, code: 200, msg: "success" });
    if (deletedAlgos.has(id)) return mkRes(false, 400, { code: -2011, msg: "Unknown order sent." });
    deletedAlgos.add(id);
    openAlgos = openAlgos.filter((o) => o.algoId !== id);
    return mkRes(true, 200, { algoId: id, code: 200, msg: "success" });
  }
  if (path === "/fapi/v1/order" && m === "GET") {
    const id = Number(q.orderId);
    if (deletedOrders.has(id)) return mkRes(true, 200, { orderId: id, status: "CANCELED", executedQty: "0", origQty: "3.3333", price: "0", type: "STOP_MARKET", side: "BUY", reduceOnly: false });
    const st = orderState[q.orderId] || { status: "NEW", executedQty: "0" };
    return mkRes(true, 200, { orderId: id, status: st.status, executedQty: st.executedQty, origQty: "3.3333", price: "0", type: "STOP_MARKET", side: "BUY", reduceOnly: false });
  }
  if (path === "/fapi/v1/order" && m === "DELETE") {
    const id = Number(q.orderId);
    if ((orderState[q.orderId] || {}).status === "FILLED") return mkRes(false, 400, { code: -2011, msg: "Unknown order sent." });
    deletedOrders.add(id);
    return mkRes(true, 200, { orderId: id, code: 200, msg: "success" });
  }
  return mkRes(true, 200, {});
}
const mkClient = () => new BinanceClient(fakeCreds, stubFetch as typeof fetch);
const COPY_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const PREFIX = "oleaaaaaaaa000000000000";
const resetStub = () => { openAlgos = []; deletedAlgos = new Set(); deletedOrders = new Set(); entryState = {}; orderState = {}; failDelete = {}; statusById = {}; noopDelete = {}; calls.length = 0; createdAlgos.length = 0; nextAlgo = 9000; };
const dels = (id?: number) => calls.filter((c) => c.m === "DELETE" && c.path === "/fapi/v1/algoOrder" && (id === undefined || c.q.algoId === String(id)));
const seedOpenLeg = (algoId: number, clientAlgoId: string, trigger: number, qty: number, side = "SELL", reduceOnly = true) => {
  openAlgos.push({ algoId, clientAlgoId, side, symbol: "BTCUSDT", triggerPrice: trigger, quantity: qty, reduceOnly, algoStatus: "NEW", type: "TAKE_PROFIT_MARKET" });
};
// Cermin V8: salinan SELL, entry Stop Sell NEW, SL null (F-06), TP Buy NEW.
const mkEndedRow = (patch: Record<string, unknown>) => ({
  copyId: COPY_ID, symbol: "BTCUSDT", closeSide: "BUY" as const, entryOrderId: 111, slOrderId: null, tpOrderId: 777033,
  orderStatus: "sent", filledQty: null, stopLoss: 44630.40, takeProfit: 44600.40,
  tickSize: 0.1, stepSize: 0.0001, entryType: "stop" as const, ...patch,
});

// --- N1: cermin V8, semua terverifikasi hilang ---
resetStub();
entryState["111"] = { algoStatus: "NEW", actualOrderId: "", actualQty: "0", actualPrice: "0", side: "SELL" };
seedOpenLeg(777033, PREFIX + "tfil1234", 44600.40, 3.3333, "BUY");
const n1updates: Array<Record<string, unknown>> = [];
const res1 = await cancelOrdersForEndedSignals(mkClient(), [mkEndedRow({})], async (copyId: string, patch: Record<string, unknown>) => { n1updates.push(patch); });
ck("N1", res1.length === 1 && res1[0].action === "cancelled" && n1updates.length === 1 && n1updates[0].orderStatus === "cancelled_signal" && dels(777033).length === 1 && dels(111).length === 1 && dels().length === 2, "V8: entry Stop Sell NEW + TP Buy NEW dibatalkan + terverifikasi, onUpdate cancelled_signal, tepat 2 DELETE (tanpa delete SL null)");

// --- N2: jebakan -2011, TP sudah tiada, entry TETAP dibatalkan ---
resetStub();
entryState["111"] = { algoStatus: "NEW", actualOrderId: "", actualQty: "0", actualPrice: "0", side: "SELL" };
deletedAlgos.add(777033);
const n2updates: Array<Record<string, unknown>> = [];
const res2 = await cancelOrdersForEndedSignals(mkClient(), [mkEndedRow({})], async (copyId: string, patch: Record<string, unknown>) => { n2updates.push(patch); });
ck("N2", res2.length === 1 && res2[0].action === "cancelled" && n2updates.length === 1 && n2updates[0].orderStatus === "cancelled_signal" && dels(111).length === 1, "TP -2011 (sudah tiada) TIDAK menandai paket selesai sendirian: entry tetap dibatalkan (1 DELETE entry), baru cancelled_signal");

// --- N3: batal no-op, entry masih live -> failed, tanpa tanda selesai ---
resetStub();
entryState["111"] = { algoStatus: "NEW", actualOrderId: "", actualQty: "0", actualPrice: "0", side: "SELL" };
seedOpenLeg(777033, PREFIX + "tfil1234", 44600.40, 3.3333, "BUY");
noopDelete[111] = true;
const n3updates: Array<Record<string, unknown>> = [];
const res3 = await cancelOrdersForEndedSignals(mkClient(), [mkEndedRow({})], async (copyId: string, patch: Record<string, unknown>) => { n3updates.push(patch); });
ck("N3", res3.length === 1 && res3[0].action === "failed" && String(res3[0].detail || "").includes("entry:open") && n3updates.length === 1 && n3updates[0].orderStatus === "sent" && n3updates[0].tpOrderId === null && !n3updates.some((u) => u.orderStatus === "cancelled_signal"), "DELETE entry sukses palsu -> verifikasi bilang live -> failed, status tetap sent, TP yang gone di-null-kan (progres parsial), tanpa cancelled_signal");

// --- N4: batal gagal keras (-1003) -> failed, tanpa tulisan apa pun ---
resetStub();
entryState["111"] = { algoStatus: "NEW", actualOrderId: "", actualQty: "0", actualPrice: "0", side: "SELL" };
seedOpenLeg(777033, PREFIX + "tfil1234", 44600.40, 3.3333, "BUY");
failDelete[777033] = -1003;
const n4updates: Array<Record<string, unknown>> = [];
const res4 = await cancelOrdersForEndedSignals(mkClient(), [mkEndedRow({})], async (copyId: string, patch: Record<string, unknown>) => { n4updates.push(patch); });
ck("N4", res4.length === 1 && res4[0].action === "failed" && n4updates.length === 0 && dels(111).length === 0, "DELETE TP -1003 -> failed, tanpa onUpdate, entry belum dicoba (retry menit berikut)");

// --- N5: entry terisi saat batal -> dirutekan ke jalur filled, kaki utuh ---
resetStub();
entryState["111"] = { algoStatus: "TRIGGERED", actualOrderId: "9001", actualQty: "0.0833", actualPrice: "44615.40", side: "SELL" };
orderState["9001"] = { status: "FILLED", executedQty: "0.0833" };
seedOpenLeg(777033, PREFIX + "tfil1234", 44600.40, 3.3333, "BUY");
const n5updates: Array<Record<string, unknown>> = [];
const res5 = await cancelOrdersForEndedSignals(mkClient(), [mkEndedRow({})], async (copyId: string, patch: Record<string, unknown>) => { n5updates.push(patch); });
ck("N5", res5.length === 1 && res5[0].action === "left_running" && String(res5[0].detail || "") === "entry filled, routed to filled" && n5updates.length === 1 && n5updates[0].orderStatus === "filled" && dels().length === 0, "entry FILLED saat batal -> left_running 'entry filled, routed to filled', status filled, TIDAK ADA DELETE kaki (posisi tetap berpelindung)");
// --- N5b: unit helper, entry FILLED saat verifikasi (balapan ms) ---
resetStub();
entryState["111"] = { algoStatus: "TRIGGERED", actualOrderId: "9001", actualQty: "0.0833", actualPrice: "44615.40", side: "SELL" };
orderState["9001"] = { status: "FILLED", executedQty: "0.0833" };
const ev5b = await cancelEntryOrderVerified(mkClient(), "BTCUSDT", 111, "stop");
ck("N5b", ev5b.outcome === "open" && ev5b.detail === "entry filled during cancel", "cancelEntryOrderVerified pada entry FILLED -> open 'entry filled during cancel' (bukan gone, bukan failed)");

// --- N6: entry Limit (order biasa) terverifikasi hilang ---
resetStub();
seedOpenLeg(777033, PREFIX + "tfil1234", 44600.40, 3.3333, "BUY");
const n6updates: Array<Record<string, unknown>> = [];
const res6 = await cancelOrdersForEndedSignals(mkClient(), [mkEndedRow({ entryType: "limit" })], async (copyId: string, patch: Record<string, unknown>) => { n6updates.push(patch); });
ck("N6", res6.length === 1 && res6[0].action === "cancelled" && n6updates.length === 1 && n6updates[0].orderStatus === "cancelled_signal" && deletedOrders.has(111), "entry Limit: cancelOrder biasa + GET CANCELED -> gone, cancelled_signal");

// --- N7: entry sudah tiada (GET -2011) -> gone, cancelled ---
resetStub();
deletedAlgos.add(111);
seedOpenLeg(777033, PREFIX + "tfil1234", 44600.40, 3.3333, "BUY");
const n7updates: Array<Record<string, unknown>> = [];
const res7 = await cancelOrdersForEndedSignals(mkClient(), [mkEndedRow({})], async (copyId: string, patch: Record<string, unknown>) => { n7updates.push(patch); });
ck("N7", res7.length === 1 && res7[0].action === "cancelled" && n7updates.length === 1 && n7updates[0].orderStatus === "cancelled_signal", "entry GET -2011 -> gone, TP dibatalkan, cancelled_signal");

// --- R1: regresi fix8-A, tp_hit batal kaki lawan terverifikasi ---
resetStub();
seedOpenLeg(777032, PREFIX + "sfil1234", 44630.40, 3.3333, "BUY");
const r1updates: Array<Record<string, unknown>> = [];
const resR1 = await cancelOrdersForEndedSignals(mkClient(), [mkEndedRow({ orderStatus: "tp_hit", slOrderId: 777032, tpOrderId: null, filledQty: 0.0833 })], async (copyId: string, patch: Record<string, unknown>) => { r1updates.push(patch); });
ck("R1", resR1.length === 1 && resR1[0].action === "cleaned" && resR1[0].leg === "sl" && r1updates.length === 1 && r1updates[0].orderStatus === "tp_hit" && r1updates[0].slOrderId === null && dels(777032).length === 1, "fix8-A: tp_hit + SL lawan live -> cleaned, ID di-null-kan, 1 DELETE");

// --- R2: regresi fix8-A retry, batal lawan tak terverifikasi ---
resetStub();
seedOpenLeg(777032, PREFIX + "sfil1234", 44630.40, 3.3333, "BUY");
noopDelete[777032] = true;
const r2updates: Array<Record<string, unknown>> = [];
const resR2 = await cancelOrdersForEndedSignals(mkClient(), [mkEndedRow({ orderStatus: "tp_hit", slOrderId: 777032, tpOrderId: null, filledQty: 0.0833 })], async (copyId: string, patch: Record<string, unknown>) => { r2updates.push(patch); });
ck("R2", resR2.length === 1 && resR2[0].action === "failed" && r2updates.length === 0 && String(resR2[0].detail || "").includes("opposite cancel unverified"), "fix8-A retry: DELETE lawan sukses palsu -> failed, ID dipertahankan (tanpa onUpdate)");

// --- R3: regresi backstop fix7, partial menyesuaikan kaki ---
resetStub();
entryState["111"] = { algoStatus: "TRIGGERED", actualOrderId: "9001", actualQty: "0.04", actualPrice: "44615.40", side: "SELL" };
orderState["9001"] = { status: "PARTIALLY_FILLED", executedQty: "0.04" };
seedOpenLeg(777032, PREFIX + "sfil1234", 44630.40, 3.3333, "BUY");
seedOpenLeg(777033, PREFIX + "tfil1234", 44600.40, 3.3333, "BUY");
const r3updates: Array<Record<string, unknown>> = [];
const resR3 = await cancelOrdersForEndedSignals(mkClient(), [mkEndedRow({ orderStatus: "partial", slOrderId: 777032, tpOrderId: 777033, filledQty: 0.04 })], async (copyId: string, patch: Record<string, unknown>) => { r3updates.push(patch); });
ck("R3", resR3.length === 1 && resR3[0].action === "adjusted" && String(resR3[0].detail || "") === "filled=0.04" && createdAlgos.length === 2 && r3updates.length === 1 && r3updates[0].orderStatus === "cancelled_signal", "fix7 backstop: partial filled=0.04 -> sisa entry batal + 2 kaki baru untuk qty terisi, adjusted cancelled_signal");
console.error = origErr;
console.log(out.join("\\n"));
if (out.some((r) => r.startsWith("FAIL"))) process.exit(1);
`;
const N_IDS = ["N1", "N2", "N3", "N4", "N5", "N5b", "N6", "N7", "R1", "R2", "R3"];
async function nodeTests() {
  const testPath = "/tmp/r103b-fix14-n.ts";
  try {
    await fs.writeFile(testPath, N_TEST);
    const out = execSync(`node ${testPath}`, { encoding: "utf8", stdio: "pipe" });
    for (const id of N_IDS) {
      const line = out.split("\n").find((l) => l.startsWith("PASS " + id + " ") || l.startsWith("FAIL " + id + " "));
      check(id, !!line && line.startsWith("PASS"), line ? line.slice(5) : "tidak ada baris hasil");
    }
  } catch (e) {
    const so = String((e && e.stdout) || "") + String((e && e.stderr) || "");
    for (const id of N_IDS) {
      const line = so.split("\n").find((l) => l.startsWith("PASS " + id + " ") || l.startsWith("FAIL " + id + " "));
      check(id, !!line && line.startsWith("PASS"), line ? line.slice(5) : `tes Node gagal jalan: ${String(e).slice(0, 300)}`);
    }
  } finally {
    try { await fs.unlink(testPath); } catch (e) {}
  }
}

// --- B: seleksi lama vs baru di scratch PG (sistem PG16, port 5432) --------
const B_IDS = ["B1", "B2", "B3", "B4", "B5"];
const B_SQL_PATH = "/dev/shm/fix14-b.sql";
const B_RUN_PATH = "/dev/shm/fix14-run-b.sh";
const B_DB = "ole_fix14_scratch";
const B_SQL = `
drop table if exists fix14_copies;
drop table if exists fix14_signals;
create table fix14_signals(id uuid primary key, status text not null);
create table fix14_copies(
  id uuid primary key, signal_id uuid not null references fix14_signals(id),
  follower_id uuid not null, order_status text not null,
  binance_filled_qty numeric, binance_order_id text,
  binance_sl_order_id text, binance_tp_order_id text,
  synced_at timestamptz not null
);
-- Urutan sisip sinyal meniru produksi: sinyal WIN lama dulu, sinyal
-- CANCELLED yang baru dibatalkan terakhir (baris segar = paling baru).
insert into fix14_signals values
  ('22222222-2222-2222-2222-222222222222','WIN'),
  ('11111111-1111-1111-1111-111111111111','CANCELLED');
insert into fix14_copies
select gen_random_uuid(), '22222222-2222-2222-2222-222222222222', gen_random_uuid(),
  'tp_hit', 0.0833, '700000' || g, null, null, '2026-12-01 00:00:00+00'
from generate_series(1,60) g;
insert into fix14_copies values
  ('aaaaaaaa-0000-0000-0000-000000000001','11111111-1111-1111-1111-111111111111', gen_random_uuid(),'sent', null,'1000000315770209', null,'1000000315770210', now()),
  ('aaaaaaaa-0000-0000-0000-000000000002','11111111-1111-1111-1111-111111111111', gen_random_uuid(),'partial', 0.04,'1000000315770300','1000000315770301','1000000315770302', now()),
  ('aaaaaaaa-0000-0000-0000-000000000003','22222222-2222-2222-2222-222222222222', gen_random_uuid(),'filled', 0.0833,'1000000315770400','1000000315770401','1000000315770402', now()),
  ('aaaaaaaa-0000-0000-0000-000000000004','22222222-2222-2222-2222-222222222222', gen_random_uuid(),'tp_hit', 0.0833,'1000000315770500','1000000315770501', null, now()),
  ('aaaaaaaa-0000-0000-0000-000000000005','22222222-2222-2222-2222-222222222222', gen_random_uuid(),'sl_hit', 0.0833,'1000000315770600', null,'1000000315770601', now());
-- REPRO lama: tanpa ORDER BY, himpunan yang dikembalikan tidak
-- ditentukan. Paksa rencana heap-order (tanpa hash/merge join) supaya
-- REPRO deterministik: ini rencana yang dipakai planner untuk tabel
-- kecil tanpa indeks, dan risikonya sama di produksi (tanpa ORDER BY
-- tidak ada jaminan baris segar masuk 50).
set enable_hashjoin = off;
set enable_mergejoin = off;
create temp table old_settle as
select c.id from fix14_copies c
where c.order_status in ('sent','partial','filled','replacing','tp_hit','sl_hit')
and c.binance_order_id is not null
and c.signal_id in (select id from fix14_signals where status in ('WIN','LOSS','CANCELLED','EXPIRED'))
limit 50;select case when (select count(*) from old_settle) = 50
  and not exists (select 1 from old_settle where id = 'aaaaaaaa-0000-0000-0000-000000000001')
  and not exists (select 1 from old_settle where id = 'aaaaaaaa-0000-0000-0000-000000000002')
  then 'PASS B1 old-settle-misses-fresh (50 rows, sent+partial segar absen)'
  else 'FAIL B1 old-settle-mengembalikan-baris-segar (bukan REPRO yang diharapkan)' end;
create temp table new_phase1 as
select c.id from fix14_copies c
where c.order_status in ('sent','partial','replacing')
and c.binance_order_id is not null
and c.signal_id in (select id from fix14_signals where status in ('WIN','LOSS','CANCELLED','EXPIRED'))
order by c.synced_at asc nulls first limit 50;
select case when exists (select 1 from new_phase1 where id = 'aaaaaaaa-0000-0000-0000-000000000001')
  and exists (select 1 from new_phase1 where id = 'aaaaaaaa-0000-0000-0000-000000000002')
  then 'PASS B2 new-phase1-returns-fresh-sent-partial'
  else 'FAIL B2 new-phase1-tidak-mengembalikan-baris-segar' end;
create temp table old_batch as
select c.id from fix14_copies c
where c.order_status in ('sending','sent','partial','filled','replacing','tp_hit','sl_hit')
order by c.synced_at asc nulls first limit 50;
select case when (select count(*) from old_batch) = 50
  and not exists (select 1 from old_batch where id = 'aaaaaaaa-0000-0000-0000-000000000001')
  then 'PASS B3 old-batch-misses-fresh-sent (50 rows beku lebih dulu)'
  else 'FAIL B3 old-batch-mengembalikan-baris-segar (bukan REPRO yang diharapkan)' end;
reset all;
create temp table new_batch_a as
select c.id from fix14_copies c
where c.order_status in ('sending','sent','partial','filled','replacing')
order by c.synced_at asc nulls first limit 50;
select case when exists (select 1 from new_batch_a where id = 'aaaaaaaa-0000-0000-0000-000000000001')
  and exists (select 1 from new_batch_a where id = 'aaaaaaaa-0000-0000-0000-000000000002')
  then 'PASS B4 new-batch-A-returns-fresh-sent-partial'
  else 'FAIL B4 new-batch-A-tidak-mengembalikan-baris-segar' end;
create temp table new_batch_b1 as
select c.id from fix14_copies c where c.order_status = 'tp_hit' and c.binance_sl_order_id is not null
order by c.synced_at asc nulls first limit 50;
create temp table new_batch_b2 as
select c.id from fix14_copies c where c.order_status = 'sl_hit' and c.binance_tp_order_id is not null
order by c.synced_at asc nulls first limit 50;
select case when (select count(*) from new_batch_b1) = 1
  and (select count(*) from new_batch_b2) = 1
  and exists (select 1 from new_batch_b1 where id = 'aaaaaaaa-0000-0000-0000-000000000004')
  and exists (select 1 from new_batch_b2 where id = 'aaaaaaaa-0000-0000-0000-000000000005')
  then 'PASS B5 new-batch-B1-B2-only-rows-with-opposite-leg (60 beku terbuang)'
  else 'FAIL B5 new-batch-B1-B2-salah' end;
`;
const B_RUN_SH = `#!/bin/bash
set -e
psql -v ON_ERROR_STOP=1 -q -d postgres -c "drop database if exists ${B_DB}" -c "create database ${B_DB}"
psql -v ON_ERROR_STOP=1 -t -A -d ${B_DB} -f ${B_SQL_PATH}
psql -q -d postgres -c "drop database ${B_DB}"
`;
async function ensurePg16() {
  let r = sh('pg_lsclusters --no-header 2>/dev/null | grep -E "^16[[:space:]]+main[[:space:]]+5432[[:space:]]+online"');
  if (!r.ok || !r.out.includes('online')) {
    r = sh('pg_ctlcluster 16 main start 2>&1');
    await sleep(2000);
    r = sh('pg_lsclusters --no-header 2>/dev/null | grep -E "^16[[:space:]]+main[[:space:]]+5432[[:space:]]+online"');
    if (!r.ok || !r.out.includes('online')) return 'cluster PG16 tidak jalan: ' + r.out.slice(-200);
  }
  r = sh('su postgres -c "psql -tAc \'select 1\'"');
  if (!r.ok || !r.out.trim().startsWith('1')) return 'psql sebagai postgres gagal: ' + r.out.slice(-200);
  return null;
}
async function sqlTests14() {
  const pgErr = await ensurePg16();
  if (pgErr) { for (const id of B_IDS) check(id, false, pgErr); return; }
  try {
    await fs.writeFile(B_SQL_PATH, B_SQL);
    await fs.chmod(B_SQL_PATH, 0o644);
    await fs.writeFile(B_RUN_PATH, B_RUN_SH);
    await fs.chmod(B_RUN_PATH, 0o755);
    const out = execSync(`su postgres -c "bash ${B_RUN_PATH}"`, { encoding: 'utf8', stdio: 'pipe' });
    for (const id of B_IDS) {
      const line = out.split('\n').find((l) => l.startsWith('PASS ' + id + ' ') || l.startsWith('FAIL ' + id + ' '));
      check(id, !!line && line.startsWith('PASS'), line ? line.slice(5) : 'tidak ada baris hasil B');
    }
  } catch (e) {
    const so = String((e && e.stdout) || '') + String((e && e.stderr) || '');
    for (const id of B_IDS) {
      const line = so.split('\n').find((l) => l.startsWith('PASS ' + id + ' ') || l.startsWith('FAIL ' + id + ' '));
      check(id, !!line && line.startsWith('PASS'), line ? line.slice(5) : `tes SQL gagal jalan: ${so.slice(-300)}`);
    }
  }
}

// --- main -------------------------------------------------------------------
const t0 = Date.now();
await emDashCheck();
await staticChecks();
await nodeTests();
await sqlTests14();
const failed = results.filter((r) => !r.ok);
console.log(`\nR103b-fix14 verify: ${results.length - failed.length}/${results.length} PASS (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
if (failed.length) {
  console.log('FAIL: ' + failed.map((r) => r.id).join(', '));
  process.exit(1);
}

// OLE Signals R150: logika kirim penarikan BSC testnet.
// Murni tanpa dependensi: keccak256, SHA-256 (RFC6979), secp256k1,
// RLP, dan transaksi legacy EIP-155 ditulis di sini supaya fungsi
// bisa di-deploy lewat editor dashboard tanpa paket tambahan dan
// bisa diuji stub di node. Kunci privat hanya datang dari secret
// PLATFORM_WALLET_PRIVATE_KEY lewat deps, tidak pernah dicatat.
//
import {
  broadcastRpc,
  crossHead,
  crossRpc,
  requiredConfirmations,
} from "../_shared/chain-rpc.ts";

// R186: tipe eksplisit (sebelumnya gaya JS, 98 error deno check).
type Bytes = Uint8Array<ArrayBuffer>;
type Point = { x: bigint; y: bigint };
type RlpItem = Bytes | RlpItem[];
interface LegacyTx {
  nonce: number; gasPriceWei: bigint; gasLimit: number; to: string;
  valueWei?: bigint; data?: string; chainId: number;
}
interface SendConfig {
  mode: string; chain_id: number; token_decimals: number;
  token_contract: string; platform_address: string;
}
// Baris penarikan dari RPC (JSONB): field yang dipakai sender saja.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type WithdrawalRow = Record<string, any>;
interface ReceiptLog {
  removed?: boolean; address?: string; topics?: string[]; data?: string;
}
interface ChainReceipt {
  status?: string; transactionHash?: string; to?: string; from?: string;
  blockNumber?: string; blockHash?: string; logs?: ReceiptLog[];
}
export interface SenderDeps {
  privateKey?: string | null;
  rpcUrl: string;
  fetchFn: (url: string, init: RequestInit) => Promise<Response>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: any; error: unknown }>;
  receiptPolls?: number;
  receiptDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

// Anti-dobel: tx hash + nonce attempt sebelumnya dicek receipt-nya
// dulu sebelum kirim ulang. Receipt sukses berarti finalisasi tanpa
// kirim lagi. Reverted berarti nonce baru. Tx belum ketemu dan nonce
// akun masih sama berarti kirim ulang nonce yang sama dengan jumlah
// dan penerima yang sama persis, hanya satu yang bisa masuk blok.
// Tx belum ketemu tapi nonce akun sudah lewat berarti berhenti
// unknown, jangan kirim baru.

// ------------------------------------------------------------------
// Byte dan hex.
// ------------------------------------------------------------------
export function hexToBytes(hex: string): Bytes {
  const clean = String(hex).replace(/^0x/i, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
export function bytesToHex(bytes: Bytes): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function concatBytes(parts: Bytes[]): Bytes {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
function utf8(text: string): Bytes {
  return new TextEncoder().encode(text);
}
export function isEvmAddress(value: unknown): value is string {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
}

// String desimal persis ke wei BigInt, tanpa float. Menolak eksponen,
// tanda, dan desimal melebihi decimals.
export function decimalToWei(amount: string | number, decimals: number): bigint {
  const text = String(amount).trim();
  const m = text.match(/^(\d+)(?:\.(\d+))?$/);
  if (!m) throw new Error("amount_invalid");
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new Error("amount_invalid");
  return BigInt(m[1]) * 10n ** BigInt(decimals)
    + BigInt(frac.padEnd(decimals, "0") || "0");
}
export function weiToDecimal(wei: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = wei / base;
  const frac = (wei % base).toString().padStart(decimals, "0")
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

// ------------------------------------------------------------------
// Keccak-256 (Keccak-f1600, rate 136 byte, padding 0x01..0x80).
// ------------------------------------------------------------------
const KECCAK_RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an,
  0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
  0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an,
  0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n,
  0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
  0x000000000000800an, 0x800000008000000an, 0x8000000080008081n,
  0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const KECCAK_ROT = [
  [0, 36, 3, 41, 18],
  [1, 44, 10, 45, 2],
  [62, 6, 43, 15, 61],
  [28, 55, 25, 21, 56],
  [27, 20, 39, 8, 14],
];
const MASK64 = (1n << 64n) - 1n;
function rotl64(x: bigint, n: number): bigint {
  if (n === 0) return x & MASK64;
  const b = BigInt(n);
  return ((x << b) | (x >> (64n - b))) & MASK64;
}
function keccakF(state: bigint[]): void {
  for (let round = 0; round < 24; round++) {
    const c: bigint[] = [];
    const d: bigint[] = [];
    for (let x = 0; x < 5; x++) {
      c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15]
        ^ state[x + 20];
    }
    for (let x = 0; x < 5; x++) {
      d[x] = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
    }
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) state[x + 5 * y] ^= d[x];
    }
    const b: bigint[] = new Array(25).fill(0n);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        b[y + 5 * ((2 * x + 3 * y) % 5)] =
          rotl64(state[x + 5 * y], KECCAK_ROT[x][y]);
      }
    }
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        state[x + 5 * y] = b[x + 5 * y]
          ^ ((~b[((x + 1) % 5) + 5 * y]) & b[((x + 2) % 5) + 5 * y]);
        state[x + 5 * y] &= MASK64;
      }
    }
    state[0] ^= KECCAK_RC[round];
  }
}
export function keccak256(bytes: Bytes): Bytes {
  const rate = 136;
  const state = new Array(25).fill(0n);
  const padded = new Uint8Array(
    Math.ceil((bytes.length + 1) / rate) * rate,
  );
  padded.set(bytes);
  padded[bytes.length] |= 0x01;
  padded[padded.length - 1] |= 0x80;
  for (let off = 0; off < padded.length; off += rate) {
    for (let i = 0; i < rate; i++) {
      const lane = Math.floor(i / 8);
      state[lane] ^= BigInt(padded[off + i]) << BigInt(8 * (i % 8));
    }
    keccakF(state);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number((state[Math.floor(i / 8)] >> BigInt(8 * (i % 8))) & 0xffn);
  }
  return out;
}

// ------------------------------------------------------------------
// SHA-256 + HMAC untuk RFC6979 deterministik.
// ------------------------------------------------------------------
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
function rotr32(x: number, n: number): number {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}
export function sha256(bytes: Bytes): Bytes {
  const h = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  const bitLen = bytes.length * 8;
  const padded = new Uint8Array(
    Math.ceil((bytes.length + 9) / 64) * 64,
  );
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, bitLen >>> 0);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 2 ** 32));
  const w = new Array(64).fill(0);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18)
        ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19)
        ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  h.forEach((v, i) => ov.setUint32(i * 4, v));
  return out;
}
function hmacSha256(key: Bytes, data: Bytes): Bytes {
  const block = new Uint8Array(64);
  block.set(key.length > 64 ? sha256(key) : key);
  const inner = concatBytes([
    block.map((b) => b ^ 0x36), data,
  ]);
  const outer = concatBytes([
    block.map((b) => b ^ 0x5c), sha256(inner),
  ]);
  return sha256(outer);
}

// ------------------------------------------------------------------
// secp256k1.
// ------------------------------------------------------------------
const P_FIELD = 2n ** 256n - 2n ** 32n - 977n;
const N_ORDER =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G_POINT = {
  x: 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  y: 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
};
function mod(a: bigint, m: bigint): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}
function modPow(base: bigint, exp: bigint, m: bigint): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}
function modInv(a: bigint, m: bigint): bigint {
  return modPow(a, m - 2n, m);
}
function pointAdd(p1: Point | null, p2: Point | null): Point | null {
  if (!p1) return p2;
  if (!p2) return p1;
  if (p1.x === p2.x && mod(p1.y + p2.y, P_FIELD) === 0n) return null;
  const slope = p1.x === p2.x && p1.y === p2.y
    ? mod(3n * p1.x * p1.x * modInv(2n * p1.y, P_FIELD), P_FIELD)
    : mod((p2.y - p1.y) * modInv(p2.x - p1.x, P_FIELD), P_FIELD);
  const x = mod(slope * slope - p1.x - p2.x, P_FIELD);
  const y = mod(slope * (p1.x - x) - p1.y, P_FIELD);
  return { x, y };
}
function pointMul(scalar: bigint, point: Point): Point {
  let result: Point | null = null;
  let addend: Point | null = point;
  let k = mod(scalar, N_ORDER);
  while (k > 0n) {
    if (k & 1n) result = pointAdd(result, addend);
    addend = pointAdd(addend, addend);
    k >>= 1n;
  }
  return result as Point;
}
function bigIntTo32Bytes(value: bigint): Bytes {
  return hexToBytes(value.toString(16).padStart(64, "0"));
}
function parsePrivateKey(privateKey: string | null | undefined): bigint | null {
  const text = String(privateKey ?? "").trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(text)) return null;
  const value = BigInt(text.startsWith("0x") || text.startsWith("0X")
    ? text : "0x" + text);
  if (value <= 0n || value >= N_ORDER) return null;
  return value;
}
export function privateKeyToAddress(privateKey: string | null | undefined): string | null {
  const priv = parsePrivateKey(privateKey);
  if (priv === null) return null;
  const pub = pointMul(priv, G_POINT);
  const hash = keccak256(concatBytes([
    bigIntTo32Bytes(pub.x), bigIntTo32Bytes(pub.y),
  ]));
  return "0x" + bytesToHex(hash.slice(12));
}
function rfc6979Nonce(priv: bigint, hashBytes: Bytes): bigint {
  const bx = concatBytes([
    bigIntTo32Bytes(priv),
    bigIntTo32Bytes(mod(BigInt("0x" + bytesToHex(hashBytes)), N_ORDER)),
  ]);
  let v = new Uint8Array(32).fill(0x01);
  let k = new Uint8Array(32).fill(0x00);
  k = hmacSha256(k, concatBytes([v, new Uint8Array([0x00]), bx]));
  v = hmacSha256(k, v);
  k = hmacSha256(k, concatBytes([v, new Uint8Array([0x01]), bx]));
  v = hmacSha256(k, v);
  for (;;) {
    v = hmacSha256(k, v);
    const candidate = BigInt("0x" + bytesToHex(v));
    if (candidate > 0n && candidate < N_ORDER) return candidate;
    k = hmacSha256(k, concatBytes([v, new Uint8Array([0x00])]));
    v = hmacSha256(k, v);
  }
}
export function signHash(privateKey: string, hashBytes: Bytes): { r: bigint; s: bigint; recovery: number } {
  const priv = parsePrivateKey(privateKey);
  if (priv === null) throw new Error("private_key_invalid");
  const z = BigInt("0x" + bytesToHex(hashBytes));
  const k = rfc6979Nonce(priv, hashBytes);
  const point = pointMul(k, G_POINT);
  const r = mod(point.x, N_ORDER);
  let s = mod(modInv(k, N_ORDER) * (z + r * priv), N_ORDER);
  let recovery = Number(point.y & 1n) | (point.x >= N_ORDER ? 2 : 0);
  if (s > N_ORDER / 2n) {
    s = N_ORDER - s;
    recovery ^= 1;
  }
  return { r, s, recovery };
}
export function recoverAddress(hashBytes: Bytes, r: bigint, s: bigint, recovery: number): string | null {
  const x = r + BigInt(recovery >> 1) * N_ORDER;
  if (x >= P_FIELD) return null;
  const alpha = mod(x * x * x + 7n, P_FIELD);
  let y = modPow(alpha, (P_FIELD + 1n) / 4n, P_FIELD);
  if (Number(y & 1n) !== (recovery & 1)) y = P_FIELD - y;
  const z = BigInt("0x" + bytesToHex(hashBytes));
  const rInv = modInv(r, N_ORDER);
  const pub = pointAdd(
    pointMul(mod(-z * rInv, N_ORDER), G_POINT),
    pointMul(mod(s * rInv, N_ORDER), { x, y }),
  );
  if (!pub) return null;
  const hash = keccak256(concatBytes([
    bigIntTo32Bytes(pub.x), bigIntTo32Bytes(pub.y),
  ]));
  return "0x" + bytesToHex(hash.slice(12));
}

// ------------------------------------------------------------------
// RLP + transaksi legacy EIP-155.
// ------------------------------------------------------------------
function bigintToMinimalBytes(value: bigint): Bytes {
  if (value === 0n) return new Uint8Array(0);
  let hex = value.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  return hexToBytes(hex);
}
function rlpLength(length: number, offset: number): Bytes {
  if (length < 56) return new Uint8Array([offset + length]);
  const lenBytes = bigintToMinimalBytes(BigInt(length));
  return concatBytes([new Uint8Array([offset + 55 + lenBytes.length]), lenBytes]);
}
export function rlpEncode(item: RlpItem): Bytes {
  if (Array.isArray(item)) {
    const payload = concatBytes(item.map(rlpEncode));
    return concatBytes([rlpLength(payload.length, 0xc0), payload]);
  }
  const bytes = item instanceof Uint8Array ? item : new Uint8Array(item);
  if (bytes.length === 1 && bytes[0] < 0x80) return bytes;
  return concatBytes([rlpLength(bytes.length, 0x80), bytes]);
}
export function rlpDecode(bytes: Bytes): RlpItem {
  let pos = 0;
  function decode(): RlpItem {
    const first = bytes[pos];
    if (first < 0x80) {
      pos += 1;
      return new Uint8Array([first]);
    }
    if (first < 0xc0) {
      let length;
      if (first < 0xb8) {
        length = first - 0x80;
        pos += 1;
      } else {
        const lenLen = first - 0xb7;
        length = Number(BigInt("0x" + bytesToHex(bytes.slice(pos + 1, pos + 1 + lenLen))));
        pos += 1 + lenLen;
      }
      const out = bytes.slice(pos, pos + length);
      pos += length;
      return out;
    }
    let length;
    if (first < 0xf8) {
      length = first - 0xc0;
      pos += 1;
    } else {
      const lenLen = first - 0xf7;
      length = Number(BigInt("0x" + bytesToHex(bytes.slice(pos + 1, pos + 1 + lenLen))));
      pos += 1 + lenLen;
    }
    const end = pos + length;
    const items: RlpItem[] = [];
    while (pos < end) items.push(decode());
    return items;
  }
  return decode();
}

// Data ERC20 transfer(address,uint256), jumlah persis wei.
export function encodeErc20Transfer(toAddress: string, amountWei: bigint): string {
  const selector = keccak256(utf8("transfer(address,uint256)")).slice(0, 4);
  const to = hexToBytes(toAddress);
  const toPadded = concatBytes([new Uint8Array(12), to]);
  return "0x" + bytesToHex(concatBytes([
    selector, toPadded, bigIntTo32Bytes(amountWei),
  ]));
}
export function encodeBalanceOf(address: string): string {
  const selector = keccak256(utf8("balanceOf(address)")).slice(0, 4);
  return "0x" + bytesToHex(concatBytes([
    selector, new Uint8Array(12), hexToBytes(address),
  ]));
}

export function signLegacyTx(privateKey: string, tx: LegacyTx) {
  const fields = [
    bigintToMinimalBytes(BigInt(tx.nonce)),
    bigintToMinimalBytes(tx.gasPriceWei),
    bigintToMinimalBytes(BigInt(tx.gasLimit)),
    hexToBytes(tx.to),
    bigintToMinimalBytes(tx.valueWei ?? 0n),
    hexToBytes(tx.data ?? "0x"),
  ];
  const signingHash = keccak256(rlpEncode([
    ...fields,
    bigintToMinimalBytes(BigInt(tx.chainId)),
    new Uint8Array(0),
    new Uint8Array(0),
  ]));
  const sig = signHash(privateKey, signingHash);
  const v = BigInt(tx.chainId) * 2n + 35n + BigInt(sig.recovery);
  const raw = rlpEncode([
    ...fields,
    bigintToMinimalBytes(v),
    bigintToMinimalBytes(sig.r),
    bigintToMinimalBytes(sig.s),
  ]);
  return {
    rawTx: "0x" + bytesToHex(raw),
    txHash: "0x" + bytesToHex(keccak256(raw)),
    signingHash: "0x" + bytesToHex(signingHash),
    v: Number(v),
    r: sig.r,
    s: sig.s,
    recovery: sig.recovery,
  };
}

// ------------------------------------------------------------------
// JSON-RPC chain, daftar URL dipisah koma dicoba berurutan pola
// payment-scanner.
// ------------------------------------------------------------------
export function safeDetail(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/https?:\/\/\S+/g, "[url]").slice(0, 200);
}
async function rpcCall(deps: SenderDeps, fn: string, args: Record<string, unknown>) {
  const res = await deps.rpc(fn, args);
  if (res.error) throw new Error(`rpc_${fn}_failed`);
  return res.data;
}
// R182: bacaan kritis dari dua RPC. Saldo pakai terendah, gas
// pakai tertinggi (tetap kena cap R159), nonce wajib sepakat.
async function crossBigInt(deps: SenderDeps, method: string, params: unknown[], pick: "min" | "max"): Promise<bigint> {
  const both = await crossRpc(deps, method, params);
  const vals = both.map((v) => BigInt(v as string));
  return pick === "min"
    ? (vals[0] < vals[1] ? vals[0] : vals[1])
    : (vals[0] > vals[1] ? vals[0] : vals[1]);
}
async function crossNonce(deps: SenderDeps, address: string, tag: string): Promise<number> {
  const both = await crossRpc(
    deps, "eth_getTransactionCount", [address, tag],
  );
  const vals = both.map((v) => parseInt(v as string, 16));
  if (vals[0] !== vals[1]) throw new Error("nonce_beda_antar_rpc");
  return vals[0];
}
async function chainOk(deps: SenderDeps): Promise<boolean> {
  const both = await crossRpc(deps, "eth_chainId", []);
  return both.every((c) => parseInt(c as string, 16) === 97);
}
async function platformTokenBalance(deps: SenderDeps, cfg: SendConfig): Promise<bigint> {
  return await crossBigInt(deps, "eth_call", [{
    to: cfg.token_contract,
    data: encodeBalanceOf(cfg.platform_address),
  }, "latest"], "min");
}

// R159: batas atas gas. Transfer ERC20 biasa jauh di bawah ini;
// RPC bohong yang menaikkan gasPrice/gasLimit ditolak sebelum
// broadcast, BNB gas platform tidak terkuras.
export const MAX_GAS_PRICE_WEI = 10n * 10n ** 9n; // 10 gwei
export const MAX_GAS_LIMIT = 200000;
const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

// Receipt status sukses saja tidak cukup: wajib tx hash sama,
// kontrak token sama, dan log Transfer platform -> penerima dengan
// jumlah persis. Receipt karangan tanpa log cocok tidak menandai
// terkirim.
export function receiptMatchesWithdrawal(receipt: ChainReceipt | null, cfg: SendConfig, w: WithdrawalRow, amountWei: bigint, txHash: string): boolean {
  if (!receipt || receipt.status !== "0x1") return false;
  if (String(receipt.transactionHash ?? "").toLowerCase()
    !== String(txHash).toLowerCase()) return false;
  if (String(receipt.to ?? "").toLowerCase()
    !== cfg.token_contract.toLowerCase()) return false;
  if (String(receipt.from ?? "").toLowerCase()
    !== cfg.platform_address.toLowerCase()) return false;
  const topic = (addr: string) => "0x" + addr.slice(2).toLowerCase().padStart(64, "0");
  return (receipt.logs ?? []).some((log) =>
    !log.removed
    && String(log.address ?? "").toLowerCase()
      === cfg.token_contract.toLowerCase()
    && Array.isArray(log.topics) && log.topics.length >= 3
    && log.topics[0]?.toLowerCase() === TRANSFER_TOPIC
    && log.topics[1]?.toLowerCase() === topic(cfg.platform_address)
    && log.topics[2]?.toLowerCase() === topic(w.destination_address)
    && (() => {
      try { return BigInt(log.data ?? "") === amountWei; } catch { return false; }
    })());
}

// Keadaan receipt silang: sent hanya bila DUA RPC memberi receipt
// sukses berlog cocok DAN kedalamannya cukup (R183: mainnet 15
// blok, testnet 3, head terendah dua RPC). Receipt dangkal =
// pending, termasuk reverted dangkal yang masih bisa ter-reorg
// jadi sukses. Satu belum punya receipt = pending, dua receipt
// beda kesimpulan/blok = conflict, RPC down = throw.
async function crossReceiptState(deps: SenderDeps, cfg: SendConfig, w: WithdrawalRow, amountWei: bigint, txHash: string): Promise<string> {
  const both = await crossRpc(
    deps, "eth_getTransactionReceipt", [txHash],
  );
  if (both.some((r) => !r)) return "pending";
  const receipts = both as ChainReceipt[];
  const sent = receipts.every((r) => r.status === "0x1"
    && receiptMatchesWithdrawal(r, cfg, w, amountWei, txHash));
  const reverted = receipts.every((r) => r.status === "0x0"
    && String(r.transactionHash ?? "").toLowerCase()
      === String(txHash).toLowerCase());
  if (!sent && !reverted) return "conflict";
  const blocks = receipts.map((r) => parseInt(r.blockNumber ?? "", 16));
  if (blocks.some((b) => !Number.isInteger(b) || b < 0)
    || blocks[0] !== blocks[1]) return "conflict";
  if (receipts[0]?.blockHash && receipts[1]?.blockHash
    && receipts[0].blockHash.toLowerCase()
      !== receipts[1].blockHash.toLowerCase()) return "conflict";
  const head = await crossHead(deps);
  if (head - blocks[0] < requiredConfirmations(cfg.mode)) {
    return "pending";
  }
  return sent ? "sent" : "reverted";
}

// Gerbang mode tetap testnet saja sampai ronde mainnet tersendiri;
// kedalaman receipt di atas sudah membaca mode, jadi mainnet nanti
// otomatis 15 blok saat gerbang ini dibuka.
async function loadConfig(deps: SenderDeps): Promise<SendConfig | null> {
  const cfg = await rpcCall(deps, "get_withdrawal_send_config", {});
  if (!cfg || cfg.mode !== "testnet" || cfg.chain_id !== 97
    || cfg.token_decimals !== 18
    || !isEvmAddress(cfg.token_contract)
    || !isEvmAddress(cfg.platform_address)) {
    return null;
  }
  return cfg;
}

// Saldo hot wallet + notifikasi sweep admin bila di atas $1.000.
// Tidak memblokir apa pun; gagal cek dilaporkan jujur.
export async function runHotWalletCheck(deps: SenderDeps) {
  const cfg = await loadConfig(deps);
  if (!cfg) return { ok: false, code: "config_invalid" };
  if (!(await chainOk(deps))) {
    return { ok: false, code: "chain_mismatch" };
  }
  const balanceWei = await platformTokenBalance(deps, cfg);
  const balance = weiToDecimal(balanceWei, 18);
  const notify = await rpcCall(deps, "notify_hot_wallet_sweep", {
    p_balance_usdt: balance,
  });
  return {
    ok: true, code: "ok", balance_usdt: balance,
    notified: !!(notify && notify.notified),
  };
}

export async function runWithdrawalSend(deps: SenderDeps, withdrawalId: string) {
  const cfg = await loadConfig(deps);
  if (!cfg) return { ok: false, code: "config_invalid" };
  const loaded = await rpcCall(deps, "get_withdrawal_for_send", {
    p_withdrawal_id: withdrawalId,
  });
  if (!loaded || !loaded.ok) {
    return { ok: false, code: (loaded && loaded.code) || "notfound" };
  }
  const w = loaded.withdrawal;
  if (w.status === "sent") {
    return { ok: true, code: "already_sent", withdrawal: w };
  }
  if (w.status === "pending" || w.status === "rejected") {
    return { ok: false, code: w.status, withdrawal: w };
  }
  if (!deps.privateKey) {
    return { ok: false, code: "secret_missing", withdrawal: w };
  }
  const senderAddress = privateKeyToAddress(deps.privateKey);
  if (!senderAddress) return { ok: false, code: "secret_invalid", withdrawal: w };
  if (senderAddress.toLowerCase() !== cfg.platform_address.toLowerCase()) {
    return { ok: false, code: "key_mismatch", withdrawal: w };
  }
  if (!(await chainOk(deps))) {
    return { ok: false, code: "chain_mismatch", withdrawal: w };
  }

  const amountWei = decimalToWei(loaded.amount_usdt_text, 18);
  // Attempt sebelumnya: receipt dicek dulu sebelum kirim ulang.
  let reuseNonce: number | null = null;
  if (w.tx_hash) {
    // R182: kesimpulan attempt lama wajib dari dua RPC. Satu RPC
    // down/beda berarti unknown, tidak tandai terkirim, tidak
    // kirim ulang.
    let state: string;
    try {
      state = await crossReceiptState(deps, cfg, w, amountWei, w.tx_hash);
    } catch {
      state = "conflict";
    }
    if (state === "sent") {
      const sent = await rpcCall(deps, "mark_withdrawal_sent", {
        p_withdrawal_id: withdrawalId,
        p_tx_hash: w.tx_hash,
        p_nonce: w.nonce,
      });
      return { ok: true, code: "already_sent", withdrawal: sent.withdrawal };
    }
    if (state === "conflict") {
      const failed = await rpcCall(deps, "mark_withdrawal_failed", {
        p_withdrawal_id: withdrawalId,
        p_failure_kind: "unknown",
        p_failure_detail: "receipt dua RPC tidak sepakat",
        p_tx_hash: w.tx_hash,
        p_nonce: w.nonce,
      });
      return { ok: false, code: "unknown", withdrawal: failed.withdrawal };
    }
    if (state === "pending") {
      let existing: unknown[];
      try {
        existing = await crossRpc(
          deps, "eth_getTransactionByHash", [w.tx_hash],
        );
      } catch {
        existing = [null, null];
      }
      if (existing.some(Boolean)) {
        return { ok: false, code: "tx_pending", withdrawal: w };
      }
      let accountNonce: number | null = null;
      try {
        accountNonce = await crossNonce(deps, cfg.platform_address, "latest");
      } catch {
        accountNonce = null;
      }
      if (w.nonce === null || accountNonce !== w.nonce) {
        const failed = await rpcCall(deps, "mark_withdrawal_failed", {
          p_withdrawal_id: withdrawalId,
          p_failure_kind: "unknown",
          p_failure_detail: "tx tidak ketemu tetapi nonce akun sudah lewat",
          p_tx_hash: w.tx_hash,
          p_nonce: w.nonce,
        });
        return { ok: false, code: "unknown", withdrawal: failed.withdrawal };
      }
      reuseNonce = w.nonce;
    }
    // Reverted di dua RPC: nonce terkonsumsi, lanjut nonce baru.
  }

  const tokenBalance = await platformTokenBalance(deps, cfg);
  if (tokenBalance < amountWei) {
    const failed = await rpcCall(deps, "mark_withdrawal_failed", {
      p_withdrawal_id: withdrawalId,
      p_failure_kind: "insufficient_platform",
      p_failure_detail: "saldo USDT platform kurang",
      p_tx_hash: w.tx_hash,
      p_nonce: w.nonce,
    });
    return { ok: false, code: "insufficient_platform", withdrawal: failed.withdrawal };
  }
  // Cek hot wallet saat approve/kirim; hasil tidak memblokir kirim.
  try {
    await rpcCall(deps, "notify_hot_wallet_sweep", {
      p_balance_usdt: weiToDecimal(tokenBalance, 18),
    });
  } catch {
    // Notifikasi sweep gagal tidak menggagalkan pengiriman.
  }

  const claim = await rpcCall(deps, "claim_withdrawal_send", {
    p_withdrawal_id: withdrawalId,
  });
  if (!claim || !claim.ok) {
    return {
      ok: claim && claim.code === "already_sent",
      code: (claim && claim.code) || "claim_failed",
      message: claim && claim.message,
      withdrawal: claim && claim.withdrawal,
    };
  }

  const data = encodeErc20Transfer(w.destination_address, amountWei);
  let gasPriceWei: bigint;
  let gasLimit: number;
  let nonce: number;
  try {
    gasPriceWei = await crossBigInt(deps, "eth_gasPrice", [], "max");
    const estimate = await crossBigInt(deps, "eth_estimateGas", [{
      from: cfg.platform_address,
      to: cfg.token_contract,
      data,
    }], "max");
    gasLimit = Number((estimate * 120n + 99n) / 100n);
    if (gasPriceWei <= 0n || gasPriceWei > MAX_GAS_PRICE_WEI
      || gasLimit <= 0 || gasLimit > MAX_GAS_LIMIT) {
      throw new Error("gas_melebihi_batas");
    }
    nonce = reuseNonce
      ?? await crossNonce(deps, cfg.platform_address, "pending");
    const bnbBalance = await crossBigInt(
      deps, "eth_getBalance", [cfg.platform_address, "latest"], "min",
    );
    if (bnbBalance < gasPriceWei * BigInt(gasLimit)) {
      const failed = await rpcCall(deps, "mark_withdrawal_failed", {
        p_withdrawal_id: withdrawalId,
        p_failure_kind: "insufficient_platform",
        p_failure_detail: "saldo BNB gas platform kurang",
        p_tx_hash: w.tx_hash,
        p_nonce: w.nonce,
      });
      return { ok: false, code: "insufficient_platform", withdrawal: failed.withdrawal };
    }
  } catch (err) {
    const failed = await rpcCall(deps, "mark_withdrawal_failed", {
      p_withdrawal_id: withdrawalId,
      p_failure_kind: "not_broadcast",
      p_failure_detail: safeDetail(err),
      p_tx_hash: w.tx_hash,
      p_nonce: w.nonce,
    });
    return { ok: false, code: "not_broadcast", withdrawal: failed.withdrawal };
  }

  const signed = signLegacyTx(deps.privateKey, {
    nonce,
    gasPriceWei,
    gasLimit,
    to: cfg.token_contract,
    valueWei: 0n,
    data,
    chainId: 97,
  });
  const recorded = await rpcCall(deps, "record_withdrawal_attempt", {
    p_withdrawal_id: withdrawalId,
    p_nonce: nonce,
    p_tx_hash: signed.txHash,
  });
  if (!recorded || !recorded.ok) {
    return { ok: false, code: "record_failed", withdrawal: w };
  }

  try {
    await broadcastRpc(deps, signed.rawTx);
  } catch (err) {
    const detail = safeDetail(err);
    if (!/already known/i.test(detail)) {
      const kind = /insufficient funds/i.test(detail)
        ? "insufficient_platform"
        : /nonce too low/i.test(detail) ? "unknown" : "not_broadcast";
      const failed = await rpcCall(deps, "mark_withdrawal_failed", {
        p_withdrawal_id: withdrawalId,
        p_failure_kind: kind,
        p_failure_detail: detail,
        p_tx_hash: signed.txHash,
        p_nonce: nonce,
      });
      return { ok: false, code: kind, withdrawal: failed.withdrawal };
    }
  }

  const polls = deps.receiptPolls ?? 30;
  const delayMs = deps.receiptDelayMs ?? 2000;
  const sleep = deps.sleepFn
    ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let i = 0; i < polls; i++) {
    // R182: terkirim hanya bila dua RPC sepakat receipt sukses
    // berlog cocok. Satu down/pending ditunggu, beda kesimpulan
    // unknown, tidak pernah tandai terkirim dari satu RPC.
    const state = await crossReceiptState(
      deps, cfg, w, amountWei, signed.txHash,
    ).catch(() => "pending");
    if (state === "sent") {
      const sent = await rpcCall(deps, "mark_withdrawal_sent", {
        p_withdrawal_id: withdrawalId,
        p_tx_hash: signed.txHash,
        p_nonce: nonce,
      });
      return { ok: true, code: "sent", withdrawal: sent.withdrawal };
    }
    if (state === "reverted" || state === "conflict") {
      const failed = await rpcCall(deps, "mark_withdrawal_failed", {
        p_withdrawal_id: withdrawalId,
        p_failure_kind: state === "reverted" ? "reverted" : "unknown",
        p_failure_detail: state === "reverted"
          ? "receipt status 0 di dua RPC"
          : "receipt dua RPC tidak sepakat",
        p_tx_hash: signed.txHash,
        p_nonce: nonce,
      });
      return {
        ok: false,
        code: state === "reverted" ? "reverted" : "unknown",
        withdrawal: failed.withdrawal,
      };
    }
    if (i + 1 < polls) await sleep(delayMs);
  }
  const failed = await rpcCall(deps, "mark_withdrawal_failed", {
    p_withdrawal_id: withdrawalId,
    p_failure_kind: "unknown",
    p_failure_detail: "receipt belum muncul, cek tx hash sebelum kirim ulang",
    p_tx_hash: signed.txHash,
    p_nonce: nonce,
  });
  return { ok: false, code: "unknown", withdrawal: failed.withdrawal };
}

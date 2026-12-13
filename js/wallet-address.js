// OLE Signals R117: validasi alamat wallet BEP20 (EVM).
// Format 0x + 40 hex. Alamat semua huruf kecil / semua huruf besar
// diterima apa adanya; campuran besar-kecil wajib lolos checksum
// EIP-55 (keccak-256 dari alamat huruf kecil tanpa 0x).
// Server (sql/69) menegakkan format + keunikan huruf kecil; checksum
// hanya bisa di sini karena Postgres tidak punya keccak.

const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an,
  0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
  0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an,
  0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n,
  0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
  0x000000000000800an, 0x800000008000000an, 0x8000000080008081n,
  0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const RHO = [
  0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15,
  21, 8, 18, 2, 61, 56, 14,
];
const MASK = (1n << 64n) - 1n;

function rotl(x, n) {
  if (n === 0) return x;
  const b = BigInt(n);
  return ((x << b) | (x >> (64n - b))) & MASK;
}

function keccakF(state) {
  for (let round = 0; round < 24; round++) {
    const c = [];
    for (let x = 0; x < 5; x++) {
      c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }
    const d = [];
    for (let x = 0; x < 5; x++) d[x] = c[(x + 4) % 5] ^ rotl(c[(x + 1) % 5], 1);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) state[x + 5 * y] ^= d[x];
    }
    const b = new Array(25).fill(0n);
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        b[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(state[x + 5 * y], RHO[x + 5 * y]);
      }
    }
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        state[x + 5 * y] = b[x + 5 * y]
          ^ ((~b[((x + 1) % 5) + 5 * y] & MASK) & b[((x + 2) % 5) + 5 * y]);
      }
    }
    state[0] ^= RC[round];
  }
}

// Keccak-256 dari string ASCII, hasil hex huruf kecil 64 karakter.
export function keccak256Hex(ascii) {
  const rate = 136; // byte, untuk keluaran 256 bit
  const bytes = [];
  for (let i = 0; i < ascii.length; i++) bytes.push(ascii.charCodeAt(i) & 0xff);
  bytes.push(0x01);
  while (bytes.length % rate !== rate - 1) bytes.push(0x00);
  bytes.push(0x80);
  const state = new Array(25).fill(0n);
  for (let off = 0; off < bytes.length; off += rate) {
    for (let i = 0; i < rate; i++) {
      state[Math.floor(i / 8)] ^= BigInt(bytes[off + i]) << BigInt(8 * (i % 8));
    }
    keccakF(state);
  }
  let out = '';
  for (let i = 0; i < 32; i++) {
    const byte = Number((state[Math.floor(i / 8)] >> BigInt(8 * (i % 8))) & 0xffn);
    out += byte.toString(16).padStart(2, '0');
  }
  return out;
}

// Bentuk checksum EIP-55 dari alamat valid format apa pun.
export function toChecksumAddress(address) {
  const lower = String(address || '').trim().toLowerCase().replace(/^0x/, '');
  const hash = keccak256Hex(lower);
  let out = '0x';
  for (let i = 0; i < lower.length; i++) {
    out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  }
  return out;
}

// {ok:true, address, display} atau {ok:false, code:'format'|'checksum'}
export function validateWalletAddress(input) {
  const raw = String(input || '').trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(raw)) return { ok: false, code: 'format' };
  const hex = raw.slice(2);
  const mixed = /[a-f]/.test(hex) && /[A-F]/.test(hex);
  if (mixed && toChecksumAddress(raw) !== raw) {
    return { ok: false, code: 'checksum' };
  }
  return { ok: true, address: raw.toLowerCase(), display: raw };
}

export function shortAddress(display) {
  const s = String(display || '');
  return s.length > 14 ? s.slice(0, 8) + '...' + s.slice(-6) : s;
}

// OLE Signals R182: verifikasi silang dua RPC chain.
// Bukti pembayaran/penarikan tidak boleh dari satu RPC saja: RPC
// yang bohong konsisten (log + receipt karangan) lolos cek R159.
// Kini tiap bacaan kritis ditanya ke DUA URL RPC berbeda dan
// keduanya wajib menjawab; satu down atau beda jawaban berarti
// berhenti tertutup (tidak settle, tidak tandai terkirim).
// BSC_RPC_URL wajib berisi minimal dua URL berbeda dipisah koma;
// satu URL saja ditolak supaya tidak diam-diam kembali satu sumber.

export interface ChainRpcDeps {
  rpcUrl: string;
  fetchFn: (url: string, init: RequestInit) => Promise<Response>;
}

export function parseRpcUrls(rpcUrl: string): string[] {
  const urls = String(rpcUrl ?? "").split(",").map((u) => u.trim())
    .filter(Boolean);
  return [...new Set(urls)];
}

// R183: kedalaman konfirmasi anti-reorg, satu sumber aturan.
// Mainnet wajib 15 blok, testnet 3 blok. Mode asing ditolak
// tertutup, config database tidak boleh menurunkan lantai ini.
export function requiredConfirmations(mode: string): number {
  if (mode === "mainnet") return 15;
  if (mode === "testnet") return 3;
  throw new Error("mode_chain_tidak_dikenal");
}

export function safeRpcDetail(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/https?:\/\/\S+/g, "[url]").slice(0, 160);
}

async function rpcAt(
  deps: ChainRpcDeps,
  url: string,
  method: string,
  params: unknown[],
): Promise<unknown> {
  const res = await deps.fetchFn(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`rpc_http_${res.status}`);
  const body = await res.json() as {
    result?: unknown;
    error?: { code?: number; message?: string };
  };
  if (body.error) {
    throw new Error(
      `rpc_error_${body.error.code ?? "?"}:${body.error.message ?? ""}`,
    );
  }
  return body.result;
}

// Tanya dua RPC pertama yang berbeda; keduanya wajib berhasil.
// Hasil [rpc1, rpc2], pemanggil yang menilai kesepakatannya.
export async function crossRpc(
  deps: ChainRpcDeps,
  method: string,
  params: unknown[],
): Promise<[unknown, unknown]> {
  const urls = parseRpcUrls(deps.rpcUrl);
  if (urls.length < 2) throw new Error("rpc_butuh_dua_url_berbeda");
  const [a, b] = await Promise.all([
    rpcAt(deps, urls[0], method, params),
    rpcAt(deps, urls[1], method, params),
  ]);
  return [a, b];
}

// Head dari dua RPC, pakai terendah: RPC yang mendahului atau
// bohong tidak boleh membuat receipt tampak lebih dalam.
export async function crossHead(deps: ChainRpcDeps): Promise<number> {
  const heads = await crossRpc(deps, "eth_blockNumber", []);
  const vals = heads.map((h) => parseInt(h as string, 16));
  if (vals.some((v) => !Number.isInteger(v) || v < 0)) {
    throw new Error("head_rpc_tidak_valid");
  }
  return Math.min(...vals);
}

// Kirim raw tx yang sama ke dua RPC. Tx hash deterministik, jadi
// kiriman kedua yang menjawab already known bukan kegagalan.
// Cukup satu menerima; bukti terkirim tetap gerbang receipt silang.
export async function broadcastRpc(
  deps: ChainRpcDeps,
  rawTx: string,
): Promise<void> {
  const urls = parseRpcUrls(deps.rpcUrl);
  if (urls.length < 2) throw new Error("rpc_butuh_dua_url_berbeda");
  const settled = await Promise.allSettled([
    rpcAt(deps, urls[0], "eth_sendRawTransaction", [rawTx]),
    rpcAt(deps, urls[1], "eth_sendRawTransaction", [rawTx]),
  ]);
  const ok = settled.some((r) =>
    r.status === "fulfilled"
    || /already known/i.test(safeRpcDetail(r.reason))
  );
  if (!ok) {
    const first = settled[0] as PromiseRejectedResult;
    throw new Error(safeRpcDetail(first.reason));
  }
}

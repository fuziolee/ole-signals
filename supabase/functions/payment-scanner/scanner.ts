// OLE Signals R129: logika pemindai pembayaran BSC.
// Hanya membaca chain. Tidak ada kunci privat, tidak mengirim
// transaksi. Tiap Transfer token ke alamat platform diserahkan ke
// settle_verified_payment (sql/70+71), penanda blok hanya maju
// sesudah semua transfer rentang itu selesai diserahkan.

import {
  crossHead,
  crossRpc,
  requiredConfirmations,
  safeRpcDetail,
} from "../_shared/chain-rpc.ts";

export { safeRpcDetail };
export const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const MAX_BLOCKS_PER_RUN = 500;

export interface ScannerConfig {
  mode: string;
  chain_id: number;
  token_contract: string;
  token_decimals: number;
  confirmations: number;
  platform_address: string | null;
  last_processed_block: number | null;
}

export interface RpcLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  blockHash?: string;
  transactionHash: string;
  logIndex?: string;
  removed?: boolean;
}

interface RpcReceipt {
  status?: string;
  transactionHash?: string;
  blockNumber?: string;
  blockHash?: string;
  logs?: RpcLog[];
}

// R159: log eth_getLogs tidak langsung dipercaya. Receipt tx yang
// sama wajib status sukses dan memuat log Transfer yang persis sama
// (kontrak, pengirim, penerima, jumlah, blok). RPC yang mengarang
// log tanpa receipt cocok ditolak, penanda tidak maju.
function receiptMatchesLog(
  receipt: RpcReceipt | null,
  log: RpcLog,
  cfg: ScannerConfig,
): boolean {
  if (!receipt || receipt.status !== "0x1") return false;
  if (
    String(receipt.transactionHash ?? "").toLowerCase() !==
      log.transactionHash.toLowerCase()
  ) return false;
  if (
    parseInt(String(receipt.blockNumber ?? ""), 16) !==
      parseInt(log.blockNumber, 16)
  ) return false;
  // R183: fork beda di tinggi sama ketahuan dari blockHash.
  if (
    receipt.blockHash && log.blockHash
    && receipt.blockHash.toLowerCase() !== log.blockHash.toLowerCase()
  ) return false;
  const wantData = (() => {
    try {
      return BigInt(log.data);
    } catch {
      return null;
    }
  })();
  if (wantData === null) return false;
  return (receipt.logs ?? []).some((rl) =>
    !rl.removed
    && rl.address.toLowerCase() === cfg.token_contract.toLowerCase()
    && rl.topics?.length >= 3
    && rl.topics[0].toLowerCase() === TRANSFER_TOPIC
    && topicAddress(rl.topics[1]) === topicAddress(log.topics[1])
    && topicAddress(rl.topics[2]) ===
      String(cfg.platform_address).toLowerCase()
    && (() => {
      try {
        return BigInt(rl.data) === wantData;
      } catch {
        return false;
      }
    })()
    && rl.logIndex !== undefined && log.logIndex !== undefined
    && parseInt(rl.logIndex, 16) === parseInt(log.logIndex, 16)
  );
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;
export type RpcCaller = (
  fn: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>;

export interface ScannerDeps {
  rpcUrl: string;
  fetchFn: FetchFn;
  rpc: RpcCaller;
}

// uint256 wei (18 desimal) ke string desimal persis, tanpa float.
export function weiToDecimal(dataHex: string, decimals: number): string {
  const wei = BigInt(dataHex);
  const base = 10n ** BigInt(decimals);
  const whole = wei / base;
  const frac = (wei % base).toString().padStart(decimals, "0")
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

export function topicAddress(topic: string): string {
  return "0x" + topic.slice(-40).toLowerCase();
}

// Alamat EVM wajib 0x + 40 hex. R129-fix2: kontrak testnet typo
// 39 hex lolos sampai eth_getLogs dan ditolak RPC -32602 tiap
// menit; kini config rusak berhenti sebelum RPC dengan detail jelas.
export function isEvmAddress(value: string | null): boolean {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);
}


export interface ScanSummary {
  ok: boolean;
  code: string;
  mode?: string;
  from_block?: number;
  to_block?: number;
  transfers?: number;
  outcomes?: Record<string, number>;
  detail?: string;
}

export async function runScanner(deps: ScannerDeps): Promise<ScanSummary> {
  const cfgRes = await deps.rpc("get_payment_scanner_state", {});
  if (cfgRes.error) {
    return { ok: false, code: "config_error" };
  }
  const cfg = cfgRes.data as ScannerConfig;
  if (!cfg.platform_address) {
    return { ok: true, code: "platform_not_configured", mode: cfg.mode };
  }
  if (!isEvmAddress(cfg.platform_address)) {
    return {
      ok: false,
      code: "config_invalid",
      mode: cfg.mode,
      detail: "platform_address_invalid",
    };
  }
  if (!isEvmAddress(cfg.token_contract)) {
    return {
      ok: false,
      code: "config_invalid",
      mode: cfg.mode,
      detail: "token_contract_invalid",
    };
  }
  let head: number;
  try {
    // R182: dua RPC wajib sepakat chain; head pakai yang terendah
    // supaya RPC yang mendahului/bohong tidak memajukan rentang.
    const chains = await crossRpc(deps, "eth_chainId", []);
    if (chains.some((c) => parseInt(c as string, 16) !== cfg.chain_id)) {
      return { ok: false, code: "chain_mismatch", mode: cfg.mode };
    }
    head = await crossHead(deps);
  } catch (err) {
    return {
      ok: false,
      code: "rpc_failed",
      mode: cfg.mode,
      detail: safeRpcDetail(err),
    };
  }
  // R183: lantai konfirmasi per mode, config tidak bisa
  // menurunkan mainnet di bawah 15 blok (testnet 3).
  let confirmations: number;
  try {
    confirmations = Math.max(
      cfg.confirmations || 0,
      requiredConfirmations(cfg.mode),
    );
  } catch {
    return { ok: false, code: "config_invalid", mode: cfg.mode,
      detail: "mode_tidak_dikenal" };
  }
  const target = head - confirmations;
  const from = cfg.last_processed_block === null
    ? target
    : cfg.last_processed_block + 1;
  if (target < from) {
    return { ok: true, code: "up_to_date", mode: cfg.mode };
  }
  const to = Math.min(target, from + MAX_BLOCKS_PER_RUN - 1);
  const platformTopic = "0x" +
    cfg.platform_address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  let logs: RpcLog[];
  try {
    const both = await crossRpc(deps, "eth_getLogs", [{
      fromBlock: "0x" + from.toString(16),
      toBlock: "0x" + to.toString(16),
      address: cfg.token_contract,
      topics: [TRANSFER_TOPIC, null, platformTopic],
    }]) as [RpcLog[], RpcLog[]];
    const key = (l: RpcLog) => [
      String(l.transactionHash).toLowerCase(),
      String(l.logIndex ?? "").toLowerCase(),
      String(l.address).toLowerCase(),
      (l.topics ?? []).join(",").toLowerCase(),
      String(l.data).toLowerCase(),
      String(l.blockNumber).toLowerCase(),
      String(l.blockHash ?? "").toLowerCase(),
    ].join("|");
    const keysA = both[0].map(key).sort();
    const keysB = both[1].map(key).sort();
    if (keysA.length !== keysB.length
      || keysA.some((k, i) => k !== keysB[i])) {
      return {
        ok: false, code: "receipt_mismatch", mode: cfg.mode,
        from_block: from, to_block: to, transfers: both[0].length,
        outcomes: {}, detail: "logs_beda_antar_rpc",
      };
    }
    logs = both[0];
  } catch (err) {
    // Penanda tidak maju: rentang yang sama dicoba lagi tick berikut.
    return {
      ok: false,
      code: "rpc_failed",
      mode: cfg.mode,
      detail: safeRpcDetail(err),
    };
  }
  const outcomes: Record<string, number> = {};
  for (const log of logs) {
    if (
      log.removed || !Array.isArray(log.topics) || log.topics.length < 3
      || log.topics[0].toLowerCase() !== TRANSFER_TOPIC
      || log.address.toLowerCase() !== cfg.token_contract.toLowerCase()
      || topicAddress(log.topics[2]) !==
        String(cfg.platform_address).toLowerCase()
      || log.logIndex === undefined
      || !Number.isInteger(parseInt(log.logIndex, 16))
    ) {
      return {
        ok: false,
        code: "receipt_mismatch",
        mode: cfg.mode,
        from_block: from,
        to_block: to,
        transfers: logs.length,
        outcomes,
        detail: "log_invalid",
      };
    }
    let receipts: [RpcReceipt | null, RpcReceipt | null];
    try {
      receipts = await crossRpc(deps, "eth_getTransactionReceipt", [
        log.transactionHash,
      ]) as [RpcReceipt | null, RpcReceipt | null];
    } catch (err) {
      return {
        ok: false,
        code: "rpc_failed",
        mode: cfg.mode,
        from_block: from,
        to_block: to,
        transfers: logs.length,
        outcomes,
        detail: safeRpcDetail(err),
      };
    }
    if (receipts.some((r) => !receiptMatchesLog(r, log, cfg))) {
      // Jangan settle, jangan majukan penanda: rentang dicoba lagi.
      return {
        ok: false,
        code: "receipt_mismatch",
        mode: cfg.mode,
        from_block: from,
        to_block: to,
        transfers: logs.length,
        outcomes,
      };
    }
    const settle = await deps.rpc("settle_verified_payment", {
      p_tx_hash: log.transactionHash,
      p_from_address: topicAddress(log.topics[1]),
      p_to_address: topicAddress(log.topics[2]),
      p_amount_usdt: weiToDecimal(log.data, cfg.token_decimals),
      p_contract_address: log.address.toLowerCase(),
      p_block_number: parseInt(log.blockNumber, 16),
      // R166: idempoten per log, snapshot tiket dicek mode/chain.
      p_log_index: parseInt(String(log.logIndex), 16),
      p_mode: cfg.mode,
      p_chain_id: cfg.chain_id,
    });
    if (settle.error) {
      // Berhenti tanpa memajukan penanda. Log yang sudah
      // diserahkan idempoten per (tx_hash, log_index).
      return {
        ok: false,
        code: "settle_failed",
        mode: cfg.mode,
        from_block: from,
        to_block: to,
        transfers: logs.length,
        outcomes,
      };
    }
    const outcome = (settle.data as { outcome?: string })?.outcome ??
      "unknown";
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  const adv = await deps.rpc("advance_payment_scanner", {
    p_from_block: from,
    p_to_block: to,
  });
  if (adv.error || !(adv.data as { ok?: boolean })?.ok) {
    return {
      ok: false,
      code: "advance_failed",
      mode: cfg.mode,
      from_block: from,
      to_block: to,
      transfers: logs.length,
      outcomes,
    };
  }
  return {
    ok: true,
    code: "ok",
    mode: cfg.mode,
    from_block: from,
    to_block: to,
    transfers: logs.length,
    outcomes,
  };
}

// Typed wrapper around the OracleMarkets Intelligent Contract on GenLayer studionet.
import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";

export const CONTRACT_ADDRESS = "0x18bA704782721794c1AAC06cEb44B3B1789ABD99" as const;
export const EXPLORER = "https://explorer-studio.genlayer.com";
export const CHAIN = studionet;

export type Client = ReturnType<typeof createClient>;
export type Hex = `0x${string}`;
export type Side = "YES" | "NO";
export type Outcome = "" | "YES" | "NO" | "INVALID";

export interface Market {
  id: string;
  creator: string;
  question: string;
  criteria: string;
  sources: string[];
  deadline: number; // unix seconds
  created_at: number;
  status: "open" | "resolved";
  yes_pool: bigint;
  no_pool: bigint;
  stakers: number;
  outcome: Outcome;
  rationale: string;
  reachable: boolean[];
  attempts: number; // resolve() attempts that came back TOO_EARLY
  last_attempt: number;
  resolved_at: number;
  refund: boolean;
}

export interface Position {
  yes: bigint;
  no: bigint;
  claimed: boolean;
  payout: bigint;
}

export const RETRY_COOLDOWN = 3600;

/** Read-only client: talks straight to the studionet RPC, no wallet needed. */
export function readClient(): Client {
  return createClient({ chain: studionet });
}

const toObj = (v: unknown): Record<string, any> =>
  v instanceof Map ? Object.fromEntries(v as Map<string, unknown>) : (v as any);

function normMarket(raw: unknown): Market {
  const m = toObj(raw);
  return {
    id: String(m.id),
    creator: String(m.creator),
    question: String(m.question),
    criteria: String(m.criteria ?? ""),
    sources: Array.from(m.sources ?? []).map(String),
    deadline: Number(m.deadline),
    created_at: Number(m.created_at),
    status: m.status,
    yes_pool: BigInt(m.yes_pool),
    no_pool: BigInt(m.no_pool),
    stakers: Number(m.stakers),
    outcome: (m.outcome ?? "") as Outcome,
    rationale: String(m.rationale ?? ""),
    reachable: Array.from(m.reachable ?? []).map(Boolean),
    attempts: Number(m.attempts ?? 0),
    last_attempt: Number(m.last_attempt ?? 0),
    resolved_at: Number(m.resolved_at ?? 0),
    refund: !!m.refund,
  };
}

async function read(c: Client, functionName: string, args: any[] = []) {
  return c.readContract({ address: CONTRACT_ADDRESS, functionName, args });
}

export const marketCount = async (c: Client) => Number(await read(c, "market_count"));

/** All markets, newest first, read in pages of 50. */
export async function listMarkets(c: Client): Promise<Market[]> {
  const n = await marketCount(c);
  const out: Market[] = [];
  for (let start = 0; start < n; start += 50) {
    const page = Array.from((await read(c, "list_markets", [start, 50])) as any[]);
    out.push(...page.map(normMarket));
  }
  return out.reverse();
}

export async function getPosition(c: Client, id: string, account: string): Promise<Position> {
  const p = toObj(await read(c, "get_position", [id, account]));
  return { yes: BigInt(p.yes), no: BigInt(p.no), claimed: !!p.claimed, payout: BigInt(p.payout) };
}

/** Phase of a market as the UI shows it (mirrors the contract's rules). */
export function phase(m: Market, now = Date.now() / 1000) {
  if (m.status === "resolved") return "resolved" as const;
  if (now < m.deadline) return "trading" as const;
  if (m.attempts > 0 && now < m.last_attempt + RETRY_COOLDOWN) return "cooldown" as const;
  return "resolvable" as const;
}

/** Implied YES probability from the pools (null when nothing is staked). */
export function yesShare(m: Market): number | null {
  const pot = m.yes_pool + m.no_pool;
  return pot === 0n ? null : Number((m.yes_pool * 10000n) / pot) / 100;
}

/** What 1 GEN on a side would return if that side wins, at the current pools. */
export function multiplier(m: Market, side: Side, extra = 10n ** 18n): number {
  const pool = (side === "YES" ? m.yes_pool : m.no_pool) + extra;
  const pot = m.yes_pool + m.no_pool + extra;
  return Number((pot * 1000n) / pool) / 1000;
}

// ------------------------------------------------------------------ writes
export interface WriteResult {
  hash: Hex;
  receipt: any;
  ok: boolean; // execution finished without a contract error
}

async function write(c: Client, functionName: string, args: any[], value = 0n, onHash?: (h: Hex) => void): Promise<WriteResult> {
  let fees: any;
  try {
    fees = await c.estimateTransactionFees();
  } catch {
    fees = undefined;
  }
  const hash = (await c.writeContract({
    address: CONTRACT_ADDRESS,
    functionName,
    args,
    value,
    ...(fees ? { fees: { distribution: fees.distribution, feeValue: fees.feeValue } } : {}),
  })) as Hex;
  onHash?.(hash);
  // resolve() fetches every source and runs an LLM on each validator: allow minutes.
  const receipt = await c.waitForTransactionReceipt({ hash: hash as any, status: TransactionStatus.ACCEPTED, interval: 5000, retries: 150 });
  return { hash, receipt, ok: (receipt as any)?.txExecutionResultName === "FINISHED_WITH_RETURN" };
}

export const createMarket = (c: Client, question: string, criteria: string, sources: string[], deadline: number, onHash?: (h: Hex) => void) =>
  write(c, "create_market", [question, criteria, sources, deadline], 0n, onHash);

export const stake = (c: Client, id: string, side: Side, wei: bigint, onHash?: (h: Hex) => void) =>
  write(c, "stake", [id, side], wei, onHash);

/** The AI step: validators read the sources and must agree on YES / NO / INVALID / TOO_EARLY. */
export const resolve = (c: Client, id: string, onHash?: (h: Hex) => void) => write(c, "resolve", [id], 0n, onHash);

export const claim = (c: Client, id: string, onHash?: (h: Hex) => void) => write(c, "claim", [id], 0n, onHash);

export const fmtGen = (wei: bigint) =>
  `${(Number(wei) / 1e18).toLocaleString("en-US", { maximumFractionDigits: 4 })} GEN`;

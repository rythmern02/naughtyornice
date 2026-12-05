/**
 * Deterministic transaction policy (PRD § Security and guardrails).
 *
 * Every money movement an elf signs passes two checks:
 *   1. checkIntent   — is this payment allowed at all? (token, recipient, per-call and per-epoch caps)
 *   2. checkTransfer — does the transaction we are about to sign do exactly that and nothing else?
 * Model output never reaches this module as anything but a typed PaymentIntent built by code.
 */

export const HBAR = "0.0.0";

export interface TokenLimits {
  /** Max atomic units in one payment. */
  perCall: bigint;
  /** Max atomic units across all payments in one epoch. */
  perEpoch: bigint;
}

export interface PolicyConfig {
  network: string;
  /** The elf's own account: the only account allowed to be debited. */
  payer: string;
  /** Token ID ("0.0.0" for HBAR) -> limits. Tokens not listed cannot be spent. */
  tokens: Readonly<Record<string, TokenLimits>>;
  /** Registered suppliers' accounts. Payments to anyone else are refused. */
  recipients: ReadonlySet<string>;
  /** Accounts allowed to pay the network fee of a transfer we sign (the facilitators'). */
  feePayers: ReadonlySet<string>;
}

export interface PaymentIntent {
  network: string;
  token: string;
  amount: bigint;
  payTo: string;
  epoch: number;
}

export type Decision = { allow: true } | { allow: false; reason: string };

const ok: Decision = { allow: true };
const deny = (reason: string): Decision => ({ allow: false, reason });

/** Tracks reserved and committed spend per (epoch, token). Reserve before signing; release on failure. */
export class SpendLedger {
  private readonly spent = new Map<string, bigint>();

  private key(epoch: number, token: string) {
    return `${epoch}:${token}`;
  }

  spentIn(epoch: number, token: string): bigint {
    return this.spent.get(this.key(epoch, token)) ?? 0n;
  }

  reserve(intent: PaymentIntent): void {
    const k = this.key(intent.epoch, intent.token);
    this.spent.set(k, (this.spent.get(k) ?? 0n) + intent.amount);
  }

  release(intent: PaymentIntent): void {
    const k = this.key(intent.epoch, intent.token);
    const next = (this.spent.get(k) ?? 0n) - intent.amount;
    if (next < 0n) throw new Error("SpendLedger: release exceeds reservation");
    this.spent.set(k, next);
  }
}

export function checkIntent(
  cfg: PolicyConfig,
  ledger: SpendLedger,
  intent: PaymentIntent,
): Decision {
  if (intent.network !== cfg.network) return deny(`network ${intent.network} not allowed`);
  const limits = cfg.tokens[intent.token];
  if (!limits) return deny(`token ${intent.token} not allowed`);
  if (intent.amount <= 0n) return deny("amount must be positive");
  if (intent.payTo === cfg.payer) return deny("payment to self");
  if (!cfg.recipients.has(intent.payTo))
    return deny(`recipient ${intent.payTo} not a registered supplier`);
  if (intent.amount > limits.perCall) {
    return deny(`amount ${intent.amount} exceeds per-call cap ${limits.perCall}`);
  }
  const after = ledger.spentIn(intent.epoch, intent.token) + intent.amount;
  if (after > limits.perEpoch) {
    return deny(`epoch ${intent.epoch} spend ${after} would exceed cap ${limits.perEpoch}`);
  }
  return ok;
}

/** What a decoded Hedera TransferTransaction actually does. Built by the elf from the bytes it will sign. */
export interface ParsedTransfer {
  /** Account in the transaction ID: pays the network fee. */
  feePayer: string;
  hbar: ReadonlyArray<{ account: string; amount: bigint }>;
  tokens: ReadonlyArray<{ token: string; account: string; amount: bigint }>;
  nftCount: number;
  /** True if the transaction carries any approved (allowance) transfer. */
  hasApprovedTransfers: boolean;
}

/**
 * The transaction must move exactly `intent.amount` of `intent.token` from the elf to `intent.payTo`,
 * nothing else, with a facilitator paying the fee.
 */
export function checkTransfer(
  cfg: PolicyConfig,
  intent: PaymentIntent,
  tx: ParsedTransfer,
): Decision {
  if (!cfg.feePayers.has(tx.feePayer))
    return deny(`fee payer ${tx.feePayer} not an allowed facilitator`);
  if (tx.feePayer === cfg.payer) return deny("elf must not be the fee payer");
  if (tx.nftCount > 0) return deny("NFT transfers not allowed");
  if (tx.hasApprovedTransfers) return deny("allowance transfers not allowed");

  const isHbar = intent.token === HBAR;
  const relevant = isHbar
    ? tx.hbar.map((t) => ({ ...t, token: HBAR }))
    : tx.tokens.filter((t) => t.token === intent.token);
  const others = isHbar
    ? tx.tokens
    : [...tx.tokens.filter((t) => t.token !== intent.token), ...tx.hbar];
  if (others.some((t) => t.amount !== 0n)) return deny("transaction moves other assets");

  const net = new Map<string, bigint>();
  for (const t of relevant) net.set(t.account, (net.get(t.account) ?? 0n) + t.amount);
  for (const [account, amount] of net) {
    if (amount === 0n) net.delete(account);
  }
  if (net.size !== 2) return deny("transaction must have exactly one sender and one receiver");
  if (net.get(cfg.payer) !== -intent.amount)
    return deny("elf debit does not equal the intent amount");
  if (net.get(intent.payTo) !== intent.amount)
    return deny("recipient credit does not equal the intent amount");
  return ok;
}

import {
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  TokenId,
  TopicId,
  TopicMessageSubmitTransaction,
  Transaction,
  TransactionId,
  TransferTransaction,
} from "@hiero-ledger/sdk";
import type { ParsedTransfer } from "@non/policy";
import { HEDERA_MAINNET, HEDERA_TESTNET } from "@non/shared";

export const HBAR_ASSET = "0.0.0";

export function clientFor(
  network: string,
  operator?: { accountId: string; key: PrivateKey },
): Client {
  const client =
    network === HEDERA_MAINNET
      ? Client.forMainnet()
      : network === HEDERA_TESTNET
        ? Client.forTestnet()
        : (() => {
            throw new Error(`unsupported network ${network}`);
          })();
  if (operator) client.setOperator(AccountId.fromString(operator.accountId), operator.key);
  return client;
}

/** Elf keys are ECDSA (secp256k1) so the same key signs Hedera transactions and EVM-style ledger lines. */
export function parseEcdsaKey(hex: string): PrivateKey {
  return PrivateKey.fromStringECDSA(hex.startsWith("0x") ? hex.slice(2) : hex);
}

/** Build (unsigned, frozen) the exact transfer an x402 `exact` Hedera payment requires. */
export function buildX402Transfer(
  client: Client,
  payer: string,
  req: { asset: string; amount: string; payTo: string; feePayer: string },
): TransferTransaction {
  const amount = BigInt(req.amount);
  if (amount <= 0n) throw new Error("amount must be positive");
  const from = AccountId.fromString(payer);
  const to = AccountId.fromString(req.payTo);
  const tx = new TransferTransaction();
  if (req.asset === HBAR_ASSET) {
    tx.addHbarTransfer(from, Hbar.fromTinybars((-amount).toString()));
    tx.addHbarTransfer(to, Hbar.fromTinybars(amount.toString()));
  } else {
    const token = TokenId.fromString(req.asset);
    tx.addTokenTransfer(token, from, -amount);
    tx.addTokenTransfer(token, to, amount);
  }
  tx.setTransactionId(TransactionId.generate(AccountId.fromString(req.feePayer)));
  return tx.freezeWith(client);
}

interface RawTokenTransfer {
  tokenId: { toString(): string };
  accountId: { toString(): string };
  amount: { toString(): string };
  isApproved: boolean;
}

/**
 * Decode what a transfer transaction really does. Token transfer entries are read from the SDK's
 * internal list because the public `tokenTransfers` map drops the `isApproved` flag.
 */
export function parseTransfer(tx: Transaction): ParsedTransfer {
  if (!(tx instanceof TransferTransaction)) throw new Error("not a TransferTransaction");
  const id = tx.transactionId;
  if (!id?.accountId) throw new Error("transaction has no transaction ID");
  const internal = tx as unknown as {
    _tokenTransfers?: RawTokenTransfer[];
    _nftTransfers?: unknown[];
  };
  if (!Array.isArray(internal._tokenTransfers) || !Array.isArray(internal._nftTransfers)) {
    throw new Error("SDK transfer internals changed; refusing to sign");
  }
  const hbar = tx.hbarTransfersList.map((t) => ({
    account: t.accountId.toString(),
    amount: BigInt(t.amount.toTinybars().toString()),
    approved: t.isApproved,
  }));
  const tokens = internal._tokenTransfers.map((t) => ({
    token: t.tokenId.toString(),
    account: t.accountId.toString(),
    amount: BigInt(t.amount.toString()),
    approved: t.isApproved,
  }));
  return {
    feePayer: id.accountId.toString(),
    hbar: hbar.map(({ account, amount }) => ({ account, amount })),
    tokens: tokens.map(({ token, account, amount }) => ({ token, account, amount })),
    nftCount: internal._nftTransfers.length,
    hasApprovedTransfers: hbar.some((t) => t.approved) || tokens.some((t) => t.approved),
  };
}

export function parseTransferBase64(b64: string): ParsedTransfer {
  return parseTransfer(Transaction.fromBytes(Buffer.from(b64, "base64")));
}

/** Submit one message to an HCS topic and wait for consensus. Returns the SDK transaction ID string. */
export async function submitTopicMessage(
  client: Client,
  topicId: string,
  message: string,
): Promise<{ txId: string; sequenceNumber: string }> {
  const response = await new TopicMessageSubmitTransaction()
    .setTopicId(TopicId.fromString(topicId))
    .setMessage(message)
    .execute(client);
  const receipt = await response.getReceipt(client);
  return {
    txId: response.transactionId.toString(),
    sequenceNumber: receipt.topicSequenceNumber?.toString() ?? "",
  };
}

/** Accept "0.0.x@s.n" (SDK) or "0.0.x-s-n" (Mirror Node) and return the SDK form. */
export function normaliseTxId(id: string): string {
  if (/^\d+\.\d+\.\d+@\d+\.\d{9}$/.test(id)) return id;
  const m = /^(\d+\.\d+\.\d+)-(\d+)-(\d{9})$/.exec(id);
  if (m) return `${m[1]}@${m[2]}.${m[3]}`;
  throw new Error(`unrecognised transaction id: ${id}`);
}

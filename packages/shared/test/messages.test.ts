import { keccak256, stringToBytes } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { HEDERA_TESTNET, HEDERA_TESTNET_CHAIN_ID, USDC } from "../src/constants.js";
import { encodePaymentPreference, hederaLongZeroAddress } from "../src/erc7930.js";
import { type Genome, Genome as GenomeSchema, genomeHash } from "../src/genome.js";
import {
  BirthMessage,
  CostMessage,
  EpochOpenMessage,
  type EpochVerdictMessage,
  LedgerMessage,
  PruneMessage,
  RevenueMessage,
  recoverLedgerSigner,
  SantaMessage,
  signLedgerMessage,
  EpochVerdictMessage as VerdictSchema,
  verdictHash,
} from "../src/messages.js";
import { toMirrorTxId } from "../src/primitives.js";

const h = (s: string) => keccak256(stringToBytes(s));

const usdcHedera = encodePaymentPreference([
  {
    chainId: BigInt(HEDERA_TESTNET_CHAIN_ID),
    address: hederaLongZeroAddress(USDC[HEDERA_TESTNET].tokenId),
  },
]);

const genome: Genome = {
  v: 1,
  service: "token-brief",
  price_usdc: "0.05",
  model: "small-open-model",
  prompt_variant: "tb-v3",
  suppliers: ["quotes.crossfare.eth"],
  max_input_spend_per_call: "0.02",
  pay_in: usdcHedera,
  floor_margin: "0.20",
};

// The PRD's example line, with real-shaped hashes instead of "0x…" placeholders.
const prdRevenue = {
  v: 1 as const,
  type: "REVENUE" as const,
  elf: "tinsel.elves.naughtyornice.eth",
  epoch: 7,
  counterparty: "0.0.5123456",
  amount: "0.050000",
  token: "USDC" as const,
  hederaTxId: "0.0.5123456@1765012345.123456789",
  service: "token-brief" as const,
  requestHash: h("request"),
  responseHash: h("response"),
};

describe("Genome", () => {
  it("accepts the PRD example genome and hashes deterministically", () => {
    expect(GenomeSchema.parse(genome)).toEqual(genome);
    const reordered = Object.fromEntries(Object.entries(genome).reverse()) as Genome;
    expect(genomeHash(reordered)).toBe(genomeHash(genome));
  });

  it.each([
    ["unknown service", { service: "astrology" }],
    ["float price", { price_usdc: 0.05 }],
    ["zero price", { price_usdc: "0" }],
    ["7 dp price", { price_usdc: "0.0500001" }],
    ["margin >= 1", { floor_margin: "1.0" }],
    ["bad supplier", { suppliers: ["Not A Supplier Id"] }],
    ["duplicate supplier", { suppliers: ["a.eth", "a.eth"] }],
    ["empty pay_in", { pay_in: "0x" }],
    ["malformed pay_in", { pay_in: "0x0001" }],
    ["extra gene", { charisma: "high" }],
  ])("rejects %s", (_name, patch) => {
    expect(GenomeSchema.safeParse({ ...genome, ...patch }).success).toBe(false);
  });
});

describe("REVENUE / COST", () => {
  const account = privateKeyToAccount(generatePrivateKey());

  it("signs the PRD example and recovers the signer", async () => {
    const signed = await signLedgerMessage(prdRevenue, account);
    expect(RevenueMessage.parse(signed)).toEqual(signed);
    expect(await recoverLedgerSigner(signed)).toBe(account.address);
  });

  it("detects tampering through the signature", async () => {
    const signed = await signLedgerMessage(prdRevenue, account);
    const tampered = { ...signed, amount: "5.000000" };
    expect(await recoverLedgerSigner(tampered)).not.toBe(account.address);
  });

  it.each([
    ["wrong USDC precision", { amount: "0.05" }],
    ["HBAR precision on USDC", { amount: "0.05000000" }],
    ["missing hederaTxId", { hederaTxId: undefined }],
    ["EVM tx hash on Hedera", { txHash: h("x") }],
    ["EVM counterparty on Hedera", { counterparty: "0x0000000000000000000000000000000000000001" }],
    ["bad tx id", { hederaTxId: "0.0.1@1765012345.1" }],
    ["non-elf name", { elf: "tinsel.naughtyornice.eth" }],
    ["unknown token", { token: "DOGE" }],
  ])("rejects %s", async (_name, patch) => {
    const signed = await signLedgerMessage(prdRevenue, account);
    expect(RevenueMessage.safeParse({ ...signed, ...patch }).success).toBe(false);
  });

  it("accepts Sepolia checkout revenue with an EVM tx hash", async () => {
    const signed = await signLedgerMessage(
      {
        ...prdRevenue,
        chain: "eip155:11155111" as const,
        counterparty: "0x00000000000000000000000000000000000000aa",
        hederaTxId: undefined,
        txHash: h("sepolia-tx"),
      },
      account,
    );
    expect(RevenueMessage.safeParse(signed).success).toBe(true);
  });

  it("accepts an input COST and an HBAR fee COST", async () => {
    const input = await signLedgerMessage(
      {
        v: 1 as const,
        type: "COST" as const,
        elf: "tinsel.elves.naughtyornice.eth",
        epoch: 7,
        counterparty: "0.0.7000001",
        amount: "0.010000",
        token: "USDC" as const,
        hederaTxId: "0.0.6000001@1765012346.000000001",
        category: "input" as const,
        service: "token-brief" as const,
        requestHash: h("supplier-req"),
        responseHash: h("supplier-res"),
      },
      account,
    );
    expect(LedgerMessage.parse(input)).toEqual(input);

    const fee = await signLedgerMessage(
      {
        v: 1 as const,
        type: "COST" as const,
        elf: "tinsel.elves.naughtyornice.eth",
        epoch: 7,
        counterparty: "0.0.98",
        amount: "0.00084000",
        token: "HBAR" as const,
        hederaTxId: "0.0.6000001@1765012346.000000001",
        category: "hedera-fee" as const,
      },
      account,
    );
    expect(CostMessage.parse(fee)).toEqual(fee);
  });

  it("requires a request hash on input costs", async () => {
    const unsigned = {
      v: 1 as const,
      type: "COST" as const,
      elf: "tinsel.elves.naughtyornice.eth",
      epoch: 7,
      counterparty: "0.0.7000001",
      amount: "0.010000",
      token: "USDC" as const,
      hederaTxId: "0.0.6000001@1765012346.000000001",
      category: "input" as const,
    };
    await expect(signLedgerMessage(unsigned, account)).rejects.toThrow(/request hash/);
  });

  it("converts SDK tx IDs to Mirror Node form", () => {
    expect(toMirrorTxId("0.0.5123456@1765012345.123456789")).toBe(
      "0.0.5123456-1765012345-123456789",
    );
  });
});

describe("Santa messages", () => {
  const verdict: EpochVerdictMessage = {
    v: 1,
    type: "EPOCH_VERDICT",
    epoch: 7,
    judgeVersion: "0123456789abcdef0123456789abcdef01234567",
    window: { from: "1765000000.000000000", to: "1765021600.000000000" },
    ledgerTopic: "0.0.7100000",
    elves: [
      {
        elf: "tinsel.elves.naughtyornice.eth",
        age: 3,
        revenueExt: "1.250000",
        cost: "0.400000",
        capital: "5.000000",
        payers: 4,
        fitness: "0.17",
        verdict: "NICE",
        flags: [],
      },
      {
        elf: "nutmeg.elves.naughtyornice.eth",
        age: 4,
        revenueExt: "0.000000",
        cost: "0.300000",
        capital: "5.000000",
        payers: 0,
        fitness: "-0.06",
        verdict: "NAUGHTY",
        flags: ["UNMATCHED:0.0.1@1765000001.000000000"],
      },
    ],
    prunes: [{ elf: "nutmeg.elves.naughtyornice.eth", reason: "NEGATIVE_FITNESS" }],
    births: [
      {
        parent: "tinsel.elves.naughtyornice.eth",
        childIndex: 0,
        child: "sprocket-8.elves.naughtyornice.eth",
        genomeHash: genomeHash(genome),
      },
    ],
  };

  it("validates a verdict and hashes it stably", () => {
    expect(SantaMessage.parse(verdict)).toEqual(verdict);
    expect(verdictHash(verdict)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(verdictHash(structuredClone(verdict))).toBe(verdictHash(verdict));
  });

  it("rejects pruning a non-naughty elf and births from a non-nice parent", () => {
    const badPrune = {
      ...verdict,
      prunes: [{ elf: verdict.elves[0]!.elf, reason: "NEGATIVE_FITNESS" }],
    };
    expect(VerdictSchema.safeParse(badPrune).success).toBe(false);
    const badBirth = {
      ...verdict,
      births: [{ ...verdict.births[0]!, parent: "nutmeg.elves.naughtyornice.eth" }],
    };
    expect(VerdictSchema.safeParse(badBirth).success).toBe(false);
  });

  it("validates EPOCH_OPEN ordering", () => {
    const ok = {
      v: 1,
      type: "EPOCH_OPEN",
      epoch: 8,
      startsAt: 1765021600,
      closesAt: 1765043200,
      challengeWindowSeconds: 600,
    };
    expect(EpochOpenMessage.safeParse(ok).success).toBe(true);
    expect(EpochOpenMessage.safeParse({ ...ok, closesAt: ok.startsAt }).success).toBe(false);
  });

  it("validates PRUNE", () => {
    expect(
      PruneMessage.safeParse({
        v: 1,
        type: "PRUNE",
        epoch: 7,
        elf: "nutmeg.elves.naughtyornice.eth",
        reason: "NEGATIVE_FITNESS",
        verdictHash: verdictHash(verdict),
        finalBooks: { revenueExt: "0.000000", cost: "0.300000", fitness: "-0.06" },
      }).success,
    ).toBe(true);
  });

  it("validates BIRTH and ties the genome hash to the genome", () => {
    const birth = {
      v: 1,
      type: "BIRTH",
      epoch: 7,
      elf: "sprocket-8.elves.naughtyornice.eth",
      parent: "tinsel.elves.naughtyornice.eth",
      generation: 8,
      childIndex: 0,
      genome,
      genomeHash: genomeHash(genome),
      account: "0.0.7200001",
      evmAddress: "0x00000000000000000000000000000000006de201",
      verdictHash: verdictHash(verdict),
    };
    expect(BirthMessage.safeParse(birth).success).toBe(true);
    expect(BirthMessage.safeParse({ ...birth, genomeHash: h("other") }).success).toBe(false);
    // A founder must have no parent, no verdict and generation 0.
    expect(BirthMessage.safeParse({ ...birth, parent: null }).success).toBe(false);
    expect(
      BirthMessage.safeParse({ ...birth, parent: null, verdictHash: null, generation: 0 }).success,
    ).toBe(true);
  });
});

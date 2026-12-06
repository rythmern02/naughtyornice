import {
  PqAttestMessage,
  type PqMessage,
  pqKeysFromSeed,
  pqLineHash,
  verifyPqAttest,
  verifyPqKey,
} from "@non/shared";
import { describe, expect, it } from "vitest";
import { PqAttestor } from "../src/pq.js";

const ELF = "tinsel.elves.naughtyornice.eth";
const keys = pqKeysFromSeed(`0x${"5e".repeat(32)}`);
const line = (n: number) =>
  ({
    v: 1,
    type: "REVENUE",
    elf: ELF,
    amount: "0.050000",
    n,
    sig: `0x${"ab".repeat(65)}`,
  }) as never;

function setup(existing: string[] = [], batchSize = 3) {
  const sent: PqMessage[] = [];
  const a = new PqAttestor({
    elf: ELF,
    keys,
    sink: { enqueue: (m) => sent.push(m), flush: async () => {} },
    existing: async () => existing,
    log: () => {},
    batchSize,
    intervalMs: 3_600_000,
  });
  return { a, sent };
}

describe("PqAttestor (hybrid genomes)", () => {
  it("registers its key once, with a valid proof of possession", async () => {
    const { a, sent } = setup();
    await a.start();
    expect(sent).toHaveLength(1);
    const key = sent[0];
    expect(key?.type).toBe("PQ_KEY");
    expect(key && key.type === "PQ_KEY" && verifyPqKey(key)).toEqual(keys.publicKey);
    await a.stop();

    const again = setup(sent.map((m) => JSON.stringify(m)));
    await again.a.start();
    expect(again.sent).toHaveLength(0);
    await again.a.stop();
  });

  it("attests ledger lines in batches and on stop; each attestation verifies", async () => {
    const { a, sent } = setup([JSON.stringify({ type: "DECISION" })], 3);
    await a.start();
    sent.length = 0;
    for (let i = 0; i < 4; i++) a.add(line(i));
    expect(sent).toHaveLength(1); // one full batch of 3
    await a.stop(); // the 4th goes out on shutdown
    expect(sent).toHaveLength(2);
    const [first, second] = sent.map((m) => PqAttestMessage.parse(m));
    expect(first?.lines).toEqual([0, 1, 2].map((i) => pqLineHash(line(i))));
    expect(second?.lines).toEqual([pqLineHash(line(3))]);
    for (const m of [first, second]) expect(m && verifyPqAttest(m, keys.publicKey)).toBe(true);
    expect(a.keyHash).toBe(first?.key);
  });
});

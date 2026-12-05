import type { EpochVerdictMessage } from "@non/shared";
import { describe, expect, it } from "vitest";
import { actionsFromVerdict, actionsHash } from "../src/actions.js";

describe("verdict actions for the ENS bridge", () => {
  it("hash equals VerdictActions.hash in Solidity (vector from cast abi-encode + keccak)", () => {
    const h = actionsHash({
      prunes: [{ label: "nutmeg", books: "books-v1" }],
      births: [
        {
          label: "tinsel-e3c0",
          account: "0x00000000000000000000000000000000000c0ffe",
          genomeHash: `0x${"11".repeat(32)}`,
          parent: "tinsel.elves.naughtyornice.eth",
        },
      ],
      statuses: [
        { label: "tinsel", verdict: "NICE" },
        { label: "holly", verdict: "NEUTRAL" },
      ],
    });
    expect(h).toBe("0x9af4ee59f15888b251105e3a1460a74416de59f1d4faab2cdfc69e82b1252491");
  });

  const verdict = {
    v: 1,
    type: "EPOCH_VERDICT",
    epoch: 3,
    judgeVersion: "x",
    window: { from: "0", to: "1" },
    ledgerTopic: "0.0.1",
    elves: [
      {
        elf: "tinsel.elves.naughtyornice.eth",
        age: 4,
        revenueExt: "1",
        cost: "0.1",
        capital: "2",
        payers: 3,
        fitness: "0.45",
        verdict: "NICE",
        flags: [],
      },
      {
        elf: "nutmeg.elves.naughtyornice.eth",
        age: 4,
        revenueExt: "0",
        cost: "0.4",
        capital: "1",
        payers: 0,
        fitness: "-0.4",
        verdict: "NAUGHTY",
        flags: [],
      },
      {
        elf: "holly.elves.naughtyornice.eth",
        age: 4,
        revenueExt: "0",
        cost: "0",
        capital: "1",
        payers: 0,
        fitness: "0",
        verdict: "NEUTRAL",
        flags: [],
      },
    ],
    prunes: [{ elf: "nutmeg.elves.naughtyornice.eth", reason: "NEGATIVE_FITNESS" }],
    births: [
      {
        parent: "tinsel.elves.naughtyornice.eth",
        childIndex: 0,
        child: "tinsel-e3c0.elves.naughtyornice.eth",
        genomeHash: `0x${"22".repeat(32)}`,
      },
    ],
  } as unknown as EpochVerdictMessage;

  it("prunes keep final books, births need an account, survivors get their verdict", () => {
    const a = actionsFromVerdict(verdict, {
      "tinsel-e3c0.elves.naughtyornice.eth": "0x00000000000000000000000000000000000c0ffe",
    });
    expect(a.prunes).toEqual([
      {
        label: "nutmeg",
        books:
          '{"capital":"1","cost":"0.4","epoch":3,"fitness":"-0.4","reason":"NEGATIVE_FITNESS","revenueExt":"0"}',
      },
    ]);
    expect(a.births).toEqual([
      {
        label: "tinsel-e3c0",
        account: "0x00000000000000000000000000000000000c0ffe",
        genomeHash: `0x${"22".repeat(32)}`,
        parent: "tinsel.elves.naughtyornice.eth",
      },
    ]);
    expect(a.statuses).toEqual([
      { label: "tinsel", verdict: "NICE" },
      { label: "holly", verdict: "NEUTRAL" },
    ]);
    expect(() => actionsFromVerdict(verdict, {})).toThrow(/no account/);
    // deterministic
    expect(actionsHash(a)).toBe(
      actionsHash(
        actionsFromVerdict(verdict, {
          "tinsel-e3c0.elves.naughtyornice.eth": "0x00000000000000000000000000000000000c0ffe",
        }),
      ),
    );
  });
});

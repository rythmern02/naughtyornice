import { readFileSync } from "node:fs";
import { ElfName, HederaEntityId } from "@non/shared";
import { z } from "zod";
import type { FleetEntry } from "./reconcile.js";

/**
 * Phase-1 fleet registry: elf name -> Hedera account. Replaced by ElfRegistry + ENS in phases 3-4.
 * Public data only (names and account IDs); keys never go here.
 */
export const FleetRegistry = z.array(
  z
    .object({
      name: ElfName,
      hederaAccountId: HederaEntityId,
      genome: z.string().min(1).optional(),
      decisionsTopicId: HederaEntityId.optional(),
      /** ERC-8004 agentId the elf minted for itself (docs/IDENTITY.md); the judge ignores it. */
      erc8004AgentId: z.number().int().nonnegative().optional(),
    })
    .strict(),
);
export type FleetRow = z.infer<typeof FleetRegistry>[number];

export function loadFleetRows(path: string): FleetRow[] {
  return FleetRegistry.parse(JSON.parse(readFileSync(path, "utf8")));
}

export function loadFleet(path: string): FleetEntry[] {
  return loadFleetRows(path).map((e) => ({ name: e.name, hederaAccountId: e.hederaAccountId }));
}

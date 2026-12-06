import { describe, expect, it } from "vitest";
import {
  agentRegistrationFile,
  agentRegistryId,
  ERC8004_REGISTRATION_TYPE,
  ensip25Key,
} from "../src/index.js";

describe("ERC-8004 identity", () => {
  it("builds the ENSIP-25 key of the ENS blog's worked example", () => {
    // ENSIP-25 announcement (ens.domains/blog/post/ensip-25): mainnet registry, agent 42
    expect(ensip25Key(1, "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", 42n)).toBe(
      "agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][42]",
    );
  });

  it("encodes Hedera testnet's chain id in two bytes", () => {
    expect(ensip25Key(296, "0x8004A818BFB912233c491871b3d84c89A494BD9e", 7n)).toBe(
      "agent-registration[0x0001000002012814" + "8004a818bfb912233c491871b3d84c89a494bd9e][7]",
    );
  });

  it("writes a registration file that binds back to the registry", () => {
    const f = agentRegistrationFile({
      name: "holly.elves.naughtyornice.eth",
      description: "d",
      image: "https://x/i.svg",
      services: [{ name: "ENS", endpoint: "holly.elves.naughtyornice.eth", version: "v1" }],
      active: true,
      registration: {
        chainId: 296,
        registry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
        agentId: 3,
      },
    });
    expect(f.type).toBe(ERC8004_REGISTRATION_TYPE);
    expect(f.registrations).toEqual([
      {
        agentId: 3,
        agentRegistry: agentRegistryId(296, "0x8004A818BFB912233c491871b3d84c89A494BD9e"),
      },
    ]);
    expect(f.registrations[0]?.agentRegistry).toBe(
      "eip155:296:0x8004A818BFB912233c491871b3d84c89A494BD9e",
    );
  });

  it("serves an empty registrations list before the mint", () => {
    const f = agentRegistrationFile({
      name: "n",
      description: "d",
      image: "i",
      services: [],
      active: true,
    });
    expect(f.registrations).toEqual([]);
  });
});

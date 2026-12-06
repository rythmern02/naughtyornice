import { encodeInteropAddress } from "./erc7930.js";

/**
 * ERC-8004 (Trustless Agents) identity: each elf owns an ERC-721 in the Identity Registry, minted
 * by its own key, whose `agentURI` points to the registration file below. Deployment addresses and
 * the registration-file shape: github.com/erc-8004/erc-8004-contracts (README, ERC8004SPEC.md);
 * see docs/ADDRESSES.md.
 */
export const ERC8004_REGISTRATION_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

/** `{namespace}:{chainId}:{identityRegistry}`, as in the spec's `registrations[].agentRegistry`. */
export function agentRegistryId(chainId: number, registry: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(registry)) throw new TypeError("registry must be 20 bytes");
  return `eip155:${chainId}:${registry}`;
}

/**
 * ENSIP-25 text record key binding an ENS name to an ERC-8004 agent:
 * `agent-registration[<ERC-7930 address of the registry>][<agentId>]`.
 */
export function ensip25Key(chainId: number, registry: `0x${string}`, agentId: bigint): string {
  const interop = encodeInteropAddress({ chainId: BigInt(chainId), address: registry });
  return `agent-registration[${interop}][${agentId}]`;
}

export interface AgentService {
  name: string;
  endpoint: string;
  version?: string;
}

export interface AgentRegistrationFile {
  type: typeof ERC8004_REGISTRATION_TYPE;
  name: string;
  description: string;
  image: string;
  services: AgentService[];
  x402Support: boolean;
  active: boolean;
  registrations: Array<{ agentId: number; agentRegistry: string }>;
  supportedTrust: string[];
}

/** The registration file an elf serves at its `agentURI`. */
export function agentRegistrationFile(opts: {
  name: string;
  description: string;
  image: string;
  services: AgentService[];
  active: boolean;
  /** Absent until the elf has registered (the file is served before the mint). */
  registration?: { chainId: number; registry: string; agentId: number };
}): AgentRegistrationFile {
  return {
    type: ERC8004_REGISTRATION_TYPE,
    name: opts.name,
    description: opts.description,
    image: opts.image,
    services: opts.services,
    x402Support: true,
    active: opts.active,
    registrations: opts.registration
      ? [
          {
            agentId: opts.registration.agentId,
            agentRegistry: agentRegistryId(opts.registration.chainId, opts.registration.registry),
          },
        ]
      : [],
    // the elf's books are public and recomputable; payments are verified on-chain
    supportedTrust: ["crypto-economic"],
  };
}

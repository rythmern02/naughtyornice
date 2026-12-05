import { z } from "zod";

/** Minimal typed Mirror Node client. Unknown fields are ignored; fields we read are validated. */
export class Mirror {
  constructor(
    readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async get<T extends z.ZodType>(path: string, schema: T): Promise<z.infer<T>> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) throw new MirrorNotFound(path);
    if (!res.ok) throw new Error(`mirror ${path}: HTTP ${res.status}`);
    return schema.parse(await res.json());
  }

  token(id: string) {
    return this.get(`/api/v1/tokens/${id}`, TokenInfo);
  }

  tokenBalances(id: string, query: string) {
    return this.get(`/api/v1/tokens/${id}/balances?${query}`, TokenBalances);
  }

  exchangeRate(timestamp?: string) {
    return this.get(
      `/api/v1/network/exchangerate${timestamp ? `?timestamp=${timestamp}` : ""}`,
      ExchangeRate,
    );
  }
}

export class MirrorNotFound extends Error {
  constructor(path: string) {
    super(`mirror: not found ${path}`);
  }
}

const KeyOrNull = z.object({ _type: z.string(), key: z.string() }).nullable();

export const TokenInfo = z.object({
  token_id: z.string(),
  name: z.string(),
  symbol: z.string(),
  type: z.string(),
  decimals: z.string(),
  total_supply: z.string(),
  max_supply: z.string(),
  supply_type: z.string(),
  treasury_account_id: z.string().nullable(),
  created_timestamp: z.string(),
  deleted: z.boolean(),
  pause_status: z.string(),
  admin_key: KeyOrNull,
  freeze_key: KeyOrNull,
  wipe_key: KeyOrNull,
  supply_key: KeyOrNull,
  pause_key: KeyOrNull,
  kyc_key: KeyOrNull,
  fee_schedule_key: KeyOrNull,
  custom_fees: z
    .object({
      fixed_fees: z.array(z.unknown()).default([]),
      fractional_fees: z.array(z.unknown()).default([]),
      royalty_fees: z.array(z.unknown()).default([]),
    })
    .partial()
    .nullable(),
});
export type TokenInfo = z.infer<typeof TokenInfo>;

export const TokenBalances = z.object({
  timestamp: z.string().nullable(),
  balances: z.array(z.object({ account: z.string(), balance: z.number() })),
  links: z.object({ next: z.string().nullable() }),
});

export const ExchangeRate = z.object({
  current_rate: z.object({ cent_equivalent: z.number(), hbar_equivalent: z.number() }),
  timestamp: z.string(),
});

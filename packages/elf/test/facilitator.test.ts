import type { AddressInfo } from "node:net";
import { PrivateKey } from "@hiero-ledger/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFacilitatorApp } from "../src/facilitator.js";

const app = createFacilitatorApp({
  network: "hedera:testnet",
  feePayer: "0.0.5001",
  feePayerKey: PrivateKey.generateECDSA(),
  allowedPayTo: () => new Set(["0.0.1001"]),
  log: () => {},
});
let base = "";
let server: ReturnType<typeof app.listen>;
beforeAll(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
});

const body = (payTo: string, network = "hedera:testnet") => ({
  x402Version: 2,
  paymentPayload: { x402Version: 2, accepted: {}, payload: { transaction: "AA==" } },
  paymentRequirements: {
    scheme: "exact",
    network,
    payTo,
    asset: "0.0.429274",
    amount: "1",
    maxTimeoutSeconds: 60,
    extra: { feePayer: "0.0.5001" },
  },
});
const post = (path: string, b: unknown) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(b),
  });

describe("self-hosted facilitator", () => {
  it("advertises its fee payer for hedera:testnet", async () => {
    const s = (await (await fetch(`${base}/supported`)).json()) as { kinds: unknown[] };
    expect(s.kinds).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          x402Version: 2,
          scheme: "exact",
          network: "hedera:testnet",
          extra: expect.objectContaining({ feePayer: "0.0.5001" }),
        }),
      ]),
    );
  });

  it("refuses to settle or verify for accounts outside the fleet", async () => {
    const s = await post("/settle", body("0.0.9999"));
    expect(s.status).toBe(403);
    expect(await s.json()).toMatchObject({ success: false, errorReason: "pay_to_not_served" });
    const v = await post("/verify", body("0.0.9999"));
    expect(v.status).toBe(403);
  });

  it("refuses other networks and malformed bodies", async () => {
    expect((await post("/settle", body("0.0.1001", "hedera:mainnet"))).status).toBe(400);
    expect((await post("/settle", { hello: 1 })).status).toBe(400);
  });

  it("rejects a garbage transaction for a fleet account without submitting", async () => {
    const v = await post("/verify", body("0.0.1001"));
    expect(v.status).toBe(200);
    expect(((await v.json()) as { isValid: boolean }).isValid).toBe(false);
  });
});

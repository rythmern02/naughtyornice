#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { callElf, hederaSigner } from "@non/client";
import { z } from "zod";
import { NonData } from "./data.js";
import { createServer } from "./server.js";

/**
 * NaughtyOrNice MCP server over stdio. Read-only by default; with a buyer key it can also pay elves
 * (testnet USDC), capped per call and per session. Logs go to stderr: stdout is the protocol.
 */
const Env = z.object({
  NON_FLEET_URL: z.url().default("https://naughtyornice-tinsel-98b18833c17c.herokuapp.com"),
  SEPOLIA_RPC_URL: z.url().default("https://ethereum-sepolia-rpc.publicnode.com"),
  HEDERA_TESTNET_RPC_URL: z.url().default("https://testnet.hashio.io/api"),
  UNIVERSAL_RESOLVER: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .default("0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"),
  SANTA_EPOCH_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .default("0xAC7CDc545c5622e07FcBbe743CeDB81279286Fc3"),
  NON_BUYER_ACCOUNT_ID: z
    .string()
    .regex(/^0\.0\.\d+$/)
    .optional(),
  NON_BUYER_PRIVATE_KEY: z.string().min(1).optional(),
  NON_BUYER_KEY_TYPE: z.enum(["ecdsa", "ed25519"]).default("ecdsa"),
  NON_BUDGET_USDC: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/)
    .default("0.25"),
  NON_MAX_PER_CALL_USDC: z
    .string()
    .regex(/^\d+(\.\d{1,6})?$/)
    .default("0.10"),
});
const env = Env.parse(process.env);

const data = new NonData({
  fleetUrl: env.NON_FLEET_URL.replace(/\/$/, ""),
  sepoliaRpcUrl: env.SEPOLIA_RPC_URL,
  hederaRpcUrl: env.HEDERA_TESTNET_RPC_URL,
  universalResolver: env.UNIVERSAL_RESOLVER as `0x${string}`,
  santaEpoch: env.SANTA_EPOCH_ADDRESS as `0x${string}`,
});

const signer =
  env.NON_BUYER_ACCOUNT_ID && env.NON_BUYER_PRIVATE_KEY
    ? hederaSigner(env.NON_BUYER_ACCOUNT_ID, env.NON_BUYER_PRIVATE_KEY, {
        keyType: env.NON_BUYER_KEY_TYPE,
        network: "hedera:testnet",
      })
    : undefined;

const server = createServer({
  data,
  pay: signer ? (url, maxAmount) => callElf({ url, signer, maxAmount }) : undefined,
  budgetUsdc: env.NON_BUDGET_USDC,
  maxPerCallUsdc: env.NON_MAX_PER_CALL_USDC,
});
await server.connect(new StdioServerTransport());
console.error(
  `naughtyornice MCP server on stdio (${signer ? `buyer ${env.NON_BUYER_ACCOUNT_ID}, budget ${env.NON_BUDGET_USDC} USDC` : "read-only: no buyer key"})`,
);

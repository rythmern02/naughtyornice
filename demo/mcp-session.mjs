// A real MCP client session against packages/mcp over stdio: list tools, read, verify, buy.
const SDK = new URL("../packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client", import.meta.url).href;
const { Client } = await import(`${SDK}/index.js`);
const { StdioClientTransport } = await import(`${SDK}/stdio.js`);

const env = { ...process.env };
env.NON_BUYER_ACCOUNT_ID = process.env.BUYER_ACCOUNT_ID;
env.NON_BUYER_PRIVATE_KEY = process.env.BUYER_PRIVATE_KEY;
env.NON_BUYER_KEY_TYPE = process.env.BUYER_KEY_TYPE ?? "ecdsa";
const transport = new StdioClientTransport({
  command: "node",
  args: [new URL("../packages/mcp/dist/main.js", import.meta.url).pathname],
  env,
  stderr: "ignore",
});
const client = new Client({ name: "any-agent", version: "1.0.0" });
await client.connect(transport);
const out = (s) => console.log(s);
const text = (r) => r.content.map((c) => c.text ?? "").join("\n");
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}\n  …` : s);

out(`● connected to ${client.getServerVersion().name} over stdio`);
const { tools } = await client.listTools();
out(`\n→ tools/list   (${tools.length} tools)`);
for (const t of tools) out(`  ${t.name.padEnd(18)} ${t.description.split(/[.:]/)[0]}`);

out(`\n→ tools/call list_elves`);
const elves = JSON.parse(text(await client.callTool({ name: "list_elves", arguments: {} })));
const list = Array.isArray(elves) ? elves : (elves.elves ?? []);
for (const e of list) out(`  ${String(e.name).padEnd(34)} ${String(e.service ?? "").padEnd(20)} ${e.priceUsdc ?? e.price ?? ""} USDC  ${e.verdict ?? e.lastVerdict ?? ""}`);

out(`\n→ tools/call get_verdict { epoch: 2 }`);
out(clip(text(await client.callTool({ name: "get_verdict", arguments: { epoch: 2 } })), 520));

out(`\n→ tools/call call_elf { name: "pepper", params: { token: "HBAR" } }`);
const bought = text(await client.callTool({ name: "call_elf", arguments: { name: "pepper", params: { token: "HBAR" } } }));
out(clip(bought, 900));
await client.close();

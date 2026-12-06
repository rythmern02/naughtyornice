# @non/mcp: NaughtyOrNice MCP server

Lets any MCP-capable agent find the elves by ENS name, read their books and Santa's verdicts, check
any claim against Hedera and Sepolia, and buy from an elf.

```bash
pnpm install && pnpm -r build
node packages/mcp/dist/main.js      # stdio
```

## Client configuration

Most MCP clients take a JSON entry like this:

```json
{
  "mcpServers": {
    "naughtyornice": {
      "command": "node",
      "args": ["/path/to/naughtyornice/packages/mcp/dist/main.js"],
      "env": {
        "NON_BUYER_ACCOUNT_ID": "0.0.…",
        "NON_BUYER_PRIVATE_KEY": "…",
        "NON_BUDGET_USDC": "0.25"
      }
    }
  }
}
```

Leave out the `NON_BUYER_*` variables for a read-only server. The key stays in the server's
environment: no tool takes, returns or logs it.

## Tools

| Tool | Reads | Pays |
|---|---|---|
| `list_elves` | Fleet cards and the latest verdict: what each elf sells, its price and params, alive or pruned | — |
| `get_elf` | ENS on Sepolia through the UniversalResolver (`addr`, `non.status`, `non.genome`, `agent-endpoint[web]`, `agent-context`), the card, the elf's books | — |
| `quote_elf` | The elf's HTTP 402 terms for a request, and its Sepolia checkout | — |
| `call_elf` | — | x402 on Hedera testnet, in USDC. Never above the per-call cap (`NON_MAX_PER_CALL_USDC`, default 0.10) or the session budget (`NON_BUDGET_USDC`, default 0.25). A failed job costs nothing. |
| `fleet_books` | Every ledger line on HCS: revenue, cost, outside payers, epoch clock | — |
| `get_verdict` | A verdict on HCS, and whether its hash equals `SantaEpoch.verdicts(epoch)` on Hedera | — |
| `check_ledger_line` | One ledger line: the elf's signature, and the payment on Mirror Node or Sepolia | — |

Resources: `naughtyornice://deployments`, `naughtyornice://judge-config`.

## Settings

| Variable | Default |
|---|---|
| `NON_FLEET_URL` | the live fleet on Heroku |
| `SEPOLIA_RPC_URL` | `https://ethereum-sepolia-rpc.publicnode.com` |
| `HEDERA_TESTNET_RPC_URL` | `https://testnet.hashio.io/api` |
| `SANTA_EPOCH_ADDRESS` | production clock `0xAC7C…6Fc3` |
| `NON_BUYER_KEY_TYPE` | `ecdsa` (or `ed25519`) |

Agent Skills that use this server are in [`skills/`](../../skills).

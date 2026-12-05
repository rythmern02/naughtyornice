#!/usr/bin/env bash
# Register <label>.eth on ENSv2 Sepolia through ETHRegistrar's commit-reveal flow.
# Payment is MockUSDC (open mint, test token). Every address and signature here comes from
# ensdomains/contracts-v2@5026725 contracts/deployments/sepolia/*.json, recorded in docs/ADDRESSES.md §6.
# Reads SEPOLIA_RPC_URL and SEPOLIA_DEPLOYER_PRIVATE_KEY from .env. Never prints the key.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a

LABEL="${1:-naughtyornice}"
DURATION="${DURATION:-31536000}" # 1 year
RPC="$SEPOLIA_RPC_URL"
REGISTRAR=0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3
MOCK_USDC=0x240b0316df57887dbbe58b586508b19e633a14aa
RESOLVER=0xdc4a563d00f5c3012b699794eb9e13a561be386f # PublicResolverV2 (parent name only; elves get their own PermissionedResolver in phase 4)
SUBREGISTRY=0x0000000000000000000000000000000000000000 # set in phase 4 to our UserRegistry proxy
REFERRER=0x0000000000000000000000000000000000000000000000000000000000000000
OWNER=$(cast wallet address --private-key "$SEPOLIA_DEPLOYER_PRIVATE_KEY")
send() { cast send --rpc-url "$RPC" --private-key "$SEPOLIA_DEPLOYER_PRIVATE_KEY" --json "$@" | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d["transactionHash"], "status", int(d["status"],16))'; }

[ "$(cast call $REGISTRAR 'isAvailable(string)(bool)' "$LABEL" --rpc-url "$RPC")" = "true" ] || { echo "$LABEL.eth is not available"; exit 1; }
read -r BASE PREMIUM < <(cast call $REGISTRAR 'getRegisterPrice(string,uint64,address)(uint256,uint256)' "$LABEL" "$DURATION" $MOCK_USDC --rpc-url "$RPC" | awk '{print $1}' | paste -sd' ' -)
TOTAL=$((BASE + PREMIUM))
echo "owner $OWNER  price $TOTAL MockUSDC atomic (6 dp)"

BAL=$(cast call $MOCK_USDC 'balanceOf(address)(uint256)' "$OWNER" --rpc-url "$RPC" | awk '{print $1}')
if [ "$BAL" -lt "$TOTAL" ]; then echo -n "mint MockUSDC: "; send $MOCK_USDC 'mint(address,uint256)' "$OWNER" "$TOTAL"; fi
echo -n "approve registrar: "; send $MOCK_USDC 'approve(address,uint256)' $REGISTRAR "$TOTAL"

SECRET=$(cast keccak "$(openssl rand -hex 32)")
COMMITMENT=$(cast call $REGISTRAR 'makeCommitment(string,address,bytes32,address,address,uint64,bytes32)(bytes32)' \
  "$LABEL" "$OWNER" "$SECRET" $SUBREGISTRY $RESOLVER "$DURATION" $REFERRER --rpc-url "$RPC")
echo -n "commit: "; send $REGISTRAR 'commit(bytes32)' "$COMMITMENT"
MIN_AGE=$(cast call $REGISTRAR 'MIN_COMMITMENT_AGE()(uint64)' --rpc-url "$RPC" | awk '{print $1}')
echo "waiting $((MIN_AGE + 15))s for the commitment to mature"
sleep $((MIN_AGE + 15))
echo -n "register: "; send $REGISTRAR 'register(string,address,bytes32,address,address,uint64,address,bytes32)' \
  "$LABEL" "$OWNER" "$SECRET" $SUBREGISTRY $RESOLVER "$DURATION" $MOCK_USDC $REFERRER
echo "available now: $(cast call $REGISTRAR 'isAvailable(string)(bool)' "$LABEL" --rpc-url "$RPC")"

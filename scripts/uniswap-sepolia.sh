#!/usr/bin/env bash
# Deploy the fleet's Uniswap v4 pieces on Sepolia (PRD § Uniswap spec):
#   1. ElfGateHook at a CREATE2 address whose low bits carry its hook flags (0x2AC0)
#   2. ElfCheckout; the hook trusts it, PositionManager and UniversalRouter 2.1.2 for msgSender()
#   3. the fleet settlement pool ETH/USDC (dynamic fee, tick spacing 60), seeded by Santa's
#      Sepolia treasury (the deployer, the hook's liquidity manager) through PositionManager
# Uses cast/forge with SEPOLIA_DEPLOYER_PRIVATE_KEY from .env. Prints no keys.
#   scripts/uniswap-sepolia.sh                                 # live Sepolia
#   RPC=http://127.0.0.1:8545 scripts/uniswap-sepolia.sh       # dry run on an anvil fork
# Pool size: LIQ (default 1.3e12, about 18.5 USDC + 0.0062 ETH around 3000 USDC/ETH).
set -euo pipefail
cd "$(dirname "$0")/.."
KEY=$(grep -E "^SEPOLIA_DEPLOYER_PRIVATE_KEY=" .env | cut -d= -f2-)
PK="0x${KEY#0x}"
RPC=${RPC:-$(grep -E "^SEPOLIA_RPC_URL=" .env | cut -d= -f2-)}
ME=$(cast wallet address --private-key "$PK")
# docs/ADDRESSES.md sections 8 and 12
PM=0xE03A1074c86CFeDd5C142C4F04F1a1536e203543
POSM=0x429ba70129df741B2Ca2a85BC3A2a3328e5c09b4
UR=0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3
PERMIT2=0x000000000022D473030F116dDEE9F6B43aC78BA3
USDC=0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238
REG=0x7555D9545A9B203Feef2FdDA8Ff835c080396C5D
CREATE2=0x4e59b44847b379578588920cA78FbF26c0B4956C
GENESIS=1796479722
EPOCH_SECONDS=21600
CAP=${CAP:-100000000}          # 100 USDC per elf per epoch
TICK=-196260                   # ~3000 USDC/ETH in raw units (3e-9), multiple of 60
LOWER=$((TICK - 6000)); UPPER=$((TICK + 6000))
LIQ=${LIQ:-1300000000000}
ZERO=0x0000000000000000000000000000000000000000
DYN=8388608                    # LPFeeLibrary.DYNAMIC_FEE_FLAG

send() {
  local out i
  for i in 1 2 3 4 5 6; do
    if out=$(cast send "$@" --rpc-url "$RPC" --private-key "$PK" 2>&1); then
      awk '/^status/ {s=$2} /^transactionHash/ {h=$2} END {print s, h; exit (s==1?0:1)}' <<<"$out"
      return
    fi
    grep -qiE "nonce too low|replacement transaction underpriced|already known" <<<"$out" || { echo "$out" | tail -1; return 1; }
    sleep 4
  done
  return 1
}
step() { local what=$1 r; shift; r=$(send "$@") || { echo "$what FAILED ($r)"; exit 1; }; echo "$what: $r"; }

echo "deployer $ME"
cd contracts
FOUNDRY_PROFILE=sepolia forge build -q
BYTECODE=$(jq -r .bytecode.object out/ElfGateHook.sol/ElfGateHook.json)
cd ..
ARGS=$(cast abi-encode "f(address,address,address,uint256,uint256,uint256,address,address)" \
  $PM $REG $USDC $GENESIS $EPOCH_SECONDS "$CAP" "$ME" "$ME")
INIT="${BYTECODE}${ARGS#0x}"
# HOOK=<address> resumes with an already-deployed hook
if [ -z "${HOOK:-}" ]; then
  MINED=$(cast create2 --deployer $CREATE2 --init-code "$INIT" --ends-with 2ac0 --case-sensitive 2>/dev/null || \
          cast create2 --deployer $CREATE2 --init-code "$INIT" --ends-with 2ac0)
  HOOK=$(awk '/^Address:/ {print $2}' <<<"$MINED")
  SALT=$(awk '/^Salt:/ {print $2}' <<<"$MINED")
  SALT_HEX=$(cast to-uint256 "$SALT")
  step "ElfGateHook $HOOK (salt $SALT)" $CREATE2 "${SALT_HEX}${INIT#0x}"
fi
[ "$(cast code "$HOOK" --rpc-url "$RPC")" != "0x" ] || { echo "hook not deployed"; exit 1; }

cd contracts
[ -n "${CHECKOUT:-}" ] || CHECKOUT=$(FOUNDRY_PROFILE=sepolia forge create src/sepolia/ElfCheckout.sol:ElfCheckout \
  --rpc-url "$RPC" --private-key "$PK" --broadcast --constructor-args $PM $REG $USDC "$ME" | awk '/Deployed to:/ {print $3}')
cd ..
echo "ElfCheckout $CHECKOUT"
for R in "$CHECKOUT" $POSM $UR; do
  step "trust router $R" "$HOOK" 'setTrustedRouter(address,bool)' "$R" true
done

KEYT="($ZERO,$USDC,$DYN,60,$HOOK)"
SQRT=$(node -e "console.log(BigInt(Math.floor(Math.sqrt(Math.pow(1.0001,$TICK))*2**96)).toString())")
step "initialize pool (sqrtPriceX96 $SQRT)" $PM 'initialize((address,address,uint24,int24,address),uint160)' "$KEYT" "$SQRT"
step "checkout route" "$CHECKOUT" 'setRoute((address,address,uint24,int24,address))' "$KEYT"

# seed liquidity through PositionManager: USDC -> Permit2 -> PositionManager; ETH as msg.value
MAX160=$(cast max-uint 160 2>/dev/null || echo 1461501637330902918203684832716283019655932542975)
step "USDC approve Permit2" $USDC 'approve(address,uint256)' $PERMIT2 "$(cast max-uint)"
step "Permit2 approve PositionManager" $PERMIT2 'approve(address,address,uint160,uint48)' $USDC $POSM "$MAX160" 281474976710655
ETH_MAX=${ETH_MAX:-7000000000000000}
USDC_MAX=${USDC_MAX:-19000000}
MINT=$(cast abi-encode "f((address,address,uint24,int24,address),int24,int24,uint256,uint128,uint128,address,bytes)" -- \
  "$KEYT" $LOWER $UPPER "$LIQ" "$ETH_MAX" "$USDC_MAX" "$ME" 0x)
SETTLE=$(cast abi-encode "f(address,address)" $ZERO $USDC)
SWEEP=$(cast abi-encode "f(address,address)" $ZERO "$ME")
UNLOCK=$(cast abi-encode "f(bytes,bytes[])" 0x020d14 "[$MINT,$SETTLE,$SWEEP]")
DEADLINE=$(( $(date +%s) + 1800 ))
step "mint position (L=$LIQ)" $POSM 'modifyLiquidities(bytes,uint256)' "$UNLOCK" $DEADLINE --value "$ETH_MAX"

POOL_ID=$(cast keccak "$(cast abi-encode 'f(address,address,uint24,int24,address)' $ZERO $USDC $DYN 60 "$HOOK")")
echo "done: ElfGateHook $HOOK, ElfCheckout $CHECKOUT, pool $POOL_ID"

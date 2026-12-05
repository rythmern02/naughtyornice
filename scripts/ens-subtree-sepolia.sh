#!/usr/bin/env bash
# Build the fleet's ENSv2 subtree on Sepolia under naughtyornice.eth (PRD § ENSv2 spec):
#   1. deploy SantaRegistrar (creates elves./graveyard. registries and the tombstone resolver)
#   2. give naughtyornice.eth a UserRegistry and hang elves. and graveyard. on it
#   3. deploy VerdictReceiver (CCIP, source = Hedera testnet) and make it the verdict source
#   4. register the genesis elves from fleet/elves.json with their genome hashes
# Uses cast/forge with SEPOLIA_DEPLOYER_PRIVATE_KEY from .env (the name owner). Prints no keys.
#   scripts/ens-subtree-sepolia.sh                 # live Sepolia (SEPOLIA_RPC_URL)
#   RPC=http://127.0.0.1:8545 scripts/ens-subtree-sepolia.sh   # dry run on an anvil fork
set -euo pipefail
cd "$(dirname "$0")/.."
KEY=$(grep -E "^SEPOLIA_DEPLOYER_PRIVATE_KEY=" .env | cut -d= -f2-)
PK="0x${KEY#0x}"
RPC=${RPC:-$(grep -E "^SEPOLIA_RPC_URL=" .env | cut -d= -f2-)}
ME=$(cast wallet address --private-key "$PK")
# docs/ADDRESSES.md sections 6 and 9
FACTORY=0xDa70306C98E97eCe36F997a21368e53298572991
USER_REGISTRY_IMPL=0x0822d199699f0a9D378617817a1439663234a126
RESOLVER_IMPL=0x115eb53F0c60696633855F90b138178Fb40b2b2C
ETH_REGISTRY=0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4
CCIP_ROUTER=0x0BF3dE8c5D3e8A2B34D2BEeB17ABfCeBaf363A59
HEDERA_SELECTOR=222782988166878823
ROOT=naughtyornice
dns() { # dns a b c -> DNS wire format hex
  local out=""
  for l in "$@"; do out+=$(printf '%02x' ${#l})$(printf '%s' "$l" | xxd -p | tr -d '\n'); done
  echo "0x${out}00"
}
# Public RPCs are load-balanced: a node may lag one block and report a stale nonce. Retry those.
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
step() { # step <what> <cast send args...>: print the tx, stop the script on any failure
  local what=$1 r; shift
  r=$(send "$@") || { echo "$what FAILED ($r)"; exit 1; }
  echo "$what: $r"
}

echo "deployer $ME"
cd contracts
# REG=<address> resumes with an already-deployed SantaRegistrar
[ -n "${REG:-}" ] || REG=$(FOUNDRY_PROFILE=sepolia forge create src/sepolia/SantaRegistrar.sol:SantaRegistrar --rpc-url "$RPC" \
  --private-key "$PK" --broadcast --constructor-args $FACTORY $USER_REGISTRY_IMPL $RESOLVER_IMPL \
  "$(dns elves $ROOT eth)" "$(dns graveyard $ROOT eth)" "$ME" "$ME" | awk '/Deployed to:/ {print $3}')
cd ..
ELVES=$(cast call "$REG" "elves()(address)" --rpc-url "$RPC")
GRAVE=$(cast call "$REG" "graveyard()(address)" --rpc-url "$RPC")
echo "SantaRegistrar $REG  elves $ELVES  graveyard $GRAVE"

# root registry for naughtyornice.eth, owned by the deployer
SALT=$(cast to-dec "$(cast keccak "naughtyornice.eth fleet root v1")")
ROOTREG=$(cast call $FACTORY "predictProxyAddress(address,uint256)(address)" "$ME" "$SALT" --rpc-url "$RPC")
ROLES=$(( (1<<0) | (1<<12) | (1<<16) | (1<<20) | (1<<24) ))
INIT=$(cast calldata "initialize((address,uint256)[])" "[($ME,$ROLES)]")
step "root registry $ROOTREG" $FACTORY 'deployProxy(address,uint256,bytes)' $USER_REGISTRY_IMPL "$SALT" "$INIT"
step "naughtyornice.eth -> root registry" $ETH_REGISTRY 'setSubregistry(uint256,address)' "$(cast keccak $ROOT)" "$ROOTREG"
EXP=$(( $(date +%s) + 330 * 86400 ))
step "elves." "$ROOTREG" 'register(string,address,address,address,uint256,uint64)' elves "$ME" "$ELVES" 0x0000000000000000000000000000000000000000 0 $EXP
step "graveyard." "$ROOTREG" 'register(string,address,address,address,uint256,uint64)' graveyard "$ME" "$GRAVE" 0x0000000000000000000000000000000000000000 0 $EXP
step "parents" "$REG" 'setParents(address,string,string)' "$ROOTREG" elves graveyard

cd contracts
RCV=$(FOUNDRY_PROFILE=sepolia forge create src/sepolia/VerdictReceiver.sol:VerdictReceiver --rpc-url "$RPC" \
  --private-key "$PK" --broadcast --constructor-args $CCIP_ROUTER $HEDERA_SELECTOR "$REG" "$ME" | awk '/Deployed to:/ {print $3}')
cd ..
step "VerdictReceiver $RCV" "$REG" 'setVerdictSource(address)' "$RCV"

# genesis: label, EVM alias of the Hedera account, genome hash (same values as ElfRegistry on Hedera)
( cd packages/judge && node --input-type=module -e '
import { readFileSync } from "node:fs";
import { genomeHash, Genome } from "@non/shared";
for (const e of JSON.parse(readFileSync("../../fleet/elves.json", "utf8"))) {
  const label = e.name.split(".")[0];
  const g = Genome.parse(JSON.parse(readFileSync(`../../fleet/genomes/${label}.json`, "utf8")));
  const a = await (await fetch(`https://testnet.mirrornode.hedera.com/api/v1/accounts/${e.hederaAccountId}`)).json();
  console.log(label, a.evm_address, genomeHash(g));
}' ) | while read -r LABEL EVM GH; do
  step "genesis $LABEL" "$REG" 'registerGenesis((string,address,bytes32,string))' "($LABEL,$EVM,$GH,\"\")"
done
echo "done: SantaRegistrar $REG, root registry $ROOTREG, VerdictReceiver $RCV"

// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {VerdictActions} from "../../src/common/Ccip.sol";
import {ElfCheckout, IElfDirectory} from "../../src/sepolia/ElfCheckout.sol";
import {ElfGateHook, IFleetRegistry} from "../../src/sepolia/ElfGateHook.sol";
import {SantaRegistrar} from "../../src/sepolia/SantaRegistrar.sol";

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}

/// Settles whatever the PoolManager says this contract owes, takes what it is owed.
abstract contract Settler {
    IPoolManager internal immutable pm;

    constructor(IPoolManager pm_) {
        pm = pm_;
    }

    function _settle(Currency c, int128 delta, address to) internal {
        if (delta < 0) {
            uint256 owe = uint256(uint128(-delta));
            if (c.isAddressZero()) {
                pm.settle{value: owe}();
            } else {
                pm.sync(c);
                IERC20(Currency.unwrap(c)).transfer(address(pm), owe);
                pm.settle();
            }
        } else if (delta > 0) {
            pm.take(c, to, uint256(uint128(delta)));
        }
    }

    receive() external payable {}
}

/// Stand-in for Santa's Sepolia treasury in the fork: adds liquidity directly.
contract LiquidityHelper is Settler, IUnlockCallback {
    constructor(IPoolManager pm_) Settler(pm_) {}

    function add(PoolKey memory key, int24 lower, int24 upper, int256 liquidity) external {
        pm.unlock(abi.encode(key, lower, upper, liquidity));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, int24 lower, int24 upper, int256 liquidity) =
            abi.decode(data, (PoolKey, int24, int24, int256));
        (BalanceDelta d,) =
            pm.modifyLiquidity(key, ModifyLiquidityParams(lower, upper, liquidity, bytes32(0)), "");
        _settle(key.currency0, d.amount0(), address(this));
        _settle(key.currency1, d.amount1(), address(this));
        return "";
    }
}

/// An arbitrary router the hook does not trust: swaps for whoever calls it.
contract PlainRouter is Settler, IUnlockCallback {
    constructor(IPoolManager pm_) Settler(pm_) {}

    function swapExactIn(PoolKey memory key, bool zeroForOne, uint256 amountIn) external payable {
        pm.unlock(abi.encode(key, zeroForOne, amountIn, msg.sender));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, bool zeroForOne, uint256 amountIn, address to) =
            abi.decode(data, (PoolKey, bool, uint256, address));
        BalanceDelta d = pm.swap(
            key,
            SwapParams(
                zeroForOne,
                -int256(amountIn),
                zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            ),
            ""
        );
        _settle(key.currency0, d.amount0(), to);
        _settle(key.currency1, d.amount1(), to);
        return "";
    }
}

/// Phase 5 exit gate on a Sepolia fork against the live Uniswap v4 PoolManager, Sepolia USDC and
/// the live SantaRegistrar with its six genesis elves (docs/ADDRESSES.md s8, s12):
/// pay-in-any-token works, and a pruned elf's swap reverts.
///   FOUNDRY_PROFILE=sepolia forge test --match-path test/fork/Uniswap.fork.t.sol \
///     --fork-url $SEPOLIA_RPC_URL --fork-block-number <recent>
contract UniswapForkTest is Test {
    IPoolManager constant PM = IPoolManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
    address constant USDC = 0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238;
    SantaRegistrar constant REG = SantaRegistrar(0x7555D9545A9B203Feef2FdDA8Ff835c080396C5D);
    uint160 constant FLAGS = uint160(
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_ADD_LIQUIDITY_FLAG
            | Hooks.BEFORE_REMOVE_LIQUIDITY_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG
    );
    /// ~3000 USDC per ETH (raw units: 3e-9), on a tick-spacing-60 boundary.
    int24 constant TICK = -196_260;

    ElfGateHook hook;
    ElfCheckout checkout;
    LiquidityHelper lp;
    PlainRouter router;
    PoolKey key;
    address admin = makeAddr("admin");
    address buyer = makeAddr("buyer");
    address tinsel;

    function setUp() public {
        (tinsel,,,) = REG.elfOf(keccak256("tinsel"));
        lp = new LiquidityHelper(PM);
        router = new PlainRouter(PM);
        address hookAddr = address(uint160(0x4444 << 144) | FLAGS);
        deployCodeTo(
            "ElfGateHook.sol:ElfGateHook",
            abi.encode(
                PM,
                IFleetRegistry(address(REG)),
                Currency.wrap(USDC),
                REG_GENESIS,
                uint256(21_600),
                uint256(100e6),
                admin,
                address(lp)
            ),
            hookAddr
        );
        hook = ElfGateHook(hookAddr);
        checkout = new ElfCheckout(PM, IElfDirectory(address(REG)), Currency.wrap(USDC), admin);
        vm.prank(admin);
        hook.setTrustedRouter(address(checkout), true);

        key = PoolKey(
            Currency.wrap(address(0)),
            Currency.wrap(USDC),
            LPFeeLibrary.DYNAMIC_FEE_FLAG,
            60,
            IHooks(hookAddr)
        );
        PM.initialize(key, TickMath.getSqrtPriceAtTick(TICK));
        deal(USDC, address(lp), 10_000e6);
        vm.deal(address(lp), 10 ether);
        lp.add(key, TICK - 6000, TICK + 6000, 1e14);
        vm.prank(admin);
        checkout.setRoute(key);
    }

    uint256 constant REG_GENESIS = 1_796_479_722;

    function _prune(string memory label) internal {
        VerdictActions.Prune[] memory p = new VerdictActions.Prune[](1);
        p[0] = VerdictActions.Prune(label, '{"reason":"fork test"}');
        vm.prank(REG.verdictSource());
        REG.applyVerdict(
            99,
            keccak256("fork verdict"),
            p,
            new VerdictActions.Birth[](0),
            new VerdictActions.StatusUpdate[](0)
        );
    }

    /// Set an elf's verdict word, so fee tests do not depend on the live verdict (which moves on
    /// every bridged epoch).
    function _setStatus(string memory label, string memory verdict) internal {
        VerdictActions.StatusUpdate[] memory s = new VerdictActions.StatusUpdate[](1);
        s[0] = VerdictActions.StatusUpdate(label, verdict);
        vm.prank(REG.verdictSource());
        REG.applyVerdict(
            99,
            keccak256("fork verdict"),
            new VerdictActions.Prune[](0),
            new VerdictActions.Birth[](0),
            s
        );
    }

    /// The PoolManager wraps a hook's revert: WrappedError(hook, callback, reason, HookCallFailed).
    function _hookRevert(bytes4 callback, bytes memory reason)
        internal
        view
        returns (bytes memory)
    {
        return abi.encodeWithSelector(
            CustomRevert.WrappedError.selector,
            address(hook),
            callback,
            reason,
            abi.encodeWithSelector(Hooks.HookCallFailed.selector)
        );
    }

    function test_payInEth_elfReceivesUsdc() public {
        assertEq(Currency.unwrap(checkout.assetFor("tinsel", Currency.wrap(address(0)))), USDC);
        vm.deal(buyer, 1 ether);
        uint256 before = IERC20(USDC).balanceOf(tinsel);
        vm.prank(buyer, buyer);
        uint256 out = checkout.pay{value: 0.001 ether}(
            "tinsel", Currency.wrap(address(0)), 0.001 ether, 2e6, "order-1"
        );
        assertEq(IERC20(USDC).balanceOf(tinsel) - before, out);
        // ~3 USDC at 3000/ETH, minus the 0.30% outside-trader fee
        assertGt(out, 2.9e6);
        assertLt(out, 3.0e6);
    }

    function test_payInUsdc_isDirect() public {
        deal(USDC, buyer, 5e6);
        vm.startPrank(buyer, buyer);
        IERC20(USDC).approve(address(checkout), 5e6);
        uint256 out = checkout.pay("tinsel", Currency.wrap(USDC), 5e6, 5e6, "order-2");
        vm.stopPrank();
        assertEq(out, 5e6);
        assertEq(IERC20(USDC).balanceOf(buyer), 0);
    }

    function test_outsiderSwapsFreely() public {
        vm.deal(buyer, 1 ether);
        vm.prank(buyer, buyer);
        router.swapExactIn{value: 0.01 ether}(key, true, 0.01 ether);
        assertGt(IERC20(USDC).balanceOf(buyer), 29e6);
    }

    function test_elfSwap_newbornFeeAndReceipt() public {
        _setStatus("tinsel", "NEWBORN");
        uint256 before = IERC20(USDC).balanceOf(tinsel);
        // what an outsider gets for the same swap from the same pool state (0.30% fee)
        uint256 snap = vm.snapshotState();
        vm.deal(buyer, 1 ether);
        vm.prank(buyer, buyer);
        router.swapExactIn{value: 0.001 ether}(key, true, 0.001 ether);
        uint256 outsider = IERC20(USDC).balanceOf(buyer);
        vm.revertToState(snap);

        vm.deal(tinsel, 1 ether);
        vm.expectEmit(false, true, true, false, address(hook));
        emit ElfGateHook.GatedSwap(key.toId(), tinsel, hook.currentEpoch(), "", 0, 0, 0);
        vm.prank(tinsel, tinsel);
        router.swapExactIn{value: 0.001 ether}(key, true, 0.001 ether);
        uint256 got = IERC20(USDC).balanceOf(tinsel) - before;
        // NEWBORN pays 1% instead of 0.30%: about 0.7% less than the outsider
        assertLt(got, outsider);
        uint256 expected = uint256(990_000) * 1e6 / 997_000; // (1 - 1%) / (1 - 0.30%)
        assertApproxEqRel(got * 1e6 / outsider, expected, 1e15);
        assertEq(hook.moved(hook.currentEpoch(), tinsel), got);
    }

    function test_prunedElfSwapReverts() public {
        _prune("tinsel");
        vm.deal(tinsel, 1 ether);
        vm.prank(tinsel, tinsel);
        vm.expectRevert(
            _hookRevert(
                IHooks.beforeSwap.selector,
                abi.encodeWithSelector(ElfGateHook.ElfPruned.selector, tinsel)
            )
        );
        router.swapExactIn{value: 0.001 ether}(key, true, 0.001 ether);
        // nor can it be paid
        vm.deal(buyer, 1 ether);
        vm.prank(buyer, buyer);
        vm.expectRevert(abi.encodeWithSelector(ElfCheckout.ElfNotAlive.selector, "tinsel"));
        checkout.pay{value: 0.001 ether}("tinsel", Currency.wrap(address(0)), 0.001 ether, 0, "x");
    }

    function test_prunedElfBuyingThroughCheckoutReverts() public {
        _prune("tinsel");
        vm.deal(tinsel, 1 ether);
        // tinsel pays another elf: the hook sees tinsel through ElfCheckout.msgSender()
        vm.prank(tinsel, buyer);
        vm.expectRevert(
            _hookRevert(
                IHooks.beforeSwap.selector,
                abi.encodeWithSelector(ElfGateHook.ElfPruned.selector, tinsel)
            )
        );
        checkout.pay{value: 0.001 ether}("holly", Currency.wrap(address(0)), 0.001 ether, 0, "x");
    }

    function test_capPerEpoch() public {
        vm.deal(tinsel, 10 ether);
        vm.startPrank(tinsel, tinsel);
        router.swapExactIn{value: 0.03 ether}(key, true, 0.03 ether); // ~89 USDC
        vm.expectPartialRevert(CustomRevert.WrappedError.selector);
        router.swapExactIn{value: 0.01 ether}(key, true, 0.01 ether); // would pass 100
        vm.stopPrank();
    }

    function test_onlyManagerAddsLiquidity() public {
        LiquidityHelper other = new LiquidityHelper(PM);
        deal(USDC, address(other), 1000e6);
        vm.deal(address(other), 1 ether);
        vm.expectRevert(
            _hookRevert(
                IHooks.beforeAddLiquidity.selector,
                abi.encodeWithSelector(ElfGateHook.NotLiquidityManager.selector, address(other))
            )
        );
        other.add(key, TICK - 600, TICK + 600, 1e12);
    }

    function test_staticFeePoolRejected() public {
        PoolKey memory k = key;
        k.fee = 3000;
        vm.expectRevert(
            _hookRevert(
                IHooks.beforeInitialize.selector,
                abi.encodeWithSelector(ElfGateHook.BadPool.selector)
            )
        );
        PM.initialize(k, TickMath.getSqrtPriceAtTick(TICK));
    }
}

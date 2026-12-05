// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {LPFeeLibrary} from "@uniswap/v4-core/src/libraries/LPFeeLibrary.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {
    BeforeSwapDelta,
    BeforeSwapDeltaLibrary
} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {ModifyLiquidityParams, SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IMsgSender} from "v4-periphery/src/interfaces/IMsgSender.sol";

/// The parts of SantaRegistrar the hook reads (contracts/src/sepolia/SantaRegistrar.sol).
interface IFleetRegistry {
    function labelOfAccount(address account) external view returns (bytes32);
    function elfOf(bytes32 labelHash)
        external
        view
        returns (address account, address resolver, uint8 status, string memory verdict);
}

/// @title ElfGateHook: Uniswap v4 hook on the fleet settlement pool (PRD § Uniswap spec, part 2).
/// @notice Outside traders swap at the base fee with no other rule. For a fleet address (an elf
/// registered in SantaRegistrar):
///   beforeSwap  - a pruned elf reverts; NICE elves pay a lower fee, NEWBORN elves a higher one;
///   afterSwap   - enforces a per-epoch cap on the settlement currency moved and emits GatedSwap,
///                 which the elf's runtime turns into a COST line;
///   liquidity   - only `liquidityManager` (Santa's Sepolia treasury) may add or remove liquidity.
/// Who is swapping: routers that implement IMsgSender (UniversalRouter, PositionManager,
/// ElfCheckout) are asked for the original caller once the admin trusts them; tx.origin is checked
/// as well, so an elf cannot get round the gate by calling through an untrusted router.
contract ElfGateHook is IHooks {
    using PoolIdLibrary for PoolKey;
    using BalanceDeltaLibrary for BalanceDelta;

    uint8 internal constant STATUS_NONE = 0;
    uint8 internal constant STATUS_PRUNED = 2;

    /// LP fees in hundredths of a bip (3000 = 0.30%).
    uint24 public constant BASE_FEE = 3000;
    uint24 public constant NICE_FEE = 500;
    uint24 public constant NEWBORN_FEE = 10_000;

    IPoolManager public immutable poolManager;
    IFleetRegistry public immutable registry;
    /// The currency every fleet pool settles in (Sepolia USDC); caps are counted in it.
    Currency public immutable settlement;
    /// Same epoch clock as SantaEpoch on Hedera (docs/ADDRESSES.md, production clock).
    uint256 public immutable genesis;
    uint256 public immutable epochSeconds;
    /// Most settlement currency one elf may move through fleet pools per epoch (atomic units).
    uint256 public immutable capPerEpoch;
    address public immutable admin;

    address public liquidityManager;
    mapping(address router => bool) public trustedRouter;
    mapping(uint256 epoch => mapping(address elf => uint256)) public moved;

    event GatedSwap(
        PoolId indexed poolId,
        address indexed elf,
        uint256 indexed epoch,
        string verdict,
        int128 amount0,
        int128 amount1,
        uint24 fee
    );
    event RouterTrusted(address router, bool trusted);
    event LiquidityManagerSet(address manager);

    error NotPoolManager();
    error NotAdmin();
    error ElfPruned(address elf);
    error CapExceeded(address elf, uint256 epoch, uint256 moved, uint256 cap);
    error NotLiquidityManager(address actor);
    error BadPool();
    error HookNotImplemented();

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        _;
    }

    constructor(
        IPoolManager poolManager_,
        IFleetRegistry registry_,
        Currency settlement_,
        uint256 genesis_,
        uint256 epochSeconds_,
        uint256 capPerEpoch_,
        address admin_,
        address liquidityManager_
    ) {
        poolManager = poolManager_;
        registry = registry_;
        settlement = settlement_;
        genesis = genesis_;
        epochSeconds = epochSeconds_;
        capPerEpoch = capPerEpoch_;
        admin = admin_;
        liquidityManager = liquidityManager_;
        Hooks.validateHookPermissions(IHooks(address(this)), permissions());
    }

    function permissions() public pure returns (Hooks.Permissions memory p) {
        p.beforeInitialize = true;
        p.beforeAddLiquidity = true;
        p.beforeRemoveLiquidity = true;
        p.beforeSwap = true;
        p.afterSwap = true;
    }

    // ---------------------------------------------------------------- admin

    function setTrustedRouter(address router, bool trusted) external {
        if (msg.sender != admin) revert NotAdmin();
        trustedRouter[router] = trusted;
        emit RouterTrusted(router, trusted);
    }

    function setLiquidityManager(address manager) external {
        if (msg.sender != admin) revert NotAdmin();
        liquidityManager = manager;
        emit LiquidityManagerSet(manager);
    }

    // ---------------------------------------------------------------- views

    function currentEpoch() public view returns (uint256) {
        return block.timestamp < genesis ? 0 : (block.timestamp - genesis) / epochSeconds;
    }

    /// The fleet account behind a swap, or address(0) for an outside trader.
    function fleetActor(address sender) public view returns (address elf, string memory verdict) {
        address actor = trustedRouter[sender] ? IMsgSender(sender).msgSender() : sender;
        uint8 status;
        (status, verdict) = _status(actor);
        if (status != STATUS_NONE) return (actor, verdict);
        (status, verdict) = _status(tx.origin);
        if (status != STATUS_NONE) return (tx.origin, verdict);
        return (address(0), "");
    }

    /// The LP fee a swap by `sender` pays.
    function feeFor(string memory verdict, bool isFleet) public pure returns (uint24) {
        if (!isFleet) return BASE_FEE;
        bytes32 v = keccak256(bytes(verdict));
        if (v == keccak256("NICE")) return NICE_FEE;
        if (v == keccak256("NEWBORN")) return NEWBORN_FEE;
        return BASE_FEE;
    }

    // ---------------------------------------------------------------- hooks

    /// Fleet pools must use dynamic fees and settle in the settlement currency.
    function beforeInitialize(address, PoolKey calldata key, uint160)
        external
        view
        onlyPoolManager
        returns (bytes4)
    {
        if (
            key.fee != LPFeeLibrary.DYNAMIC_FEE_FLAG
                || !(key.currency0 == settlement || key.currency1 == settlement)
        ) revert BadPool();
        return IHooks.beforeInitialize.selector;
    }

    function beforeAddLiquidity(
        address sender,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        bytes calldata
    ) external view onlyPoolManager returns (bytes4) {
        _requireLiquidityManager(sender);
        return IHooks.beforeAddLiquidity.selector;
    }

    function beforeRemoveLiquidity(
        address sender,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        bytes calldata
    ) external view onlyPoolManager returns (bytes4) {
        _requireLiquidityManager(sender);
        return IHooks.beforeRemoveLiquidity.selector;
    }

    function beforeSwap(address sender, PoolKey calldata, SwapParams calldata, bytes calldata)
        external
        view
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        (address elf, string memory verdict) = fleetActor(sender);
        if (elf != address(0) && _isPruned(elf)) revert ElfPruned(elf);
        uint24 fee = feeFor(verdict, elf != address(0));
        return (
            IHooks.beforeSwap.selector,
            BeforeSwapDeltaLibrary.ZERO_DELTA,
            fee | LPFeeLibrary.OVERRIDE_FEE_FLAG
        );
    }

    function afterSwap(
        address sender,
        PoolKey calldata key,
        SwapParams calldata,
        BalanceDelta delta,
        bytes calldata
    ) external onlyPoolManager returns (bytes4, int128) {
        (address elf, string memory verdict) = fleetActor(sender);
        if (elf != address(0)) _record(key, delta, elf, verdict);
        return (IHooks.afterSwap.selector, 0);
    }

    // Not enabled in the hook address flags; the PoolManager never calls these.
    function afterInitialize(address, PoolKey calldata, uint160, int24)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    // ---------------------------------------------------------------- internals

    function _status(address account) internal view returns (uint8 status, string memory verdict) {
        if (account == address(0)) return (STATUS_NONE, "");
        bytes32 h = registry.labelOfAccount(account);
        if (h == bytes32(0)) return (STATUS_NONE, "");
        (,, status, verdict) = registry.elfOf(h);
    }

    function _isPruned(address elf) internal view returns (bool) {
        (uint8 status,) = _status(elf);
        return status == STATUS_PRUNED;
    }

    /// Count the settlement currency an elf moved this epoch and emit its swap receipt.
    function _record(PoolKey calldata key, BalanceDelta delta, address elf, string memory verdict)
        internal
    {
        int128 s = key.currency0 == settlement ? delta.amount0() : delta.amount1();
        uint256 epoch = currentEpoch();
        uint256 total = moved[epoch][elf] + uint256(uint128(s < 0 ? -s : s));
        if (total > capPerEpoch) revert CapExceeded(elf, epoch, total, capPerEpoch);
        moved[epoch][elf] = total;
        emit GatedSwap(
            key.toId(), elf, epoch, verdict, delta.amount0(), delta.amount1(), feeFor(verdict, true)
        );
    }

    function _requireLiquidityManager(address sender) internal view {
        address actor = trustedRouter[sender] ? IMsgSender(sender).msgSender() : sender;
        if (actor != liquidityManager) revert NotLiquidityManager(actor);
    }
}

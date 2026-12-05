// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {SwapParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {IMsgSender} from "v4-periphery/src/interfaces/IMsgSender.sol";

interface IElfDirectory {
    function elfOf(bytes32 labelHash)
        external
        view
        returns (address account, address resolver, uint8 status, string memory verdict);
    function elfName(string calldata label) external view returns (bytes memory);
}

interface IExtendedResolver {
    function resolve(bytes calldata name, bytes calldata data) external view returns (bytes memory);
}

interface IDataResolver {
    function data(bytes32 node, string calldata key) external view returns (bytes memory);
}

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title ElfCheckout: pay an elf in any token (PRD § Uniswap spec, part 1).
/// @notice Reads the elf's ENSIP-31 `payment-preference` from its ENSv2 resolver, swaps the buyer's
/// token into that asset through a Uniswap v4 pool in the same transaction, and pays the elf.
/// The elf's runtime watches `Paid` and writes the REVENUE line to HCS.
///
/// Asset choice: the first ERC-7930 entry in the preference on Sepolia (eip155:11155111) is used if
/// it is the settlement currency or the buyer's own token; otherwise the elf is paid in the
/// settlement currency (Sepolia USDC). Genesis genomes prefer Hedera USDC only, so they get Sepolia
/// USDC here (docs/DEVIATIONS.md). A pruned elf cannot be paid.
contract ElfCheckout is IUnlockCallback, IMsgSender {
    using BalanceDeltaLibrary for BalanceDelta;

    uint8 internal constant STATUS_ALIVE = 1;
    string public constant KEY_PAYMENT = "payment-preference";
    /// ERC-7930 chain reference for Ethereum Sepolia: eip155 (0x0000), 11155111 = 0xaa36a7.
    bytes3 internal constant SEPOLIA_REF = 0xaa36a7;

    IPoolManager public immutable poolManager;
    IElfDirectory public immutable registrar;
    Currency public immutable settlement;
    address public immutable admin;

    /// Pool used to swap a -> b, set by the admin for both directions.
    mapping(bytes32 pair => PoolKey) internal routes;
    address transient payer;

    event Paid(
        string label,
        address indexed elf,
        address indexed payer,
        Currency tokenIn,
        uint256 amountIn,
        Currency tokenOut,
        uint256 amountOut,
        bytes32 indexed ref
    );
    event RouteSet(Currency currency0, Currency currency1, bytes32 poolId);

    error NotAdmin();
    error NotPoolManager();
    error ElfNotAlive(string label);
    error NoRoute(Currency tokenIn, Currency tokenOut);
    error BadValue();
    error PartialFill(uint256 wanted, uint256 used);
    error TooLittleReceived(uint256 got, uint256 minOut);
    error TransferFailed();

    constructor(
        IPoolManager poolManager_,
        IElfDirectory registrar_,
        Currency settlement_,
        address admin_
    ) {
        poolManager = poolManager_;
        registrar = registrar_;
        settlement = settlement_;
        admin = admin_;
    }

    function setRoute(PoolKey calldata key) external {
        if (msg.sender != admin) revert NotAdmin();
        routes[_pair(key.currency0, key.currency1)] = key;
        routes[_pair(key.currency1, key.currency0)] = key;
        emit RouteSet(key.currency0, key.currency1, keccak256(abi.encode(key)));
    }

    function route(Currency a, Currency b) external view returns (PoolKey memory) {
        return routes[_pair(a, b)];
    }

    /// The original caller of the swap in progress (for ElfGateHook).
    function msgSender() external view returns (address) {
        return payer;
    }

    /// The asset `label` is paid in when the buyer offers `tokenIn`.
    function assetFor(string calldata label, Currency tokenIn) public view returns (Currency) {
        (, address resolver,,) = registrar.elfOf(keccak256(bytes(label)));
        (bool found, address pref) = _sepoliaPreference(label, resolver);
        Currency p = Currency.wrap(pref);
        if (found && (p == settlement || p == tokenIn)) return p;
        return settlement;
    }

    /// Pay elf `label` `amountIn` of `tokenIn` (address(0) = ETH), delivered as its preferred asset.
    /// @param minOut least amount of the delivered asset the elf must receive
    /// @param ref the buyer's order reference, echoed in `Paid` so the elf can match the request
    function pay(
        string calldata label,
        Currency tokenIn,
        uint256 amountIn,
        uint256 minOut,
        bytes32 ref
    ) external payable returns (uint256 amountOut) {
        (address elf,, uint8 status,) = registrar.elfOf(keccak256(bytes(label)));
        if (status != STATUS_ALIVE) revert ElfNotAlive(label);
        if (tokenIn.isAddressZero() ? msg.value != amountIn : msg.value != 0) revert BadValue();
        Currency tokenOut = assetFor(label, tokenIn);

        if (tokenOut == tokenIn) {
            amountOut = amountIn;
            if (tokenIn.isAddressZero()) _sendEth(elf, amountIn);
            else _transferFrom(tokenIn, msg.sender, elf, amountIn);
        } else {
            PoolKey memory key = routes[_pair(tokenIn, tokenOut)];
            if (address(key.hooks) == address(0) && key.tickSpacing == 0) {
                revert NoRoute(tokenIn, tokenOut);
            }
            if (!tokenIn.isAddressZero()) {
                _transferFrom(tokenIn, msg.sender, address(this), amountIn);
            }
            payer = msg.sender;
            amountOut = abi.decode(
                poolManager.unlock(abi.encode(key, tokenIn == key.currency0, amountIn, elf)),
                (uint256)
            );
            payer = address(0);
        }
        if (amountOut < minOut) revert TooLittleReceived(amountOut, minOut);
        emit Paid(label, elf, msg.sender, tokenIn, amountIn, tokenOut, amountOut, ref);
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (PoolKey memory key, bool zeroForOne, uint256 amountIn, address elf) =
            abi.decode(data, (PoolKey, bool, uint256, address));
        BalanceDelta d = poolManager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(amountIn),
                sqrtPriceLimitX96: zeroForOne
                    ? TickMath.MIN_SQRT_PRICE + 1
                    : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        (int128 dIn, int128 dOut) =
            zeroForOne ? (d.amount0(), d.amount1()) : (d.amount1(), d.amount0());
        uint256 used = uint256(uint128(-dIn));
        if (used != amountIn) revert PartialFill(amountIn, used);
        (Currency cIn, Currency cOut) =
            zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        if (cIn.isAddressZero()) {
            poolManager.settle{value: amountIn}();
        } else {
            poolManager.sync(cIn);
            _transfer(cIn, address(poolManager), amountIn);
            poolManager.settle();
        }
        uint256 out = uint256(uint128(dOut));
        poolManager.take(cOut, elf, out);
        return abi.encode(out);
    }

    // ---------------------------------------------------------------- internals

    function _pair(Currency a, Currency b) internal pure returns (bytes32) {
        return keccak256(abi.encode(a, b));
    }

    /// First eip155:11155111 address in the elf's ENSIP-31 value (concatenated ERC-7930 entries:
    /// version(2) chainType(2) refLen(1) ref addrLen(1) addr).
    function _sepoliaPreference(string calldata label, address resolver)
        internal
        view
        returns (bool, address)
    {
        bytes memory name = registrar.elfName(label);
        bytes memory call = abi.encodeCall(IDataResolver.data, (_namehash(name, 0), KEY_PAYMENT));
        (bool ok, bytes memory ret) =
            resolver.staticcall(abi.encodeCall(IExtendedResolver.resolve, (name, call)));
        if (!ok) return (false, address(0));
        bytes memory v = abi.decode(abi.decode(ret, (bytes)), (bytes));
        uint256 i;
        while (i + 6 <= v.length) {
            uint256 refLen = uint8(v[i + 4]);
            uint256 addrAt = i + 5 + refLen;
            if (addrAt >= v.length) break;
            uint256 addrLen = uint8(v[addrAt]);
            if (addrAt + 1 + addrLen > v.length) break;
            if (
                v[i + 2] == 0 && v[i + 3] == 0 && refLen == 3 && addrLen == 20
                    && bytes3(_slice(v, i + 5, 3)) == SEPOLIA_REF
            ) {
                return (true, address(bytes20(_slice(v, addrAt + 1, 20))));
            }
            i = addrAt + 1 + addrLen;
        }
        return (false, address(0));
    }

    function _slice(bytes memory b, uint256 from, uint256 len) internal pure returns (bytes32 w) {
        bytes memory out = new bytes(len);
        for (uint256 j; j < len; ++j) {
            out[j] = b[from + j];
        }
        assembly {
            w := mload(add(out, 32))
        }
    }

    /// ENS namehash of a DNS-encoded name.
    function _namehash(bytes memory name, uint256 at) internal pure returns (bytes32) {
        uint256 len = uint8(name[at]);
        if (len == 0) return bytes32(0);
        bytes memory label = new bytes(len);
        for (uint256 j; j < len; ++j) {
            label[j] = name[at + 1 + j];
        }
        return keccak256(abi.encodePacked(_namehash(name, at + 1 + len), keccak256(label)));
    }

    function _transfer(Currency c, address to, uint256 amount) internal {
        (bool ok, bytes memory r) =
            Currency.unwrap(c).call(abi.encodeCall(IERC20Min.transfer, (to, amount)));
        if (!ok || (r.length != 0 && !abi.decode(r, (bool)))) revert TransferFailed();
    }

    function _transferFrom(Currency c, address from, address to, uint256 amount) internal {
        (bool ok, bytes memory r) =
            Currency.unwrap(c).call(abi.encodeCall(IERC20Min.transferFrom, (from, to, amount)));
        if (!ok || (r.length != 0 && !abi.decode(r, (bool)))) revert TransferFailed();
    }

    function _sendEth(address to, uint256 amount) internal {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}

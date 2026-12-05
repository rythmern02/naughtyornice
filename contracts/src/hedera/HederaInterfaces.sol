// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Hedera system-contract interfaces used by the Santa contracts. Signatures are copied from
// @hiero-ledger/hiero-contracts@0.2.0 (Apache-2.0) and the Final HIP texts
/// (hiero-ledger/hiero-improvement-proposals @ 6e41e8f). See docs/ADDRESSES.md §1 and §12.

/// HIP-1215 Schedule Service at 0x16b (schedule-service/IHRC1215.sol).
interface IHRC1215 {
    /// @return responseCode SUCCESS is 22; failures return a ResponseCodeEnum ordinal and address(0).
    function scheduleCall(
        address to,
        uint256 expirySecond,
        uint256 gasLimit,
        uint64 value,
        bytes memory callData
    ) external returns (int64 responseCode, address scheduleAddress);

    function hasScheduleCapacity(uint256 expirySecond, uint256 gasLimit)
        external
        view
        returns (bool hasCapacity);
}

/// HIP-719 calls on an HTS token's EVM address; the caller is the account (dis)associated
/// (token-service/IHRC719.sol).
interface IHRC719 {
    function associate() external returns (uint256 responseCode);
    function isAssociated() external view returns (bool associated);
}

/// HIP-218 / HIP-376 ERC-20 facade of an HTS fungible token.
interface IHtsErc20 {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address recipient, uint256 amount) external returns (bool);
    function allowance(address owner, address spender) external view returns (uint256);
    function transferFrom(address sender, address recipient, uint256 amount) external returns (bool);
}

library HederaCodes {
    /// common/HederaResponseCodes.sol
    int64 internal constant SUCCESS = 22;
    address internal constant SCHEDULE_SERVICE = address(0x16b);
}

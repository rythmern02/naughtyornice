// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";

/// @notice Smoke test proving the configured EVM version supports the opcodes our contracts rely on
///         on both target chains (Cancun transient storage + MCOPY; Shanghai PUSH0). Run under both
///         `FOUNDRY_PROFILE=sepolia` and `FOUNDRY_PROFILE=hedera` in CI.
contract ToolchainTest is Test {
    function test_transientStorageRoundTrip() public {
        uint256 slot = 0x6e6f6e; // "non"
        uint256 value = 42;
        uint256 got;
        assembly {
            tstore(slot, value)
            got := tload(slot)
        }
        assertEq(got, value);
    }

    function test_mcopy() public pure {
        bytes memory src = hex"deadbeefcafebabe";
        bytes memory dst = new bytes(8);
        assembly {
            mcopy(add(dst, 32), add(src, 32), 8)
        }
        assertEq(dst, src);
    }
}

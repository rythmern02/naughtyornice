// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {CanaryCore, QuantumCanary} from "../../src/hedera/QuantumCanary.sol";

/// A canary whose key we hold, to test what happens when the real one trips.
contract KnownKeyCanary is CanaryCore {
    constructor(address key) CanaryCore(key) {}
}

contract Refuses {
    receive() external payable {
        revert("no");
    }
}

contract QuantumCanaryTest is Test {
    // counter 0: x = sha256("NaughtyOrNice quantum canary v1" ‖ uint32 0), y = sqrt(x^3 + 7) mod p
    uint256 constant Y0 = 0x9b6ec9ee18ebe45968b46895b4d9315a2b5bbdf2d5b68d068bccdd0c2f59dfd1;
    uint256 constant X0 = 0x05c00d3267e3c3567d592d60901908c20e98ca69d93bfa1b6725de07ea1bca02;

    function test_numsPointIsDerivedFromTheSeed() public {
        QuantumCanary c = new QuantumCanary(0, Y0);
        assertEq(c.x(), X0);
        assertEq(c.x(), uint256(sha256(abi.encodePacked(c.SEED(), uint32(0)))));
        assertEq(c.canary(), address(uint160(uint256(keccak256(abi.encodePacked(X0, Y0))))));
        assertFalse(c.tripped());
    }

    function test_rejectsAPointNotOnTheCurve() public {
        vm.expectRevert(QuantumCanary.NotOnCurve.selector);
        new QuantumCanary(0, Y0 + 1);
        // nor another counter with this y: x is fixed by the seed, not chosen
        vm.expectRevert(QuantumCanary.NotOnCurve.selector);
        new QuantumCanary(1, Y0);
    }

    function test_nobodyCanTripTheRealCanaryWithAnyKey() public {
        QuantumCanary c = new QuantumCanary(0, Y0);
        (address who, uint256 key) = makeAddrAndKey("someone");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, c.challenge(who));
        vm.expectRevert(CanaryCore.BadSignature.selector);
        c.trip(payable(who), v, r, s);
        vm.expectRevert(CanaryCore.BadSignature.selector);
        c.trip(payable(who), 27, bytes32(0), bytes32(0));
    }

    function test_tripRecordsTimeAndPaysTheBounty() public {
        (address key, uint256 pk) = makeAddrAndKey("canary");
        KnownKeyCanary c = new KnownKeyCanary(key);
        vm.deal(address(this), 5 ether);
        (bool ok,) = address(c).call{value: 5 ether}("");
        assertTrue(ok);
        address payable to = payable(makeAddr("finder"));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, c.challenge(to));
        vm.warp(1_800_000_000);
        c.trip(to, v, r, s);
        assertEq(c.trippedAt(), 1_800_000_000);
        assertEq(c.trippedBy(), address(this));
        assertEq(to.balance, 5 ether);
        vm.expectRevert(CanaryCore.AlreadyTripped.selector);
        c.trip(to, v, r, s);
    }

    function test_aSignatureCannotBeRedirectedToAnotherRecipient() public {
        (address key, uint256 pk) = makeAddrAndKey("canary");
        KnownKeyCanary c = new KnownKeyCanary(key);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, c.challenge(makeAddr("finder")));
        vm.expectRevert(CanaryCore.BadSignature.selector);
        c.trip(payable(makeAddr("thief")), v, r, s);
    }

    function test_tripStandsEvenIfTheBountyIsRefused() public {
        (address key, uint256 pk) = makeAddrAndKey("canary");
        KnownKeyCanary c = new KnownKeyCanary(key);
        vm.deal(address(c), 1 ether);
        address payable to = payable(address(new Refuses()));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, c.challenge(to));
        c.trip(to, v, r, s);
        assertTrue(c.tripped());
        assertEq(address(c).balance, 1 ether);
    }
}

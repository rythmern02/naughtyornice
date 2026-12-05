// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {ElfRegistry} from "../../src/hedera/ElfRegistry.sol";
import {IHtsErc20} from "../../src/hedera/HederaInterfaces.sol";
import {SantaEpoch} from "../../src/hedera/SantaEpoch.sol";
import {SantaVault} from "../../src/hedera/SantaVault.sol";

/// Test double for the HIP-1215 system contract at 0x16b: records calls; capacity and result are
/// set by the test. Lives only in tests.
contract FakeScheduleService {
    struct Call {
        address to;
        uint256 expiry;
        uint256 gasLimit;
        bytes data;
    }

    Call[] public calls;
    mapping(uint256 => bool) public busy;
    int64 public rc = 22;

    function setBusy(uint256 second, bool b) external {
        busy[second] = b;
    }

    function setRc(int64 rc_) external {
        rc = rc_;
    }

    function count() external view returns (uint256) {
        return calls.length;
    }

    function last() external view returns (Call memory) {
        return calls[calls.length - 1];
    }

    function hasScheduleCapacity(uint256 expiry, uint256) external view returns (bool) {
        return expiry > block.timestamp && !busy[expiry];
    }

    function scheduleCall(address to, uint256 expiry, uint256 gasLimit, uint64, bytes memory data)
        external
        returns (int64, address)
    {
        if (rc != 22) return (rc, address(0));
        calls.push(Call(to, expiry, gasLimit, data));
        return (22, address(uint160(0x5c4ed000 + calls.length)));
    }
}

/// Test double for an HTS token's ERC-20 facade.
contract FakeHtsToken is IHtsErc20 {
    mapping(address => uint256) public override balanceOf;
    mapping(address => mapping(address => uint256)) public override allowance;
    mapping(address => bool) public isAssociated;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address owner, address spender, uint256 amount) external {
        allowance[owner][spender] = amount;
    }

    function associate() external returns (uint256) {
        isAssociated[msg.sender] = true;
        return 22;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        if (balanceOf[msg.sender] < amount) return false;
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (balanceOf[from] < amount || allowance[from][msg.sender] < amount) return false;
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

    contract SantaTest is Test {
        uint256 constant GENESIS = 1_796_400_000;
        uint256 constant LEN = 6 hours;
        uint256 constant WINDOW = 10 minutes;
        uint256 constant BOND = 1e8; // 1 HBAR in tinybar-equivalent wei units for tests
        address admin = makeAddr("admin");
        address operator = makeAddr("operator");
        address tinsel = makeAddr("tinsel");
        bytes32 constant TINSEL = keccak256("tinsel");
        bytes32 constant HOLLY = keccak256("holly");
        bytes32 constant CHILD = keccak256("child");

        FakeScheduleService hss;
        FakeHtsToken usdc;
        SantaEpoch epochs;
        ElfRegistry registry;
        SantaVault vault;

        function setUp() public {
            vm.etch(address(0x16b), address(new FakeScheduleService()).code);
            hss = FakeScheduleService(address(0x16b));
            hss.setRc(22);
            usdc = new FakeHtsToken();
            epochs = new SantaEpoch(admin, operator, GENESIS, LEN, WINDOW, BOND, 2_000_000);
            registry = new ElfRegistry(epochs, admin);
            vault = new SantaVault(IHtsErc20(address(usdc)), registry, admin);
            vm.prank(admin);
            registry.setVault(address(vault));
            vm.warp(GENESIS + 3 * LEN + 100); // inside epoch 3
            vm.prank(admin);
            epochs.open();
        }

        // ---- clock -------------------------------------------------------------------------------

        function test_openSchedulesCloseAtBoundary() public view {
            assertEq(epochs.currentEpoch(), 3);
            FakeScheduleService.Call memory c = hss.last();
            assertEq(c.to, address(epochs));
            assertEq(c.expiry, GENESIS + 4 * LEN + 5);
            assertEq(c.gasLimit, 2_000_000);
            assertEq(c.data, abi.encodeCall(SantaEpoch.close, ()));
            assertEq(epochs.nextCloseAt(), GENESIS + 4 * LEN + 5);
        }

        function test_twoEpochsCloseThroughTheSchedule() public {
            for (uint256 i; i < 2; ++i) {
                FakeScheduleService.Call memory c = hss.last();
                vm.warp(c.expiry);
                // what the network does at the scheduled second: call `to` with `data`
                (bool ok,) = c.to.call(c.data);
                assertTrue(ok);
            }
            assertEq(epochs.currentEpoch(), 5);
            assertEq(hss.count(), 3);
            assertEq(hss.last().expiry, GENESIS + 6 * LEN + 5);
        }

        function test_closeBeforeBoundaryReverts() public {
            vm.expectRevert(abi.encodeWithSelector(SantaEpoch.TooEarly.selector, GENESIS + 4 * LEN));
            epochs.close();
        }

        function test_missedClosesSkipToCurrentEpoch() public {
            vm.warp(GENESIS + 7 * LEN + 5);
            epochs.close();
            assertEq(epochs.currentEpoch(), 7);
            assertEq(hss.last().expiry, GENESIS + 8 * LEN + 5);
        }

        function test_busySecondProbesLater() public {
            hss.setBusy(GENESIS + 5 * LEN + 5, true);
            vm.warp(GENESIS + 4 * LEN);
            epochs.close();
            uint256 at = hss.last().expiry;
            assertGt(at, GENESIS + 5 * LEN + 5);
            assertLe(at, GENESIS + 5 * LEN + 7);
        }

        function test_scheduleFailureStillCloses() public {
            hss.setRc(370); // SCHEDULE_EXPIRY_IS_BUSY
            vm.warp(GENESIS + 4 * LEN);
            vm.expectEmit(address(epochs));
            emit SantaEpoch.ScheduleFailed(4, GENESIS + 5 * LEN + 5, 370);
            epochs.close();
            assertEq(epochs.currentEpoch(), 4);
            assertEq(epochs.nextSchedule(), address(0));
            // manual fallback after the next boundary
            hss.setRc(22);
            vm.warp(GENESIS + 5 * LEN);
            epochs.close();
            assertEq(epochs.currentEpoch(), 5);
        }

        function test_withdrawGasOnlyAdmin() public {
            vm.deal(address(epochs), 3 ether);
            vm.expectRevert(SantaEpoch.NotAdmin.selector);
            epochs.withdrawGas(payable(operator), 1 ether);
            vm.prank(admin);
            epochs.withdrawGas(payable(admin), 1 ether);
            assertEq(admin.balance, 1 ether);
        }

        function test_openOnlyOnceAndOnlyAdmin() public {
            vm.prank(admin);
            vm.expectRevert(SantaEpoch.AlreadyStarted.selector);
            epochs.open();
            SantaEpoch e2 = new SantaEpoch(admin, operator, GENESIS, LEN, WINDOW, BOND, 1);
            vm.expectRevert(SantaEpoch.NotAdmin.selector);
            e2.open();
        }

        // ---- verdicts ----------------------------------------------------------------------------

        function _closeAndPublish(uint256 epoch) internal {
            vm.warp(epochs.boundary(epoch + 1));
            if (epochs.currentEpoch() == epoch) epochs.close();
            vm.prank(operator);
            epochs.publishVerdict(epoch, keccak256(abi.encode(epoch)), "hcs://non.santa/1");
        }

        function test_verdictOnlyForClosedEpochs() public {
            vm.prank(operator);
            vm.expectRevert(SantaEpoch.EpochNotClosed.selector);
            epochs.publishVerdict(3, bytes32(uint256(1)), "");
        }

        function test_verdictExecutesOnceAfterWindow() public {
            _closeAndPublish(3);
            vm.prank(operator);
            vm.expectRevert(
                abi.encodeWithSelector(SantaEpoch.WindowOpen.selector, block.timestamp + WINDOW)
            );
            epochs.executeVerdict(3);
            vm.warp(block.timestamp + WINDOW);
            vm.prank(operator);
            epochs.executeVerdict(3);
            vm.prank(operator);
            vm.expectRevert(SantaEpoch.AlreadyExecuted.selector);
            epochs.executeVerdict(3);
            vm.expectRevert(SantaEpoch.NotOperator.selector);
            epochs.executeVerdict(3);
        }

        function testFuzz_executeNeverBeforeWindow(uint256 dt) public {
            dt = bound(dt, 0, WINDOW - 1);
            _closeAndPublish(3);
            vm.warp(block.timestamp + dt);
            vm.prank(operator);
            vm.expectRevert();
            epochs.executeVerdict(3);
            assertFalse(epochs.actionable(3, TINSEL));
        }

        function test_challengeVoidsOneElf() public {
            _closeAndPublish(3);
            address c = makeAddr("challenger");
            vm.deal(c, 2 * BOND);
            vm.prank(c);
            vm.expectRevert(SantaEpoch.BondTooSmall.selector);
            epochs.challenge{value: BOND - 1}(3, TINSEL, "ipfs://x");
            vm.prank(c);
            epochs.challenge{value: BOND}(3, TINSEL, "ipfs://x");
            vm.warp(block.timestamp + WINDOW);
            vm.prank(c);
            vm.expectRevert(SantaEpoch.WindowClosed.selector);
            epochs.challenge{value: BOND}(3, HOLLY, "late");
            vm.prank(operator);
            epochs.executeVerdict(3);
            assertFalse(epochs.actionable(3, TINSEL));
            assertTrue(epochs.actionable(3, HOLLY));
            assertEq(address(epochs).balance, BOND); // bond funds scheduled-call gas
        }

        // ---- registry and vault ------------------------------------------------------------------

        function _genesis(uint256 cap) internal {
            vm.prank(operator);
            registry.registerGenesis(TINSEL, tinsel, keccak256("genome"), cap);
            usdc.mint(address(vault), 100e6);
        }

        function test_genesisSeedWithinCap() public {
            _genesis(5e6);
            vm.prank(operator);
            vault.seed(TINSEL, 3e6, 3, bytes32(0));
            assertEq(usdc.balanceOf(tinsel), 3e6);
            vm.prank(operator);
            vm.expectRevert(abi.encodeWithSelector(ElfRegistry.OverCap.selector, 5e6, 6e6));
            vault.seed(TINSEL, 3e6, 3, bytes32(0));
        }

        function testFuzz_seedNeverExceedsCap(uint96[4] memory amounts, uint96 cap) public {
            _genesis(cap);
            uint256 total;
            for (uint256 i; i < amounts.length; ++i) {
                uint256 a = uint256(amounts[i]) % 50e6;
                vm.prank(operator);
                try vault.seed(TINSEL, a, 3, bytes32(0)) {
                    total += a;
                } catch {}
            }
            assertLe(total, cap);
            assertEq(usdc.balanceOf(tinsel), total);
            (,,,,,, uint256 seeded) = registry.elves(TINSEL);
            assertEq(seeded, total);
        }

        function test_afterSealBirthsAndSeedsNeedAVerdict() public {
            _genesis(5e6);
            vm.prank(admin);
            registry.seal();
            vm.prank(operator);
            vm.expectRevert(ElfRegistry.Sealed.selector);
            registry.registerGenesis(HOLLY, makeAddr("holly"), bytes32(0), 1e6);

            vm.prank(operator);
            vm.expectRevert(ElfRegistry.NotActionable.selector);
            registry.register(CHILD, makeAddr("child"), bytes32(0), TINSEL, 1e6, 3);

            _closeAndPublish(3);
            vm.warp(block.timestamp + WINDOW);
            vm.prank(operator);
            epochs.executeVerdict(3);
            vm.prank(operator);
            registry.register(CHILD, makeAddr("child"), keccak256("g2"), TINSEL, 1e6, 3);
            vm.prank(operator);
            vault.seed(CHILD, 1e6, 3, TINSEL);
            assertEq(usdc.balanceOf(makeAddr("child")), 1e6);
        }

        function test_pruneRetiresSweepsAndBlocksSeed() public {
            _genesis(5e6);
            vm.prank(operator);
            vault.seed(TINSEL, 4e6, 3, bytes32(0));
            usdc.approve(tinsel, address(vault), 3e6); // the allowance the elf granted at birth

            vm.prank(operator);
            vm.expectRevert(SantaVault.NotRetired.selector);
            vault.sweep(TINSEL, 3);

            _closeAndPublish(3);
            vm.warp(block.timestamp + WINDOW);
            vm.prank(operator);
            epochs.executeVerdict(3);
            vm.prank(operator);
            registry.retire(TINSEL, 3);
            vm.prank(operator);
            uint256 swept = vault.sweep(TINSEL, 3);
            assertEq(swept, 3e6); // limited by the allowance
            assertEq(usdc.balanceOf(tinsel), 1e6);

            vm.prank(operator);
            vm.expectRevert(ElfRegistry.NotAlive.selector);
            vault.seed(TINSEL, 1, 3, bytes32(0));
        }

        function test_challengedElfCannotBeRetired() public {
            _genesis(5e6);
            _closeAndPublish(3);
            vm.deal(address(this), BOND);
            epochs.challenge{value: BOND}(3, TINSEL, "mismatch");
            vm.warp(block.timestamp + WINDOW);
            vm.prank(operator);
            epochs.executeVerdict(3);
            vm.prank(operator);
            vm.expectRevert(ElfRegistry.NotActionable.selector);
            registry.retire(TINSEL, 3);
        }

        function test_pauseStopsSeedAndSweep() public {
            _genesis(5e6);
            vm.prank(operator);
            vault.pause();
            vm.prank(operator);
            vm.expectRevert(SantaVault.IsPaused.selector);
            vault.seed(TINSEL, 1, 3, bytes32(0));
            vm.prank(operator);
            vm.expectRevert(SantaVault.NotAdmin.selector);
            vault.unpause();
            vm.prank(admin);
            vault.unpause();
            vm.prank(operator);
            vault.seed(TINSEL, 1, 3, bytes32(0));
        }

        function test_onlyOperatorMovesFunds() public {
            _genesis(5e6);
            vm.expectRevert(SantaVault.NotOperator.selector);
            vault.seed(TINSEL, 1, 3, bytes32(0));
            vm.expectRevert(ElfRegistry.NotVault.selector);
            registry.recordSeed(TINSEL, 1);
        }

        function test_vaultAssociates() public {
            vm.prank(admin);
            vault.associate();
            assertTrue(usdc.isAssociated(address(vault)));
        }
    }

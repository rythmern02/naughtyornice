// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Client, IRouterClient, VerdictActions} from "../../src/common/Ccip.sol";
import {SantaEpoch} from "../../src/hedera/SantaEpoch.sol";
import {VerdictBridge} from "../../src/hedera/VerdictBridge.sol";

/// Test double for SantaEpoch's verdict book (only the views the bridge reads).
contract FakeEpochs {
    address public operator;
    mapping(uint256 => bytes32) public hashes;
    mapping(uint256 => bool) public executed;
    mapping(uint256 => mapping(bytes32 => bool)) public voided;

    constructor(address op) {
        operator = op;
    }

    function set(uint256 epoch, bytes32 h, bool ex) external {
        hashes[epoch] = h;
        executed[epoch] = ex;
    }

    function voidElf(uint256 epoch, bytes32 elf) external {
        voided[epoch][elf] = true;
    }

    function verdicts(uint256 epoch) external view returns (bytes32, uint64, bool) {
        return (hashes[epoch], 1, executed[epoch]);
    }

    function actionable(uint256 epoch, bytes32 elf) external view returns (bool) {
        return executed[epoch] && !voided[epoch][elf];
    }
}

/// Test double for the CCIP router: records the last message, charges a flat fee.
contract FakeRouter {
    uint256 public constant FEE = 123;
    uint64 public lastDest;
    bytes public lastData;
    bytes public lastReceiver;
    bytes public lastExtraArgs;
    address public lastFeeToken;

    function getFee(uint64, Client.EVM2AnyMessage memory) external pure returns (uint256) {
        return FEE;
    }

    function ccipSend(uint64 dest, Client.EVM2AnyMessage calldata m)
        external
        payable
        returns (bytes32)
    {
        FakeToken(m.feeToken).pull(msg.sender, FEE);
        lastDest = dest;
        lastData = m.data;
        lastReceiver = m.receiver;
        lastExtraArgs = m.extraArgs;
        lastFeeToken = m.feeToken;
        return keccak256(m.data);
    }
}

contract FakeToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function pull(address from, uint256 a) external {
        allowance[from][msg.sender] -= a;
        balanceOf[from] -= a;
        balanceOf[msg.sender] += a;
    }
}

contract VerdictBridgeTest is Test {
    uint64 constant SEPOLIA = 16015286601757825753;
    address op = makeAddr("operator");
    address receiver = makeAddr("receiver");
    FakeEpochs epochs;
    FakeRouter router;
    FakeToken link;
    VerdictBridge bridge;

    function setUp() public {
        epochs = new FakeEpochs(op);
        router = new FakeRouter();
        link = new FakeToken();
        bytes32 elvesNode = _namehash3("elves", "naughtyornice", "eth");
        bridge = new VerdictBridge(
            SantaEpoch(payable(address(epochs))),
            IRouterClient(address(router)),
            SEPOLIA,
            elvesNode,
            address(this)
        );
        bridge.configure(receiver, address(link), 300_000);
        link.mint(address(bridge), 1000);
    }

    function _namehash3(string memory a, string memory b, string memory c)
        internal
        pure
        returns (bytes32 n)
    {
        n = keccak256(abi.encodePacked(n, keccak256(bytes(c))));
        n = keccak256(abi.encodePacked(n, keccak256(bytes(b))));
        n = keccak256(abi.encodePacked(n, keccak256(bytes(a))));
    }

    function _prunes(string memory label) internal pure returns (VerdictActions.Prune[] memory p) {
        p = new VerdictActions.Prune[](1);
        p[0] = VerdictActions.Prune(label, "{}");
    }

    function _none()
        internal
        pure
        returns (VerdictActions.Birth[] memory b, VerdictActions.StatusUpdate[] memory s)
    {
        b = new VerdictActions.Birth[](0);
        s = new VerdictActions.StatusUpdate[](0);
    }

    function test_namehashMatchesEns() public view {
        // cast namehash tinsel.elves.naughtyornice.eth (docs/ADDRESSES.md genesis table)
        bytes32 want = 0x15353fa1006cacf6fb8154880a8cdb194cfffea19d682cf85c26f1d27ce2cb75;
        assertEq(bridge.namehash("tinsel.elves.naughtyornice.eth"), want);
        assertEq(bridge.labelNode("tinsel"), want);
        assertEq(bridge.namehash(""), bytes32(0));
    }

    function test_sendsOnlyExecutedVerdicts() public {
        (VerdictActions.Birth[] memory b, VerdictActions.StatusUpdate[] memory s) = _none();
        epochs.set(1, keccak256("v1"), false);
        vm.prank(op);
        vm.expectRevert(abi.encodeWithSelector(VerdictBridge.NotExecuted.selector, 1));
        bridge.send(1, _prunes("tinsel"), b, s);

        epochs.set(1, keccak256("v1"), true);
        vm.prank(op);
        bridge.send(1, _prunes("tinsel"), b, s);
        (uint256 epoch, bytes32 vh, bytes32 ah) =
            abi.decode(router.lastData(), (uint256, bytes32, bytes32));
        assertEq(epoch, 1);
        assertEq(vh, keccak256("v1"));
        assertEq(ah, VerdictActions.hash(_prunes("tinsel"), b, s));
        assertEq(router.lastDest(), SEPOLIA);
        assertEq(abi.decode(router.lastReceiver(), (address)), receiver);
        assertEq(bytes4(router.lastExtraArgs()), bytes4(0x181dcf10));
        assertEq(link.balanceOf(address(bridge)), 1000 - router.FEE());
    }

    function test_refusesVoidedElvesStaleEpochsAndOthers() public {
        (VerdictActions.Birth[] memory b, VerdictActions.StatusUpdate[] memory s) = _none();
        epochs.set(2, keccak256("v2"), true);
        epochs.voidElf(2, bridge.labelNode("holly"));
        vm.startPrank(op);
        vm.expectRevert(
            abi.encodeWithSelector(VerdictBridge.Voided.selector, 2, bridge.labelNode("holly"))
        );
        bridge.send(2, _prunes("holly"), b, s);
        bridge.send(2, _prunes("tinsel"), b, s);
        vm.expectRevert(abi.encodeWithSelector(VerdictBridge.StaleEpoch.selector, 2));
        bridge.send(2, _prunes("tinsel"), b, s);
        vm.stopPrank();

        epochs.set(3, keccak256("v3"), true);
        vm.expectRevert(VerdictBridge.NotOperator.selector);
        bridge.send(3, _prunes("tinsel"), b, s);
    }

    function test_birthNeedsAnUnvoidedParent() public {
        epochs.set(4, keccak256("v4"), true);
        VerdictActions.Birth[] memory b = new VerdictActions.Birth[](1);
        b[0] = VerdictActions.Birth("tinsel-e4c0", address(0xC0FFEE), keccak256("g"), "");
        VerdictActions.StatusUpdate[] memory s = new VerdictActions.StatusUpdate[](0);
        VerdictActions.Prune[] memory p = new VerdictActions.Prune[](0);
        vm.startPrank(op);
        vm.expectRevert(bytes("birth without parent"));
        bridge.send(4, p, b, s);
        b[0].parent = "tinsel.elves.naughtyornice.eth";
        epochs.voidElf(4, bridge.labelNode("tinsel"));
        vm.expectRevert(
            abi.encodeWithSelector(VerdictBridge.Voided.selector, 4, bridge.labelNode("tinsel"))
        );
        bridge.send(4, p, b, s);
        vm.stopPrank();
    }
}

contract VerdictActionsHashTest is Test {
    /// Same vector as packages/judge/test/actions.test.ts (from cast abi-encode + keccak).
    function test_hashMatchesTheOffChainEncoder() public pure {
        VerdictActions.Prune[] memory p = new VerdictActions.Prune[](1);
        p[0] = VerdictActions.Prune("nutmeg", "books-v1");
        VerdictActions.Birth[] memory b = new VerdictActions.Birth[](1);
        b[0] = VerdictActions.Birth(
            "tinsel-e3c0",
            address(0xC0FFE),
            0x1111111111111111111111111111111111111111111111111111111111111111,
            "tinsel.elves.naughtyornice.eth"
        );
        VerdictActions.StatusUpdate[] memory s = new VerdictActions.StatusUpdate[](2);
        s[0] = VerdictActions.StatusUpdate("tinsel", "NICE");
        s[1] = VerdictActions.StatusUpdate("holly", "NEUTRAL");
        assertEq(
            VerdictActions.hash(p, b, s),
            0x9af4ee59f15888b251105e3a1460a74416de59f1d4faab2cdfc69e82b1252491
        );
    }
}

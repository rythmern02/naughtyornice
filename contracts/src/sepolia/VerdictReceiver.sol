// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Client, IAny2EVMMessageReceiver, VerdictActions} from "../common/Ccip.sol";
import {SantaRegistrar} from "./SantaRegistrar.sol";

/// @title VerdictReceiver: the Sepolia end of the Hedera -> Sepolia verdict bridge.
/// @notice Accepts CCIP messages only from the Hedera testnet `VerdictBridge`, through the CCIP
/// router. A message carries (epoch, verdictHash, actionsHash); it is small so its destination
/// gas stays low. Anyone may then `execute` the epoch's actions: they are applied to
/// SantaRegistrar only if their hash equals the bridged actionsHash, so the executor pays the
/// (large) ENS gas but cannot change what happens.
contract VerdictReceiver is IAny2EVMMessageReceiver {
    struct Accepted {
        bytes32 verdictHash;
        bytes32 actionsHash;
        bool executed;
    }

    address public immutable router;
    uint64 public immutable sourceChainSelector;
    SantaRegistrar public immutable registrar;
    address public immutable admin;
    /// The Hedera VerdictBridge. Set once, after it is deployed (it needs this address too).
    address public sourceSender;

    mapping(uint256 epoch => Accepted) public accepted;

    event VerdictBridged(
        uint256 indexed epoch, bytes32 verdictHash, bytes32 actionsHash, bytes32 messageId
    );
    event VerdictExecuted(uint256 indexed epoch, address executor);

    error NotRouter();
    error WrongSource(uint64 selector, address sender);
    error AlreadyAccepted(uint256 epoch);
    error NotAccepted(uint256 epoch);
    error AlreadyExecuted(uint256 epoch);
    error ActionsMismatch(bytes32 expected, bytes32 got);

    constructor(
        address router_,
        uint64 sourceChainSelector_,
        SantaRegistrar registrar_,
        address admin_
    ) {
        router = router_;
        sourceChainSelector = sourceChainSelector_;
        registrar = registrar_;
        admin = admin_;
    }

    function setSourceSender(address sender) external {
        require(msg.sender == admin && sourceSender == address(0), "admin, once");
        sourceSender = sender;
    }

    function ccipReceive(Client.Any2EVMMessage calldata message) external {
        if (msg.sender != router) revert NotRouter();
        address sender = abi.decode(message.sender, (address));
        if (message.sourceChainSelector != sourceChainSelector || sender != sourceSender) {
            revert WrongSource(message.sourceChainSelector, sender);
        }
        (uint256 epoch, bytes32 verdictHash, bytes32 actionsHash) =
            abi.decode(message.data, (uint256, bytes32, bytes32));
        if (accepted[epoch].actionsHash != bytes32(0)) revert AlreadyAccepted(epoch);
        accepted[epoch] = Accepted(verdictHash, actionsHash, false);
        emit VerdictBridged(epoch, verdictHash, actionsHash, message.messageId);
    }

    /// Permissionless: apply a bridged epoch's actions to the ENS subtree.
    function execute(
        uint256 epoch,
        VerdictActions.Prune[] calldata prunes,
        VerdictActions.Birth[] calldata births,
        VerdictActions.StatusUpdate[] calldata statuses
    ) external {
        Accepted storage a = accepted[epoch];
        if (a.actionsHash == bytes32(0)) revert NotAccepted(epoch);
        if (a.executed) revert AlreadyExecuted(epoch);
        bytes32 got = VerdictActions.hash(prunes, births, statuses);
        if (got != a.actionsHash) revert ActionsMismatch(a.actionsHash, got);
        a.executed = true;
        registrar.applyVerdict(epoch, a.verdictHash, prunes, births, statuses);
        emit VerdictExecuted(epoch, msg.sender);
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 || id == type(IAny2EVMMessageReceiver).interfaceId;
    }
}

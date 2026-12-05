// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Client, IRouterClient, VerdictActions} from "../common/Ccip.sol";
import {SantaEpoch} from "./SantaEpoch.sol";

interface IERC20Approve {
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @title VerdictBridge: the Hedera end of the Hedera -> Sepolia verdict bridge (Chainlink CCIP).
/// @notice Sends one epoch's ENS actions to the Sepolia VerdictReceiver, only once that epoch's
/// verdict is executed on SantaEpoch (published, challenge window passed) and only for elves whose
/// verdict was not voided by a challenge. The message carries the verdict hash and a hash of the
/// actions; the actions themselves are executed on Sepolia by anyone who presents them.
///
/// Trust note (docs/DEVIATIONS.md): SantaEpoch stores the hash of the judge's canonical JSON
/// verdict, which a contract cannot recompute, so the operator lists the actions and this contract
/// enforces the on-chain constraints it can check (executed, unchallenged, once per epoch, in
/// order). verify.sh recomputes the actions from the public verdict and compares.
contract VerdictBridge {
    SantaEpoch public immutable epochs;
    IRouterClient public immutable router;
    uint64 public immutable destChainSelector;
    /// namehash("elves.<root>"): elf ids on Hedera are namehash(label.elves.<root>).
    bytes32 public immutable elvesNode;
    address public immutable admin;

    address public receiver; // Sepolia VerdictReceiver
    address public feeToken; // LINK or WHBAR on Hedera (CCIP fees are not paid in native HBAR)
    uint256 public destGasLimit = 300_000;
    uint256 public lastEpoch;
    bool public anySent;

    event VerdictSent(
        uint256 indexed epoch,
        bytes32 verdictHash,
        bytes32 actionsHash,
        bytes32 messageId,
        uint256 fee
    );

    error NotOperator();
    error NotAdmin();
    error NotExecuted(uint256 epoch);
    error StaleEpoch(uint256 epoch);
    error Voided(uint256 epoch, bytes32 elf);

    constructor(
        SantaEpoch epochs_,
        IRouterClient router_,
        uint64 destChainSelector_,
        bytes32 elvesNode_,
        address admin_
    ) {
        epochs = epochs_;
        router = router_;
        destChainSelector = destChainSelector_;
        elvesNode = elvesNode_;
        admin = admin_;
    }

    function configure(address receiver_, address feeToken_, uint256 destGasLimit_) external {
        if (msg.sender != admin) revert NotAdmin();
        receiver = receiver_;
        feeToken = feeToken_;
        destGasLimit = destGasLimit_;
    }

    /// Withdraw unused fee tokens (e.g. when retiring the bridge).
    function withdraw(address token, address to, uint256 amount) external {
        if (msg.sender != admin) revert NotAdmin();
        require(IERC20Transfer(token).transfer(to, amount), "transfer");
    }

    function message(uint256 epoch, bytes32 verdictHash, bytes32 actionsHash)
        public
        view
        returns (Client.EVM2AnyMessage memory m)
    {
        m.receiver = abi.encode(receiver);
        m.data = abi.encode(epoch, verdictHash, actionsHash);
        m.tokenAmounts = new Client.EVMTokenAmount[](0);
        m.feeToken = feeToken;
        m.extraArgs = Client._argsToBytes(
            Client.GenericExtraArgsV2({gasLimit: destGasLimit, allowOutOfOrderExecution: true})
        );
    }

    function quote(uint256 epoch, bytes32 verdictHash, bytes32 actionsHash)
        external
        view
        returns (uint256)
    {
        return router.getFee(destChainSelector, message(epoch, verdictHash, actionsHash));
    }

    function send(
        uint256 epoch,
        VerdictActions.Prune[] calldata prunes,
        VerdictActions.Birth[] calldata births,
        VerdictActions.StatusUpdate[] calldata statuses
    ) external returns (bytes32 messageId) {
        if (msg.sender != epochs.operator()) {
            revert NotOperator();
        }
        if (anySent && epoch <= lastEpoch) revert StaleEpoch(epoch);
        (bytes32 verdictHash,, bool executed) = epochs.verdicts(epoch);
        if (!executed) revert NotExecuted(epoch);
        for (uint256 i; i < prunes.length; ++i) {
            _requireActionable(epoch, labelNode(prunes[i].label));
        }
        for (uint256 i; i < statuses.length; ++i) {
            _requireActionable(epoch, labelNode(statuses[i].label));
        }
        for (uint256 i; i < births.length; ++i) {
            // a verdict birth always has a parent, whose own verdict must stand
            require(bytes(births[i].parent).length > 0, "birth without parent");
            _requireActionable(epoch, namehash(births[i].parent));
        }
        anySent = true;
        lastEpoch = epoch;
        bytes32 actionsHash = VerdictActions.hash(prunes, births, statuses);
        Client.EVM2AnyMessage memory m = message(epoch, verdictHash, actionsHash);
        uint256 fee = router.getFee(destChainSelector, m);
        IERC20Approve(feeToken).approve(address(router), fee);
        messageId = router.ccipSend(destChainSelector, m);
        emit VerdictSent(epoch, verdictHash, actionsHash, messageId, fee);
    }

    function labelNode(string calldata label) public view returns (bytes32) {
        return keccak256(abi.encodePacked(elvesNode, keccak256(bytes(label))));
    }

    /// ENS namehash of a dotted name (no normalisation: names are produced by the judge in lowercase).
    function namehash(string calldata name) public pure returns (bytes32 node) {
        bytes calldata b = bytes(name);
        uint256 end = b.length;
        for (uint256 i = b.length; i > 0; --i) {
            if (b[i - 1] == ".") {
                node = keccak256(abi.encodePacked(node, keccak256(b[i:end])));
                end = i - 1;
            }
        }
        if (end > 0) node = keccak256(abi.encodePacked(node, keccak256(b[0:end])));
    }

    function _requireActionable(uint256 epoch, bytes32 elf) internal view {
        if (!epochs.actionable(epoch, elf)) revert Voided(epoch, elf);
    }
}

interface IERC20Transfer {
    function transfer(address to, uint256 amount) external returns (bool);
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {HederaCodes, IHRC1215} from "./HederaInterfaces.sol";

/// @title SantaEpoch: the fleet's epoch clock and verdict book on Hedera.
/// @notice Each close() schedules the next close() through the HIP-1215 Schedule Service, so the
/// loop runs with no keeper. Direct (non-proxy) contract by design: the HIP-1215 path must not
/// go through a proxy. close() is permissionless once the boundary has passed; the schedule is
/// only the "no keeper" guarantee, and a manual close after the boundary is the documented
/// fallback (PRD § Security). Epoch numbering matches the elves' clock:
/// epoch(t) = floor((t - genesis) / epochSeconds).
///
/// Verdicts: after an epoch closes, the operator publishes the hash of the verdict the public
/// judge computed. Anyone can challenge an elf's verdict during the challenge window by posting a
/// bond; a challenged elf's verdict is void for that epoch (the elf stays neutral). A verdict can
/// be executed once, only after its window (PRD invariant 5).
contract SantaEpoch {
    struct Verdict {
        bytes32 hash;
        uint64 publishedAt;
        bool executed;
    }

    /// Scheduled closes fire this long after the boundary. On Hedera, block.timestamp is the start
    /// of the ~2 s block, so a call executing exactly at the boundary second can still read a
    /// timestamp just before it (observed on testnet 2026-12-05: close() reverted TooEarly).
    uint256 public constant CLOSE_DELAY = 5;

    uint256 public immutable genesis;
    uint256 public immutable epochSeconds;
    uint256 public immutable challengeWindow;
    uint256 public immutable challengeBond;
    address public immutable admin;

    address public operator;
    uint256 public closeGasLimit;
    /// Epoch currently open. Valid once started.
    uint256 public currentEpoch;
    bool public started;
    /// Schedule created by the last close/open (address(0) if scheduling failed).
    address public nextSchedule;
    uint256 public nextCloseAt;

    mapping(uint256 epoch => Verdict) public verdicts;
    mapping(uint256 epoch => mapping(bytes32 elf => bool)) public voided;

    event EpochOpened(uint256 indexed epoch, uint256 closeAt, address schedule);
    event EpochClosed(uint256 indexed epoch, uint256 at);
    event ScheduleFailed(uint256 indexed epoch, uint256 closeAt, int64 responseCode);
    event VerdictPublished(uint256 indexed epoch, bytes32 hash, string uri, uint256 executableAt);
    event Challenged(
        uint256 indexed epoch, bytes32 indexed elf, address challenger, string evidence
    );
    event VerdictExecuted(uint256 indexed epoch, bytes32 hash);
    event OperatorChanged(address operator);
    event GasWithdrawn(address to, uint256 amount);

    error NotAdmin();
    error NotOperator();
    error AlreadyStarted();
    error NotStarted();
    error TooEarly(uint256 at);
    error EpochNotClosed();
    error AlreadyPublished();
    error NoVerdict();
    error WindowClosed();
    error WindowOpen(uint256 until);
    error AlreadyExecuted();
    error BondTooSmall();

    constructor(
        address admin_,
        address operator_,
        uint256 genesis_,
        uint256 epochSeconds_,
        uint256 challengeWindow_,
        uint256 challengeBond_,
        uint256 closeGasLimit_
    ) {
        require(epochSeconds_ > challengeWindow_ && epochSeconds_ >= 60, "epoch too short");
        admin = admin_;
        operator = operator_;
        genesis = genesis_;
        epochSeconds = epochSeconds_;
        challengeWindow = challengeWindow_;
        challengeBond = challengeBond_;
        closeGasLimit = closeGasLimit_;
    }

    /// HBAR here pays for the scheduled calls' gas (the scheduling contract is the payer).
    receive() external payable {}

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator();
        _;
    }

    function epochAt(uint256 t) public view returns (uint256) {
        return t < genesis ? 0 : (t - genesis) / epochSeconds;
    }

    function boundary(uint256 epoch) public view returns (uint256) {
        return genesis + epoch * epochSeconds;
    }

    function setOperator(address operator_) external onlyAdmin {
        operator = operator_;
        emit OperatorChanged(operator_);
    }

    function setCloseGasLimit(uint256 gasLimit) external onlyAdmin {
        closeGasLimit = gasLimit;
    }

    /// Recover unused gas HBAR (e.g. when retiring a clock). Never touches elf funds: this contract
    /// holds only gas money and challenge bonds.
    function withdrawGas(address payable to, uint256 amount) external onlyAdmin {
        (bool ok,) = to.call{value: amount}("");
        require(ok, "withdraw failed");
        emit GasWithdrawn(to, amount);
    }

    /// One-time start: opens the current epoch and schedules its close.
    function open() external onlyAdmin {
        if (started) revert AlreadyStarted();
        started = true;
        currentEpoch = epochAt(block.timestamp);
        _scheduleClose();
    }

    /// Closes the open epoch once its boundary has passed and schedules the next close.
    /// Never reverts on a scheduling failure: the close still counts, ScheduleFailed is emitted
    /// for the health check, and anyone may call close() again after the next boundary.
    function close() external {
        if (!started) revert NotStarted();
        uint256 end = boundary(currentEpoch + 1);
        if (block.timestamp < end) revert TooEarly(end);
        uint256 closing = currentEpoch;
        emit EpochClosed(closing, block.timestamp);
        currentEpoch = epochAt(block.timestamp); // skips epochs nobody closed (missed schedule)
        _scheduleClose();
    }

    function _scheduleClose() internal {
        uint256 closeAt = boundary(currentEpoch + 1) + CLOSE_DELAY;
        uint256 second = _findSecond(closeAt);
        (int64 rc, address schedule) = IHRC1215(HederaCodes.SCHEDULE_SERVICE)
            .scheduleCall(address(this), second, closeGasLimit, 0, abi.encodeCall(this.close, ()));
        nextCloseAt = second;
        if (rc != HederaCodes.SUCCESS || schedule == address(0)) {
            nextSchedule = address(0);
            emit ScheduleFailed(currentEpoch, second, rc);
            return;
        }
        nextSchedule = schedule;
        emit EpochOpened(currentEpoch, second, schedule);
    }

    /// HIP-1215's suggested probe: the boundary second, else exponential back-off with jitter.
    function _findSecond(uint256 expiry) internal view returns (uint256) {
        IHRC1215 hss = IHRC1215(HederaCodes.SCHEDULE_SERVICE);
        if (hss.hasScheduleCapacity(expiry, closeGasLimit)) return expiry;
        bytes32 seed = bytes32(block.prevrandao);
        for (uint256 i; i < 8; ++i) {
            uint256 baseDelay = 1 << i;
            uint256 jitter =
                uint256(uint16(uint256(keccak256(abi.encodePacked(seed, i))))) % baseDelay;
            uint256 candidate = expiry + baseDelay + jitter;
            if (hss.hasScheduleCapacity(candidate, closeGasLimit)) return candidate;
        }
        return expiry; // scheduleCall will report the failure code
    }

    /// Commit the hash of the judge's verdict for a closed epoch. Execution waits out the window.
    function publishVerdict(uint256 epoch, bytes32 hash, string calldata uri)
        external
        onlyOperator
    {
        if (!started || epoch >= currentEpoch) revert EpochNotClosed();
        Verdict storage v = verdicts[epoch];
        if (v.publishedAt != 0) revert AlreadyPublished();
        v.hash = hash;
        v.publishedAt = uint64(block.timestamp);
        emit VerdictPublished(epoch, hash, uri, block.timestamp + challengeWindow);
    }

    /// Dispute one elf's line items (a reconciliation mismatch) during the window. The bond stays
    /// here and funds scheduled-call gas; it is the cost of voiding a verdict, not a fee for winning.
    function challenge(uint256 epoch, bytes32 elf, string calldata evidence) external payable {
        Verdict storage v = verdicts[epoch];
        if (v.publishedAt == 0) revert NoVerdict();
        if (block.timestamp >= v.publishedAt + challengeWindow) revert WindowClosed();
        if (msg.value < challengeBond) revert BondTooSmall();
        voided[epoch][elf] = true;
        emit Challenged(epoch, elf, msg.sender, evidence);
    }

    /// Marks a verdict executable-once. SantaVault and ElfRegistry act only under executed verdicts.
    function executeVerdict(uint256 epoch) external onlyOperator {
        Verdict storage v = verdicts[epoch];
        if (v.publishedAt == 0) revert NoVerdict();
        uint256 until = v.publishedAt + challengeWindow;
        if (block.timestamp < until) revert WindowOpen(until);
        if (v.executed) revert AlreadyExecuted();
        v.executed = true;
        emit VerdictExecuted(epoch, v.hash);
    }

    /// True if `elf` may be acted on under epoch `epoch`'s verdict.
    function actionable(uint256 epoch, bytes32 elf) external view returns (bool) {
        return verdicts[epoch].executed && !voided[epoch][elf];
    }
}

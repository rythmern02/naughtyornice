// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {SantaEpoch} from "./SantaEpoch.sol";

/// @title ElfRegistry: who is in the fleet, with what genome, and how much seed each may get.
/// @notice Elves are keyed by the ENS namehash of their name (e.g. tinsel.elves.naughtyornice.eth).
/// Genesis elves are registered before seal(); after that, births and retirements need an executed,
/// unchallenged verdict. Seed accounting lives here so the cap holds whatever calls the vault
/// (PRD invariant 4), and a retired elf can never be seeded again (invariant 2).
/// ERC-8004 identity and feedback are written by the operator off-chain (see docs/DEVIATIONS).
contract ElfRegistry {
    enum Status {
        None,
        Alive,
        Retired
    }

    struct Elf {
        address account;
        bytes32 genomeHash;
        bytes32 parent;
        uint64 bornEpoch;
        Status status;
        uint256 seedCap;
        uint256 seeded;
    }

    SantaEpoch public immutable epochs;
    address public immutable admin;
    address public vault;
    bool public sealed_;

    mapping(bytes32 id => Elf) public elves;
    uint256 public alive;

    event ElfBorn(
        bytes32 indexed id, address account, bytes32 genomeHash, bytes32 parent, uint256 epoch
    );
    event ElfRetired(bytes32 indexed id, uint256 epoch);
    event SeedRecorded(bytes32 indexed id, uint256 amount, uint256 total);

    error NotAdmin();
    error NotOperator();
    error NotVault();
    error Sealed();
    error NotActionable();
    error Exists();
    error NotAlive();
    error OverCap(uint256 cap, uint256 total);

    constructor(SantaEpoch epochs_, address admin_) {
        epochs = epochs_;
        admin = admin_;
    }

    modifier onlyOperator() {
        if (msg.sender != epochs.operator()) revert NotOperator();
        _;
    }

    function setVault(address vault_) external {
        if (msg.sender != admin) revert NotAdmin();
        if (vault != address(0)) revert Exists();
        vault = vault_;
    }

    /// Ends the genesis period: from now on births need a verdict.
    function seal() external {
        if (msg.sender != admin) revert NotAdmin();
        sealed_ = true;
    }

    function registerGenesis(bytes32 id, address account, bytes32 genomeHash, uint256 seedCap)
        external
        onlyOperator
    {
        if (sealed_) revert Sealed();
        _register(id, account, genomeHash, bytes32(0), seedCap, epochs.currentEpoch());
    }

    /// A birth decided by `epoch`'s verdict. The parent must be alive and its verdict not voided.
    function register(
        bytes32 id,
        address account,
        bytes32 genomeHash,
        bytes32 parent,
        uint256 seedCap,
        uint256 epoch
    ) external onlyOperator {
        if (elves[parent].status != Status.Alive) revert NotAlive();
        if (!epochs.actionable(epoch, parent)) revert NotActionable();
        _register(id, account, genomeHash, parent, seedCap, epochs.currentEpoch());
    }

    function retire(bytes32 id, uint256 epoch) external onlyOperator {
        Elf storage e = elves[id];
        if (e.status != Status.Alive) revert NotAlive();
        if (!epochs.actionable(epoch, id)) revert NotActionable();
        e.status = Status.Retired;
        alive -= 1;
        emit ElfRetired(id, epoch);
    }

    /// Called by the vault before it transfers seed.
    function recordSeed(bytes32 id, uint256 amount) external returns (address account) {
        if (msg.sender != vault) revert NotVault();
        Elf storage e = elves[id];
        if (e.status != Status.Alive) revert NotAlive();
        uint256 total = e.seeded + amount;
        if (total > e.seedCap) revert OverCap(e.seedCap, total);
        e.seeded = total;
        emit SeedRecorded(id, amount, total);
        return e.account;
    }

    function accountOf(bytes32 id) external view returns (address) {
        return elves[id].account;
    }

    function statusOf(bytes32 id) external view returns (Status) {
        return elves[id].status;
    }

    function _register(
        bytes32 id,
        address account,
        bytes32 genomeHash,
        bytes32 parent,
        uint256 seedCap,
        uint256 epoch
    ) internal {
        if (elves[id].status != Status.None) revert Exists();
        require(account != address(0), "account");
        elves[id] = Elf(account, genomeHash, parent, uint64(epoch), Status.Alive, seedCap, 0);
        alive += 1;
        emit ElfBorn(id, account, genomeHash, parent, epoch);
    }
}

// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {HederaCodes, IHRC719, IHtsErc20} from "./HederaInterfaces.sol";
import {ElfRegistry} from "./ElfRegistry.sol";
import {SantaEpoch} from "./SantaEpoch.sol";

/// @title SantaVault: the fleet's reserve capital in HTS USDC.
/// @notice Seeds newborns and sweeps pruned elves. A sweep pulls through the HTS allowance each elf
/// grants the vault at birth (HIP-376 transferFrom on the token's ERC-20 facade), so a prune works
/// without the elf's key. The operator can act only under an executed, unchallenged verdict
/// (genesis seeding excepted until the registry is sealed); it can never send funds elsewhere.
contract SantaVault {
    IHtsErc20 public immutable token;
    ElfRegistry public immutable registry;
    SantaEpoch public immutable epochs;
    address public immutable admin;
    bool public paused;

    event Seeded(bytes32 indexed id, address account, uint256 amount, uint256 epoch);
    event Swept(bytes32 indexed id, address account, uint256 amount, uint256 epoch);
    event Paused(address by);
    event Unpaused();

    error NotAdmin();
    error NotOperator();
    error IsPaused();
    error NotActionable();
    error NotRetired();
    error TransferFailed();
    error AssociateFailed(uint256 code);

    constructor(IHtsErc20 token_, ElfRegistry registry_, address admin_) {
        token = token_;
        registry = registry_;
        epochs = registry_.epochs();
        admin = admin_;
    }

    modifier onlyOperator() {
        if (msg.sender != epochs.operator()) revert NotOperator();
        _;
    }

    modifier live() {
        if (paused) revert IsPaused();
        _;
    }

    /// HIP-719: associate this contract with the token (the caller is the account associated).
    function associate() external {
        if (msg.sender != admin) revert NotAdmin();
        uint256 code = IHRC719(address(token)).associate();
        if (code != uint256(uint64(HederaCodes.SUCCESS))) revert AssociateFailed(code);
    }

    /// Admin (builder) or operator can pause; only the admin can unpause. PRD § Security: pause.
    function pause() external {
        if (msg.sender != admin && msg.sender != epochs.operator()) revert NotOperator();
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external {
        if (msg.sender != admin) revert NotAdmin();
        paused = false;
        emit Unpaused();
    }

    /// Seed a genesis elf (before the registry is sealed) or a newborn under `epoch`'s verdict.
    /// The registry enforces the elf's seed cap and refuses retired elves.
    function seed(bytes32 id, uint256 amount, uint256 epoch, bytes32 parent)
        external
        onlyOperator
        live
    {
        if (registry.sealed_() && !epochs.actionable(epoch, parent)) {
            revert NotActionable();
        }
        address account = registry.recordSeed(id, amount);
        if (!token.transfer(account, amount)) revert TransferFailed();
        emit Seeded(id, account, amount, epoch);
    }

    /// Sweep a retired elf's USDC back, up to the allowance it granted the vault.
    function sweep(bytes32 id, uint256 epoch) external onlyOperator live returns (uint256 amount) {
        if (registry.statusOf(id) != ElfRegistry.Status.Retired) revert NotRetired();
        if (!epochs.actionable(epoch, id)) revert NotActionable();
        address account = registry.accountOf(id);
        uint256 bal = token.balanceOf(account);
        uint256 allowed = token.allowance(account, address(this));
        amount = bal < allowed ? bal : allowed;
        if (amount > 0 && !token.transferFrom(account, address(this), amount)) {
            revert TransferFailed();
        }
        emit Swept(id, account, amount, epoch);
    }
}

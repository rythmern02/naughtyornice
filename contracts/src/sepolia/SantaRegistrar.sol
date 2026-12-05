// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {
    Grant,
    IEACGrantInitializable,
    IPermissionedResolver,
    IRegistry,
    IStandardRegistry,
    IVerifiableFactory,
    RegistryRoles,
    ResolverRoles
} from "./EnsV2Interfaces.sol";

/// @title SantaRegistrar: the fleet's ENSv2 subtree on Sepolia.
/// @notice Owns `elves.<root>` and `graveyard.<root>` (two UserRegistry proxies it creates and
/// holds every registry role on). Each elf gets its own PermissionedResolver proxy, because
/// resolver roles are scoped per resolver, not per name (docs/ADDRESSES.md section 6). The
/// registrar keeps the root roles on that resolver and grants the elf setter roles for its own
/// self-describing keys only (ENSIP-26 context/endpoint, ENSIP-31 payment preference, ENSIP-28
/// owned accounts). Status, genome, lineage, books and addr are Santa's: an elf writing them
/// reverts in the resolver itself (PRD invariant 1).
///
/// Births, prunes and status changes arrive as a verdict from Hedera through `verdictSource`
/// (the CCIP receiver), once per epoch. Genesis elves are registered by the operator until seal().
contract SantaRegistrar {
    enum Status {
        None,
        Alive,
        Pruned
    }

    struct Elf {
        address account;
        address resolver;
        Status status;
        string verdict; // last verdict word: NEWBORN, NICE, NEUTRAL, NAUGHTY
    }

    struct Birth {
        string label;
        address account;
        bytes32 genomeHash;
        string parent; // full parent name, empty for genesis
    }

    struct Prune {
        string label;
        string books; // final books (JSON) kept in the graveyard record
    }

    struct StatusUpdate {
        string label;
        string verdict;
    }

    /// Keys an elf may write about itself on its own resolver.
    string public constant KEY_CONTEXT = "agent-context"; // ENSIP-26
    string public constant KEY_ENDPOINT = "agent-endpoint[web]"; // ENSIP-26
    string public constant KEY_PAYMENT = "payment-preference"; // ENSIP-31 (data)
    /// ENSIP-28 data keys use the elf's Hedera EVM alias on chain 296.
    uint256 public constant ACCOUNTS_CHAIN = 296;
    uint256 public constant COIN_TYPE_ETH = 60;
    uint64 public constant NAME_TTL = 365 days;

    IVerifiableFactory public immutable factory;
    address public immutable resolverImpl;
    IStandardRegistry public immutable elves;
    IStandardRegistry public immutable graveyard;
    /// Shared resolver for tombstones (only this contract writes it).
    IPermissionedResolver public immutable tombstones;
    address public immutable admin;
    /// DNS-encoded "elves.<root>" and "graveyard.<root>" suffixes (no leading label).
    bytes public elvesSuffix;
    bytes public graveyardSuffix;

    address public operator;
    address public verdictSource;
    bool public sealed_;
    uint256 public lastEpoch;
    bool public anyEpoch;
    mapping(bytes32 labelHash => Elf) public elfOf;
    mapping(address account => bytes32 labelHash) public labelOfAccount;
    uint256 private _salt;

    event ElfBorn(
        string label, address account, address resolver, bytes32 genomeHash, string parent
    );
    event ElfPruned(string label, address account);
    event StatusSet(string label, string verdict);
    event VerdictApplied(uint256 indexed epoch, bytes32 verdictHash);

    error NotAdmin();
    error NotOperator();
    error NotVerdictSource();
    error Sealed();
    error StaleEpoch(uint256 epoch);
    error Exists(string label);
    error NotAlive(string label);

    constructor(
        IVerifiableFactory factory_,
        address registryImpl_,
        address resolverImpl_,
        bytes memory elvesSuffix_,
        bytes memory graveyardSuffix_,
        address admin_,
        address operator_
    ) {
        factory = factory_;
        resolverImpl = resolverImpl_;
        admin = admin_;
        operator = operator_;
        elvesSuffix = elvesSuffix_;
        graveyardSuffix = graveyardSuffix_;
        uint256 registryRoles = RegistryRoles.ROLE_REGISTRAR | RegistryRoles.ROLE_UNREGISTER
            | RegistryRoles.ROLE_RENEW | RegistryRoles.ROLE_SET_RESOLVER
            | RegistryRoles.ROLE_SET_SUBREGISTRY | RegistryRoles.ROLE_SET_PARENT;
        // No ROLE_UPGRADE is granted to anyone: the subtree's registries and resolvers are fixed code.
        elves = IStandardRegistry(_deployRegistry(registryImpl_, registryRoles));
        graveyard = IStandardRegistry(_deployRegistry(registryImpl_, registryRoles));
        tombstones = IPermissionedResolver(_deployResolver());
    }

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator();
        _;
    }

    // ---------------------------------------------------------------- admin

    function setOperator(address operator_) external onlyAdmin {
        operator = operator_;
    }

    /// The CCIP receiver that delivers verdicts from Hedera. Set once it is deployed.
    function setVerdictSource(address source) external onlyAdmin {
        verdictSource = source;
    }

    /// Canonical parent links for the two subregistries (needed for reverse/canonical names).
    function setParents(IRegistry root, string calldata elvesLabel, string calldata graveLabel)
        external
        onlyAdmin
    {
        elves.setParent(root, elvesLabel);
        graveyard.setParent(root, graveLabel);
    }

    function seal() external onlyAdmin {
        sealed_ = true;
    }

    // ---------------------------------------------------------------- genesis

    function registerGenesis(Birth calldata b) external onlyOperator {
        if (sealed_) revert Sealed();
        _birth(b);
        _setStatus(b.label, "NEWBORN");
    }

    // ---------------------------------------------------------------- verdicts

    /// Apply one epoch's verdict: prunes first (they free slots), then births, then statuses.
    function applyVerdict(
        uint256 epoch,
        bytes32 verdictHash,
        Prune[] calldata prunes,
        Birth[] calldata births,
        StatusUpdate[] calldata statuses
    ) external {
        if (msg.sender != verdictSource) revert NotVerdictSource();
        if (anyEpoch && epoch <= lastEpoch) revert StaleEpoch(epoch);
        anyEpoch = true;
        lastEpoch = epoch;
        for (uint256 i; i < prunes.length; ++i) {
            _prune(prunes[i]);
        }
        for (uint256 i; i < births.length; ++i) {
            _birth(births[i]);
            _setStatus(births[i].label, "NEWBORN");
        }
        for (uint256 i; i < statuses.length; ++i) {
            _setStatus(statuses[i].label, statuses[i].verdict);
        }
        emit VerdictApplied(epoch, verdictHash);
    }

    // ---------------------------------------------------------------- ERC-1155 receiver

    /// ENSv2 registries mint each name as an ERC-1155 token to its owner. This contract owns every
    /// elf and tombstone name, and accepts tokens only from its own two registries.
    function onERC1155Received(address, address, uint256, uint256, bytes calldata)
        external
        view
        returns (bytes4)
    {
        require(msg.sender == address(elves) || msg.sender == address(graveyard), "foreign token");
        return this.onERC1155Received.selector;
    }

    function onERC1155BatchReceived(
        address,
        address,
        uint256[] calldata,
        uint256[] calldata,
        bytes calldata
    ) external view returns (bytes4) {
        require(msg.sender == address(elves) || msg.sender == address(graveyard), "foreign token");
        return this.onERC1155BatchReceived.selector;
    }

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x01ffc9a7 /* ERC-165 */ || id == 0x4e2312e0; /* ERC-1155 receiver */
    }

    // ---------------------------------------------------------------- views

    /// For ElfGateHook: the status of a fleet account (None for non-fleet addresses).
    function statusOfAccount(address account) external view returns (Status) {
        bytes32 h = labelOfAccount[account];
        return h == bytes32(0) ? Status.None : elfOf[h].status;
    }

    function elfName(string calldata label) external view returns (bytes memory) {
        return _dns(label, elvesSuffix);
    }

    // ---------------------------------------------------------------- internals

    function _birth(Birth calldata b) internal {
        bytes32 h = keccak256(bytes(b.label));
        if (elfOf[h].status != Status.None) revert Exists(b.label);
        require(b.account != address(0), "account");
        IPermissionedResolver r = IPermissionedResolver(_deployResolver());
        bytes memory name = _dns(b.label, elvesSuffix);
        r.setAddress(name, COIN_TYPE_ETH, abi.encodePacked(b.account));
        r.setText(name, "non.genome", _hex(b.genomeHash));
        r.setText(name, "non.lineage", b.parent);
        // the elf may describe itself, and nothing else
        r.grantSetterRoles(abi.encodeCall(r.setText, (name, KEY_CONTEXT, "")), b.account);
        r.grantSetterRoles(abi.encodeCall(r.setText, (name, KEY_ENDPOINT, "")), b.account);
        r.grantSetterRoles(abi.encodeCall(r.setData, (name, KEY_PAYMENT, "")), b.account);
        r.grantSetterRoles(abi.encodeCall(r.setData, (name, _accountsKey(), "")), b.account);
        r.grantSetterRoles(abi.encodeCall(r.setData, (name, _accountKey(b.account), "")), b.account);
        elves.register(
            b.label,
            address(this),
            IRegistry(address(0)),
            address(r),
            0,
            uint64(block.timestamp) + NAME_TTL
        );
        elfOf[h] = Elf(b.account, address(r), Status.Alive, "");
        labelOfAccount[b.account] = h;
        emit ElfBorn(b.label, b.account, address(r), b.genomeHash, b.parent);
    }

    function _prune(Prune calldata p) internal {
        bytes32 h = keccak256(bytes(p.label));
        Elf storage e = elfOf[h];
        if (e.status != Status.Alive) revert NotAlive(p.label);
        e.status = Status.Pruned;
        e.verdict = "PRUNED";
        // the name stops resolving: it leaves elves.<root>
        elves.unregister(uint256(h));
        IPermissionedResolver(e.resolver)
            .setText(_dns(p.label, elvesSuffix), "non.status", "PRUNED");
        // the tombstone keeps the final books under graveyard.<root>
        bytes memory grave = _dns(p.label, graveyardSuffix);
        tombstones.setText(grave, "coal", "1");
        tombstones.setText(grave, "non.status", "PRUNED");
        tombstones.setText(grave, "non.books", p.books);
        tombstones.setAddress(grave, COIN_TYPE_ETH, abi.encodePacked(e.account));
        graveyard.register(
            p.label,
            address(this),
            IRegistry(address(0)),
            address(tombstones),
            0,
            uint64(block.timestamp) + NAME_TTL
        );
        emit ElfPruned(p.label, e.account);
    }

    function _setStatus(string calldata label, string memory verdict) internal {
        Elf storage e = elfOf[keccak256(bytes(label))];
        if (e.status != Status.Alive) revert NotAlive(label);
        e.verdict = verdict;
        IPermissionedResolver(e.resolver).setText(_dns(label, elvesSuffix), "non.status", verdict);
        emit StatusSet(label, verdict);
    }

    function _deployRegistry(address impl, uint256 roles) internal returns (address) {
        Grant[] memory g = new Grant[](1);
        g[0] = Grant(address(this), roles);
        return
            factory.deployProxy(
                impl, ++_salt, abi.encodeCall(IEACGrantInitializable.initialize, (g))
            );
    }

    function _deployResolver() internal returns (address) {
        Grant[] memory g = new Grant[](1);
        g[0] = Grant(
            address(this),
            ResolverRoles.ROLE_SET_ADDRESS | ResolverRoles.ROLE_SET_TEXT
                | ResolverRoles.ROLE_SET_DATA | ResolverRoles.ROLE_SET_TEXT_ADMIN
                | ResolverRoles.ROLE_SET_DATA_ADMIN
        );
        bytes[] memory calls = new bytes[](0);
        return factory.deployProxy(
            resolverImpl, ++_salt, abi.encodeCall(IPermissionedResolver.initialize, (g, calls))
        );
    }

    /// DNS wire format: <len><label><suffix>, where suffix is already DNS-encoded and ends in 0x00.
    function _dns(string calldata label, bytes memory suffix) internal pure returns (bytes memory) {
        bytes memory l = bytes(label);
        require(l.length > 0 && l.length < 64, "label");
        return abi.encodePacked(uint8(l.length), l, suffix);
    }

    /// ENSIP-28 key `accounts[<chainId>]`.
    function _accountsKey() internal pure returns (string memory) {
        return string.concat("accounts[", _dec(ACCOUNTS_CHAIN), "]");
    }

    /// ENSIP-28 key `accounts[<chainId>][<0x lowercase account>]`.
    function _accountKey(address a) internal pure returns (string memory) {
        return string.concat(_accountsKey(), "[", _hexAddr(a), "]");
    }

    function _dec(uint256 v) internal pure returns (string memory s) {
        if (v == 0) return "0";
        while (v > 0) {
            s = string.concat(string(abi.encodePacked(bytes1(uint8(48 + (v % 10))))), s);
            v /= 10;
        }
    }

    bytes16 private constant HEX = "0123456789abcdef";

    function _hex(bytes32 v) internal pure returns (string memory) {
        bytes memory out = new bytes(66);
        out[0] = "0";
        out[1] = "x";
        for (uint256 i; i < 32; ++i) {
            out[2 + i * 2] = HEX[uint8(v[i]) >> 4];
            out[3 + i * 2] = HEX[uint8(v[i]) & 0x0f];
        }
        return string(out);
    }

    function _hexAddr(address a) internal pure returns (string memory) {
        bytes20 v = bytes20(a);
        bytes memory out = new bytes(42);
        out[0] = "0";
        out[1] = "x";
        for (uint256 i; i < 20; ++i) {
            out[2 + i * 2] = HEX[uint8(v[i]) >> 4];
            out[3 + i * 2] = HEX[uint8(v[i]) & 0x0f];
        }
        return string(out);
    }
}

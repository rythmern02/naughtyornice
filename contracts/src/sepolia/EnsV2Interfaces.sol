// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Minimal ENSv2 interfaces, copied from ensdomains/contracts-v2 at commit
// 5026725d2a927f84de3a3a34b5bfe6cb92ae7cbb (the commit whose Sepolia deployments are recorded in
// docs/ADDRESSES.md section 6). Source files:
//   contracts/src/access-control/interfaces/IEACGrantInitializable.sol      (Grant)
//   contracts/src/registry/interfaces/IRegistry.sol, IStandardRegistry.sol  (registry)
//   contracts/src/resolver/PermissionedResolver.sol, IPermissionedResolver.sol (resolver)
//   contracts/src/registry/libraries/RegistryRolesLib.sol
//   contracts/src/resolver/libraries/PermissionedResolverLib.sol
//   deployments/sepolia/VerifiableFactory.json                              (factory ABI)

struct Grant {
    address account;
    uint256 roleBitmap;
}

interface IRegistry {
    function getSubregistry(string calldata label) external view returns (IRegistry);
    function getResolver(string calldata label) external view returns (address);
    function getParent() external view returns (IRegistry parent, string memory label);
}

interface IStandardRegistry is IRegistry {
    function register(
        string calldata label,
        address owner,
        IRegistry registry,
        address resolver,
        uint256 roleBitmap,
        uint64 expiry
    ) external returns (uint256 tokenId);
    function renew(uint256 anyId, uint64 newExpiry) external;
    function unregister(uint256 anyId) external;
    function setSubregistry(uint256 anyId, IRegistry registry) external;
    function setResolver(uint256 anyId, address resolver) external;
    function setParent(IRegistry parent, string calldata label) external;
    function getExpiry(uint256 anyId) external view returns (uint64 expiry);
}

interface IEACGrantInitializable {
    function initialize(Grant[] calldata grants) external;
}

interface IEnhancedAccessControl {
    function hasRoles(uint256 resource, uint256 roleBitmap, address account)
        external
        view
        returns (bool);
    function hasRootRoles(uint256 roleBitmap, address account) external view returns (bool);
}

interface IPermissionedResolver {
    function initialize(Grant[] calldata grants, bytes[] calldata calls) external;
    function setAddress(bytes calldata name, uint256 coinType, bytes calldata addressBytes) external;
    function setText(bytes calldata name, string calldata key, string calldata value) external;
    function setData(bytes calldata name, string calldata key, bytes calldata value) external;
    function grantSetterRoles(bytes calldata setter, address account) external returns (bool);
}

interface IVerifiableFactory {
    function deployProxy(address implementation, uint256 salt, bytes memory data)
        external
        returns (address);
}

library RegistryRoles {
    uint256 internal constant ROLE_REGISTRAR = 1 << 0;
    uint256 internal constant ROLE_SET_PARENT = 1 << 8;
    uint256 internal constant ROLE_UNREGISTER = 1 << 12;
    uint256 internal constant ROLE_RENEW = 1 << 16;
    uint256 internal constant ROLE_SET_SUBREGISTRY = 1 << 20;
    uint256 internal constant ROLE_SET_RESOLVER = 1 << 24;
}

library ResolverRoles {
    uint256 internal constant ROLE_SET_ADDRESS = 1 << 0;
    uint256 internal constant ROLE_SET_ADDRESS_ADMIN = ROLE_SET_ADDRESS << 128;
    uint256 internal constant ROLE_SET_TEXT = 1 << 4;
    uint256 internal constant ROLE_SET_TEXT_ADMIN = ROLE_SET_TEXT << 128;
    uint256 internal constant ROLE_SET_DATA = 1 << 24;
    uint256 internal constant ROLE_SET_DATA_ADMIN = ROLE_SET_DATA << 128;
}

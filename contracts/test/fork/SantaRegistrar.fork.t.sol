// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {
    Grant,
    IEACGrantInitializable,
    IPermissionedResolver,
    IRegistry,
    IStandardRegistry,
    IVerifiableFactory,
    RegistryRoles
} from "../../src/sepolia/EnsV2Interfaces.sol";
import {SantaRegistrar} from "../../src/sepolia/SantaRegistrar.sol";

interface IUniversalResolver {
    function findResolver(bytes calldata name) external view returns (address, bytes32, uint256);
    function resolve(bytes calldata name, bytes calldata data)
        external
        view
        returns (bytes memory, address);
}

interface IAddrResolver {
    function addr(bytes32 node) external view returns (address);
    function text(bytes32 node, string calldata key) external view returns (string memory);
}

/// Phase 4 exit gate on a Sepolia fork against the real ENSv2 deployment (docs/ADDRESSES.md s6):
/// a birth creates a name, a prune removes it, and an elf writing its own status reverts.
///   FOUNDRY_PROFILE=sepolia forge test --match-path test/fork/* --fork-url $SEPOLIA_RPC_URL
contract SantaRegistrarForkTest is Test {
    IVerifiableFactory constant FACTORY =
        IVerifiableFactory(0xDa70306C98E97eCe36F997a21368e53298572991);
    address constant USER_REGISTRY_IMPL = 0x0822d199699f0a9D378617817a1439663234a126;
    address constant RESOLVER_IMPL = 0x115eb53F0c60696633855F90b138178Fb40b2b2C;
    IStandardRegistry constant ETH_REGISTRY =
        IStandardRegistry(0xD4eBcbBdF463C9c45784603Db0dDD499BC44A8B4);
    IUniversalResolver constant UR = IUniversalResolver(0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe);
    /// Owner of naughtyornice.eth on Sepolia (docs/ADDRESSES.md s12).
    address constant OWNER = 0x0CDb68D74136Da89953B7fEb7dDd5856FdFB0B8E;

    SantaRegistrar reg;
    address operator = makeAddr("operator");
    address source = makeAddr("verdictSource");
    address elf;
    uint256 elfKey;

    function _dns(string memory a, string memory b, string memory c, string memory d)
        internal
        pure
        returns (bytes memory)
    {
        bytes memory out = abi.encodePacked(uint8(bytes(a).length), a);
        if (bytes(b).length > 0) out = abi.encodePacked(out, uint8(bytes(b).length), b);
        if (bytes(c).length > 0) out = abi.encodePacked(out, uint8(bytes(c).length), c);
        if (bytes(d).length > 0) out = abi.encodePacked(out, uint8(bytes(d).length), d);
        return abi.encodePacked(out, uint8(0));
    }

    function _node(bytes memory dns) internal pure returns (bytes32 node) {
        // namehash from DNS wire format
        uint256 n;
        bytes32[] memory labels = new bytes32[](10);
        uint256 i;
        while (dns[i] != 0) {
            uint256 len = uint8(dns[i]);
            bytes memory l = new bytes(len);
            for (uint256 j; j < len; ++j) {
                l[j] = dns[i + 1 + j];
            }
            labels[n++] = keccak256(l);
            i += len + 1;
        }
        while (n > 0) node = keccak256(abi.encodePacked(node, labels[--n]));
    }

    function setUp() public {
        vm.skip(block.chainid != 11155111);
        (elf, elfKey) = makeAddrAndKey("tinsel");
        reg = new SantaRegistrar(
            FACTORY,
            USER_REGISTRY_IMPL,
            RESOLVER_IMPL,
            _suffix("elves"),
            _suffix("graveyard"),
            address(this),
            operator
        );
        reg.setVerdictSource(source);

        // The name owner gives naughtyornice.eth a subregistry and hangs elves./graveyard. on it.
        vm.startPrank(OWNER);
        Grant[] memory g = new Grant[](1);
        g[0] = Grant(
            OWNER,
            RegistryRoles.ROLE_REGISTRAR | RegistryRoles.ROLE_UNREGISTER
                | RegistryRoles.ROLE_SET_SUBREGISTRY | RegistryRoles.ROLE_SET_RESOLVER
        );
        IStandardRegistry root = IStandardRegistry(
            FACTORY.deployProxy(
                USER_REGISTRY_IMPL, 1, abi.encodeCall(IEACGrantInitializable.initialize, (g))
            )
        );
        ETH_REGISTRY.setSubregistry(uint256(keccak256("naughtyornice")), IRegistry(address(root)));
        uint64 exp = uint64(block.timestamp + 300 days);
        root.register("elves", OWNER, IRegistry(address(reg.elves())), address(0), 0, exp);
        root.register("graveyard", OWNER, IRegistry(address(reg.graveyard())), address(0), 0, exp);
        vm.stopPrank();
    }

    function _suffix(string memory first) internal pure returns (bytes memory) {
        return _dns(first, "naughtyornice", "eth", "");
    }

    function _birth(string memory label, address account)
        internal
        pure
        returns (SantaRegistrar.Birth memory)
    {
        return SantaRegistrar.Birth(label, account, keccak256("genome"), "");
    }

    function test_birthCreatesAResolvableName() public {
        vm.prank(operator);
        reg.registerGenesis(_birth("tinsel", elf));
        bytes memory name = _dns("tinsel", "elves", "naughtyornice", "eth");
        (address resolver,,) = UR.findResolver(name);
        (, address elfResolver,,) = reg.elfOf(keccak256("tinsel"));
        assertEq(resolver, elfResolver, "UR finds the elf's own resolver");
        (bytes memory out,) = UR.resolve(name, abi.encodeCall(IAddrResolver.addr, (_node(name))));
        assertEq(abi.decode(out, (address)), elf, "addr resolves to the elf");
        (out,) = UR.resolve(name, abi.encodeCall(IAddrResolver.text, (_node(name), "non.status")));
        assertEq(abi.decode(out, (string)), "NEWBORN");
        assertEq(uint8(reg.statusOfAccount(elf)), uint8(SantaRegistrar.Status.Alive));
    }

    function test_elfWritesItsOwnRecordsButNotItsStatus() public {
        vm.prank(operator);
        reg.registerGenesis(_birth("tinsel", elf));
        (, address r,,) = reg.elfOf(keccak256("tinsel"));
        bytes memory name = _dns("tinsel", "elves", "naughtyornice", "eth");
        vm.startPrank(elf);
        IPermissionedResolver(r)
            .setText(name, "agent-endpoint[web]", "https://x.example/elves/tinsel");
        IPermissionedResolver(r).setData(name, "payment-preference", hex"0001");
        vm.expectRevert();
        IPermissionedResolver(r).setText(name, "non.status", "NICE");
        vm.expectRevert();
        IPermissionedResolver(r).setText(name, "non.genome", "0x00");
        vm.expectRevert();
        IPermissionedResolver(r).setAddress(name, 60, abi.encodePacked(address(0xBEEF)));
        vm.stopPrank();
        (bytes memory out,) = UR.resolve(
            name, abi.encodeCall(IAddrResolver.text, (_node(name), "agent-endpoint[web]"))
        );
        assertEq(abi.decode(out, (string)), "https://x.example/elves/tinsel");
    }

    function test_elfCannotWriteAnotherElfsRecords() public {
        (address other,) = makeAddrAndKey("holly");
        vm.startPrank(operator);
        reg.registerGenesis(_birth("tinsel", elf));
        reg.registerGenesis(_birth("holly", other));
        vm.stopPrank();
        (, address hollyResolver,,) = reg.elfOf(keccak256("holly"));
        vm.prank(elf);
        vm.expectRevert();
        IPermissionedResolver(hollyResolver)
            .setText(
                _dns("holly", "elves", "naughtyornice", "eth"),
                "agent-endpoint[web]",
                "https://evil"
            );
    }

    function test_pruneRemovesTheNameAndLeavesATombstone() public {
        vm.prank(operator);
        reg.registerGenesis(_birth("tinsel", elf));
        SantaRegistrar.Prune[] memory prunes = new SantaRegistrar.Prune[](1);
        prunes[0] = SantaRegistrar.Prune("tinsel", '{"revenue":"0","cost":"1.2"}');
        vm.prank(source);
        reg.applyVerdict(
            1,
            keccak256("verdict"),
            prunes,
            new SantaRegistrar.Birth[](0),
            new SantaRegistrar.StatusUpdate[](0)
        );

        bytes memory name = _dns("tinsel", "elves", "naughtyornice", "eth");
        (, address elfResolver,,) = reg.elfOf(keccak256("tinsel"));
        (address resolver,,) = UR.findResolver(name);
        // ENS falls back to the nearest ancestor's resolver (naughtyornice.eth's PublicResolverV2),
        // which holds no record for the pruned name: it no longer resolves to the elf.
        assertTrue(resolver != elfResolver, "pruned name lost its resolver");
        try UR.resolve(name, abi.encodeCall(IAddrResolver.addr, (_node(name)))) returns (
            bytes memory res, address
        ) {
            assertEq(abi.decode(res, (address)), address(0), "pruned name resolves to nothing");
        } catch {}
        assertEq(address(reg.elves().getSubregistry("tinsel")), address(0));
        assertEq(reg.elves().getResolver("tinsel"), address(0));

        bytes memory grave = _dns("tinsel", "graveyard", "naughtyornice", "eth");
        (bytes memory out,) =
            UR.resolve(grave, abi.encodeCall(IAddrResolver.text, (_node(grave), "coal")));
        assertEq(abi.decode(out, (string)), "1");
        assertEq(uint8(reg.statusOfAccount(elf)), uint8(SantaRegistrar.Status.Pruned));
    }

    function test_verdictBirthsAndStatuses() public {
        vm.prank(operator);
        reg.registerGenesis(_birth("tinsel", elf));
        reg.seal();
        vm.prank(operator);
        vm.expectRevert(SantaRegistrar.Sealed.selector);
        reg.registerGenesis(_birth("holly", address(0xB0B)));

        SantaRegistrar.Birth[] memory births = new SantaRegistrar.Birth[](1);
        births[0] = SantaRegistrar.Birth(
            "tinsel-e1c0", address(0xC0FFEE), keccak256("child"), "tinsel.elves.naughtyornice.eth"
        );
        SantaRegistrar.StatusUpdate[] memory st = new SantaRegistrar.StatusUpdate[](1);
        st[0] = SantaRegistrar.StatusUpdate("tinsel", "NICE");
        vm.prank(source);
        reg.applyVerdict(1, keccak256("v1"), new SantaRegistrar.Prune[](0), births, st);

        bytes memory child = _dns("tinsel-e1c0", "elves", "naughtyornice", "eth");
        (bytes memory out,) = UR.resolve(child, abi.encodeCall(IAddrResolver.addr, (_node(child))));
        assertEq(abi.decode(out, (address)), address(0xC0FFEE));
        (out,) =
            UR.resolve(child, abi.encodeCall(IAddrResolver.text, (_node(child), "non.lineage")));
        assertEq(abi.decode(out, (string)), "tinsel.elves.naughtyornice.eth");
        bytes memory parent = _dns("tinsel", "elves", "naughtyornice", "eth");
        (out,) =
            UR.resolve(parent, abi.encodeCall(IAddrResolver.text, (_node(parent), "non.status")));
        assertEq(abi.decode(out, (string)), "NICE");

        // a verdict is applied once, in order, and only from the bridge
        vm.prank(source);
        vm.expectRevert(abi.encodeWithSelector(SantaRegistrar.StaleEpoch.selector, 1));
        reg.applyVerdict(
            1,
            keccak256("v1"),
            new SantaRegistrar.Prune[](0),
            new SantaRegistrar.Birth[](0),
            new SantaRegistrar.StatusUpdate[](0)
        );
        vm.prank(operator);
        vm.expectRevert(SantaRegistrar.NotVerdictSource.selector);
        reg.applyVerdict(
            2,
            keccak256("v2"),
            new SantaRegistrar.Prune[](0),
            new SantaRegistrar.Birth[](0),
            new SantaRegistrar.StatusUpdate[](0)
        );
    }
}

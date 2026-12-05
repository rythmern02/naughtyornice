// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

// Minimal Chainlink CCIP types, copied from npm @chainlink/contracts-ccip@2.0.0 (latest 2026-12-05):
//   contracts/libraries/Client.sol, contracts/interfaces/IRouterClient.sol,
//   contracts/interfaces/IAny2EVMMessageReceiver.sol.
// Deployed versions checked on-chain 2026-12-05: Router 1.2.0 on Hedera testnet and Sepolia;
// Hedera->Sepolia OnRamp 2.0.0, which accepts legacy GenericExtraArgsV2 (OnRamp.sol: "V3 or legacy").
// Addresses and chain selectors: docs/ADDRESSES.md section 9.

library Client {
    struct EVMTokenAmount {
        address token;
        uint256 amount;
    }

    struct Any2EVMMessage {
        bytes32 messageId;
        uint64 sourceChainSelector;
        bytes sender; // abi.encode(address) on EVM source chains
        bytes data;
        EVMTokenAmount[] destTokenAmounts;
    }

    struct EVM2AnyMessage {
        bytes receiver; // abi.encode(address) for EVM destinations
        bytes data;
        EVMTokenAmount[] tokenAmounts;
        address feeToken; // address(0): pay in msg.value
        bytes extraArgs;
    }

    bytes4 internal constant GENERIC_EXTRA_ARGS_V2_TAG = 0x181dcf10;

    struct GenericExtraArgsV2 {
        uint256 gasLimit;
        bool allowOutOfOrderExecution;
    }

    function _argsToBytes(GenericExtraArgsV2 memory extraArgs)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodeWithSelector(GENERIC_EXTRA_ARGS_V2_TAG, extraArgs);
    }
}

interface IRouterClient {
    function isChainSupported(uint64 destChainSelector) external view returns (bool);
    function getFee(uint64 destinationChainSelector, Client.EVM2AnyMessage memory message)
        external
        view
        returns (uint256 fee);
    function ccipSend(uint64 destinationChainSelector, Client.EVM2AnyMessage calldata message)
        external
        payable
        returns (bytes32);
}

interface IAny2EVMMessageReceiver {
    function ccipReceive(Client.Any2EVMMessage calldata message) external;
}

/// The actions a verdict causes on Sepolia. Field layout matches SantaRegistrar's structs, so
/// `actionsHash` computed on Hedera equals the one recomputed on Sepolia.
library VerdictActions {
    struct Birth {
        string label;
        address account;
        bytes32 genomeHash;
        string parent;
    }

    struct Prune {
        string label;
        string books;
    }

    struct StatusUpdate {
        string label;
        string verdict;
    }

    function hash(Prune[] memory prunes, Birth[] memory births, StatusUpdate[] memory statuses)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(prunes, births, statuses));
    }
}

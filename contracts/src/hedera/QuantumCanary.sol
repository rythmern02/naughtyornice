// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title CanaryCore: a tripwire that anyone can set off by signing for a key nobody holds.
/// @notice `trip` succeeds only with a valid secp256k1 ECDSA signature by `canary`. Subclasses fix
/// how `canary` is chosen.
abstract contract CanaryCore {
    address public immutable canary;
    /// Block time of the trip; 0 while the canary is alive. Set once, never cleared.
    uint64 public trippedAt;
    address public trippedBy;

    event Tripped(address indexed by, address indexed recipient, uint256 bounty, bool bountyPaid);
    event Funded(address indexed from, uint256 amount);

    error AlreadyTripped();
    error BadSignature();

    constructor(address canary_) {
        canary = canary_;
    }

    /// What the tripper signs: binds this chain, this contract and who gets the bounty, so a
    /// signature seen in the mempool cannot be replayed to redirect it.
    function challenge(address recipient) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                "NaughtyOrNice quantum canary: trip", block.chainid, address(this), recipient
            )
        );
    }

    function tripped() external view returns (bool) {
        return trippedAt != 0;
    }

    function trip(address payable recipient, uint8 v, bytes32 r, bytes32 s) external {
        if (trippedAt != 0) revert AlreadyTripped();
        address signer = ecrecover(challenge(recipient), v, r, s);
        if (signer == address(0) || signer != canary) revert BadSignature();
        trippedAt = uint64(block.timestamp);
        trippedBy = msg.sender;
        uint256 bounty = address(this).balance;
        bool paid = true;
        // the trip stands even if the recipient refuses the bounty
        if (bounty > 0) (paid,) = recipient.call{value: bounty}("");
        emit Tripped(msg.sender, recipient, bounty, paid);
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }
}

/// @title QuantumCanary: proof on-chain that secp256k1 has been broken.
/// @notice The canary key is a "nothing up my sleeve" point: its x coordinate is
/// sha256(SEED ‖ counter), checked on the curve in the constructor, so nobody ever chose (or could
/// know) its private key. Signing for it means solving a discrete log on secp256k1, the thing
/// Shor's algorithm does and classical computers cannot. ECDSA keys on Hedera and Ethereum rest on
/// the same problem, so once this trips the NaughtyOrNice judge stops trusting classical
/// signatures (docs/POST_QUANTUM.md). Anyone may fund the bounty.
contract QuantumCanary is CanaryCore {
    uint256 internal constant P =
        0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F;
    string public constant SEED = "NaughtyOrNice quantum canary v1";
    uint32 public immutable counter;
    uint256 public immutable x;
    uint256 public immutable y;

    error NotOnCurve();

    constructor(uint32 counter_, uint256 y_) CanaryCore(_derive(counter_, y_)) {
        counter = counter_;
        x = _x(counter_);
        y = y_;
    }

    function _x(uint32 counter_) internal pure returns (uint256) {
        return uint256(sha256(abi.encodePacked(SEED, counter_)));
    }

    function _derive(uint32 counter_, uint256 y_) internal pure returns (address) {
        uint256 x_ = _x(counter_);
        if (x_ >= P || y_ >= P) revert NotOnCurve();
        uint256 rhs = addmod(mulmod(mulmod(x_, x_, P), x_, P), 7, P);
        if (mulmod(y_, y_, P) != rhs) revert NotOnCurve();
        return address(uint160(uint256(keccak256(abi.encodePacked(x_, y_)))));
    }
}

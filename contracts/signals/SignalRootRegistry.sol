// SPDX-License-Identifier: BUSL-1.1
pragma solidity =0.8.28;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/// @title SignalRootRegistry
/// @notice Public, append-only record of Ratehopper signal batches. Each batch
///         is the root of an OpenZeppelin StandardMerkleTree whose leaves are
///         the keccak256 hashes of canonical (RFC 8785) signal envelopes. Anyone
///         holding a published envelope and its proof can check that it was
///         committed here, and when.
///
///         Batches are numbered from 1 with no gaps, so a missing batch is
///         visible. A committed root can never be changed or removed. The owner
///         can only replace the committer; there is no pause, upgrade or delete.
contract SignalRootRegistry is Ownable2Step, ReentrancyGuard {
    struct Batch {
        bytes32 root;
        uint32 leafCount;
        /// Latest signal time (unix seconds) among the batch's leaves.
        uint64 lastSignalTime;
        /// Block timestamp of the commit: the latest time the signals existed.
        uint64 committedAt;
    }

    address public committer;
    uint64 public lastBatchId;

    mapping(uint64 batchId => Batch) private _batches;

    event RootCommitted(
        uint64 indexed batchId,
        bytes32 indexed root,
        uint32 leafCount,
        uint64 lastSignalTime,
        uint64 committedAt
    );
    event CommitterChanged(address indexed previousCommitter, address indexed newCommitter);

    error ZeroAddress();
    error NotCommitter();
    error UnexpectedBatchId(uint64 expected, uint64 provided);
    error EmptyRoot();
    error EmptyBatch();
    error SignalTimeInFuture(uint64 lastSignalTime, uint64 blockTime);
    error UnknownBatch(uint64 batchId);

    constructor(address initialOwner, address initialCommitter) Ownable(initialOwner) {
        if (initialCommitter == address(0)) revert ZeroAddress();
        committer = initialCommitter;
        emit CommitterChanged(address(0), initialCommitter);
    }

    /// @notice Records the root of the next batch.
    /// @param batchId Must be `lastBatchId + 1`.
    /// @param root StandardMerkleTree root over `bytes32` envelope hashes.
    /// @param leafCount Number of leaves in the batch.
    /// @param lastSignalTime Latest signal time among the leaves; not in the future.
    function commitRoot(uint64 batchId, bytes32 root, uint32 leafCount, uint64 lastSignalTime) external nonReentrant {
        if (msg.sender != committer) revert NotCommitter();
        uint64 expected = lastBatchId + 1;
        if (batchId != expected) revert UnexpectedBatchId(expected, batchId);
        if (root == bytes32(0)) revert EmptyRoot();
        if (leafCount == 0) revert EmptyBatch();
        uint64 nowSeconds = uint64(block.timestamp);
        if (lastSignalTime > nowSeconds) revert SignalTimeInFuture(lastSignalTime, nowSeconds);

        lastBatchId = batchId;
        _batches[batchId] = Batch({
            root: root,
            leafCount: leafCount,
            lastSignalTime: lastSignalTime,
            committedAt: nowSeconds
        });

        emit RootCommitted(batchId, root, leafCount, lastSignalTime, nowSeconds);
    }

    /// @notice Replaces the address allowed to commit roots.
    function setCommitter(address newCommitter) external onlyOwner nonReentrant {
        if (newCommitter == address(0)) revert ZeroAddress();
        emit CommitterChanged(committer, newCommitter);
        committer = newCommitter;
    }

    /// @notice The committed batch, reverting for one that does not exist.
    function batchOf(uint64 batchId) external view returns (Batch memory) {
        return _existingBatch(batchId);
    }

    /// @notice Whether `envelopeHash` is a leaf of batch `batchId`.
    /// @dev The leaf is hashed as StandardMerkleTree does for a `bytes32` value:
    ///      keccak256(bytes.concat(keccak256(abi.encode(envelopeHash)))).
    function verify(uint64 batchId, bytes32 envelopeHash, bytes32[] calldata proof) external view returns (bool) {
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(envelopeHash))));
        return MerkleProof.verifyCalldata(proof, _existingBatch(batchId).root, leaf);
    }

    function _existingBatch(uint64 batchId) private view returns (Batch storage batch) {
        batch = _batches[batchId];
        if (batch.root == bytes32(0)) revert UnknownBatch(batchId);
    }
}

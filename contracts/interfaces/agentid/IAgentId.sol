// SPDX-License-Identifier: BUSL-1.1
pragma solidity =0.8.28;

/// @notice The parts of SPACE ID's "Agent ID" ERC-721 (BNB Chain,
///         0x60b9262456de011f7d15a54cdd8c48baaa8b022f) that AgentIdRegistry reads.
///         Agent ID is non-transferable and one per user.
interface IAgentId {
    function balanceOf(address owner) external view returns (uint256);

    function handleOf(address owner) external view returns (string memory);
}

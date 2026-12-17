// SPDX-License-Identifier: BUSL-1.1
pragma solidity =0.8.28;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IAgentId} from "../interfaces/agentid/IAgentId.sol";
import {ISafe} from "../interfaces/safe/ISafe.sol";

/// @title AgentIdRegistry
/// @notice Links an Agent ID holder to the Safe their Ratehopper agent runs in,
///         and carries the owner's instructions to the off-chain agent.
///
///         `register` starts the agent for a Safe, `requestExit` asks it to
///         close the position and stop, `unregister` removes the link. Each is
///         a transaction the owner sends directly from the Agent ID wallet.
///
///         The registry holds no funds, takes no approvals and has no admin,
///         pause or upgrade path. It cannot tell a Ratehopper Safe from any
///         contract whose `isOwner` returns true; the agent backend runs only
///         for Safes it created itself.
contract AgentIdRegistry is ReentrancyGuard {
    struct Registration {
        address owner;
        bool exitRequested;
    }

    IAgentId public immutable AGENT_ID;

    mapping(address safe => Registration) private _registrations;

    event AgentRegistered(address indexed owner, address indexed safe, string handle);
    event ExitRequested(address indexed owner, address indexed safe);
    event AgentUnregistered(address indexed owner, address indexed safe);

    error ZeroAddress();
    error NoAgentId();
    error NotSafeOwner();
    error AlreadyRegistered();
    error NotRegisteredOwner();
    error ExitAlreadyRequested();

    constructor(IAgentId _agentId) {
        if (address(_agentId) == address(0)) revert ZeroAddress();
        AGENT_ID = _agentId;
    }

    /// @notice Registers `safe` for the caller's agent, or resumes it after an
    ///         exit request. The caller must hold an Agent ID and be an owner
    ///         of the Safe.
    /// @dev A Safe registered to someone else can be taken over only once that
    ///      account is no longer an owner of the Safe.
    function register(address safe) external nonReentrant {
        if (safe == address(0)) revert ZeroAddress();
        if (AGENT_ID.balanceOf(msg.sender) == 0) revert NoAgentId();
        if (!ISafe(safe).isOwner(msg.sender)) revert NotSafeOwner();

        Registration storage reg = _registrations[safe];
        if (reg.owner != address(0)) {
            bool resuming = reg.owner == msg.sender && reg.exitRequested;
            bool takingOver = reg.owner != msg.sender && !ISafe(safe).isOwner(reg.owner);
            if (!resuming && !takingOver) revert AlreadyRegistered();
        }

        reg.owner = msg.sender;
        reg.exitRequested = false;

        emit AgentRegistered(msg.sender, safe, _handleOf(msg.sender));
    }

    /// @notice Asks the agent to close the Safe's position and stop entering
    ///         new ones. `register` resumes it.
    function requestExit(address safe) external nonReentrant {
        Registration storage reg = _registrations[safe];
        if (reg.owner != msg.sender) revert NotRegisteredOwner();
        if (reg.exitRequested) revert ExitAlreadyRequested();

        reg.exitRequested = true;

        emit ExitRequested(msg.sender, safe);
    }

    /// @notice Removes the link between the caller and `safe`. The agent
    ///         treats it like an exit request.
    function unregister(address safe) external nonReentrant {
        if (_registrations[safe].owner != msg.sender) revert NotRegisteredOwner();

        delete _registrations[safe];

        emit AgentUnregistered(msg.sender, safe);
    }

    /// @notice The registered owner of `safe` and whether an exit was
    ///         requested. `owner` is zero when the Safe is not registered.
    function registrationOf(address safe) external view returns (address owner, bool exitRequested) {
        Registration memory reg = _registrations[safe];
        return (reg.owner, reg.exitRequested);
    }

    /// @notice True when `safe` is registered and no exit is pending.
    function isActive(address safe) external view returns (bool) {
        Registration memory reg = _registrations[safe];
        return reg.owner != address(0) && !reg.exitRequested;
    }

    /// @dev The handle is informational; a failing or reverting lookup must not
    ///      block registration.
    function _handleOf(address owner) private view returns (string memory) {
        try AGENT_ID.handleOf(owner) returns (string memory handle) {
            return handle;
        } catch {
            return "";
        }
    }
}

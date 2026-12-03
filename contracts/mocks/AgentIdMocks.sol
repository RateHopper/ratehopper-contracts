// SPDX-License-Identifier: BUSL-1.1
pragma solidity =0.8.28;

contract MockAgentId {
    mapping(address => uint256) public balanceOf;
    mapping(address => string) private _handles;
    bool public handleReverts;

    function setHolder(address owner, string calldata handle) external {
        balanceOf[owner] = 1;
        _handles[owner] = handle;
    }

    function setHandleReverts(bool reverts) external {
        handleReverts = reverts;
    }

    function handleOf(address owner) external view returns (string memory) {
        require(!handleReverts, "handle lookup failed");
        return _handles[owner];
    }
}

contract MockOwnedSafe {
    mapping(address => bool) public isOwner;

    function setOwner(address owner, bool owned) external {
        isOwner[owner] = owned;
    }
}

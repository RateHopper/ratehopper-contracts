// SPDX-License-Identifier: BUSL-1.1
pragma solidity =0.8.28;

import {ISafe} from "../interfaces/safe/ISafe.sol";

interface IZodiacModuleProxyFactory {
    function deployModule(address masterCopy, bytes calldata initializer, uint256 saltNonce) external returns (address);
}

interface IZodiacRoles {
    function setUp(bytes calldata initializeParams) external;

    function assignRoles(address module, bytes32[] calldata roleKeys, bool[] calldata memberOf) external;

    function setDefaultRole(address module, bytes32 roleKey) external;
}

/// @notice Delegatecall initializer for the Safe provisioning flow.
/// @dev Preserves the Base helper's setup(address[],uint256) interface. The Safe owns
///      its Roles proxy and the operator starts with membership and no permissions.
contract LpModuleSetup {
    address public immutable MODULE_PROXY_FACTORY;
    address public immutable ROLES_MASTERCOPY;
    address public immutable OPERATOR;
    bytes32 public immutable LP_OPERATOR_ROLE_KEY;

    error ZeroAddress();
    error MissingContract(address target);
    error ProxyDeploymentFailed();

    constructor(address moduleProxyFactory, address rolesMastercopy, address operator, bytes32 lpOperatorRoleKey) {
        if (operator == address(0)) revert ZeroAddress();
        if (moduleProxyFactory.code.length == 0) revert MissingContract(moduleProxyFactory);
        if (rolesMastercopy.code.length == 0) revert MissingContract(rolesMastercopy);
        MODULE_PROXY_FACTORY = moduleProxyFactory;
        ROLES_MASTERCOPY = rolesMastercopy;
        OPERATOR = operator;
        LP_OPERATOR_ROLE_KEY = lpOperatorRoleKey;
    }

    function setup(address[] calldata modules, uint256 rolesSaltNonce) external {
        ISafe safe = ISafe(address(this));
        for (uint256 i; i < modules.length; ++i) {
            address module = modules[i];
            if (module == address(0)) revert ZeroAddress();
            if (!safe.isModuleEnabled(module)) safe.enableModule(module);
        }

        bytes memory setupData = abi.encode(address(safe), address(safe), address(safe));
        address roles = IZodiacModuleProxyFactory(MODULE_PROXY_FACTORY).deployModule(
            ROLES_MASTERCOPY,
            abi.encodeCall(IZodiacRoles.setUp, (setupData)),
            rolesSaltNonce
        );
        if (roles.code.length == 0) revert ProxyDeploymentFailed();
        safe.enableModule(roles);

        bytes32[] memory roleKeys = new bytes32[](1);
        roleKeys[0] = LP_OPERATOR_ROLE_KEY;
        bool[] memory memberOf = new bool[](1);
        memberOf[0] = true;
        IZodiacRoles(roles).assignRoles(OPERATOR, roleKeys, memberOf);
        IZodiacRoles(roles).setDefaultRole(OPERATOR, LP_OPERATOR_ROLE_KEY);
    }
}

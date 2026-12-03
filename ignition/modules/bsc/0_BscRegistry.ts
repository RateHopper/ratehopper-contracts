import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import TimelockControllerModule from "../TimelockControllerModule";
import {
    BSC_ETH_ADDRESS,
    BSC_PARASWAP_V6_ADDRESS,
    BSC_SAFE_OPERATOR_ADDRESS,
    BSC_UNISWAP_V3_FACTORY_ADDRESS,
    BSC_USDT_ADDRESS,
    BSC_WBNB_ADDRESS,
} from "../../../contractAddresses.bsc";
import { envString, makeRequireAddress } from "../deployHelpers";

const requireAddress = makeRequireAddress("BscRegistry");

/**
 * ProtocolRegistry for BNB Smart Chain (Cash LP + Self Repay).
 *
 * Differences from Base's 0_DeployRegistryOnly: the native-token slot is WBNB,
 * the Uniswap V3 factory is Uniswap's BSC factory (only the debt side's flash
 * callbacks read it), no Compound / Moonwell / Fluid mappings, and only ETH
 * (Binance-Peg) and USDT are whitelisted — AaveV3DebtHandler requires both.
 *
 * Environment variables:
 *  - REGISTRY_INITIAL_ADMIN / ADMIN_ADDRESS: final DEFAULT_ADMIN_ROLE holder (multisig Safe).
 *  - SAFE_OPERATOR_ADDRESS: registry safeOperator. Defaults to the shared KMS operator.
 *  - REGISTRY_TIMELOCK:     optional existing timelock; unset → TimelockControllerModule
 *                           (TIMELOCK_ADMIN / TIMELOCK_DELAY, default 48 h).
 *
 * Usage:
 *   npx hardhat ignition deploy ignition/modules/bsc/0_BscRegistry.ts --network bsc --verify
 */
export default buildModule("BscRegistry", (m) => {
    const finalAdminAddr = envString("REGISTRY_INITIAL_ADMIN", "ADMIN_ADDRESS");
    const operatorAddr = envString("SAFE_OPERATOR_ADDRESS") || BSC_SAFE_OPERATOR_ADDRESS;
    const reuseTimelockAddr = envString("REGISTRY_TIMELOCK");

    requireAddress("finalAdmin (REGISTRY_INITIAL_ADMIN / ADMIN_ADDRESS)", finalAdminAddr);
    requireAddress("operator (SAFE_OPERATOR_ADDRESS)", operatorAddr);
    if (reuseTimelockAddr) requireAddress("timelock (REGISTRY_TIMELOCK)", reuseTimelockAddr);

    const deployer = m.getAccount(0);
    const DEFAULT_ADMIN_ROLE = "0x0000000000000000000000000000000000000000000000000000000000000000";

    const timelock = reuseTimelockAddr ? undefined : m.useModule(TimelockControllerModule).timelock;
    const timelockArg: any = timelock ?? reuseTimelockAddr;

    const finalAdmin = m.getParameter<string>("finalAdmin", finalAdminAddr);
    const operator = m.getParameter<string>("operator", operatorAddr);

    const registry = m.contract(
        "ProtocolRegistry",
        [BSC_WBNB_ADDRESS, BSC_UNISWAP_V3_FACTORY_ADDRESS, deployer, timelockArg, operator, BSC_PARASWAP_V6_ADDRESS],
        timelock ? { after: [timelock] } : undefined,
    );

    const addToWhitelist = m.call(registry, "addToWhitelistBatch", [[BSC_ETH_ADDRESS, BSC_USDT_ADDRESS]], {
        id: "registry_addToWhitelistBatch",
    });

    const grantAdminRole = m.call(registry, "grantRole", [DEFAULT_ADMIN_ROLE, finalAdmin], {
        id: "registry_grantAdminToFinalAdmin",
        after: [addToWhitelist],
    });

    const revokeDeployerRole = m.call(registry, "revokeRole", [DEFAULT_ADMIN_ROLE, deployer], {
        id: "registry_revokeAdminFromDeployer",
        after: [grantAdminRole],
    });

    // Exposed so BscCore can gate handler deployment on the registry being
    // fully configured (same cast as 0_DeployRegistryOnly).
    const registryConfigured = revokeDeployerRole as unknown as ReturnType<typeof m.contract>;

    return { registry, registryConfigured, ...(timelock ? { timelock } : {}) };
});

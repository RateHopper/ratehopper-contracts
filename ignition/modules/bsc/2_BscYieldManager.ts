import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import TimelockControllerModule from "../TimelockControllerModule";
import BscRegistryModule from "./0_BscRegistry";
import {
    BSC_ETH_ADDRESS,
    BSC_LP_FEE_TIER,
    BSC_LP_MIN_POSITION_LIQUIDITY,
    BSC_PANCAKE_SMART_ROUTER_ADDRESS,
    BSC_PANCAKE_V3_NPM_ADDRESS,
    BSC_TWAP_CARDINALITY,
    BSC_TWAP_REF_ETH_USDT_POOL,
    BSC_TWAP_WINDOW,
    BSC_UNISWAP_V3_FACTORY_ADDRESS,
    BSC_USDT_ADDRESS,
    BSC_WBNB_ADDRESS,
} from "../../../contractAddresses.bsc";
import { YieldProtocol, encodeUniV3PoolParam } from "../../../contractAddresses";
import { envBigInt, envNumber, envString, makeRequireAddress } from "../deployHelpers";

const requireAddress = makeRequireAddress("BscYieldManager");

// The only allow-listed pool: (ETH, USDT, 100) — PancakeSwap V3 ETH/USDT 0.01 %.
export const BSC_POOL_PARAMS = [encodeUniV3PoolParam(BSC_ETH_ADDRESS, BSC_USDT_ADDRESS, BSC_LP_FEE_TIER)];

/**
 * The yield side on BNB Smart Chain, for the Cash LP and Self Repay agents.
 *
 * "Twin factory" setup: UniV3YieldHandler is built with the PancakeSwap V3
 * NonfungiblePositionManager and SmartRouter, but with Uniswap V3's BSC
 * factory as its factory argument. Pancake's slot0 returns feeProtocol as
 * uint32, which our IUniswapV3Pool decode rejects, so the handler's pool
 * checks (exists / pair / initialized) read the Uniswap pool at the same
 * (ETH, USDT, 100) key, while mint, swap, collect, decrease and burn run on
 * the Pancake pool — the NPM and router derive that pool themselves from
 * Pancake's deployer, so the operator cannot point them elsewhere. The twin
 * is thin, so minPoolLiquidity must stay 0 (it would measure the twin).
 * The swap floor uses the Uniswap V3 ETH/USDT 0.05 % pool as TWAP reference.
 *
 * SafeYieldManager's `usdc` is USDT (18 dp); `weth` is WBNB, only the native
 * key, unused here (it must differ from `usdc`). Fees default to 0 for the
 * hackathon; raising them later goes through the timelock.
 *
 * Environment variables (SYM_* override first, like 2_DeployYieldManager):
 *  - SYM_REGISTRY / REGISTRY: ProtocolRegistry; unset → BscRegistry from this deployment.
 *  - SYM_TREASURY / TREASURY: fee treasury (multisig Safe). Required.
 *  - SYM_INITIAL_ADMIN / INITIAL_ADMIN / ADMIN_ADDRESS: DEFAULT_ADMIN_ROLE holder. Required.
 *  - SYM_PAUSER / PAUSER_ADDRESS: pauser. Required.
 *  - SYM_TIMELOCK: existing TimelockController; unset → TimelockControllerModule.
 *  - SYM_PERFORMANCE_FEE_BPS / SYM_FEE_COLLECT_BPS: default 0.
 *  - SYM_MAX_FEE_BPS: default 2000.
 *  - SYM_UNIV3_MIN_POSITION_LIQUIDITY: mint-liquidity floor, a dust guard like
 *    Base's 10000. Default 1e9 (L units are larger on an 18/18 pair than on
 *    Base's 18/6 one, so the floor is raised to stay meaningful).
 *  - SYM_TWAP_WINDOW: default 1800 s.
 *
 * Usage:
 *   npx hardhat ignition deploy ignition/modules/bsc/2_BscYieldManager.ts --network bsc --verify
 */
export default buildModule("BscYieldManager", (m) => {
    const reuseTimelockAddr = envString("SYM_TIMELOCK");
    const timelock = reuseTimelockAddr ? undefined : m.useModule(TimelockControllerModule).timelock;
    const timelockArg: any = timelock ?? reuseTimelockAddr;

    const registryOverride = envString("SYM_REGISTRY", "REGISTRY");
    const registryArg: any = registryOverride || m.useModule(BscRegistryModule).registry;

    const treasuryAddr = envString("SYM_TREASURY", "TREASURY");
    const initialAdminAddr = envString("SYM_INITIAL_ADMIN", "INITIAL_ADMIN", "ADMIN_ADDRESS");
    const pauserAddr = envString("SYM_PAUSER", "PAUSER_ADDRESS");

    if (registryOverride) requireAddress("registry (SYM_REGISTRY / REGISTRY)", registryOverride);
    requireAddress("treasury (SYM_TREASURY / TREASURY)", treasuryAddr);
    requireAddress("initialAdmin (SYM_INITIAL_ADMIN / INITIAL_ADMIN / ADMIN_ADDRESS)", initialAdminAddr);
    requireAddress("pauser (SYM_PAUSER / PAUSER_ADDRESS)", pauserAddr);
    if (reuseTimelockAddr) requireAddress("timelock (SYM_TIMELOCK)", reuseTimelockAddr);

    const treasury = m.getParameter<string>("treasury", treasuryAddr);
    const initialAdmin = m.getParameter<string>("initialAdmin", initialAdminAddr);
    const pauser = m.getParameter<string>("pauser", pauserAddr);
    const performanceFeeBps = m.getParameter<number>("performanceFeeBps", envNumber(0, "SYM_PERFORMANCE_FEE_BPS"));
    const feeCollectBps = m.getParameter<number>("feeCollectBps", envNumber(0, "SYM_FEE_COLLECT_BPS"));
    const maxFeeBps = m.getParameter<number>("maxFeeBps", envNumber(2000, "SYM_MAX_FEE_BPS"));
    const minPositionLiquidity = m.getParameter<bigint>(
        "uniV3MinPositionLiquidity",
        envBigInt(BSC_LP_MIN_POSITION_LIQUIDITY, "SYM_UNIV3_MIN_POSITION_LIQUIDITY"),
    );
    const twapWindow = envNumber(BSC_TWAP_WINDOW, "SYM_TWAP_WINDOW");

    const uniV3YieldHandler = m.contract("UniV3YieldHandler", [
        BSC_PANCAKE_V3_NPM_ADDRESS,
        BSC_USDT_ADDRESS,
        BSC_PANCAKE_SMART_ROUTER_ADDRESS,
        BSC_UNISWAP_V3_FACTORY_ADDRESS,
    ]);

    const twapSeeds = [
        {
            token: BSC_ETH_ADDRESS,
            config: { pool: BSC_TWAP_REF_ETH_USDT_POOL, window: twapWindow, minCardinality: BSC_TWAP_CARDINALITY },
        },
    ];

    const safeYieldManager = m.contract(
        "SafeYieldManager",
        [
            registryArg,
            BSC_USDT_ADDRESS,
            BSC_WBNB_ADDRESS,
            [YieldProtocol.UNISWAP_V3],
            [uniV3YieldHandler],
            [BSC_POOL_PARAMS],
            [0n],
            [minPositionLiquidity],
            twapSeeds,
            treasury,
            performanceFeeBps,
            feeCollectBps,
            maxFeeBps,
            initialAdmin,
            timelockArg,
            pauser,
        ],
        timelock ? { after: [timelock] } : undefined,
    );

    return { uniV3YieldHandler, safeYieldManager, ...(timelock ? { timelock } : {}) };
});

/**
 * Reads the BNB Smart Chain deployment back from chain and checks every role,
 * link and parameter against what docs/bsc-deployment.md says it must be.
 * Run after `yarn deploy:bsc:*` (and again after the pauser turns debt swap
 * off); the printed table is the source for the permissions page.
 *
 *   npx hardhat run scripts/checkBscDeployment.ts --network bsc
 *
 * Env: ADMIN_ADDRESS, PAUSER_ADDRESS, TREASURY (required); TIMELOCK_ADMIN
 * (default ADMIN_ADDRESS); SAFE_OPERATOR_ADDRESS (default the KMS operator);
 * TIMELOCK_DELAY (default 172800); DEPLOYER_ADDRESS (optional: checked to hold
 * no admin role); MANIFEST (default deployments/bsc.json).
 * Exit code 1 unless every check passes.
 */
import hre from "hardhat";
import fs from "fs";
import path from "path";
import {
    BSC_AGENT_ID_ADDRESS,
    BSC_AAVE_V3_DATA_PROVIDER_ADDRESS,
    BSC_AAVE_V3_POOL_ADDRESS,
    BSC_CHAIN_ID,
    BSC_ETH_ADDRESS,
    BSC_LP_FEE_TIER,
    BSC_LP_MIN_POSITION_LIQUIDITY,
    BSC_LP_OPERATOR_ROLE_KEY,
    BSC_PANCAKE_SMART_ROUTER_ADDRESS,
    BSC_PANCAKE_V3_NPM_ADDRESS,
    BSC_PARASWAP_V6_ADDRESS,
    BSC_SAFE_OPERATOR_ADDRESS,
    BSC_TWAP_CARDINALITY,
    BSC_TWAP_REF_ETH_USDT_POOL,
    BSC_TWAP_WINDOW,
    BSC_UNISWAP_V3_FACTORY_ADDRESS,
    BSC_USDT_ADDRESS,
    BSC_WBNB_ADDRESS,
    BSC_ZODIAC_MODULE_PROXY_FACTORY_ADDRESS,
    BSC_ZODIAC_ROLES_V2_MASTERCOPY_ADDRESS,
} from "../contractAddresses.bsc";
import { DebtProtocol, YieldProtocol, encodeUniV3PoolParam } from "../contractAddresses";
import { envBigInt, envNumber, envString, makeRequireAddress } from "../ignition/modules/deployHelpers";

const DEFAULT_ADMIN_ROLE = "0x" + "00".repeat(32);
const CRITICAL_ROLE = hre.ethers.id("CRITICAL_ROLE");
const PROPOSER_ROLE = hre.ethers.id("PROPOSER_ROLE");
const EXECUTOR_ROLE = hre.ethers.id("EXECUTOR_ROLE");
const CANCELLER_ROLE = hre.ethers.id("CANCELLER_ROLE");
const AAVE_V3 = DebtProtocol.AAVE_V3;
const UNISWAP_V3 = YieldProtocol.UNISWAP_V3;
const requireAddress = makeRequireAddress("checkBscDeployment");

type Row = { contract: string; check: string; expected: string; actual: string; ok: boolean };
const rows: Row[] = [];

const norm = (v: unknown) => (typeof v === "string" && v.startsWith("0x") ? v.toLowerCase() : String(v));

function expectEq(contract: string, check: string, actual: unknown, expected: unknown) {
    rows.push({
        contract,
        check,
        expected: String(expected),
        actual: String(actual),
        ok: norm(actual) === norm(expected),
    });
}

function requireEnvAddress(...names: string[]): string {
    const value = envString(...names);
    requireAddress(names.join(" / "), value);
    return value;
}

async function main() {
    const chainId = Number((await hre.ethers.provider.getNetwork()).chainId);
    if (chainId !== BSC_CHAIN_ID) throw new Error(`Expected chain ${BSC_CHAIN_ID}, connected to ${chainId}`);

    const manifestPath = envString("MANIFEST") || path.join(__dirname, "..", "deployments", "bsc.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (manifest.chainId !== undefined && Number(manifest.chainId) !== chainId) {
        throw new Error(`Manifest chainId ${manifest.chainId} does not match provider chain ${chainId}`);
    }
    const contracts: Record<string, string> = manifest.contracts ?? manifest;
    const addressOf = (key: string) => {
        const address = contracts[key];
        requireAddress(`${key} in ${manifestPath}`, address);
        return address;
    };

    const admin = requireEnvAddress("ADMIN_ADDRESS");
    const registryAdmin = requireEnvAddress("REGISTRY_INITIAL_ADMIN", "ADMIN_ADDRESS");
    const pauser = requireEnvAddress("PAUSER_ADDRESS");
    const yieldAdmin = requireEnvAddress("SYM_INITIAL_ADMIN", "INITIAL_ADMIN", "ADMIN_ADDRESS");
    const yieldPauser = requireEnvAddress("SYM_PAUSER", "PAUSER_ADDRESS");
    const treasury = requireEnvAddress("SYM_TREASURY", "TREASURY");
    const timelockAdmin = envString("TIMELOCK_ADMIN") || admin;
    const operator = envString("SAFE_OPERATOR_ADDRESS") || BSC_SAFE_OPERATOR_ADDRESS;
    const timelockDelay = envNumber(172_800, "TIMELOCK_DELAY");
    const deployer = envString("DEPLOYER_ADDRESS");
    if (deployer) requireAddress("DEPLOYER_ADDRESS", deployer);

    const at = (name: string, key: string) => hre.ethers.getContractAt(name, addressOf(key));
    const timelockAddress = addressOf("TimelockControllerModule#TimelockController");
    const registryAddress = addressOf("BscRegistry#ProtocolRegistry");
    const aaveHandlerAddress = addressOf("BscCore#AaveV3DebtHandler");
    const lpHandlerAddress = addressOf("BscYieldManager#UniV3YieldHandler");
    const wrapperAddress = addressOf("BscCore#SafeExecTransactionWrapper");
    expectEq(
        "SafeExecTransactionWrapper",
        "has bytecode",
        (await hre.ethers.provider.getCode(wrapperAddress)) !== "0x",
        true,
    );

    // ── TimelockController ──────────────────────────────────────────────
    const timelock = await at("TimelockController", "TimelockControllerModule#TimelockController");
    expectEq("Timelock", "getMinDelay", await timelock.getMinDelay(), timelockDelay);
    expectEq("Timelock", "proposer = TIMELOCK_ADMIN", await timelock.hasRole(PROPOSER_ROLE, timelockAdmin), true);
    expectEq("Timelock", "executor = TIMELOCK_ADMIN", await timelock.hasRole(EXECUTOR_ROLE, timelockAdmin), true);
    expectEq("Timelock", "canceller = TIMELOCK_ADMIN", await timelock.hasRole(CANCELLER_ROLE, timelockAdmin), true);
    expectEq(
        "Timelock",
        "admin role held by itself",
        await timelock.hasRole(DEFAULT_ADMIN_ROLE, timelockAddress),
        true,
    );
    if (deployer) {
        expectEq(
            "Timelock",
            "deployer holds no admin role",
            await timelock.hasRole(DEFAULT_ADMIN_ROLE, deployer),
            false,
        );
    }

    // ── ProtocolRegistry ────────────────────────────────────────────────
    const registry = await at("ProtocolRegistry", "BscRegistry#ProtocolRegistry");
    expectEq("ProtocolRegistry", "safeOperator", await registry.safeOperator(), operator);
    expectEq("ProtocolRegistry", "timelock", await registry.timelock(), timelockAddress);
    expectEq("ProtocolRegistry", "WETH_ADDRESS (native slot = WBNB)", await registry.WETH_ADDRESS(), BSC_WBNB_ADDRESS);
    expectEq("ProtocolRegistry", "uniswapV3Factory", await registry.uniswapV3Factory(), BSC_UNISWAP_V3_FACTORY_ADDRESS);
    expectEq("ProtocolRegistry", "paraswapV6", await registry.paraswapV6(), BSC_PARASWAP_V6_ADDRESS);
    expectEq("ProtocolRegistry", "whitelisted ETH", await registry.whitelistedTokens(BSC_ETH_ADDRESS), true);
    expectEq("ProtocolRegistry", "whitelisted USDT", await registry.whitelistedTokens(BSC_USDT_ADDRESS), true);
    expectEq(
        "ProtocolRegistry",
        "DEFAULT_ADMIN_ROLE = registry admin",
        await registry.hasRole(DEFAULT_ADMIN_ROLE, registryAdmin),
        true,
    );
    expectEq(
        "ProtocolRegistry",
        "CRITICAL_ROLE = timelock",
        await registry.hasRole(CRITICAL_ROLE, timelockAddress),
        true,
    );
    if (deployer) {
        expectEq(
            "ProtocolRegistry",
            "deployer holds no admin role",
            await registry.hasRole(DEFAULT_ADMIN_ROLE, deployer),
            false,
        );
    }

    // ── AaveV3DebtHandler ───────────────────────────────────────────────
    const aaveHandler = await at("AaveV3DebtHandler", "BscCore#AaveV3DebtHandler");
    expectEq("AaveV3DebtHandler", "aaveV3Pool", await aaveHandler.aaveV3Pool(), BSC_AAVE_V3_POOL_ADDRESS);
    expectEq("AaveV3DebtHandler", "dataProvider", await aaveHandler.dataProvider(), BSC_AAVE_V3_DATA_PROVIDER_ADDRESS);
    expectEq("AaveV3DebtHandler", "registry", await aaveHandler.registry(), registryAddress);

    // ── SafeDebtManager / LeveragedPosition ─────────────────────────────
    for (const [name, key] of [
        ["SafeDebtManager", "BscCore#SafeDebtManager"],
        ["LeveragedPosition", "BscCore#LeveragedPosition"],
    ]) {
        const c: any = await at(name, key);
        expectEq(name, "owner = ADMIN_ADDRESS", await c.owner(), admin);
        expectEq(name, "pauser = PAUSER_ADDRESS", await c.pauser(), pauser);
        expectEq(name, "protocolFee", await c.protocolFee(), 0);
        expectEq(name, "registry", await c.registry(), registryAddress);
        expectEq(name, "handler for AAVE_V3", await c.protocolHandlers(AAVE_V3), aaveHandlerAddress);
        for (const other of [1, 2, 3, 4]) {
            expectEq(name, `no handler for protocol ${other}`, await c.protocolHandlers(other), hre.ethers.ZeroAddress);
        }
        expectEq(name, "not paused", await c.paused(), false);
    }
    const debtManager = await at("SafeDebtManager", "BscCore#SafeDebtManager");
    // Turned off by the pauser after deploy (docs/bsc-deployment.md, "After deploy").
    expectEq(
        "SafeDebtManager",
        "switchFrom AAVE_V3 off",
        await debtManager.protocolEnabledForSwitchFrom(AAVE_V3),
        false,
    );
    expectEq("SafeDebtManager", "switchTo AAVE_V3 off", await debtManager.protocolEnabledForSwitchTo(AAVE_V3), false);

    // ── UniV3YieldHandler (twin factory) ────────────────────────────────
    const lpHandler = await at("UniV3YieldHandler", "BscYieldManager#UniV3YieldHandler");
    expectEq(
        "UniV3YieldHandler",
        "POSITION_MANAGER = Pancake NPM",
        await lpHandler.POSITION_MANAGER(),
        BSC_PANCAKE_V3_NPM_ADDRESS,
    );
    expectEq(
        "UniV3YieldHandler",
        "SWAP_ROUTER = Pancake SmartRouter",
        await lpHandler.SWAP_ROUTER(),
        BSC_PANCAKE_SMART_ROUTER_ADDRESS,
    );
    expectEq(
        "UniV3YieldHandler",
        "FACTORY = Uniswap V3 (twin)",
        await lpHandler.FACTORY(),
        BSC_UNISWAP_V3_FACTORY_ADDRESS,
    );
    expectEq("UniV3YieldHandler", "USDC = USDT", await lpHandler.USDC(), BSC_USDT_ADDRESS);
    expectEq("UniV3YieldHandler", "PROTOCOL", await lpHandler.PROTOCOL(), UNISWAP_V3);

    // ── SafeYieldManager ────────────────────────────────────────────────
    const manager = await at("SafeYieldManager", "BscYieldManager#SafeYieldManager");
    const poolParam = encodeUniV3PoolParam(BSC_ETH_ADDRESS, BSC_USDT_ADDRESS, BSC_LP_FEE_TIER);
    expectEq("SafeYieldManager", "REGISTRY", await manager.REGISTRY(), registryAddress);
    expectEq("SafeYieldManager", "USDC = USDT", await manager.USDC(), BSC_USDT_ADDRESS);
    expectEq("SafeYieldManager", "WETH = WBNB", await manager.WETH(), BSC_WBNB_ADDRESS);
    expectEq("SafeYieldManager", "timelock", await manager.timelock(), timelockAddress);
    expectEq("SafeYieldManager", "treasury", await manager.treasury(), treasury);
    expectEq("SafeYieldManager", "pauser", await manager.pauser(), yieldPauser);
    expectEq("SafeYieldManager", "performanceFeeBps", await manager.performanceFeeBps(), 0);
    expectEq("SafeYieldManager", "feeCollectBps", await manager.feeCollectBps(), 0);
    expectEq("SafeYieldManager", "MAX_FEE_BPS", await manager.MAX_FEE_BPS(), 2000);
    expectEq(
        "SafeYieldManager",
        "DEFAULT_ADMIN_ROLE = yield admin",
        await manager.hasRole(DEFAULT_ADMIN_ROLE, yieldAdmin),
        true,
    );
    expectEq(
        "SafeYieldManager",
        "CRITICAL_ROLE = timelock",
        await manager.hasRole(CRITICAL_ROLE, timelockAddress),
        true,
    );
    if (deployer) {
        expectEq(
            "SafeYieldManager",
            "deployer holds no admin role",
            await manager.hasRole(DEFAULT_ADMIN_ROLE, deployer),
            false,
        );
    }
    expectEq("SafeYieldManager", "handler for UNISWAP_V3", await manager.yieldHandlers(UNISWAP_V3), lpHandlerAddress);
    for (const other of [1, 2, 3]) {
        expectEq(
            "SafeYieldManager",
            `no handler for protocol ${other}`,
            await manager.yieldHandlers(other),
            hre.ethers.ZeroAddress,
        );
    }
    expectEq("SafeYieldManager", "open enabled", await manager.protocolEnabledForOpen(UNISWAP_V3), true);
    expectEq("SafeYieldManager", "close enabled", await manager.protocolEnabledForClose(UNISWAP_V3), true);
    expectEq("SafeYieldManager", "one allowed pool param", await manager.allowedPoolParamCount(UNISWAP_V3), 1);
    expectEq(
        "SafeYieldManager",
        "(ETH, USDT, 100) allowed",
        await manager.isPoolParamAllowed(UNISWAP_V3, poolParam),
        true,
    );
    expectEq("SafeYieldManager", "minPoolLiquidity (twin: must be 0)", await manager.minPoolLiquidity(UNISWAP_V3), 0);
    expectEq(
        "SafeYieldManager",
        "minPositionLiquidity",
        await manager.minPositionLiquidity(UNISWAP_V3),
        envBigInt(BSC_LP_MIN_POSITION_LIQUIDITY, "SYM_UNIV3_MIN_POSITION_LIQUIDITY"),
    );
    const twap = await manager.twapConfigOf(BSC_ETH_ADDRESS);
    expectEq("SafeYieldManager", "TWAP reference for ETH", twap.pool, BSC_TWAP_REF_ETH_USDT_POOL);
    expectEq("SafeYieldManager", "TWAP window", twap.window, envNumber(BSC_TWAP_WINDOW, "SYM_TWAP_WINDOW"));
    expectEq("SafeYieldManager", "TWAP minCardinality", twap.minCardinality, BSC_TWAP_CARDINALITY);
    expectEq("SafeYieldManager", "not paused", await manager.paused(), false);

    // ── AgentIdRegistry ─────────────────────────────────────────────────
    const agentIdRegistry = await at("AgentIdRegistry", "BscAgentIdRegistry#AgentIdRegistry");
    expectEq("AgentIdRegistry", "AGENT_ID", await agentIdRegistry.AGENT_ID(), BSC_AGENT_ID_ADDRESS);

    const setup = await at("LpModuleSetup", "BscLpModuleSetup#LpModuleSetup");
    expectEq(
        "LpModuleSetup",
        "MODULE_PROXY_FACTORY",
        await setup.MODULE_PROXY_FACTORY(),
        BSC_ZODIAC_MODULE_PROXY_FACTORY_ADDRESS,
    );
    expectEq(
        "LpModuleSetup",
        "ROLES_MASTERCOPY",
        await setup.ROLES_MASTERCOPY(),
        BSC_ZODIAC_ROLES_V2_MASTERCOPY_ADDRESS,
    );
    expectEq("LpModuleSetup", "OPERATOR", await setup.OPERATOR(), operator);
    expectEq("LpModuleSetup", "LP_OPERATOR_ROLE_KEY", await setup.LP_OPERATOR_ROLE_KEY(), BSC_LP_OPERATOR_ROLE_KEY);

    // ── Report ──────────────────────────────────────────────────────────
    console.log(`\nBSC deployment check (${manifestPath})\n`);
    for (const r of rows) {
        const detail = r.ok ? r.actual : `expected ${r.expected}, got ${r.actual}`;
        console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.contract.padEnd(18)} ${r.check.padEnd(40)} ${detail}`);
    }
    const failed = rows.filter((r) => !r.ok).length;
    console.log(`\n${rows.length - failed} passed, ${failed} failed`);
    if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});

import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import { envNumber, envString, makeRequireAddress } from "./deployHelpers";

/**
 * Shared TimelockController deployment.
 *
 * `DeployRegistryOnly`, `DeployCore`, and `DeployYieldManager` import this
 * via `m.useModule(TimelockControllerModule)`. Because Ignition derives
 * futures' IDs from `<moduleName>#<contractName>`, the timelock here always
 * has the stable ID `TimelockControllerModule#TimelockController` —
 * regardless of which top-level module called it. The journal at
 * `ignition/deployments/chain-<chainId>/` deduplicates by ID across deploy
 * runs, so calling `yarn deploy:1_core` first and `yarn deploy:2_yield_manager`
 * later reuses the same timelock address.
 *
 * IMPORTANT: parameters are baked in by the FIRST deploy run that executes
 * the sub-module. Subsequent runs reuse the existing address regardless of
 * what env vars they pass. Keep `TIMELOCK_ADMIN` / `TIMELOCK_DELAY` aligned
 * across all parent modules to avoid surprise.
 *
 * Environment variables:
 *  - TIMELOCK_ADMIN: EOA / multisig granted BOTH proposer and executor
 *                    roles. Falls back to ADMIN_ADDRESS. REQUIRED.
 *  - TIMELOCK_DELAY: Minimum delay (seconds) before queued ops can execute.
 *                    Defaults to 172800 (2 days), matching the live deployment.
 */
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const TWO_DAYS = 2 * 24 * 60 * 60;
const requireAddress = makeRequireAddress("TimelockControllerModule");

export default buildModule("TimelockControllerModule", (m) => {
    // envString / envNumber treat a blank `X=` line as unset, so an empty
    // TIMELOCK_DELAY falls back to two days instead of becoming Number("") = 0.
    const delayValue = envNumber(TWO_DAYS, "TIMELOCK_DELAY");
    if (!Number.isSafeInteger(delayValue) || delayValue <= 0) {
        throw new Error(`TimelockControllerModule: TIMELOCK_DELAY must be a positive integer, got "${delayValue}"`);
    }
    const adminAddress = envString("TIMELOCK_ADMIN", "ADMIN_ADDRESS");
    if (adminAddress) requireAddress("admin (TIMELOCK_ADMIN / ADMIN_ADDRESS)", adminAddress);
    const admin = m.getParameter<string>("admin", adminAddress);
    const delay = m.getParameter<number>("delay", delayValue);

    const timelock = m.contract("TimelockController", [
        delay,
        [admin], // proposers
        [admin], // executors
        ZERO_ADDRESS, // no separate admin — timelock holds DEFAULT_ADMIN_ROLE on itself
    ]);

    return { timelock };
});

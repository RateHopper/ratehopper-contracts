import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import { envString, makeRequireAddress } from "./deployHelpers";

const MODULE_NAME = "DeploySignalRootRegistry";
const requireAddress = makeRequireAddress(MODULE_NAME);

/**
 * Deploys SignalRootRegistry, the on-chain record of signal-ledger batch roots.
 *
 * SIGNAL_ROOT_REGISTRY_OWNER: the Safe that may replace the committer.
 * SIGNAL_ROOT_REGISTRY_COMMITTER: the operator address (RHOperator). The monorepo
 * worker sends `commitRoot` through the signing gateway, whose policy allows only
 * that call on this contract. The owner can move the role to another key with
 * `setCommitter`. The committer must not be the owner.
 */
export default buildModule(MODULE_NAME, (m) => {
    const owner = envString("SIGNAL_ROOT_REGISTRY_OWNER");
    const committer = envString("SIGNAL_ROOT_REGISTRY_COMMITTER");
    requireAddress("SIGNAL_ROOT_REGISTRY_OWNER", owner);
    requireAddress("SIGNAL_ROOT_REGISTRY_COMMITTER", committer);

    if (committer.toLowerCase() === owner.toLowerCase()) {
        throw new Error(`${MODULE_NAME}: SIGNAL_ROOT_REGISTRY_COMMITTER must not be the owner (${owner}).`);
    }

    const signalRootRegistry = m.contract("SignalRootRegistry", [owner, committer]);

    return { signalRootRegistry };
});

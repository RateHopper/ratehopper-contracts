import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import { envString, makeRequireAddress } from "./deployHelpers";

const requireAddress = makeRequireAddress("DeploySignalRootRegistry");

/**
 * Deploys SignalRootRegistry, the on-chain record of signal-ledger batch roots.
 *
 * SIGNAL_ROOT_REGISTRY_OWNER: the Safe that may replace the committer.
 * SIGNAL_ROOT_REGISTRY_COMMITTER: the address that commits roots (the operator
 * signing-gateway address once its policy allows `commitRoot` on this contract).
 */
export default buildModule("DeploySignalRootRegistry", (m) => {
    const owner = envString("SIGNAL_ROOT_REGISTRY_OWNER");
    const committer = envString("SIGNAL_ROOT_REGISTRY_COMMITTER");
    requireAddress("SIGNAL_ROOT_REGISTRY_OWNER", owner);
    requireAddress("SIGNAL_ROOT_REGISTRY_COMMITTER", committer);

    const signalRootRegistry = m.contract("SignalRootRegistry", [owner, committer]);

    return { signalRootRegistry };
});

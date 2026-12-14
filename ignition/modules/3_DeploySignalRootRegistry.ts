import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import { envString, makeRequireAddress } from "./deployHelpers";

const MODULE_NAME = "DeploySignalRootRegistry";
const requireAddress = makeRequireAddress(MODULE_NAME);

/**
 * Deploys SignalRootRegistry, the on-chain record of signal-ledger batch roots.
 *
 * SIGNAL_ROOT_REGISTRY_OWNER: the Safe that may replace the committer.
 * SIGNAL_ROOT_REGISTRY_COMMITTER: a dedicated committer KMS key in the signing
 * gateway, used only for `commitRoot`. It is separate from RHOperator, so it must
 * not be the operator address or the owner.
 * SAFE_OPERATOR_ADDRESS: the operator address, required here only to refuse a
 * committer equal to it.
 */
export default buildModule(MODULE_NAME, (m) => {
    const owner = envString("SIGNAL_ROOT_REGISTRY_OWNER");
    const committer = envString("SIGNAL_ROOT_REGISTRY_COMMITTER");
    const operator = envString("SAFE_OPERATOR_ADDRESS");
    requireAddress("SIGNAL_ROOT_REGISTRY_OWNER", owner);
    requireAddress("SIGNAL_ROOT_REGISTRY_COMMITTER", committer);
    requireAddress("SAFE_OPERATOR_ADDRESS", operator);

    const committerKey = committer.toLowerCase();
    if (committerKey === owner.toLowerCase()) {
        throw new Error(
            `${MODULE_NAME}: SIGNAL_ROOT_REGISTRY_COMMITTER must be a dedicated key, not the owner (${owner}).`,
        );
    }
    if (committerKey === operator.toLowerCase()) {
        throw new Error(
            `${MODULE_NAME}: SIGNAL_ROOT_REGISTRY_COMMITTER must be a dedicated key, not the operator ` +
                `(SAFE_OPERATOR_ADDRESS ${operator}).`,
        );
    }

    const signalRootRegistry = m.contract("SignalRootRegistry", [owner, committer]);

    return { signalRootRegistry };
});

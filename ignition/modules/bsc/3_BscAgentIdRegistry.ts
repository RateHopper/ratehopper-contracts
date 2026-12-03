import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import { BSC_AGENT_ID_ADDRESS } from "../../../contractAddresses.bsc";

/**
 * AgentIdRegistry on BNB Smart Chain: no admin, no funds, the Agent ID
 * contract is its only constructor argument.
 *
 * Usage:
 *   npx hardhat ignition deploy ignition/modules/bsc/3_BscAgentIdRegistry.ts --network bsc --verify
 */
export default buildModule("BscAgentIdRegistry", (m) => {
    const agentIdRegistry = m.contract("AgentIdRegistry", [BSC_AGENT_ID_ADDRESS]);
    return { agentIdRegistry };
});

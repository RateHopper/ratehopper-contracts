import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import BscRegistryModule from "./0_BscRegistry";
import {
    BSC_AAVE_V3_DATA_PROVIDER_ADDRESS,
    BSC_AAVE_V3_POOL_ADDRESS,
    BSC_UNISWAP_V3_FACTORY_ADDRESS,
} from "../../../contractAddresses.bsc";
import { DebtProtocol } from "../../../contractAddresses";
import { envString, makeRequireAddress } from "../deployHelpers";

const requireAddress = makeRequireAddress("BscCore");

/**
 * The debt side on BNB Smart Chain, for Self Repay on Aave V3 BNB only.
 *
 *  1. ProtocolRegistry (BscRegistry)
 *  2. AaveV3DebtHandler → the only handler
 *  3. SafeDebtManager([AAVE_V3]) → ownership to ADMIN_ADDRESS
 *  4. LeveragedPosition([AAVE_V3]) → ownership to ADMIN_ADDRESS (owner's Self Repay close only)
 *  5. SafeExecTransactionWrapper (owner withdraw path)
 *
 * After deploy, the PAUSER (a multisig, so not part of this module) turns
 * debt swap off: SafeDebtManager.setProtocolEnabledForSwitchFrom(AAVE_V3, false)
 * and setProtocolEnabledForSwitchTo(AAVE_V3, false). See docs/bsc-deployment.md.
 *
 * Environment variables:
 *  - ADMIN_ADDRESS:  final owner of SafeDebtManager and LeveragedPosition (multisig Safe).
 *  - PAUSER_ADDRESS: pauser of both (multisig Safe); fixed at deploy, no setter.
 *  - plus the BscRegistry variables.
 *
 * Usage:
 *   npx hardhat ignition deploy ignition/modules/bsc/1_BscCore.ts --network bsc --verify
 */
export default buildModule("BscCore", (m) => {
    const adminAddress = envString("ADMIN_ADDRESS");
    const pauserAddress = envString("PAUSER_ADDRESS");
    requireAddress("admin (ADMIN_ADDRESS)", adminAddress);
    requireAddress("pauser (PAUSER_ADDRESS)", pauserAddress);

    const { registry, registryConfigured } = m.useModule(BscRegistryModule);

    const aaveV3Handler = m.contract(
        "AaveV3DebtHandler",
        [BSC_AAVE_V3_POOL_ADDRESS, BSC_AAVE_V3_DATA_PROVIDER_ADDRESS, BSC_UNISWAP_V3_FACTORY_ADDRESS, registry],
        { after: [registryConfigured] },
    );

    const protocols = [DebtProtocol.AAVE_V3];
    const handlers = [aaveV3Handler];

    const safeDebtManager = m.contract("SafeDebtManager", [registry, protocols, handlers, pauserAddress], {
        after: [aaveV3Handler],
    });
    const safeDebtManagerTransfer = m.call(safeDebtManager, "transferOwnership", [adminAddress], {
        id: "safeDebtManager_transferOwnership",
    });

    const leveragedPosition = m.contract("LeveragedPosition", [registry, protocols, handlers, pauserAddress], {
        after: [safeDebtManagerTransfer],
    });
    const leveragedPositionTransfer = m.call(leveragedPosition, "transferOwnership", [adminAddress], {
        id: "leveragedPosition_transferOwnership",
    });

    const safeExecTransactionWrapper = m.contract("SafeExecTransactionWrapper", [], {
        after: [leveragedPositionTransfer],
    });

    return { registry, aaveV3Handler, safeDebtManager, leveragedPosition, safeExecTransactionWrapper };
});

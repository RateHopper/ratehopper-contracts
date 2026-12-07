import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import {
    BSC_LP_OPERATOR_ROLE_KEY,
    BSC_SAFE_OPERATOR_ADDRESS,
    BSC_ZODIAC_MODULE_PROXY_FACTORY_ADDRESS,
    BSC_ZODIAC_ROLES_V2_MASTERCOPY_ADDRESS,
} from "../../../contractAddresses.bsc";
import { envString, makeRequireAddress } from "../deployHelpers";

const requireAddress = makeRequireAddress("BscLpModuleSetup");

export default buildModule("BscLpModuleSetup", (m) => {
    const operator = envString("SAFE_OPERATOR_ADDRESS") || BSC_SAFE_OPERATOR_ADDRESS;
    requireAddress("operator (SAFE_OPERATOR_ADDRESS)", operator);

    const lpModuleSetup = m.contract("LpModuleSetup", [
        BSC_ZODIAC_MODULE_PROXY_FACTORY_ADDRESS,
        BSC_ZODIAC_ROLES_V2_MASTERCOPY_ADDRESS,
        operator,
        BSC_LP_OPERATOR_ROLE_KEY,
    ]);

    return { lpModuleSetup };
});

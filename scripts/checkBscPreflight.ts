import assert from "node:assert/strict";
import hre, { ethers } from "hardhat";
import * as bsc from "../contractAddresses.bsc";
import { envNumber, envString, makeRequireAddress } from "../ignition/modules/deployHelpers";

const requireAddress = makeRequireAddress("checkBscPreflight");
const UNI_POOL_ABI = [
    "function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16 observationIndex,uint16 observationCardinality,uint16 observationCardinalityNext,uint8 feeProtocol,bool unlocked)",
    "function observations(uint256) view returns (uint32 blockTimestamp,int56,uint160,bool initialized)",
    "function observe(uint32[]) view returns (int56[],uint160[])",
];

async function checkBscDependencies() {
    const { provider } = ethers;
    const block = await provider.getBlock("latest");
    assert(block, "BSC latest block is unavailable");
    const atBlock = { blockTag: block.number };
    for (const [name, address] of Object.entries(bsc)) {
        if (typeof address !== "string" || name === "BSC_SAFE_OPERATOR_ADDRESS" || name === "BSC_LP_OPERATOR_ROLE_KEY")
            continue;
        requireAddress(name, address);
        assert.notEqual(await provider.getCode(address, block.number), "0x", `${name} has no code on BSC`);
    }

    const uniswap = await ethers.getContractAt("IUniswapV3Factory", bsc.BSC_UNISWAP_V3_FACTORY_ADDRESS);
    const pancake = await ethers.getContractAt("IUniswapV3Factory", bsc.BSC_PANCAKE_V3_FACTORY_ADDRESS);
    const poolLookups = [
        [pancake, bsc.BSC_ETH_ADDRESS, bsc.BSC_USDT_ADDRESS, bsc.BSC_LP_FEE_TIER, bsc.BSC_PANCAKE_ETH_USDT_100_POOL],
        [
            uniswap,
            bsc.BSC_ETH_ADDRESS,
            bsc.BSC_USDT_ADDRESS,
            bsc.BSC_LP_FEE_TIER,
            bsc.BSC_UNISWAP_ETH_USDT_100_TWIN_POOL,
        ],
        [uniswap, bsc.BSC_ETH_ADDRESS, bsc.BSC_USDT_ADDRESS, 500, bsc.BSC_TWAP_REF_ETH_USDT_POOL],
        [uniswap, bsc.BSC_USDT_ADDRESS, bsc.BSC_USDC_ADDRESS, 100, bsc.BSC_FLASH_POOL_USDT_USDC_100],
    ] as const;
    for (const [factory, token0, token1, fee, expected] of poolLookups) {
        assert.equal(
            await factory.getPool(token0, token1, fee, atBlock),
            ethers.getAddress(expected),
            `Factory mismatch for ${expected}`,
        );
    }
    const pancakePool = new ethers.Contract(
        bsc.BSC_PANCAKE_ETH_USDT_100_POOL,
        ["function liquidity() view returns (uint128)"],
        provider,
    );
    assert((await pancakePool.liquidity(atBlock)) > 0n, "Pancake ETH/USDT pool has no active liquidity");
    const twin = new ethers.Contract(bsc.BSC_UNISWAP_ETH_USDT_100_TWIN_POOL, UNI_POOL_ABI, provider);
    assert((await twin.slot0(atBlock)).sqrtPriceX96 > 0n, "Uniswap V3 twin pool is not initialized");

    const twap = new ethers.Contract(bsc.BSC_TWAP_REF_ETH_USDT_POOL, UNI_POOL_ABI, provider);
    const window = envNumber(bsc.BSC_TWAP_WINDOW, "SYM_TWAP_WINDOW");
    assert(Number.isSafeInteger(window) && window >= 1800 && window <= 0xffffffff, "Invalid BSC TWAP window");
    const { observationIndex, observationCardinality } = await twap.slot0(atBlock);
    assert(observationCardinality >= bsc.BSC_TWAP_CARDINALITY, "BSC TWAP pool has too few observations");
    const observation = await twap.observations(observationIndex, atBlock);
    assert(
        observation.initialized && block.timestamp - Number(observation.blockTimestamp) <= window / 4,
        "BSC TWAP observation is stale",
    );
    await twap.observe([window, 0], atBlock);

    const addresses = await ethers.getContractAt("IPoolAddressesProvider", bsc.BSC_AAVE_V3_ADDRESSES_PROVIDER);
    assert.equal(await addresses.getPool(atBlock), bsc.BSC_AAVE_V3_POOL_ADDRESS, "Unexpected Aave V3 pool");
    assert.equal(
        await addresses.getPoolDataProvider(atBlock),
        bsc.BSC_AAVE_V3_DATA_PROVIDER_ADDRESS,
        "Unexpected Aave V3 data provider",
    );
    assert.equal(await addresses.getPriceOracle(atBlock), bsc.BSC_AAVE_V3_ORACLE_ADDRESS, "Unexpected Aave V3 oracle");
    const reserves = await ethers.getContractAt("IAaveProtocolDataProvider", bsc.BSC_AAVE_V3_DATA_PROVIDER_ADDRESS);
    for (const [asset, flag] of [
        [bsc.BSC_ETH_ADDRESS, "usageAsCollateralEnabled"],
        [bsc.BSC_USDT_ADDRESS, "borrowingEnabled"],
    ] as const) {
        const reserve = await reserves.getReserveConfigurationData(asset, atBlock);
        assert(
            reserve.decimals === 18n && reserve.isActive && !reserve.isFrozen && reserve[flag],
            `Aave V3 reserve is unavailable for ${asset}`,
        );
        assert(!(await reserves.getPaused(asset, atBlock)), `Aave V3 reserve is paused for ${asset}`);
    }

    const usdt = new ethers.Contract(
        bsc.BSC_USDT_ADDRESS,
        ["function balanceOf(address) view returns (uint256)"],
        provider,
    );
    const flashBalance = await usdt.balanceOf(bsc.BSC_FLASH_POOL_USDT_USDC_100, atBlock);
    assert(flashBalance > 0n, "Uniswap V3 flash pool has no USDT");
    console.log(
        `BSC dependencies passed at block ${block.number}. Flash pool USDT balance: ${ethers.formatUnits(flashBalance, 18)}`,
    );
}

async function checkBscAuthorities() {
    const admin = envString("ADMIN_ADDRESS");
    const authorityAddresses = {
        ADMIN_ADDRESS: admin,
        REGISTRY_INITIAL_ADMIN: envString("REGISTRY_INITIAL_ADMIN", "ADMIN_ADDRESS"),
        TIMELOCK_ADMIN: envString("TIMELOCK_ADMIN", "ADMIN_ADDRESS"),
        PAUSER_ADDRESS: envString("PAUSER_ADDRESS"),
        SYM_INITIAL_ADMIN: envString("SYM_INITIAL_ADMIN", "INITIAL_ADMIN", "ADMIN_ADDRESS"),
        SYM_PAUSER: envString("SYM_PAUSER", "PAUSER_ADDRESS"),
    };
    for (const [name, address] of Object.entries(authorityAddresses)) {
        requireAddress(name, address);
        assert.notEqual(await ethers.provider.getCode(address), "0x", `${name} has no code on chain 56`);
        const safe = await ethers.getContractAt("ISafe", address);
        const [owners, threshold] = await Promise.all([safe.getOwners(), safe.getThreshold()]);
        assert(threshold > 0n && threshold <= owners.length, `${name} is not an initialized Safe`);
        console.log(`${name} ${address}, ${threshold}-of-${owners.length} Safe owners: ${owners.join(", ")}`);
    }
    requireAddress("treasury", envString("SYM_TREASURY", "TREASURY"));
    requireAddress("operator", envString("SAFE_OPERATOR_ADDRESS") || bsc.BSC_SAFE_OPERATOR_ADDRESS);

    const [signer] = await ethers.getSigners();
    const deployer = envString("DEPLOYER_ADDRESS") || signer?.address;
    requireAddress("deployer (DEPLOYER_ADDRESS / DEPLOYER_PRIVATE_KEY)", deployer);
    if (signer) assert.equal(ethers.getAddress(deployer), signer.address, "DEPLOYER_ADDRESS does not match signer");
    assert.notEqual(
        ethers.getAddress(deployer),
        ethers.getAddress(authorityAddresses.REGISTRY_INITIAL_ADMIN),
        "Registry admin must differ from the deployer that loses its admin role",
    );
    assert((await ethers.provider.getBalance(deployer)) > 0n, "Deployer has no BNB");
}

async function main() {
    const { chainId } = await ethers.provider.getNetwork();
    assert.equal(chainId, BigInt(bsc.BSC_CHAIN_ID), "Preflight requires BSC chain 56");
    await checkBscDependencies();
    await checkBscAuthorities();
    console.log(`BSC preflight passed on ${hre.network.name}`);
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});

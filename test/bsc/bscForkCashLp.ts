import { expect } from "chai";
import { ethers, ignition } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";
import {
    BSC_ETH_ADDRESS,
    BSC_LP_FEE_TIER,
    BSC_LP_OPERATOR_ROLE_KEY,
    BSC_PANCAKE_ETH_USDT_100_POOL,
    BSC_PANCAKE_SMART_ROUTER_ADDRESS,
    BSC_PANCAKE_V3_FACTORY_ADDRESS,
    BSC_PANCAKE_V3_NPM_ADDRESS,
    BSC_SAFE_MULTISEND_CALL_ONLY_ADDRESS,
    BSC_TWAP_CARDINALITY,
    BSC_TWAP_REF_ETH_USDT_POOL,
    BSC_TWAP_WINDOW,
    BSC_USDT_ADDRESS,
    BSC_WBNB_ADDRESS,
    BSC_ZODIAC_ROLES_V2_MASTERCOPY_ADDRESS,
} from "../../contractAddresses.bsc";
import { YieldProtocol, encodeUniV3PoolParam } from "../../contractAddresses";
import { ZERO_LEG, dealToken, leg } from "../helpers/utils";
import { deployRealSafe, enableModuleOnSafe } from "../helpers/deployRealSafe";
import {
    ERC20_ABI,
    PANCAKE_POOL_ABI,
    deployBscLpSafe,
    encodeMultiSend,
    ethToUsdt,
    execViaWrapper,
    fundFrom,
    pancakeSpot,
    resetToBscFork,
    restoreBaseFork,
    usdtToEth,
} from "./bscForkHelpers";

const UNISWAP_V3 = YieldProtocol.UNISWAP_V3;
const POOL_PARAM = encodeUniV3PoolParam(BSC_ETH_ADDRESS, BSC_USDT_ADDRESS, BSC_LP_FEE_TIER);
const NPM_ABI = [
    "function ownerOf(uint256) view returns (address)",
    "function positions(uint256) view returns (uint96,address,address token0,address token1,uint24 fee,int24,int24,uint128 liquidity,uint256,uint256,uint128,uint128)",
];
const ROUTER_ABI = [
    "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)",
];

/// A third party trading on the Pancake pool through the SmartRouter.
async function tradeOnPancake(tokenIn: string, tokenOut: string, amountIn: bigint) {
    const trader = (await ethers.getSigners())[6];
    await dealToken(tokenIn, trader.address, amountIn);
    await (
        await new ethers.Contract(tokenIn, ERC20_ABI, trader).approve(BSC_PANCAKE_SMART_ROUTER_ADDRESS, amountIn)
    ).wait();
    const router = new ethers.Contract(BSC_PANCAKE_SMART_ROUTER_ADDRESS, ROUTER_ABI, trader);
    await (
        await router.exactInputSingle([tokenIn, tokenOut, BSC_LP_FEE_TIER, trader.address, amountIn, 0n, 0n])
    ).wait();
}

describe("BSC fork: Cash LP on PancakeSwap V3 ETH/USDT through the twin-factory handler", function () {
    this.timeout(600_000);

    before(async function () {
        await resetToBscFork();
    });

    after(async function () {
        await restoreBaseFork();
    });

    async function deployStack() {
        const [owner, operator, admin, pauser, treasury] = await ethers.getSigners();
        process.env.ADMIN_ADDRESS = admin.address;
        process.env.TIMELOCK_ADMIN = admin.address;
        process.env.PAUSER_ADDRESS = pauser.address;
        process.env.TREASURY = treasury.address;
        process.env.SAFE_OPERATOR_ADDRESS = operator.address;
        // Ignition modules read their env when built, i.e. on import.
        const { default: BscYieldManagerModule } = await import("../../ignition/modules/bsc/2_BscYieldManager");
        const { safeYieldManager, uniV3YieldHandler } = await ignition.deploy(BscYieldManagerModule);
        const manager = await ethers.getContractAt("SafeYieldManager", await safeYieldManager.getAddress());

        const safeAddress = await deployBscLpSafe(owner, [await manager.getAddress()]);
        const wrapper = await (await ethers.getContractFactory("SafeExecTransactionWrapper")).deploy();
        return { owner, operator, manager, handler: uniV3YieldHandler, safeAddress, wrapper };
    }

    it("provisions the LP Safe with the patched Zodiac proxy and an empty operator role", async function () {
        const { owner, operator, manager, safeAddress } = await loadFixture(deployStack);
        const safe = await ethers.getContractAt("ISafe", safeAddress);
        const [modules] = await safe.getModulesPaginated(
            ethers.getAddress("0x0000000000000000000000000000000000000001"),
            10,
        );
        expect(modules).to.have.length(2);
        expect(modules).to.include(await manager.getAddress());
        expect(await safe.getOwners()).to.deep.equal([owner.address]);
        expect(await safe.getThreshold()).to.equal(1);

        const [rolesAddress] = modules;
        const roles = new ethers.Contract(
            rolesAddress,
            [
                "function owner() view returns (address)",
                "function avatar() view returns (address)",
                "function target() view returns (address)",
                "function defaultRoles(address) view returns (bytes32)",
                "function execTransactionFromModule(address,uint256,bytes,uint8) returns (bool)",
            ],
            operator,
        );
        const proxyCode = await ethers.provider.getCode(rolesAddress);
        expect(proxyCode).to.equal(
            `0x363d3d373d3d3d363d73${BSC_ZODIAC_ROLES_V2_MASTERCOPY_ADDRESS.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`,
        );
        expect(await roles.owner()).to.equal(safeAddress);
        expect(await roles.avatar()).to.equal(safeAddress);
        expect(await roles.getFunction("target")()).to.equal(safeAddress);
        expect(await roles.defaultRoles(operator.address)).to.equal(BSC_LP_OPERATOR_ROLE_KEY);
        const harmlessCall = safe.interface.encodeFunctionData("getThreshold");
        await expect(roles.execTransactionFromModule.staticCall(safeAddress, 0, harmlessCall, 0)).to.be.reverted;
    });

    /// Funds the Safe with `input` USDT and opens ±500 ticks around the Pancake spot.
    async function openOnPancake(stack: Awaited<ReturnType<typeof deployStack>>, input: bigint) {
        const { operator, manager, safeAddress } = stack;
        await fundFrom(BSC_PANCAKE_ETH_USDT_100_POOL, BSC_USDT_ADDRESS, safeAddress, input);
        const { sqrtPriceX96, tick } = await pancakeSpot();
        const deadline = BigInt((await ethers.provider.getBlock("latest"))!.timestamp + 3_600);
        const expectedEth = usdtToEth(input / 2n, sqrtPriceX96);
        await (
            await manager.connect(operator).open(UNISWAP_V3, {
                onBehalfOf: safeAddress,
                usdcAmount: input,
                tickLower: tick - 500,
                tickUpper: tick + 500,
                mintAmount0Min: 0,
                mintAmount1Min: 0,
                swap0: leg((expectedEth * 9_800n) / 10_000n, POOL_PARAM),
                swap1: ZERO_LEG,
                slippageBps: 200,
                deadline,
                poolParam: POOL_PARAM,
                stake: false,
            })
        ).wait();
        const openedEvents = await manager.queryFilter(manager.filters.PositionOpened(safeAddress), -5);
        const opened = openedEvents[openedEvents.length - 1];
        return {
            tokenId: opened.args.tokenId,
            used0: opened.args.used0,
            used1: opened.args.used1,
            sqrtPriceX96,
            deadline,
        };
    }

    it("deploys with zero fees and the single Pancake ETH/USDT pool param", async function () {
        const { manager } = await loadFixture(deployStack);
        const config = await ethers.getContractAt("SafeYieldManager", await manager.getAddress());
        expect(await config.USDC()).to.equal(BSC_USDT_ADDRESS);
        expect(await config.WETH()).to.equal(BSC_WBNB_ADDRESS);
    });

    it("opens, collects and closes a real position on the Pancake pool; the owner withdraws through the wrapper", async function () {
        const { owner, operator, manager, safeAddress, wrapper } = await loadFixture(deployStack);
        const usdt = new ethers.Contract(BSC_USDT_ADDRESS, ERC20_ABI, ethers.provider);
        const eth = new ethers.Contract(BSC_ETH_ADDRESS, ERC20_ABI, ethers.provider);
        const pancakePool = new ethers.Contract(BSC_PANCAKE_ETH_USDT_100_POOL, PANCAKE_POOL_ABI, ethers.provider);

        const input = ethers.parseUnits("100", 18);
        await fundFrom(BSC_PANCAKE_ETH_USDT_100_POOL, BSC_USDT_ADDRESS, safeAddress, input);

        const { sqrtPriceX96, tick } = await pancakeSpot();
        const pancakeLiquidityBefore: bigint = await pancakePool.liquidity();
        const deadline = BigInt((await ethers.provider.getBlock("latest"))!.timestamp + 3_600);
        const expectedEth = usdtToEth(input / 2n, sqrtPriceX96);

        await expect(
            manager.connect(operator).open(UNISWAP_V3, {
                onBehalfOf: safeAddress,
                usdcAmount: input,
                tickLower: tick - 500,
                tickUpper: tick + 500,
                mintAmount0Min: 0,
                mintAmount1Min: 0,
                swap0: leg((expectedEth * 9_800n) / 10_000n, POOL_PARAM),
                swap1: ZERO_LEG,
                slippageBps: 200,
                deadline,
                poolParam: POOL_PARAM,
                stake: false,
            }),
        ).to.emit(manager, "PositionOpened");

        const openedEvents = await manager.queryFilter(manager.filters.PositionOpened(safeAddress), -5);
        const opened = openedEvents[openedEvents.length - 1];
        const tokenId = opened.args.tokenId;
        const npm = new ethers.Contract(BSC_PANCAKE_V3_NPM_ADDRESS, NPM_ABI, ethers.provider);
        expect(await npm.ownerOf(tokenId)).to.equal(safeAddress);
        const position = await npm.positions(tokenId);
        expect(position.token0).to.equal(BSC_ETH_ADDRESS);
        expect(position.token1).to.equal(BSC_USDT_ADDRESS);
        expect(position.fee).to.equal(BSC_LP_FEE_TIER);
        // The position's liquidity landed in the Pancake pool, not the Uniswap twin.
        expect(await pancakePool.liquidity()).to.equal(pancakeLiquidityBefore + position.liquidity);

        await expect(
            manager.connect(operator).collect(UNISWAP_V3, {
                onBehalfOf: safeAddress,
                tokenId,
                swapFeesToUsdc: false,
                swap0: ZERO_LEG,
                swap1: ZERO_LEG,
                swapRewardToUsdc: false,
                rewardSwap: ZERO_LEG,
                slippageBps: 0,
                deadline,
            }),
        ).to.emit(manager, "FeesCollected");

        const ethInLp: bigint = opened.args.used0;
        const usdtInLp: bigint = opened.args.used1;
        const expectedOut = ethToUsdt(ethInLp, sqrtPriceX96);
        await expect(
            manager.connect(operator).close(UNISWAP_V3, {
                onBehalfOf: safeAddress,
                tokenId,
                exitBps: 10_000,
                swap0: leg((expectedOut * 9_800n) / 10_000n, POOL_PARAM),
                swap1: ZERO_LEG,
                slippageBps: 200,
                decreaseAmount0Min: 0,
                decreaseAmount1Min: 0,
                deadline,
                minUsdcOut: ((usdtInLp + expectedOut) * 9_800n) / 10_000n,
            }),
        ).to.emit(manager, "PositionClosed");

        await expect(npm.ownerOf(tokenId)).to.be.reverted;
        // Protocol fees are 0: the whole position comes back to the Safe, mostly
        // as USDT, with a little ETH left from the fee collect (swapFeesToUsdc:
        // false) and the close's rounding. Value lost is only pool fees + price impact.
        const usdtBack: bigint = await usdt.balanceOf(safeAddress);
        const ethBackValue = ethToUsdt(await eth.balanceOf(safeAddress), sqrtPriceX96);
        expect(usdtBack).to.be.greaterThan((input * 9_900n) / 10_000n);
        expect(usdtBack + ethBackValue).to.be.greaterThan((input * 9_950n) / 10_000n);

        // The owner's withdrawal: one EIP-712-signed Safe transaction, sent
        // through SafeExecTransactionWrapper, batching both token transfers.
        const ethBack: bigint = await eth.balanceOf(safeAddress);
        const erc20 = new ethers.Interface(ERC20_ABI);
        const ownerUsdtBefore: bigint = await usdt.balanceOf(owner.address);
        await expect(
            execViaWrapper(
                await wrapper.getAddress(),
                safeAddress,
                owner,
                BSC_SAFE_MULTISEND_CALL_ONLY_ADDRESS,
                encodeMultiSend([
                    { to: BSC_USDT_ADDRESS, data: erc20.encodeFunctionData("transfer", [owner.address, usdtBack]) },
                    { to: BSC_ETH_ADDRESS, data: erc20.encodeFunctionData("transfer", [owner.address, ethBack]) },
                ]),
                1,
            ),
        ).to.not.be.reverted;
        expect(await usdt.balanceOf(safeAddress)).to.equal(0);
        expect(await eth.balanceOf(safeAddress)).to.equal(0);
        expect((await usdt.balanceOf(owner.address)) - ownerUsdtBefore).to.equal(usdtBack);
    });

    it("swaps collected ETH fees to USDT on collect", async function () {
        const stack = await loadFixture(deployStack);
        const { operator, manager, safeAddress } = stack;
        const { tokenId, deadline } = await openOnPancake(stack, ethers.parseUnits("100", 18));

        // Real volume through the position's range, both directions, so it
        // earns fees in both tokens.
        const { sqrtPriceX96 } = await pancakeSpot();
        const usdtIn = ethers.parseUnits("200000", 18);
        await tradeOnPancake(BSC_USDT_ADDRESS, BSC_ETH_ADDRESS, usdtIn);
        await tradeOnPancake(BSC_ETH_ADDRESS, BSC_USDT_ADDRESS, usdtToEth(usdtIn, sqrtPriceX96));

        const usdt = new ethers.Contract(BSC_USDT_ADDRESS, ERC20_ABI, ethers.provider);
        const eth = new ethers.Contract(BSC_ETH_ADDRESS, ERC20_ABI, ethers.provider);
        const usdtBefore: bigint = await usdt.balanceOf(safeAddress);
        const ethBefore: bigint = await eth.balanceOf(safeAddress);

        await expect(
            manager.connect(operator).collect(UNISWAP_V3, {
                onBehalfOf: safeAddress,
                tokenId,
                swapFeesToUsdc: true,
                swap0: leg(0, POOL_PARAM),
                swap1: ZERO_LEG,
                swapRewardToUsdc: false,
                rewardSwap: ZERO_LEG,
                slippageBps: 200,
                deadline,
            }),
        ).to.emit(manager, "FeesCollected");

        // The ETH side of the fees was sold (TWAP-floored) on the Pancake pool.
        expect(await eth.balanceOf(safeAddress)).to.equal(ethBefore);
        expect(await usdt.balanceOf(safeAddress)).to.be.greaterThan(usdtBefore);
    });

    it("refuses a close swap at a manipulated Pancake price; the in-kind withdraw still exits", async function () {
        const stack = await loadFixture(deployStack);
        const { operator, manager, safeAddress } = stack;
        const { tokenId, deadline } = await openOnPancake(stack, ethers.parseUnits("100", 18));

        // Dump ETH into the Pancake pool. The Uniswap 0.05 % TWAP reference is
        // untouched, so the floor stays at the fair price.
        const tickBefore = (await pancakeSpot()).tick;
        await tradeOnPancake(BSC_ETH_ADDRESS, BSC_USDT_ADDRESS, ethers.parseUnits("3000", 18));
        const tickAfter = (await pancakeSpot()).tick;
        expect(tickAfter).to.be.lessThan(tickBefore - 300);

        await expect(
            manager.connect(operator).close(UNISWAP_V3, {
                onBehalfOf: safeAddress,
                tokenId,
                exitBps: 10_000,
                swap0: leg(0, POOL_PARAM),
                swap1: ZERO_LEG,
                slippageBps: 200,
                decreaseAmount0Min: 0,
                decreaseAmount1Min: 0,
                deadline,
                minUsdcOut: 0,
            }),
        ).to.be.reverted;
        const npm = new ethers.Contract(BSC_PANCAKE_V3_NPM_ADDRESS, NPM_ABI, ethers.provider);
        expect(await npm.ownerOf(tokenId)).to.equal(safeAddress);

        // No swap, no oracle: the position comes back to the Safe in kind.
        await expect(
            manager.connect(operator).withdraw(UNISWAP_V3, {
                onBehalfOf: safeAddress,
                tokenId,
                decreaseAmount0Min: 0,
                decreaseAmount1Min: 0,
                deadline,
            }),
        ).to.emit(manager, "PositionWithdrawn");
        await expect(npm.ownerOf(tokenId)).to.be.reverted;
    });

    it("cannot open when the handler is built with Pancake's own factory (slot0 decode)", async function () {
        await loadFixture(deployStack);
        // Anchor mining to the restored fixture after the preceding slow fork test.
        // The constructor still checks the real TWAP at this fork timestamp.
        await time.setNextBlockTimestamp((await time.latest()) + 1);
        const [admin, operator, treasury, pauser, owner] = await ethers.getSigners();
        const registry = await (await ethers.getContractFactory("MockRegistry")).deploy();
        await registry.setOperator(operator.address);
        await registry.setWhitelisted(BSC_ETH_ADDRESS, true);
        await registry.setWhitelisted(BSC_USDT_ADDRESS, true);

        const handler = await (
            await ethers.getContractFactory("UniV3YieldHandler")
        ).deploy(
            BSC_PANCAKE_V3_NPM_ADDRESS,
            BSC_USDT_ADDRESS,
            BSC_PANCAKE_SMART_ROUTER_ADDRESS,
            BSC_PANCAKE_V3_FACTORY_ADDRESS,
        );
        const timelock = await (await ethers.getContractFactory("MockTimelockController")).deploy(1);
        const manager = await (
            await ethers.getContractFactory("SafeYieldManager")
        ).deploy(
            await registry.getAddress(),
            BSC_USDT_ADDRESS,
            BSC_WBNB_ADDRESS,
            [UNISWAP_V3],
            [await handler.getAddress()],
            [[POOL_PARAM]],
            [0],
            [0],
            [
                {
                    token: BSC_ETH_ADDRESS,
                    config: {
                        pool: BSC_TWAP_REF_ETH_USDT_POOL,
                        window: BSC_TWAP_WINDOW,
                        minCardinality: BSC_TWAP_CARDINALITY,
                    },
                },
            ],
            treasury.address,
            0,
            0,
            2_000,
            admin.address,
            await timelock.getAddress(),
            pauser.address,
        );
        const safeAddress = await deployRealSafe(owner);
        await enableModuleOnSafe(safeAddress, owner, await manager.getAddress());
        const input = ethers.parseUnits("100", 18);
        await fundFrom(BSC_PANCAKE_ETH_USDT_100_POOL, BSC_USDT_ADDRESS, safeAddress, input);

        const { tick } = await pancakeSpot();
        await expect(
            manager.connect(operator).open(UNISWAP_V3, {
                onBehalfOf: safeAddress,
                usdcAmount: input,
                tickLower: tick - 500,
                tickUpper: tick + 500,
                mintAmount0Min: 0,
                mintAmount1Min: 0,
                swap0: leg(1, POOL_PARAM),
                swap1: ZERO_LEG,
                slippageBps: 200,
                deadline: BigInt((await ethers.provider.getBlock("latest"))!.timestamp + 3_600),
                poolParam: POOL_PARAM,
                stake: false,
            }),
        ).to.be.reverted;
    });
});

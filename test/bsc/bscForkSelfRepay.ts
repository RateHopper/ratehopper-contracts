import { expect } from "chai";
import axios from "axios";
import { ethers, ignition } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import {
    BSC_AAVE_A_ETH_ADDRESS,
    BSC_AAVE_V3_ORACLE_ADDRESS,
    BSC_AAVE_V3_POOL_ADDRESS,
    BSC_AAVE_VARIABLE_DEBT_USDT_ADDRESS,
    BSC_ETH_ADDRESS,
    BSC_FLASH_POOL_USDT_USDC_100,
    BSC_PANCAKE_ETH_USDT_100_POOL,
    BSC_SAFE_MULTISEND_CALL_ONLY_ADDRESS,
    BSC_USDT_ADDRESS,
} from "../../contractAddresses.bsc";
import { DebtProtocol } from "../../contractAddresses";
import {
    ERC20_ABI,
    deployBscLpSafe,
    encodeMultiSend,
    execAsOwner,
    execViaWrapper,
    fundFrom,
    resetToBscFork,
    restoreBaseFork,
} from "./bscForkHelpers";

const AAVE_POOL_ABI = [
    "function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode)",
    "function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf)",
];
const ORACLE_ABI = ["function getAssetPrice(address) view returns (uint256)"];
const SAFE_ABI = ["function enableModule(address module)"];
const MAX = ethers.MaxUint256;

const COLLATERAL = ethers.parseUnits("0.1", 18); // ETH
const LTV_BPS = 5_000n; // Self Repay default

/// The owner's Paraswap quote for the Self Repay close: buy `usdtOut` (the
/// flash loan plus its fee) with ETH, on PancakeSwap V3 so the route is
/// reproducible on the fork and never touches the Uniswap flash pool.
async function paraswapBuyUsdtWithEth(usdtOut: bigint, userAddress: string) {
    const response = await axios.get("https://api.paraswap.io/swap", {
        params: {
            srcToken: BSC_ETH_ADDRESS,
            srcDecimals: 18,
            destToken: BSC_USDT_ADDRESS,
            destDecimals: 18,
            amount: usdtOut,
            side: "BUY",
            network: "56",
            slippage: "200",
            userAddress,
            includeDEXS: "PancakeSwapV3",
            version: 6.2,
        },
        timeout: 30_000,
    });
    return {
        srcAmount: (BigInt(response.data.priceRoute.srcAmount) * 1020n) / 1000n,
        swapData: response.data.txParams.data as string,
    };
}

describe("BSC fork: Self Repay on Aave V3 BNB (ETH collateral, USDT debt)", function () {
    this.timeout(600_000);

    before(async function () {
        await resetToBscFork();
    });

    after(async function () {
        await restoreBaseFork();
    });

    async function deployAndBorrow() {
        const [owner, operator, admin, pauser, stranger] = await ethers.getSigners();
        process.env.ADMIN_ADDRESS = admin.address;
        process.env.TIMELOCK_ADMIN = admin.address;
        process.env.PAUSER_ADDRESS = pauser.address;
        process.env.TREASURY = admin.address;
        process.env.SAFE_OPERATOR_ADDRESS = operator.address;
        const { default: BscCoreModule } = await import("../../ignition/modules/bsc/1_BscCore");
        const deployed = await ignition.deploy(BscCoreModule);
        const debtManager = await ethers.getContractAt("SafeDebtManager", await deployed.safeDebtManager.getAddress());
        const leveraged = await ethers.getContractAt(
            "LeveragedPosition",
            await deployed.leveragedPosition.getAddress(),
        );

        const { default: BscYieldManagerModule } = await import("../../ignition/modules/bsc/2_BscYieldManager");
        const { safeYieldManager } = await ignition.deploy(BscYieldManagerModule);
        const safeAddress = await deployBscLpSafe(owner, [await safeYieldManager.getAddress()]);
        await fundFrom(BSC_PANCAKE_ETH_USDT_100_POOL, BSC_ETH_ADDRESS, safeAddress, COLLATERAL);

        // The owner's borrow: supply ETH, borrow USDT at the chosen LTV,
        // enable SafeDebtManager and approve it the aToken (approach B).
        const price: bigint = await new ethers.Contract(
            BSC_AAVE_V3_ORACLE_ADDRESS,
            ORACLE_ABI,
            ethers.provider,
        ).getAssetPrice(BSC_ETH_ADDRESS);
        const borrowAmount = (((COLLATERAL * price) / 10n ** 8n) * LTV_BPS) / 10_000n;
        const erc20 = new ethers.Interface(ERC20_ABI);
        const aave = new ethers.Interface(AAVE_POOL_ABI);
        const debtManagerAddress = await debtManager.getAddress();
        const wrapperAddress = await deployed.safeExecTransactionWrapper.getAddress();
        const safe = await ethers.getContractAt("ISafe", safeAddress);
        expect(await safe.isModuleEnabled(await safeYieldManager.getAddress())).to.be.true;
        expect(await safe.isModuleEnabled(debtManagerAddress)).to.be.false;
        // One EIP-712-signed Safe transaction through the wrapper, batching the
        // whole borrow with MultiSendCallOnly — the shape the skill sends.
        await execViaWrapper(
            wrapperAddress,
            safeAddress,
            owner,
            BSC_SAFE_MULTISEND_CALL_ONLY_ADDRESS,
            encodeMultiSend([
                {
                    to: BSC_ETH_ADDRESS,
                    data: erc20.encodeFunctionData("approve", [BSC_AAVE_V3_POOL_ADDRESS, COLLATERAL]),
                },
                {
                    to: BSC_AAVE_V3_POOL_ADDRESS,
                    data: aave.encodeFunctionData("supply", [BSC_ETH_ADDRESS, COLLATERAL, safeAddress, 0]),
                },
                {
                    to: BSC_AAVE_V3_POOL_ADDRESS,
                    data: aave.encodeFunctionData("borrow", [BSC_USDT_ADDRESS, borrowAmount, 2, 0, safeAddress]),
                },
                {
                    to: safeAddress,
                    data: new ethers.Interface(SAFE_ABI).encodeFunctionData("enableModule", [debtManagerAddress]),
                },
                { to: BSC_AAVE_A_ETH_ADDRESS, data: erc20.encodeFunctionData("approve", [debtManagerAddress, MAX]) },
            ]),
            1,
        );

        const usdt = new ethers.Contract(BSC_USDT_ADDRESS, ERC20_ABI, ethers.provider);
        const eth = new ethers.Contract(BSC_ETH_ADDRESS, ERC20_ABI, ethers.provider);
        const aEth = new ethers.Contract(BSC_AAVE_A_ETH_ADDRESS, ERC20_ABI, ethers.provider);
        const debtToken = new ethers.Contract(BSC_AAVE_VARIABLE_DEBT_USDT_ADDRESS, ERC20_ABI, ethers.provider);
        expect(await usdt.balanceOf(safeAddress)).to.equal(borrowAmount);
        expect(await debtToken.balanceOf(safeAddress)).to.be.gte(borrowAmount);
        expect(await safe.isModuleEnabled(debtManagerAddress)).to.be.true;

        return {
            owner,
            operator,
            pauser,
            stranger,
            debtManager,
            leveraged,
            safeAddress,
            borrowAmount,
            usdt,
            eth,
            aEth,
            debtToken,
        };
    }

    it("lets the operator pay USDT from the Safe onto the loan, and nobody else", async function () {
        const { operator, stranger, debtManager, safeAddress, borrowAmount, usdt, debtToken } =
            await loadFixture(deployAndBorrow);
        const repay = borrowAmount / 10n;

        await expect(
            debtManager
                .connect(stranger)
                .exit(DebtProtocol.AAVE_V3, BSC_USDT_ADDRESS, repay, [], safeAddress, "0x", false),
        ).to.be.revertedWith("Caller is not authorized");

        const debtBefore: bigint = await debtToken.balanceOf(safeAddress);
        await expect(
            debtManager
                .connect(operator)
                .exit(DebtProtocol.AAVE_V3, BSC_USDT_ADDRESS, repay, [], safeAddress, "0x", false),
        ).to.emit(debtManager, "DebtPositionExited");

        expect(await usdt.balanceOf(safeAddress)).to.equal(borrowAmount - repay);
        const debtAfter: bigint = await debtToken.balanceOf(safeAddress);
        expect(debtBefore - debtAfter).to.be.closeTo(repay, repay / 1_000n);
    });

    it("gives the operator no way to borrow or to sell the collateral", async function () {
        const { operator, leveraged, safeAddress, debtToken } = await loadFixture(deployAndBorrow);

        // No credit delegation: Aave refuses a borrow on the Safe's behalf.
        await expect(
            new ethers.Contract(BSC_AAVE_V3_POOL_ADDRESS, AAVE_POOL_ABI, operator).borrow(
                BSC_USDT_ADDRESS,
                1n,
                2,
                0,
                safeAddress,
            ),
        ).to.be.reverted;

        // No aToken approval to LeveragedPosition outside the owner's
        // withdrawal: an operator-initiated close cannot pull the ETH.
        const debt: bigint = await debtToken.balanceOf(safeAddress);
        await expect(
            leveraged
                .connect(operator)
                .deleveragePosition(
                    BSC_FLASH_POOL_USDT_USDC_100,
                    DebtProtocol.AAVE_V3,
                    BSC_ETH_ADDRESS,
                    MAX,
                    BSC_USDT_ADDRESS,
                    debt,
                    safeAddress,
                    "0x",
                    { srcAmount: 1n, swapData: "0x12345678" },
                ),
        ).to.be.revertedWith("Withdraw failed");
    });

    it("refuses a debt swap once the pauser has turned switching off", async function () {
        const { operator, pauser, debtManager, safeAddress, debtToken } = await loadFixture(deployAndBorrow);
        await debtManager.connect(pauser).setProtocolEnabledForSwitchFrom(DebtProtocol.AAVE_V3, false);
        await debtManager.connect(pauser).setProtocolEnabledForSwitchTo(DebtProtocol.AAVE_V3, false);

        await expect(
            debtManager
                .connect(operator)
                .executeDebtSwap(
                    BSC_FLASH_POOL_USDT_USDC_100,
                    DebtProtocol.AAVE_V3,
                    DebtProtocol.AAVE_V3,
                    BSC_USDT_ADDRESS,
                    BSC_USDT_ADDRESS,
                    await debtToken.balanceOf(safeAddress),
                    [],
                    safeAddress,
                    ["0x", "0x"],
                    { srcAmount: 0n, swapData: "0x" },
                ),
        ).to.be.revertedWith("SwitchFrom is disabled for from protocol");
    });

    it("lets the operator close the loan and bring the ETH back into the Safe once the Safe holds the USDT", async function () {
        const { operator, debtManager, safeAddress, usdt, eth, aEth, debtToken } = await loadFixture(deployAndBorrow);
        // The LP came back with more USDT than the loan (fees + interest headroom).
        await fundFrom(BSC_PANCAKE_ETH_USDT_100_POOL, BSC_USDT_ADDRESS, safeAddress, ethers.parseUnits("5", 18));

        await expect(
            debtManager
                .connect(operator)
                .exit(
                    DebtProtocol.AAVE_V3,
                    BSC_USDT_ADDRESS,
                    MAX,
                    [{ asset: BSC_ETH_ADDRESS, amount: MAX }],
                    safeAddress,
                    "0x",
                    true,
                ),
        ).to.emit(debtManager, "DebtPositionExited");

        expect(await debtToken.balanceOf(safeAddress)).to.equal(0);
        expect(await aEth.balanceOf(safeAddress)).to.equal(0);
        expect(await eth.balanceOf(safeAddress)).to.be.gte(COLLATERAL);
        expect(await usdt.balanceOf(safeAddress)).to.be.greaterThan(0);
    });

    it("lets the owner close through LeveragedPosition: flash loan, Paraswap ETH sale, approval back to 0", async function () {
        const { owner, leveraged, safeAddress, borrowAmount, usdt, eth, aEth, debtToken } =
            await loadFixture(deployAndBorrow);
        // The LP came back short: the Safe holds only part of the loan in USDT,
        // so the close must sell ETH for the rest. Move the Safe's USDT out to
        // model a full shortfall.
        await execAsOwner(
            safeAddress,
            owner,
            BSC_USDT_ADDRESS,
            new ethers.Interface(ERC20_ABI).encodeFunctionData("transfer", [owner.address, borrowAmount]),
        );
        expect(await usdt.balanceOf(safeAddress)).to.equal(0);

        const leveragedAddress = await leveraged.getAddress();
        const debt: bigint = await debtToken.balanceOf(safeAddress);
        // Interest accrues every block: flash-borrow a little more than the debt;
        // Aave repays only what is owed and the rest returns to the Safe.
        const flashAmount = (debt * 10_005n) / 10_000n;
        const flashFee = (flashAmount * 100n + 999_999n) / 1_000_000n; // 0.01 % pool
        const paraswap = await paraswapBuyUsdtWithEth(flashAmount + flashFee, leveragedAddress);

        const erc20 = new ethers.Interface(ERC20_ABI);
        const ethBefore: bigint = await eth.balanceOf(safeAddress);
        await execAsOwner(
            safeAddress,
            owner,
            BSC_AAVE_A_ETH_ADDRESS,
            erc20.encodeFunctionData("approve", [leveragedAddress, MAX]),
        );
        await execAsOwner(
            safeAddress,
            owner,
            leveragedAddress,
            leveraged.interface.encodeFunctionData("deleveragePosition", [
                BSC_FLASH_POOL_USDT_USDC_100,
                DebtProtocol.AAVE_V3,
                BSC_ETH_ADDRESS,
                MAX,
                BSC_USDT_ADDRESS,
                flashAmount,
                safeAddress,
                "0x",
                paraswap,
            ]),
        );
        await execAsOwner(
            safeAddress,
            owner,
            BSC_AAVE_A_ETH_ADDRESS,
            erc20.encodeFunctionData("approve", [leveragedAddress, 0]),
        );

        expect(await debtToken.balanceOf(safeAddress)).to.equal(0);
        expect(await aEth.balanceOf(safeAddress)).to.equal(0);
        expect(await aEth.allowance(safeAddress, leveragedAddress)).to.equal(0);
        // Collateral worth ~2x the loan: about half the ETH comes back.
        const ethBack: bigint = (await eth.balanceOf(safeAddress)) - ethBefore;
        expect(ethBack).to.be.greaterThan((COLLATERAL * 4_000n) / 10_000n);
        expect(ethBack).to.be.lessThan((COLLATERAL * 5_500n) / 10_000n);
    });
});

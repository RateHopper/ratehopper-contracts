import { ethers, ignition, network } from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { BSC_PANCAKE_ETH_USDT_100_POOL } from "../../contractAddresses.bsc";
import { deployRealSafe } from "../helpers/deployRealSafe";

export const BSC_RPC_URL = process.env.BSC_RPC_URL || "https://bsc-rpc.publicnode.com";

export const ERC20_ABI = [
    "function balanceOf(address) view returns (uint256)",
    "function transfer(address,uint256) returns (bool)",
    "function approve(address,uint256) returns (bool)",
    "function allowance(address,address) view returns (uint256)",
];

// Pancake V3 slot0 carries feeProtocol as uint32 (Uniswap: uint8).
export const PANCAKE_POOL_ABI = [
    "function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint32 feeProtocol,bool)",
    "function liquidity() view returns (uint128)",
];

/// Resets the in-process network onto BSC. A pinned BSC_FORK_BLOCK_NUMBER
/// needs an archive RPC; without one the fork sits a few blocks behind the
/// head, which the public node still serves (it keeps ~10k blocks of state).
export async function resetToBscFork(): Promise<void> {
    if (network.name !== "hardhat") throw new Error("BSC fork tests require the local Hardhat network");
    // Same estimate buffer the bsc network applies (see hardhat.config.ts).
    process.env.ESTIMATE_GAS_BUFFER = "1";
    let blockNumber = process.env.BSC_FORK_BLOCK_NUMBER ? Number(process.env.BSC_FORK_BLOCK_NUMBER) : undefined;
    if (blockNumber === undefined) {
        const head = await new ethers.JsonRpcProvider(BSC_RPC_URL).getBlockNumber();
        blockNumber = head - 20;
    }
    await network.provider.request({
        method: "hardhat_reset",
        params: [{ forking: { jsonRpcUrl: BSC_RPC_URL, blockNumber } }],
    });
    // BSC blocks carry baseFeePerGas 0. On the in-process network (chain id
    // 8453, not 56) Ignition then prices transactions at maxFeePerGas 0, which
    // the next block's 1 wei base fee rejects. Mining one block at 1 gwei gives
    // Ignition a non-zero base to price from. A real deploy with --network bsc
    // is unaffected: Ignition special-cases chain 56.
    await network.provider.send("hardhat_setNextBlockBaseFeePerGas", ["0x3B9ACA00"]);
    await network.provider.send("evm_mine");
}

/// Mirrors the backend's Safe.setup delegatecall into the LP provisioning helper.
export async function deployBscLpSafe(owner: HardhatEthersSigner, modules: string[]): Promise<string> {
    const { default: helperModule } = await import("../../ignition/modules/bsc/4_BscLpModuleSetup");
    const { lpModuleSetup } = await ignition.deploy(helperModule);
    return deployRealSafe(owner, {
        target: await lpModuleSetup.getAddress(),
        data: lpModuleSetup.interface.encodeFunctionData("setup", [modules, 1]),
    });
}

/// Puts the in-process network back on the Base fork configured in
/// hardhat.config.ts, so suites that run after a BSC suite in the same
/// `hardhat test` process (most of test/debt, test/yield) see Base again.
export async function restoreBaseFork(): Promise<void> {
    delete process.env.ESTIMATE_GAS_BUFFER;
    const forking = (network.config as { forking?: { url: string; blockNumber?: number } }).forking;
    await network.provider.request({
        method: "hardhat_reset",
        params: forking ? [{ forking: { jsonRpcUrl: forking.url, blockNumber: forking.blockNumber } }] : [],
    });
}

/// Sends `amount` of `token` to `to` from a holder on the fork (impersonated).
export async function fundFrom(holder: string, token: string, to: string, amount: bigint): Promise<void> {
    await network.provider.send("hardhat_setBalance", [holder, "0x8AC7230489E80000"]);
    const signer = await ethers.getImpersonatedSigner(holder);
    await (await new ethers.Contract(token, ERC20_ABI, signer).transfer(to, amount)).wait();
    await network.provider.send("hardhat_stopImpersonatingAccount", [holder]);
}

export async function pancakeSpot(): Promise<{ sqrtPriceX96: bigint; tick: number }> {
    const pool = new ethers.Contract(BSC_PANCAKE_ETH_USDT_100_POOL, PANCAKE_POOL_ABI, ethers.provider);
    const [sqrtPriceX96, tick] = await pool.slot0();
    return { sqrtPriceX96: BigInt(sqrtPriceX96), tick: Number(tick) };
}

// token0 = ETH, token1 = USDT, both 18 dp.
export const usdtToEth = (amount: bigint, sqrtPriceX96: bigint) => (amount << 192n) / (sqrtPriceX96 * sqrtPriceX96);
export const ethToUsdt = (amount: bigint, sqrtPriceX96: bigint) => (amount * sqrtPriceX96 * sqrtPriceX96) >> 192n;

export type Call = { to: string; data: string };

/// MultiSendCallOnly payload: each call packed as
/// (uint8 operation = 0, address to, uint256 value = 0, uint256 length, bytes data).
export function encodeMultiSend(calls: Call[]): string {
    const packed = ethers.concat(
        calls.map((c) =>
            ethers.solidityPacked(
                ["uint8", "address", "uint256", "uint256", "bytes"],
                [0, c.to, 0, ethers.dataLength(c.data), c.data],
            ),
        ),
    );
    return new ethers.Interface(["function multiSend(bytes transactions)"]).encodeFunctionData("multiSend", [packed]);
}

const SAFE_EXEC_ABI = [
    "function nonce() view returns (uint256)",
    "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
];

/// The owner's path in production: sign the SafeTx with EIP-712 (what the
/// Agentic Wallet does in Developer Mode) and send it through
/// SafeExecTransactionWrapper, so the transaction's `to` is one of our
/// contracts. `operation` 1 is a delegatecall (MultiSendCallOnly batches).
export async function execViaWrapper(
    wrapperAddress: string,
    safeAddress: string,
    owner: HardhatEthersSigner,
    to: string,
    data: string,
    operation: 0 | 1 = 0,
): Promise<void> {
    const safe = new ethers.Contract(safeAddress, SAFE_EXEC_ABI, ethers.provider);
    const { chainId } = await ethers.provider.getNetwork();
    const tx = {
        to,
        value: 0,
        data,
        operation,
        safeTxGas: 0,
        baseGas: 0,
        gasPrice: 0,
        gasToken: ethers.ZeroAddress,
        refundReceiver: ethers.ZeroAddress,
        nonce: await safe.nonce(),
    };
    const signature = await owner.signTypedData({ chainId, verifyingContract: safeAddress }, SAFE_TX_TYPES, tx);
    const wrapper = await ethers.getContractAt("SafeExecTransactionWrapper", wrapperAddress, owner);
    await (
        await wrapper.execTransaction(
            safeAddress,
            to,
            0,
            data,
            operation,
            0,
            0,
            0,
            ethers.ZeroAddress,
            ethers.ZeroAddress,
            signature,
            "0x",
        )
    ).wait();
}

const SAFE_TX_TYPES = {
    SafeTx: [
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "data", type: "bytes" },
        { name: "operation", type: "uint8" },
        { name: "safeTxGas", type: "uint256" },
        { name: "baseGas", type: "uint256" },
        { name: "gasPrice", type: "uint256" },
        { name: "gasToken", type: "address" },
        { name: "refundReceiver", type: "address" },
        { name: "nonce", type: "uint256" },
    ],
};

/// Runs `data` on the Safe as its sole owner (pre-validated signature, v = 1).
export async function execAsOwner(
    safeAddress: string,
    owner: HardhatEthersSigner,
    to: string,
    data: string,
    operation: 0 | 1 = 0,
): Promise<void> {
    const safe = new ethers.Contract(
        safeAddress,
        [
            "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
        ],
        owner,
    );
    const signature = ethers.concat([ethers.zeroPadValue(owner.address, 32), ethers.ZeroHash, "0x01"]);
    await (
        await safe.execTransaction(to, 0, data, operation, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, signature)
    ).wait();
}

import { HardhatUserConfig, extendProvider } from "hardhat/config";
import { ProviderWrapper } from "hardhat/plugins";
import type { EIP1193Provider } from "hardhat/types";
import "@nomicfoundation/hardhat-toolbox";
import "hardhat-contract-sizer";
import "hardhat-gas-reporter";
import dotenv from "dotenv";
dotenv.config();
require("hardhat-tracer");
require("@openzeppelin/hardhat-upgrades");

const baseUrl = process.env.BASE_RPC_URL || "https://mainnet.base.org";
const baseForkBlockNumber = process.env.BASE_FORK_BLOCK_NUMBER
    ? Number(process.env.BASE_FORK_BLOCK_NUMBER)
    : undefined;

// Only configure signing accounts when a deployer key is present. Hardhat rejects
// `[undefined]`, which breaks `compile`/`coverage` in CI where no key is set.
const deployerAccounts = process.env.DEPLOYER_PRIVATE_KEY ? [process.env.DEPLOYER_PRIVATE_KEY] : [];

// Ignition sends with exactly what eth_estimateGas returns, and ignores the
// network's gasMultiplier. SafeYieldManager's constructor proves its TWAP
// reference answers (Uniswap V3 `observe`), whose binary search costs a little
// more or less depending on block.timestamp; on BSC the reference pool writes
// an observation every few seconds, so the block a deploy lands in can need
// more gas than the block it was estimated against. Add a 20 % buffer to
// estimates on the bsc network, and in tests that set ESTIMATE_GAS_BUFFER=1.
class EstimateGasBuffer extends ProviderWrapper {
    constructor(
        provider: ConstructorParameters<typeof ProviderWrapper>[0],
        private readonly always: boolean,
    ) {
        super(provider);
    }

    public async request(args: { method: string; params?: unknown[] | object }): Promise<unknown> {
        const result = await this._wrappedProvider.request(args);
        if (args.method !== "eth_estimateGas" || (!this.always && process.env.ESTIMATE_GAS_BUFFER !== "1")) {
            return result;
        }
        return "0x" + ((BigInt(result as string) * 12n) / 10n).toString(16);
    }
}

extendProvider(
    async (provider, _config, network) =>
        new EstimateGasBuffer(provider, network === "bsc") as unknown as EIP1193Provider,
);

const config: HardhatUserConfig = {
    solidity: {
        compilers: [
            {
                version: "0.7.6",
            },
            {
                version: "0.8.28",
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 200,
                    },
                    viaIR: true,
                    evmVersion: "cancun",
                },
            },
        ],
    },
    etherscan: {
        apiKey: process.env.EXPLORER_KEY!,
    },
    sourcify: {
        enabled: true,
    },
    mocha: {
        timeout: 300000, // 5 minutes for memory-intensive tests
        parallel: false, // Disable parallel to reduce memory usage
        bail: false, // Continue running tests even if one fails
        slow: 30000, // Mark tests as slow if they take more than 30 seconds
    },
    gasReporter: {
        enabled: process.env.REPORT_GAS ? true : false,
    },
    networks: {
        base: {
            url: baseUrl,
            chainId: 8453,
            timeout: 10_000_000,
            accounts: deployerAccounts,
            gasPrice: "auto",
            gasMultiplier: 1.2,
        },
        bsc: {
            url: process.env.BSC_RPC_URL || "https://bsc-rpc.publicnode.com",
            chainId: 56,
            timeout: 10_000_000,
            accounts: deployerAccounts,
            gasPrice: "auto",
            gasMultiplier: 1.2,
        },
        baseSepolia: {
            url: "https://sepolia.base.org",
            chainId: 84532,
            accounts: deployerAccounts,
        },
        sepolia: {
            url: "https://eth-sepolia.public.blastapi.io",
            chainId: 11155111,
            accounts: deployerAccounts,
        },
        localhost: {
            url: "http://localhost:8545",
            timeout: 100_000_000,
        },
        hardhat: {
            chainId: 8453,
            chains: {
                8453: {
                    hardforkHistory: {
                        london: 1,
                    },
                },
                // BSC fork tests (test/bsc/) reset the in-process network onto a
                // BSC block; Hardhat needs a hardfork for calls at forked blocks.
                56: {
                    hardforkHistory: {
                        cancun: 1,
                    },
                },
            },
            forking: {
                url: baseUrl,
                ...(baseForkBlockNumber !== undefined ? { blockNumber: baseForkBlockNumber } : {}),
            },
        },
    },
};

export default config;

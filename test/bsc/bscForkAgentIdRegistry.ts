import { expect } from "chai";
import { ethers, ignition, network } from "hardhat";
import { BSC_AGENT_ID_ADDRESS } from "../../contractAddresses.bsc";
import { deployRealSafe } from "../helpers/deployRealSafe";
import { BSC_RPC_URL, resetToBscFork, restoreBaseFork } from "./bscForkHelpers";

const AGENT_ID_ABI = [
    "function balanceOf(address) view returns (uint256)",
    "function handleOf(address) view returns (string)",
    "event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)",
];

/// The most recent Agent ID minted before the fork block. Agent IDs are
/// minted every few minutes; the lookback stays inside what a non-archive
/// node serves.
async function recentAgentIdHolder(forkBlock: number): Promise<string | undefined> {
    const remote = new ethers.Contract(BSC_AGENT_ID_ADDRESS, AGENT_ID_ABI, new ethers.JsonRpcProvider(BSC_RPC_URL));
    const mints = await remote.queryFilter(remote.filters.Transfer(ethers.ZeroAddress), forkBlock - 5_000, forkBlock);
    const last = mints[mints.length - 1] as { args?: { to: string } } | undefined;
    return last?.args?.to;
}

describe("BSC fork: AgentIdRegistry against the real Agent ID contract", function () {
    this.timeout(600_000);

    before(async function () {
        await resetToBscFork();
    });

    after(async function () {
        await restoreBaseFork();
    });

    it("registers a Safe owned by a real Agent ID holder and reads the holder's handle", async function () {
        const forkBlock = await ethers.provider.getBlockNumber();
        const holderAddress = await recentAgentIdHolder(forkBlock);
        if (!holderAddress) this.skip();

        const agentId = new ethers.Contract(BSC_AGENT_ID_ADDRESS, AGENT_ID_ABI, ethers.provider);
        expect(await agentId.balanceOf(holderAddress)).to.be.greaterThan(0);
        const handle: string = await agentId.handleOf(holderAddress);

        const { default: BscAgentIdRegistryModule } = await import("../../ignition/modules/bsc/3_BscAgentIdRegistry");
        const { agentIdRegistry } = await ignition.deploy(BscAgentIdRegistryModule);
        const registry = await ethers.getContractAt("AgentIdRegistry", await agentIdRegistry.getAddress());

        await network.provider.send("hardhat_setBalance", [holderAddress, "0x8AC7230489E80000"]);
        const holder = await ethers.getImpersonatedSigner(holderAddress!);
        const safeAddress = await deployRealSafe(holder);

        await expect(registry.connect(holder).register(safeAddress))
            .to.emit(registry, "AgentRegistered")
            .withArgs(holderAddress, safeAddress, handle);
        expect(await registry.isActive(safeAddress)).to.equal(true);

        await expect(registry.connect(holder).requestExit(safeAddress))
            .to.emit(registry, "ExitRequested")
            .withArgs(holderAddress, safeAddress);

        // An account without an Agent ID is refused.
        const [, someoneElse] = await ethers.getSigners();
        await expect(registry.connect(someoneElse).register(safeAddress)).to.be.revertedWithCustomError(
            registry,
            "NoAgentId",
        );
    });
});

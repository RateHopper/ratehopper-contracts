import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";

describe("AgentIdRegistry", function () {
    async function deployFixture() {
        const [holder, otherHolder, noAgentId] = await ethers.getSigners();

        const agentId = await (await ethers.getContractFactory("MockAgentId")).deploy();
        await agentId.setHolder(holder.address, "alice.ai");
        await agentId.setHolder(otherHolder.address, "bob.ai");

        const safe = await (await ethers.getContractFactory("MockOwnedSafe")).deploy();
        await safe.setOwner(holder.address, true);

        const registry = await (await ethers.getContractFactory("AgentIdRegistry")).deploy(await agentId.getAddress());

        return { registry, agentId, safe, holder, otherHolder, noAgentId };
    }

    it("rejects a zero Agent ID address", async function () {
        const factory = await ethers.getContractFactory("AgentIdRegistry");
        await expect(factory.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(factory, "ZeroAddress");
    });

    it("registers a Safe for an Agent ID holder who owns it", async function () {
        const { registry, safe, holder } = await loadFixture(deployFixture);
        const safeAddress = await safe.getAddress();

        await expect(registry.connect(holder).register(safeAddress))
            .to.emit(registry, "AgentRegistered")
            .withArgs(holder.address, safeAddress, "alice.ai");

        expect(await registry.registrationOf(safeAddress)).to.deep.equal([holder.address, false]);
        expect(await registry.isActive(safeAddress)).to.equal(true);
    });

    it("rejects a caller without an Agent ID", async function () {
        const { registry, safe, noAgentId } = await loadFixture(deployFixture);
        await safe.setOwner(noAgentId.address, true);

        await expect(registry.connect(noAgentId).register(await safe.getAddress())).to.be.revertedWithCustomError(
            registry,
            "NoAgentId",
        );
    });

    it("rejects a holder who does not own the Safe", async function () {
        const { registry, safe, otherHolder } = await loadFixture(deployFixture);

        await expect(registry.connect(otherHolder).register(await safe.getAddress())).to.be.revertedWithCustomError(
            registry,
            "NotSafeOwner",
        );
    });

    it("rejects the zero address and an address without code", async function () {
        const { registry, holder, otherHolder } = await loadFixture(deployFixture);

        await expect(registry.connect(holder).register(ethers.ZeroAddress)).to.be.revertedWithCustomError(
            registry,
            "ZeroAddress",
        );
        await expect(registry.connect(holder).register(otherHolder.address)).to.be.reverted;
    });

    it("still registers when the handle lookup reverts", async function () {
        const { registry, agentId, safe, holder } = await loadFixture(deployFixture);
        await agentId.setHandleReverts(true);
        const safeAddress = await safe.getAddress();

        await expect(registry.connect(holder).register(safeAddress))
            .to.emit(registry, "AgentRegistered")
            .withArgs(holder.address, safeAddress, "");
    });

    it("refuses a second registration while active", async function () {
        const { registry, safe, holder, otherHolder } = await loadFixture(deployFixture);
        const safeAddress = await safe.getAddress();
        await safe.setOwner(otherHolder.address, true);
        await registry.connect(holder).register(safeAddress);

        await expect(registry.connect(holder).register(safeAddress)).to.be.revertedWithCustomError(
            registry,
            "AlreadyRegistered",
        );
        await expect(registry.connect(otherHolder).register(safeAddress)).to.be.revertedWithCustomError(
            registry,
            "AlreadyRegistered",
        );
    });

    it("lets a new owner take over once the registered owner left the Safe", async function () {
        const { registry, safe, holder, otherHolder } = await loadFixture(deployFixture);
        const safeAddress = await safe.getAddress();
        await registry.connect(holder).register(safeAddress);

        await safe.setOwner(holder.address, false);
        await safe.setOwner(otherHolder.address, true);

        await expect(registry.connect(otherHolder).register(safeAddress))
            .to.emit(registry, "AgentRegistered")
            .withArgs(otherHolder.address, safeAddress, "bob.ai");
        expect(await registry.registrationOf(safeAddress)).to.deep.equal([otherHolder.address, false]);
    });

    it("records an exit request from the registered owner only, once", async function () {
        const { registry, safe, holder, otherHolder } = await loadFixture(deployFixture);
        const safeAddress = await safe.getAddress();
        await registry.connect(holder).register(safeAddress);

        await expect(registry.connect(otherHolder).requestExit(safeAddress)).to.be.revertedWithCustomError(
            registry,
            "NotRegisteredOwner",
        );

        await expect(registry.connect(holder).requestExit(safeAddress))
            .to.emit(registry, "ExitRequested")
            .withArgs(holder.address, safeAddress);
        expect(await registry.registrationOf(safeAddress)).to.deep.equal([holder.address, true]);
        expect(await registry.isActive(safeAddress)).to.equal(false);

        await expect(registry.connect(holder).requestExit(safeAddress)).to.be.revertedWithCustomError(
            registry,
            "ExitAlreadyRequested",
        );
    });

    it("rejects an exit request for an unregistered Safe", async function () {
        const { registry, safe, holder } = await loadFixture(deployFixture);

        await expect(registry.connect(holder).requestExit(await safe.getAddress())).to.be.revertedWithCustomError(
            registry,
            "NotRegisteredOwner",
        );
    });

    it("resumes after an exit request when the owner registers again", async function () {
        const { registry, safe, holder } = await loadFixture(deployFixture);
        const safeAddress = await safe.getAddress();
        await registry.connect(holder).register(safeAddress);
        await registry.connect(holder).requestExit(safeAddress);

        await expect(registry.connect(holder).register(safeAddress)).to.emit(registry, "AgentRegistered");
        expect(await registry.isActive(safeAddress)).to.equal(true);
    });

    it("unregisters for the registered owner only and allows a fresh registration", async function () {
        const { registry, safe, holder, otherHolder } = await loadFixture(deployFixture);
        const safeAddress = await safe.getAddress();
        await registry.connect(holder).register(safeAddress);

        await expect(registry.connect(otherHolder).unregister(safeAddress)).to.be.revertedWithCustomError(
            registry,
            "NotRegisteredOwner",
        );

        await expect(registry.connect(holder).unregister(safeAddress))
            .to.emit(registry, "AgentUnregistered")
            .withArgs(holder.address, safeAddress);
        expect(await registry.registrationOf(safeAddress)).to.deep.equal([ethers.ZeroAddress, false]);
        expect(await registry.isActive(safeAddress)).to.equal(false);

        await expect(registry.connect(holder).register(safeAddress)).to.emit(registry, "AgentRegistered");
    });
});

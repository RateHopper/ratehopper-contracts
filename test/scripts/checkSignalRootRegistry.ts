import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture } from "@nomicfoundation/hardhat-network-helpers";
import fs from "fs";
import os from "os";
import path from "path";
import {
    Actual,
    Expected,
    evaluate,
    readActual,
    readExpected,
    registryAddressFrom,
    requireAddress,
    run,
} from "../../scripts/checkSignalRootRegistry";

const ROOT = "0x683b037a3d6707e4f6ab3018ee134c87751c82256ffab6f0980ab888202b53d1";

describe("scripts/checkSignalRootRegistry", function () {
    async function deployFixture() {
        const [deployer, committer, stranger] = await ethers.getSigners();
        // The owner must be a contract. Any deployed contract serves as a stand-in for the Safe.
        const factory = await ethers.getContractFactory("SignalRootRegistry");
        const ownerContract = await factory.deploy(deployer.address, deployer.address);
        const owner = await ownerContract.getAddress();
        const registry = await factory.deploy(owner, committer.address);
        const address = await registry.getAddress();
        const env = {
            SIGNAL_ROOT_REGISTRY_ADDRESS: address,
            SIGNAL_ROOT_REGISTRY_OWNER: owner,
            SIGNAL_ROOT_REGISTRY_COMMITTER: committer.address,
        };
        return { registry, address, owner, committer, stranger, deployer, env, factory };
    }

    const failing = (checks: { name: string; ok: boolean }[]) => checks.filter((c) => !c.ok).map((c) => c.name);

    it("passes every check on a registry deployed as reviewed", async function () {
        const { env } = await loadFixture(deployFixture);
        const checks = await run(env, ethers.provider);
        expect(checks.map((c) => c.name)).to.deep.equal([
            "code",
            "owner",
            "pendingOwner",
            "committer",
            "lastBatchId",
            "ownerIsContract",
        ]);
        expect(failing(checks)).to.deep.equal([]);
    });

    it("fails the owner check when the owner is not the reviewed one", async function () {
        const { env, stranger } = await loadFixture(deployFixture);
        const checks = await run({ ...env, SIGNAL_ROOT_REGISTRY_OWNER: stranger.address }, ethers.provider);
        expect(failing(checks)).to.deep.equal(["owner"]);
    });

    it("fails the committer check when the committer is not the reviewed one", async function () {
        const { env, stranger } = await loadFixture(deployFixture);
        const checks = await run({ ...env, SIGNAL_ROOT_REGISTRY_COMMITTER: stranger.address }, ethers.provider);
        expect(failing(checks)).to.deep.equal(["committer"]);
    });

    it("fails when the registry already holds a batch, and passes when that batch is expected", async function () {
        const { env, registry, committer } = await loadFixture(deployFixture);
        await registry.connect(committer).commitRoot(1, ROOT, 5, 1);
        expect(failing(await run(env, ethers.provider))).to.deep.equal(["lastBatchId"]);
        expect(failing(await run({ ...env, EXPECTED_LAST_BATCH_ID: "1" }, ethers.provider))).to.deep.equal([]);
    });

    // Fresh random addresses: on a Base fork the well-known Hardhat accounts can carry code.
    it("fails when the owner is a plain key or an ownership transfer is pending", async function () {
        const { factory, deployer, committer, stranger } = await loadFixture(deployFixture);
        const plainOwner = ethers.Wallet.createRandom().connect(ethers.provider);
        await deployer.sendTransaction({ to: plainOwner.address, value: ethers.parseEther("1") });
        const registry = await factory.deploy(plainOwner.address, committer.address);
        await registry.connect(plainOwner).transferOwnership(stranger.address);
        const checks = await run(
            {
                SIGNAL_ROOT_REGISTRY_ADDRESS: await registry.getAddress(),
                SIGNAL_ROOT_REGISTRY_OWNER: plainOwner.address,
                SIGNAL_ROOT_REGISTRY_COMMITTER: committer.address,
            },
            ethers.provider,
        );
        expect(failing(checks)).to.deep.equal(["pendingOwner", "ownerIsContract"]);
    });

    it("fails every check when nothing is deployed at the address", async function () {
        const { env } = await loadFixture(deployFixture);
        const empty = ethers.Wallet.createRandom().address;
        const actual = await readActual(empty, ethers.provider);
        expect(actual.codeLength).to.equal(0);
        const checks = await run({ ...env, SIGNAL_ROOT_REGISTRY_ADDRESS: empty }, ethers.provider);
        expect(failing(checks)).to.deep.equal(["code", "owner", "committer", "ownerIsContract"]);
    });

    it("reads the registry address from the manifest when no address is given", async function () {
        const { env, address } = await loadFixture(deployFixture);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "signal-root-registry-"));
        const manifest = path.join(dir, "base.json");
        fs.writeFileSync(
            manifest,
            JSON.stringify({ chainId: 8453, contracts: { "DeploySignalRootRegistry#SignalRootRegistry": address } }),
        );
        try {
            const checks = await run({ ...env, SIGNAL_ROOT_REGISTRY_ADDRESS: "", MANIFEST: manifest }, ethers.provider);
            expect(failing(checks)).to.deep.equal([]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it("finds the registry in a manifest or an Ignition address file, and refuses none or two", function () {
        const address = "0x1111111111111111111111111111111111111111";
        expect(registryAddressFrom({ contracts: { "DeploySignalRootRegistry#SignalRootRegistry": address } })).to.equal(
            address,
        );
        expect(registryAddressFrom({ "DeploySignalRootRegistry#SignalRootRegistry": address })).to.equal(address);
        expect(() => registryAddressFrom({ contracts: { "DeployCore#SafeDebtManager": address } })).to.throw(
            "lists it 0 times",
        );
        expect(() => registryAddressFrom(undefined)).to.throw("lists it 0 times");
        expect(() =>
            registryAddressFrom({
                contracts: { "A#SignalRootRegistry": address, "B#SignalRootRegistry": address },
            }),
        ).to.throw("lists it 2 times");
        expect(() =>
            registryAddressFrom({ contracts: { "DeploySignalRootRegistry#SignalRootRegistry": "0x12" } }),
        ).to.throw("must be a non-zero address");
    });

    it("refuses a missing, malformed or zero expected address and a malformed batch id", function () {
        const good = "0x1111111111111111111111111111111111111111";
        expect(() => requireAddress("X", undefined)).to.throw('X must be a non-zero address but got ""');
        expect(() => requireAddress("X", "0x12")).to.throw("X must be a non-zero address");
        expect(() => requireAddress("X", ethers.ZeroAddress)).to.throw("X must be a non-zero address");
        expect(() => readExpected({ SIGNAL_ROOT_REGISTRY_COMMITTER: good })).to.throw("SIGNAL_ROOT_REGISTRY_OWNER");
        expect(() => readExpected({ SIGNAL_ROOT_REGISTRY_OWNER: good })).to.throw("SIGNAL_ROOT_REGISTRY_COMMITTER");
        expect(() =>
            readExpected({
                SIGNAL_ROOT_REGISTRY_OWNER: good,
                SIGNAL_ROOT_REGISTRY_COMMITTER: good,
                EXPECTED_LAST_BATCH_ID: "-1",
            }),
        ).to.throw("EXPECTED_LAST_BATCH_ID");
        expect(readExpected({ SIGNAL_ROOT_REGISTRY_OWNER: good, SIGNAL_ROOT_REGISTRY_COMMITTER: good })).to.deep.equal({
            owner: good,
            committer: good,
            lastBatchId: 0n,
        });
    });

    it("compares addresses without regard to letter case", function () {
        const expected: Expected = {
            owner: "0xAbCdEf0123456789aBcDeF0123456789ABCDEF01",
            committer: "0xFEDCBA9876543210fedcba9876543210FEDCBA98",
            lastBatchId: 0n,
        };
        const actual: Actual = {
            codeLength: 1,
            owner: expected.owner.toLowerCase(),
            pendingOwner: ethers.ZeroAddress,
            committer: expected.committer.toLowerCase(),
            lastBatchId: 0n,
            ownerCodeLength: 1,
        };
        expect(failing(evaluate(expected, actual))).to.deep.equal([]);
    });
});

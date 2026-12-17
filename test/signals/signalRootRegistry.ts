import { expect } from "chai";
import { ethers } from "hardhat";
import { loadFixture, time } from "@nomicfoundation/hardhat-network-helpers";

// Vectors produced by @openzeppelin/merkle-tree StandardMerkleTree.of(hashes, ["bytes32"]),
// the library the signal ledger backend uses to build batches.
const HASHES = ["aa", "bb", "cc", "dd", "ee"].map((b) => "0x" + b.repeat(32));
const ROOT = "0x683b037a3d6707e4f6ab3018ee134c87751c82256ffab6f0980ab888202b53d1";
const PROOFS = [
    [
        "0xd0adaee433939c4a494b425e7d94b646eedf9ad826932f36779306067b68fc3e",
        "0x69c71c05b12874e7ee143d979e3dee86eb7eec400735de7857fc4fdf6bb12f1b",
    ],
    [
        "0x3367e18508caf7f69134482a33ffa9a3c8d3a803373f670b246d87f63bd5dbad",
        "0xe3a4fca0035914e9c685cf688295dd96eb866c87b35165b7cc26a7fed4fb954d",
        "0xf51409d508da87607106fd0332e68fcca70a20f89284082ae688f6a17a5c813d",
    ],
    [
        "0xd33ede4575bbbacfe23bb609d0aad431d1488a6fae421b0d2c8c1216a61569b1",
        "0x69c71c05b12874e7ee143d979e3dee86eb7eec400735de7857fc4fdf6bb12f1b",
    ],
    [
        "0xf5daf5ccb853c9f9681acf0e8050f14e090ae6aa3e181cb9c049b42df822f38b",
        "0xf51409d508da87607106fd0332e68fcca70a20f89284082ae688f6a17a5c813d",
    ],
    [
        "0x8e5936ae6d523626f76482ba31a4aeb218dae1a5bc98ae764dc97c2615c48a25",
        "0xe3a4fca0035914e9c685cf688295dd96eb866c87b35165b7cc26a7fed4fb954d",
        "0xf51409d508da87607106fd0332e68fcca70a20f89284082ae688f6a17a5c813d",
    ],
];
// ERC-8021 Builder Code suffix the operator signing gateway appends to every call it signs:
// ASCII "bc_0sssnv5o", its length (0x0b), schema id 0x00, then the 16-byte marker.
const BUILDER_CODE_SUFFIX = "62635f307373736e76356f0b0080218021802180218021802180218021";
const SINGLE_LEAF_ROOT = "0xd33ede4575bbbacfe23bb609d0aad431d1488a6fae421b0d2c8c1216a61569b1";

describe("SignalRootRegistry", function () {
    async function deployFixture() {
        const [owner, committer, stranger, newCommitter] = await ethers.getSigners();
        const registry = await (
            await ethers.getContractFactory("SignalRootRegistry")
        ).deploy(owner.address, committer.address);
        const signalTime = BigInt(await time.latest()) - 3600n;
        return { registry, owner, committer, stranger, newCommitter, signalTime };
    }

    it("rejects a zero owner or committer", async function () {
        const [owner] = await ethers.getSigners();
        const factory = await ethers.getContractFactory("SignalRootRegistry");
        await expect(factory.deploy(owner.address, ethers.ZeroAddress)).to.be.revertedWithCustomError(
            factory,
            "ZeroAddress",
        );
        await expect(factory.deploy(ethers.ZeroAddress, owner.address)).to.be.revertedWithCustomError(
            factory,
            "OwnableInvalidOwner",
        );
    });

    it("starts empty with the initial committer", async function () {
        const { registry, owner, committer } = await loadFixture(deployFixture);
        expect(await registry.owner()).to.equal(owner.address);
        expect(await registry.committer()).to.equal(committer.address);
        expect(await registry.lastBatchId()).to.equal(0n);
        await expect(registry.batchOf(1)).to.be.revertedWithCustomError(registry, "UnknownBatch").withArgs(1);
    });

    it("P1-02 commits the next batch, stores root and block time, and emits matching values", async function () {
        const { registry, committer, signalTime } = await loadFixture(deployFixture);

        const committedAt = BigInt(await time.latest()) + 1n;
        await time.setNextBlockTimestamp(committedAt);
        await expect(registry.connect(committer).commitRoot(1, ROOT, 5, signalTime))
            .to.emit(registry, "RootCommitted")
            .withArgs(1, ROOT, 5, signalTime, committedAt);

        expect(await registry.lastBatchId()).to.equal(1n);
        expect(await registry.batchOf(1)).to.deep.equal([ROOT, 5n, signalTime, committedAt]);
        expect(await registry.batchIdOf(ROOT)).to.equal(1n);
    });

    it("accepts a commit with the gateway Builder Code suffix after the arguments and stores the same batch", async function () {
        const { registry, committer, signalTime } = await loadFixture(deployFixture);
        const data =
            registry.interface.encodeFunctionData("commitRoot", [1, ROOT, 5, signalTime]) + BUILDER_CODE_SUFFIX;

        const committedAt = BigInt(await time.latest()) + 1n;
        await time.setNextBlockTimestamp(committedAt);
        await expect(committer.sendTransaction({ to: await registry.getAddress(), data }))
            .to.emit(registry, "RootCommitted")
            .withArgs(1, ROOT, 5, signalTime, committedAt);

        expect(await registry.lastBatchId()).to.equal(1n);
        expect(await registry.batchOf(1)).to.deep.equal([ROOT, 5n, signalTime, committedAt]);
        expect(await registry.batchIdOf(ROOT)).to.equal(1n);
        expect(await registry.verify(1, HASHES[0], PROOFS[0])).to.equal(true);
    });

    it("applies every commit rule to a suffixed call", async function () {
        const { registry, committer, stranger, signalTime } = await loadFixture(deployFixture);
        const to = await registry.getAddress();
        const suffixed = (batchId: number, root: string, count: number) =>
            registry.interface.encodeFunctionData("commitRoot", [batchId, root, count, signalTime]) +
            BUILDER_CODE_SUFFIX;

        await expect(stranger.sendTransaction({ to, data: suffixed(1, ROOT, 5) })).to.be.revertedWithCustomError(
            registry,
            "NotCommitter",
        );
        await expect(committer.sendTransaction({ to, data: suffixed(2, ROOT, 5) }))
            .to.be.revertedWithCustomError(registry, "UnexpectedBatchId")
            .withArgs(1, 2);
        await expect(committer.sendTransaction({ to, data: suffixed(1, ROOT, 0) })).to.be.revertedWithCustomError(
            registry,
            "EmptyBatch",
        );

        await committer.sendTransaction({ to, data: suffixed(1, ROOT, 5) });
        await expect(committer.sendTransaction({ to, data: suffixed(2, ROOT, 5) }))
            .to.be.revertedWithCustomError(registry, "DuplicateRoot")
            .withArgs(ROOT, 1);
        expect(await registry.lastBatchId()).to.equal(1n);
    });

    it("P1-01 rejects a commit from anyone but the committer", async function () {
        const { registry, owner, stranger, signalTime } = await loadFixture(deployFixture);
        for (const caller of [owner, stranger]) {
            await expect(registry.connect(caller).commitRoot(1, ROOT, 5, signalTime)).to.be.revertedWithCustomError(
                registry,
                "NotCommitter",
            );
        }
    });

    it("requires consecutive batch ids, so a committed batch cannot be replaced or hidden", async function () {
        const { registry, committer, signalTime } = await loadFixture(deployFixture);
        await expect(registry.connect(committer).commitRoot(2, ROOT, 5, signalTime))
            .to.be.revertedWithCustomError(registry, "UnexpectedBatchId")
            .withArgs(1, 2);

        await registry.connect(committer).commitRoot(1, ROOT, 5, signalTime);
        await expect(registry.connect(committer).commitRoot(1, SINGLE_LEAF_ROOT, 1, signalTime))
            .to.be.revertedWithCustomError(registry, "UnexpectedBatchId")
            .withArgs(2, 1);
        expect((await registry.batchOf(1)).root).to.equal(ROOT);

        await registry.connect(committer).commitRoot(2, SINGLE_LEAF_ROOT, 1, signalTime);
        expect(await registry.lastBatchId()).to.equal(2n);
    });

    it("P1-03 rejects an empty root, an empty batch and a signal time in the future", async function () {
        const { registry, committer, signalTime } = await loadFixture(deployFixture);
        await expect(
            registry.connect(committer).commitRoot(1, ethers.ZeroHash, 5, signalTime),
        ).to.be.revertedWithCustomError(registry, "EmptyRoot");
        await expect(registry.connect(committer).commitRoot(1, ROOT, 0, signalTime)).to.be.revertedWithCustomError(
            registry,
            "EmptyBatch",
        );

        const future = BigInt(await time.latest()) + 3600n;
        await expect(registry.connect(committer).commitRoot(1, ROOT, 5, future)).to.be.revertedWithCustomError(
            registry,
            "SignalTimeInFuture",
        );
    });

    it("verifies every leaf of a backend-built batch and nothing else", async function () {
        const { registry, committer, signalTime } = await loadFixture(deployFixture);
        await registry.connect(committer).commitRoot(1, ROOT, 5, signalTime);

        for (let i = 0; i < HASHES.length; i++) {
            expect(await registry.verify(1, HASHES[i], PROOFS[i])).to.equal(true);
        }
        expect(await registry.verify(1, HASHES[0], PROOFS[1])).to.equal(false);
        expect(await registry.verify(1, "0x" + "ff".repeat(32), PROOFS[0])).to.equal(false);
    });

    it("verifies a one-leaf batch with an empty proof", async function () {
        const { registry, committer, signalTime } = await loadFixture(deployFixture);
        await registry.connect(committer).commitRoot(1, SINGLE_LEAF_ROOT, 1, signalTime);
        expect(await registry.verify(1, HASHES[0], [])).to.equal(true);
        expect(await registry.verify(1, HASHES[1], [])).to.equal(false);
    });

    it("rejects verification against a batch that does not exist", async function () {
        const { registry } = await loadFixture(deployFixture);
        await expect(registry.verify(1, HASHES[0], PROOFS[0]))
            .to.be.revertedWithCustomError(registry, "UnknownBatch")
            .withArgs(1);
    });

    it("P1-04 lets only the owner replace the committer", async function () {
        const { registry, owner, committer, stranger, newCommitter, signalTime } = await loadFixture(deployFixture);

        await expect(registry.connect(stranger).setCommitter(stranger.address))
            .to.be.revertedWithCustomError(registry, "OwnableUnauthorizedAccount")
            .withArgs(stranger.address);
        await expect(registry.connect(owner).setCommitter(ethers.ZeroAddress)).to.be.revertedWithCustomError(
            registry,
            "ZeroAddress",
        );

        await expect(registry.connect(owner).setCommitter(newCommitter.address))
            .to.emit(registry, "CommitterChanged")
            .withArgs(committer.address, newCommitter.address);

        await expect(registry.connect(committer).commitRoot(1, ROOT, 5, signalTime)).to.be.revertedWithCustomError(
            registry,
            "NotCommitter",
        );
        await registry.connect(newCommitter).commitRoot(1, ROOT, 5, signalTime);
    });

    it("P1-03 rejects a root that was already committed, with the batch that holds it", async function () {
        const { registry, committer, signalTime } = await loadFixture(deployFixture);
        await registry.connect(committer).commitRoot(1, ROOT, 5, signalTime);
        await expect(registry.connect(committer).commitRoot(2, ROOT, 5, signalTime))
            .to.be.revertedWithCustomError(registry, "DuplicateRoot")
            .withArgs(ROOT, 1);
        expect(await registry.lastBatchId()).to.equal(1n);
        expect(await registry.batchIdOf(SINGLE_LEAF_ROOT)).to.equal(0n);
    });

    it("transfers ownership in two steps", async function () {
        const { registry, owner, stranger } = await loadFixture(deployFixture);
        await registry.connect(owner).transferOwnership(stranger.address);
        expect(await registry.owner()).to.equal(owner.address);
        await registry.connect(stranger).acceptOwnership();
        expect(await registry.owner()).to.equal(stranger.address);
    });

    it("P1-04 key rotation: after an ownership transfer only the new owner can rotate the committer", async function () {
        const { registry, owner, committer, stranger, newCommitter, signalTime } = await loadFixture(deployFixture);
        await registry.connect(owner).transferOwnership(stranger.address);
        await registry.connect(stranger).acceptOwnership();

        await expect(registry.connect(owner).setCommitter(owner.address))
            .to.be.revertedWithCustomError(registry, "OwnableUnauthorizedAccount")
            .withArgs(owner.address);
        await registry.connect(stranger).setCommitter(newCommitter.address);

        await expect(registry.connect(committer).commitRoot(1, ROOT, 5, signalTime)).to.be.revertedWithCustomError(
            registry,
            "NotCommitter",
        );
        await expect(registry.connect(newCommitter).commitRoot(1, ROOT, 5, signalTime)).to.emit(
            registry,
            "RootCommitted",
        );
    });

    it("cannot renounce ownership, so the committer stays replaceable", async function () {
        const { registry, owner, stranger, newCommitter } = await loadFixture(deployFixture);
        await expect(registry.connect(stranger).renounceOwnership())
            .to.be.revertedWithCustomError(registry, "OwnableUnauthorizedAccount")
            .withArgs(stranger.address);
        await expect(registry.connect(owner).renounceOwnership()).to.be.revertedWithCustomError(
            registry,
            "RenounceOwnershipDisabled",
        );
        expect(await registry.owner()).to.equal(owner.address);
        await registry.connect(owner).setCommitter(newCommitter.address);
        expect(await registry.committer()).to.equal(newCommitter.address);
    });
});

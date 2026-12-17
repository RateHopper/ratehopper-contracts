import hre from "hardhat";
import { ethers } from "ethers";
import fs from "fs";
import path from "path";

/**
 * Read-only post-deploy check for SignalRootRegistry. It sends no transaction.
 *
 * Run it after `yarn deploy:3_signal_root_registry` and before any downstream
 * signer is allowed to call `commitRoot` on the address. It proves the
 * deployed registry is wired the way the deploy was reviewed:
 *
 *   code            there is code at the address
 *   owner           owner() is the reviewed owner
 *   pendingOwner    no ownership transfer is waiting to be accepted
 *   committer       committer() is the reviewed committer
 *   lastBatchId     the registry holds the expected number of batches (0 for a new deploy)
 *   ownerIsContract the owner is a contract (a Safe), not a plain key
 *
 * It does not compare bytecode. For that, run:
 *   CHECK_MODE=code-only CONTRACTS=SignalRootRegistry yarn check:bytecode
 *
 * Usage:
 *   SIGNAL_ROOT_REGISTRY_OWNER=0x... SIGNAL_ROOT_REGISTRY_COMMITTER=0x... yarn check:signal-root-registry
 * Env: SIGNAL_ROOT_REGISTRY_OWNER and SIGNAL_ROOT_REGISTRY_COMMITTER (required, the
 * same names the deploy module reads), SIGNAL_ROOT_REGISTRY_ADDRESS (default: the
 * SignalRootRegistry entry of MANIFEST), MANIFEST (default deployments/base.json),
 * EXPECTED_LAST_BATCH_ID (default 0). Exit code 1 unless every check passes.
 */

export interface Check {
    name: string;
    ok: boolean;
    detail: string;
}

export interface Expected {
    owner: string;
    committer: string;
    lastBatchId: bigint;
}

export interface Actual {
    codeLength: number;
    owner: string;
    pendingOwner: string;
    committer: string;
    lastBatchId: bigint;
    ownerCodeLength: number;
}

const REGISTRY_ABI = [
    "function owner() view returns (address)",
    "function pendingOwner() view returns (address)",
    "function committer() view returns (address)",
    "function lastBatchId() view returns (uint64)",
];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function requireAddress(label: string, value: string | undefined): string {
    if (!value || !ethers.isAddress(value) || value === ethers.ZeroAddress)
        throw new Error(`${label} must be a non-zero address but got "${value ?? ""}"`);
    return ethers.getAddress(value);
}

export function registryAddressFrom(manifest: unknown): string {
    const contracts = ((manifest as { contracts?: unknown })?.contracts ?? manifest) as Record<string, string>;
    const keys = Object.keys(contracts ?? {}).filter((key) => key.split("#").pop() === "SignalRootRegistry");
    if (keys.length !== 1)
        throw new Error(`Manifest must list SignalRootRegistry exactly once but lists it ${keys.length} times`);
    return requireAddress(keys[0], contracts[keys[0]]);
}

export function readExpected(env: NodeJS.ProcessEnv): Expected {
    const raw = env.EXPECTED_LAST_BATCH_ID || "0";
    if (!/^\d+$/.test(raw)) throw new Error(`EXPECTED_LAST_BATCH_ID must be a whole number but got "${raw}"`);
    return {
        owner: requireAddress("SIGNAL_ROOT_REGISTRY_OWNER", env.SIGNAL_ROOT_REGISTRY_OWNER),
        committer: requireAddress("SIGNAL_ROOT_REGISTRY_COMMITTER", env.SIGNAL_ROOT_REGISTRY_COMMITTER),
        lastBatchId: BigInt(raw),
    };
}

export function evaluate(expected: Expected, actual: Actual): Check[] {
    return [
        { name: "code", ok: actual.codeLength > 0, detail: `${actual.codeLength} bytes at the registry address` },
        {
            name: "owner",
            ok: same(actual.owner, expected.owner),
            detail: `expected ${expected.owner}, got ${actual.owner}`,
        },
        {
            name: "pendingOwner",
            ok: actual.pendingOwner === ethers.ZeroAddress,
            detail: `expected ${ethers.ZeroAddress}, got ${actual.pendingOwner}`,
        },
        {
            name: "committer",
            ok: same(actual.committer, expected.committer),
            detail: `expected ${expected.committer}, got ${actual.committer}`,
        },
        {
            name: "lastBatchId",
            ok: actual.lastBatchId === expected.lastBatchId,
            detail: `expected ${expected.lastBatchId}, got ${actual.lastBatchId}`,
        },
        {
            name: "ownerIsContract",
            ok: actual.ownerCodeLength > 0,
            detail: `${actual.ownerCodeLength} bytes at the owner address`,
        },
    ];
}

export async function readActual(address: string, provider: ethers.Provider): Promise<Actual> {
    const codeLength = ethers.getBytes(await provider.getCode(address)).length;
    if (codeLength === 0)
        return {
            codeLength,
            owner: ethers.ZeroAddress,
            pendingOwner: ethers.ZeroAddress,
            committer: ethers.ZeroAddress,
            lastBatchId: 0n,
            ownerCodeLength: 0,
        };
    const registry = new ethers.Contract(address, REGISTRY_ABI, provider);
    const owner: string = await registry.owner();
    return {
        codeLength,
        owner,
        pendingOwner: await registry.pendingOwner(),
        committer: await registry.committer(),
        lastBatchId: await registry.lastBatchId(),
        ownerCodeLength: ethers.getBytes(await provider.getCode(owner)).length,
    };
}

export async function run(env: NodeJS.ProcessEnv, provider: ethers.Provider): Promise<Check[]> {
    const expected = readExpected(env);
    const address = env.SIGNAL_ROOT_REGISTRY_ADDRESS
        ? requireAddress("SIGNAL_ROOT_REGISTRY_ADDRESS", env.SIGNAL_ROOT_REGISTRY_ADDRESS)
        : registryAddressFrom(
              JSON.parse(fs.readFileSync(path.resolve(env.MANIFEST || "deployments/base.json"), "utf8")),
          );
    console.log(`SignalRootRegistry: ${address}`);
    return evaluate(expected, await readActual(address, provider));
}

async function main(): Promise<void> {
    const checks = await run(process.env, hre.ethers.provider as unknown as ethers.Provider);
    for (const check of checks) console.log(`${check.ok ? "PASS" : "FAIL"} ${check.name.padEnd(16)} ${check.detail}`);
    const failed = checks.filter((check) => !check.ok);
    console.log(`\n${checks.length - failed.length}/${checks.length} checks pass`);
    if (failed.length > 0) process.exitCode = 1;
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
}

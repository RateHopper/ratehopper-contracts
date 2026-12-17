# RateHopper Contracts

RateHopper Contracts is a smart contract system that enables users to automatically switch their borrowing positions between different DeFi lending protocols to take advantage of the best borrowing rates. This helps users optimize their borrowing costs by seamlessly moving their debt between protocols when better rates are available.

## Key Features

- **Multi-Protocol Support**: Currently supports borrowing from:
    - Aave V3
    - Compound
    - Morpho
    - Moonwell
    - Fluid

- **Flash Loan Integration**: Uses Uniswap V3 flash loans to facilitate debt position transfers without requiring users to have the full repayment amount upfront.

- **Collateral Management**: Handles multiple collateral assets across different protocols during debt transfers.

- **Paraswap Integration**: Uses Paraswap for efficient token swaps when debt assets differ between protocols.

- **Protocol Fee**: Configurable protocol fee system with a designated fee beneficiary.

- **Safe Module Integration**: Supports Gnosis Safe integration through dedicated Safe modules.

- **Leveraged Positions**: Enables creation of leveraged positions across supported protocols.

- **Uniswap V3 LP Lifecycle**: `RatehopperUniV3Positions` is a Gnosis Safe module that opens, harvests fees from, and closes WETH/USDC LP positions atomically. Charges a configurable performance fee on profit at close, plus a separate fee on accrued LP fees. Critical setters are timelock-gated.

- **Unified Yield Module (SafeYieldManager)**: `SafeYieldManager` is the single Safe module for all yield (LP) protocols — the yield-side counterpart of `SafeDebtManager`. Users enable this ONE contract as a module; per-protocol mechanics live in stateless handlers (`UniV3YieldHandler`, `AerodromeYieldHandler`, `UniV4YieldHandler`) invoked via delegatecall. Protocols are identified by plain `uint8` ids (the `YIELD_PROTOCOL_*` constants in `Types.sol` document the canonical assignment), so adding a protocol is a handler deployment + timelocked `setYieldHandler` on the already-deployed manager — no redeploy, and not a new module every user must enable. The standalone `RatehopperUniV3Positions` module above is **legacy**: it keeps serving positions opened through it (coexistence, no state migration), while new positions open through `SafeYieldManager` — Uniswap V3, Aerodrome Slipstream (CL, with optional staking for AERO emissions), and Uniswap V4 (including native ETH pools), over any allow-listed pair.

## Architecture

See [`docs/SECURITY_MODEL.md`](docs/SECURITY_MODEL.md) for what the Safe-module
custody model implies: why the performance fee is cooperative, why repayment
residue is refunded, and why the pauser can delay exits but never trap a
position.

The system consists of several key components:

1. **Governance & Access Control**:
    - `TimelockController`: OpenZeppelin's timelock implementation with 2-day delay by default for critical operations
    - `ProtocolRegistry.sol`: Central registry with hybrid access control:
        - `DEFAULT_ADMIN_ROLE`: For routine operations (whitelist, token mappings) - immediate execution
        - `CRITICAL_ROLE`: For critical operations (setParaswapV6, setOperator) - requires timelock

2. **SafeDebtManager.sol**: The main contract that orchestrates the debt switching process using flash loans.

3. **Debt Handlers** (`contracts/debt/handlers/`): Individual handlers for each supported lending protocol, all implementing `IDebtHandler` and extending `BaseDebtHandler.sol`:
    - `AaveV3DebtHandler.sol`: Handles interactions with Aave V3 protocol
    - `CompoundDebtHandler.sol`: Handles interactions with Compound protocol
    - `MorphoDebtHandler.sol`: Handles interactions with Morpho protocol
    - `MoonwellDebtHandler.sol`: Handles interactions with Moonwell protocol
    - `FluidSafeDebtHandler.sol`: Handles interactions with Fluid protocol through Safe

4. **Safe Modules**: Modules for Gnosis Safe integration:
    - `SafeDebtManager.sol`: Enables debt swaps through Gnosis Safe
    - Both operator-initiated and Safe owner-initiated transactions supported

5. **LeveragedPosition.sol**: Facilitates creation of leveraged positions across protocols.

6. **RatehopperUniV3Positions.sol**: Standalone Gnosis Safe module for Uniswap V3 WETH/USDC LP lifecycle. Three external entry points:
    - `openLp()` — splits the Safe's USDC, swaps half to WETH via the pinned SwapRouter02, mints a Uniswap V3 LP NFT on the Safe.
    - `closeLp()` — partial or full unwind (`exitBps`): harvests accrued fees, `decreaseLiquidity`, collects principal, optionally `burn`s, swaps the WETH leg back to USDC.
    - `collectLp()` — mid-position fee harvest with no decrease/burn.

    Caller passes per-call `swapAmountOutMin` and `deadline` (audit fixes C-01 / H-02). The constructor rejects any non-WETH/USDC token pair (M-08). Performance fee is charged on net profit (`currentValueUsd6 - basisUsd6`); fee-collect is charged on accrued fees only. All fee setters are gated by `CRITICAL_ROLE` on a TimelockController (H-04); `rescueToken` and similar emergency ops are gated by `DEFAULT_ADMIN_ROLE`.

7. **SafeYieldManager.sol + Yield Handlers** (`contracts/yield/`): Adapter-pattern successor to (6). `SafeYieldManager` is the single Safe module users enable; it owns basis bookkeeping (`residualBasisUsd6Of`, keyed by `(uint8 protocolId, tokenId)`), the performance fee, pause / per-protocol disable switches, and the timelocked setter surface. Protocol ids are plain `uint8` (not a Solidity enum) end-to-end, so a NEW protocol registers on the deployed manager via `setYieldHandler(id, handler)` — followed by the pauser enabling open/close and the admin allow-listing pool params — with no redeploy; the `YIELD_PROTOCOL_*` constants in `Types.sol` just document the canonical id assignment (append-only). Protocol mechanics live in stateless handlers executed via delegatecall:
    - `switchPosition()` atomically closes a full position and opens its replacement in another allowed pool/protocol, carrying only the cost basis attributable to value actually deployed into the new LP.
    - `BaseYieldHandler.sol` — the shared `open`/`close`/`collect` flow for V3-style CL protocols over ANY token pair; protocol diffs are isolated in virtual hooks (pool resolution, pair decoding, `slot0` read, swap calldata, mint calldata, `positions` decoding). USDC stays the sole funding/accounting currency: each non-USDC side of the pair is acquired/realized through its own USDC `SwapLeg` (a side that IS USDC needs no swap), so a WETH/USDC position swaps one leg and a WBTC/USDT-style position swaps both.
    - `V3StyleYieldHandler.sol` — the `BaseYieldHandler` hooks implemented once against the canonical Uniswap V3 interfaces (factory `getPool` by `uint24 feeTier`, 7-field `slot0`, SwapRouter02), with the protocol id as a constructor argument so V3-shaped protocols and tests reuse the hook bodies.
    - `UniV3YieldHandler.sol` (extends `V3StyleYieldHandler`) / `AerodromeYieldHandler.sol` (extends `BaseYieldHandler`) — concrete adapters holding protocol immutables.
    - `UniV4YieldHandler.sol` — implements `IYieldHandler` directly (the V4 singleton/actions model doesn't fit the V3-shaped hooks): pool params are the full V4 `PoolKey` tuple (`keccak256(poolParam)` IS the V4 PoolId), ERC20 sides route through two-step Permit2 approvals and UniversalRouter swaps, and native ETH pools (`currency0 == address(0)`) are supported.
    - `BaseSavingsHandler.sol` / `SkySavingsYieldHandler.sol` (protocol id 3, `contracts/yield/handlers/`) — a savings source rather than an LP: a Safe's idle USDC goes into sUSDS through Spark PSM3 and comes back as USDC, no pool, no NFT, no swap leg. Records live in their own ERC-7201 namespace (`SavingsStorage`, `ratehopper.storage.savings`). The floor comes from the pinned `ChainlinkSsrRateProvider` (`contracts/yield/savings/`, Chainlink sUSDS/USDS vetoed by Spark's SSR oracle) instead of a TWAP (`poolTokens` reports `(USDC, USDC)`); `withdraw` releases the sUSDS in kind without reading a price. The oracle tolerance ceiling and the exposure cap are admin-tunable through `configureHandler` (`IYieldHandler.configure`), bounded by constants. See `docs/SECURITY_MODEL.md` ("Protocol 3 prices from Chainlink, not a pool").
    - Adding a protocol: `docs/ADDING_A_YIELD_HANDLER.md`.
    - Shared mutable state lives in an ERC-7201 namespace (`YieldStorage`, `ratehopper.storage.yield`), so handler delegatecode can never collide with the manager's inherited storage. Handlers MUST NOT declare storage variables.
    - Pool selection params are ABI-encoded bytes carrying the PAIR plus the protocol key (`abi.encode(token0, token1, uint24 feeTier)` for Uniswap V3, `abi.encode(token0, token1, int24 tickSpacing)` for Aerodrome), allow-listed by `keccak256(poolParam)` — richer identifiers fit without interface changes (Uniswap V4 uses the full `PoolKey` tuple). A protocol whose mechanics don't fit `BaseYieldHandler` implements `IYieldHandler` directly.

8. **Morpho Libraries**: Supporting libraries for the Morpho protocol:
    - `MathLib.sol`: Provides fixed-point arithmetic operations for the Morpho protocol
    - `SharesMathLib.sol`: Handles share-to-asset conversion with virtual shares to protect against share price manipulations

## Integration Guide

### Protocol-Specific Requirements

**Aave V3:**

- Approve aToken when switching from Aave
- Approve debt delegation when switching to Aave
- Extra data: `"0x"`

**Compound V3:**

- Call `allow()` to authorize the SafeDebtManager contract
- Extra data: `"0x"`

**Morpho:**

- Call `setAuthorization(safeDebtManager, true)`
- Extra data: Encode `(MarketParams, borrowShares)` - **REQUIRED**

**Moonwell:**

- No pre-approval required
- Extra data: `"0x"`

**Fluid:**

- No pre-approval required
- Extra data: Encode `(vaultAddress, nftId, isFullRepay)` - **REQUIRED**

### Key Implementation Notes

1. **Flash Loans**: Uses Uniswap V3 flash loans for atomic debt transfers
2. **Protocol Fee**: Configurable fee (max 1%) taken from destination debt
3. **Slippage**: Include `srcAmount` with slippage adjustment in `ParaswapParams` for token swaps
4. **Collateral**: Automatically moved from source to destination protocol
5. **Amount**: Use `MaxUint256` for full debt repayment, or specify exact amount

## Key Functions

### SafeDebtManager Contract

- `executeDebtSwap`: Main entry point for initiating a debt position transfer
- `uniswapV3FlashCallback`: Handles the flash loan callback from Uniswap V3
- `setProtocolFee`: Sets the protocol fee percentage (basis points)
- `setFeeBeneficiary`: Sets the address that receives protocol fees
- `getHandler`: Retrieves the handler address for a specific protocol
- `emergencyWithdraw`: Allows the owner to withdraw tokens in case of emergency

### Debt Handlers

Each debt handler implements the following key functions:

- `getDebtAmount`: Retrieves current debt amount for a user
- `switchIn`: Handles debt switching within the same protocol
- `switchFrom`: Handles debt repayment on the original protocol
- `switchTo`: Handles borrowing on the new protocol
- `repay`: Handles repayment of remaining balances

## Integration Guide

### Debt Swap Parameters

To execute a debt swap, you'll need to provide the following parameters:

```solidity
function executeDebtSwap(
    address _flashloanPool,       // Uniswap V3 pool address for flash loan
    DebtProtocol _fromProtocol,   // Source protocol enum (AAVE_V3, COMPOUND, MORPHO, FLUID, MOONWELL)
    DebtProtocol _toProtocol,     // Destination protocol enum
    address _fromDebtAsset,       // Debt asset address on source protocol
    address _toDebtAsset,         // Debt asset address on destination protocol
    uint256 _amount,              // Amount to swap (use type(uint256).max for full debt)
    CollateralAsset[] calldata _collateralAssets,  // Array of collateral assets
    address _onBehalfOf,          // Safe address the swap is executed for
    bytes[2] calldata _extraData, // [fromExtraData, toExtraData] for the two protocols
    ParaswapParams calldata _paraswapParams  // Paraswap parameters for token swaps
)
```

### Collateral Asset Structure

```solidity
struct CollateralAsset {
    address asset; // Collateral asset address
    uint256 amount; // Collateral amount
}
```

### Paraswap Parameters

```solidity
struct ParaswapParams {
    uint256 srcAmount; // Source amount with slippage adjustment (for token swaps)
    bytes swapData; // Encoded swap data from Paraswap API
}
```

## Environment Variables

Create a `.env` file with the following required variables (use `.env.sample` as a template):

```env
# Core deploy
ADMIN_ADDRESS=0x...           # Initial admin and timelock proposer/executor (used by all deploy modules)
SAFE_OPERATOR_ADDRESS=0x...   # Operator address for Safe interactions
PAUSER_ADDRESS=0x...          # Address that can pause contracts
DEPLOYER_PRIVATE_KEY=...      # Private key for deployment
EXPLORER_KEY=...              # Block explorer API key for verification
BASE_FORK_BLOCK_NUMBER=49470000 # Optional deterministic fork block for CI
HARDHAT_NO_FORK=true # Optional: run the in-process network without forking Base

# Yield deploy config (deploy:2_yield_manager)
# Resolution order: SYM_* module override → shared unprefixed name → legacy
# RHP_* fallback (addresses only) → default. Empty values (X=) count as
# unset and fall through.
TREASURY=0x...                # Fee treasury for all yield modules. REQUIRED.
REGISTRY=0x...                # Optional. Falls back to PROTOCOL_REGISTRY_ADDRESS in contractAddresses.ts
INITIAL_ADMIN=0x...           # Optional. DEFAULT_ADMIN_ROLE holder. Falls back to ADMIN_ADDRESS
RHP_TIMELOCK=0x...            # Optional. Reuse an existing TimelockController for the yield module only
                              # (module override: SYM_TIMELOCK). The registry deploy uses REGISTRY_TIMELOCK.
PERFORMANCE_FEE_BPS=1000      # Optional. Performance fee on profit at close (bps). Default 1000 (10%)
FEE_COLLECT_BPS=250           # Optional. Fee on accrued LP fees (bps). Default 250 (2.5%)
MAX_FEE_BPS=2000              # Optional. Hard upper bound on BOTH fees (bps). Default 2000 (20%)
MIN_POSITION_LIQUIDITY=10000  # Optional. Floor on NPM mint liquidity. Default 10000
MIN_POOL_LIQUIDITY=0          # Optional. Floor on pool.liquidity() for spot-price reads. Default 0 (disabled)

# Optional — TimelockController sub-module (shared by all deploys)
TIMELOCK_ADMIN=0x...          # Proposer + executor on the new timelock. Falls back to ADMIN_ADDRESS
TIMELOCK_DELAY=172800         # Min delay before queued ops execute (seconds). Default 172800 (2 days)

# Optional — per-module overrides: the same suffix with the module prefix wins
# over the shared name, e.g. SYM_TREASURY / RHP_MAX_FEE_BPS.
# SafeYieldManager-specific:
SYM_PAUSER=0x...              # Pauser (pause / per-protocol disable). Falls back to PAUSER_ADDRESS, then ADMIN_ADDRESS
SYM_UNIV3_MIN_POSITION_LIQUIDITY=10000       # Per-protocol floors; fall back to MIN_POSITION_LIQUIDITY /
SYM_AERODROME_MIN_POSITION_LIQUIDITY=10000   # MIN_POOL_LIQUIDITY, then the defaults
SYM_UNIV3_MIN_POOL_LIQUIDITY=0     # Set independently after measuring the target Uni V3 pool
SYM_AERODROME_MIN_POOL_LIQUIDITY=0 # Set independently after measuring the target Slipstream pool
SYM_UNIV4_MIN_POSITION_LIQUIDITY=10000
SYM_UNIV4_MIN_POOL_LIQUIDITY=0     # Set independently after measuring the target V4 pool
# Savings source (protocol 3) — defaults are the spec values; the ceilings can be
# retuned later by the admin through configureHandler.
SYM_SAVINGS_MAX_FEED_AGE=129600        # Oldest Chainlink round accepted (s). Default 36h
SYM_SAVINGS_MAX_DISAGREEMENT_BPS=50    # Chainlink vs SSR oracle veto (bps). Default 50
SYM_SAVINGS_MAX_RATE=2000000000000000000  # Ceiling on the sUSDS rate (18 dp). Default 2e18
SYM_SAVINGS_MAX_TOLERANCE_BPS=50       # Default oracle tolerance ceiling (bps). Default 50, admin max 300
SYM_SAVINGS_MAX_EXPOSURE_BPS=10000     # Default per-deposit cap: one open may not exceed this share of PSM3's USDC pocket at that moment (not a cap on the total book). Default 100%
# TODO before the production deploy: decide the referral code. 3014 is Osero's and
# only tags PSM3's Swap event (no on-chain effect); a Ratehopper-own code is issued
# by Spark. It is an immutable on the handler build, so a later change means a new
# build through the timelocked rollover.
SYM_SAVINGS_REFERRAL_CODE=3014         # PSM3 referral code. Default 3014 (Osero)

# Optional Uniswap V4 address overrides — default to the canonical Base
# addresses in contractAddresses.ts; only set when targeting another network.
# SYM_UNIV4_POSITION_MANAGER=0x...  # V4 PositionManager
# SYM_UNIVERSAL_ROUTER=0x...        # UniversalRouter
# SYM_PERMIT2=0x...                 # Permit2 (Base uses 0x...B43aC78BA3)
# SYM_UNIV4_STATE_VIEW=0x...        # StateView lens
```

## Setup and Development

1. Install dependencies:

```bash
yarn install
```

2. Compile contracts:

```bash
yarn compile
```

3. Run tests:

```bash
yarn test
```

The project uses:

- Solidity version 0.8.28
- Hardhat for development and testing
- Hardhat Ignition for deployments
- OpenZeppelin contracts for standard implementations
- Uniswap V3 for flash loans
- Paraswap for token swaps

## Testing

Comprehensive tests are available in the `/test` directory, organized by area (`test/debt/`, `test/yield/`, `test/registry/`, `test/legacy/`, `test/scripts/` for the operations scripts, plus shared fixtures in `test/helpers/`), covering:

- Individual debt protocol handlers
- Cross-protocol debt switching flows
- Multiple collateral asset scenarios
- Safe module integration
- Leveraged position creation
- Yield stack: `SafeYieldManager` unit suites (mock-driven) and per-protocol fork suites (Uniswap V3, Aerodrome, Uniswap V4, cross-protocol `switchPosition`)
- Legacy standalone yield module (`test/legacy/`)

The `*Fork.ts` suites run against a Base mainnet fork and need `BASE_RPC_URL` (see Environment Variables).

Run tests with:

```bash
yarn test
```

The `SignalRootRegistry` suite and its post-deploy check deploy everything they touch, so they run without a fork or an RPC:

```bash
yarn test:signals
```

`HARDHAT_NO_FORK=true` turns the Base fork off for any other suite that needs no chain state.

## Deployment

The contracts use [Hardhat Ignition](https://hardhat.org/ignition) for declarative deployments. Make sure you complete the sections Environment Variables and Setup and Development and make sure all tests pass before deploying.

### How Hardhat Ignition Works

Hardhat Ignition is a declarative deployment framework. Instead of writing imperative scripts that send transactions one by one, you define a **module** that describes _what_ to deploy and the dependencies between steps. Ignition then:

- **Resolves the dependency graph** and executes steps in the correct order
- **Tracks state** in `ignition/deployments/chain-<chainId>/` so deployments can be resumed if interrupted
- **Records constructor args** in `journal.jsonl` for reproducibility and verification
- **Supports `--verify`** to automatically submit contracts to Etherscan after deployment
- **Supports per-future wipes** with `hardhat ignition wipe <deploymentId> <futureId>`

The core contracts are defined in a single module at `ignition/modules/1_DeployCore.ts`. Every step is chained sequentially via `after` dependencies to avoid nonce race conditions.

### Export ABIs

ABI files for the integration contracts are exported to `abis/` from Hardhat artifacts:

```bash
yarn abis
```

This compiles the contracts and writes:

- `abis/LeveragedPosition.json`
- `abis/RatehopperUniV3Positions.json`
- `abis/SafeDebtManager.json`
- `abis/SafeExecTransactionWrapper.json`
- `abis/SafeYieldManager.json`
- `abis/SkySavingsYieldHandler.json`
- `abis/ChainlinkSsrRateProvider.json`
- `abis/SignalRootRegistry.json`

The deploy scripts below run the ABI exporter automatically after a successful deployment.

### Deploy Registry Only

Deploy only `ProtocolRegistry`:

```bash
yarn deploy:0_registry
```

This deploys and configures `ProtocolRegistry`, syncs the registry address into `contractAddresses.ts`, and refreshes the ABI files in `abis/`.

### Deploy All Contracts

Deploy the core debt-management contracts:

```bash
yarn deploy:1_core
```

This deploys `ignition/modules/1_DeployCore.ts` to Base with verification enabled, reusing the configured registry from `deploy:0_registry`, syncs the registry address into `contractAddresses.ts`, and refreshes the ABI files in `abis/`.

This deploys all contracts sequentially in a single transaction chain:

1. **Configured ProtocolRegistry** from `DeployRegistryOnly`
2. **Handlers**: AaveV3 → Compound → Morpho → FluidSafe → Moonwell
3. **SafeDebtManager** → `transferOwnership` to `ADMIN_ADDRESS`
4. **LeveragedPosition** → `transferOwnership` to `ADMIN_ADDRESS`
5. **SafeExecTransactionWrapper**

### Deploy SafeYieldManager (Unified Yield Stack)

Deploys the adapter-pattern yield stack: `UniV3YieldHandler` + `AerodromeYieldHandler` + `UniV4YieldHandler` + `SafeYieldManager`.

```bash
yarn deploy:2_yield_manager
```

This deploys `ignition/modules/2_DeployYieldManager.ts` to Base with verification enabled and refreshes the ABI files in `abis/`.

The module by default deploys:

1. **TimelockController** (shared `TimelockControllerModule`; skipped when `SYM_TIMELOCK` / `RHP_TIMELOCK` is set)
2. **UniV3YieldHandler**, **AerodromeYieldHandler** and **UniV4YieldHandler** (stateless delegatecall targets pinned to the canonical Base position-manager / factory / router / Permit2 / USDC addresses)
3. **SafeYieldManager** with all four handlers registered, protocols enabled, and default pool-param allow-lists seeded (WETH/USDC on Uniswap V3 fee tiers `{100, 500, 3000}` and Aerodrome tick spacings `{100, 200}`; the hookless native ETH/USDC 0.05% pool on Uniswap V4; the Sky savings param `abi.encode(PSM3, sUSDS)` under protocol id 3). Additional pools are allow-listed post-deploy via `setPoolParamAllowed`. Hooked V4 pool keys are admitted only through the timelocked `allowHookedPoolParam` after the hook has been reviewed (routine `setPoolParamAllowed` refuses them), and an exit swap leg may route through a hooked pool only if it is allow-listed. De-listing a pool param stops NEW opens through it only; existing positions keep every exit (`close`, `collect`, `withdraw`) — exit swap legs are validated for pair shape, the `minPoolLiquidity` floor and the reference-TWAP floor, not for allow-list membership.

Coexistence note: the standalone `RatehopperUniV3Positions` deployment keeps serving positions opened through it. `SafeYieldManager` rejects those tokenIds (`UnknownPosition`) and vice versa — there is no basis migration; legacy positions drain naturally via the legacy module.

A freshly deployed manager is live at once: every protocol in the constructor is enabled for open and close, the contract is not paused, and the seeded pool params are allow-listed. Nothing reaches it until a Safe enables it as a module and the operator-key-signing policy allows its selectors, but pause it with the pauser if it must stay dark until the release checks pass.

#### Redeploying the yield stack (a new manager generation)

When the manager's code changes, a new `SafeYieldManager` is a new address: every user Safe has to enable it as a module (`enableModule`, owner-signed), and positions on the old manager keep exiting there. Deploy the new generation into the same `chain-8453` journal, not under a new `--deployment-id`:

```bash
cp -R ignition/deployments/chain-8453 ~/ignition-chain-8453-backup   # gitignored, the only copy
yarn wipe:yield-stack                  # lists the yield futures it would clear
CONFIRM=true yarn wipe:yield-stack     # backs up the journal again, then wipes them
yarn deploy:2_yield_manager
```

- Without the wipe, the deploy stops with "Artifact bytecodes have been changed": Ignition will not reuse a completed future whose code changed.
- `wipe:yield-stack` wipes only the `DeployYieldManager#*` futures the journal holds, manager first (Ignition refuses to wipe a future others depend on, or one with no state). `wipe:yield-manager` alone clears only the manager. The timelock is never wiped, so the new manager reuses the live one.
- Wiping does not edit `deployed_addresses.json`; the deploy overwrites each key as its contract lands. If the deploy fails partway, that file mixes old and new addresses until a re-run completes. `deployments/base.json` is only synced after a successful deploy.
- A new `--deployment-id` instead would deploy a second `TimelockController` unless `SYM_TIMELOCK` names the live one, and its journal holds only the yield contracts (see Deployment Output for how the manifest is merged).
- Rehearse first against a local fork: `npx hardhat node`, copy the journal to a scratch id, run `IGNITION_DEPLOYMENT_ID=<scratch> CONFIRM=true yarn wipe:yield-stack`, then `npx hardhat ignition deploy ignition/modules/2_DeployYieldManager.ts --network localhost --deployment-id <scratch>`. Check that no new timelock was deployed, then delete the scratch directory.

### Deploy SignalRootRegistry

Deploys `SignalRootRegistry`, the append-only record of signal-ledger batch roots. It holds no funds and is not a Safe module.

```bash
SIGNAL_ROOT_REGISTRY_OWNER=<owner Safe> SIGNAL_ROOT_REGISTRY_COMMITTER=<committer> yarn deploy:3_signal_root_registry
```

- `SIGNAL_ROOT_REGISTRY_OWNER` is the Safe that may replace the committer. `SIGNAL_ROOT_REGISTRY_COMMITTER` is the address that sends `commitRoot`: the operator signing-gateway address.
- The deploy runs under its own Ignition journal, `signal-root-registry`, so it does not touch the `chain-8453` journal. Its address is merged into `deployments/base.json` as `DeploySignalRootRegistry#SignalRootRegistry`, and `abis/SignalRootRegistry.json` is refreshed. Commit both: the operator-key-signing release check reads them.
- The committer can commit from the first block. The operator signing gateway refuses `commitRoot` until its policy lists the registry address, so run the checks below before that policy change.

After the deploy, with the same two variables set, run the read-only check:

```bash
SIGNAL_ROOT_REGISTRY_OWNER=<owner Safe> SIGNAL_ROOT_REGISTRY_COMMITTER=<committer> yarn check:signal-root-registry
CHECK_MODE=code-only CONTRACTS=SignalRootRegistry yarn check:bytecode
```

The first command sends no transaction. It fails unless `owner()` and `committer()` are the reviewed addresses, no ownership transfer is pending, `lastBatchId()` is 0 (set `EXPECTED_LAST_BATCH_ID` for a later check) and the owner is a contract. The second compares the code on chain with this checkout's build.

The gateway appends a Builder Code suffix to the calldata it signs. `test/signals/signalRootRegistry.ts` covers a suffixed `commitRoot`.

### Deployment Output

After deployment, Ignition saves state to:

```
ignition/deployments/<deployment-id>/
├── deployed_addresses.json    # All contract addresses
├── journal.jsonl              # Full deployment log (includes constructor args)
└── artifacts/                 # Contract ABIs and build info
```

Inspect deployed addresses:

```bash
cat ignition/deployments/chain-8453/deployed_addresses.json
```

Ignition state is intentionally gitignored. Every deploy command also syncs a
stable, reviewable public manifest to `deployments/base.json`; commit that file
after a production deployment so downstream consumers do not depend on a local
Ignition directory. It can also be refreshed manually with:

```bash
yarn deployments:sync
```

The default journal (`chain-8453`) replaces the manifest. A journal named by
`IGNITION_DEPLOYMENT_ID` is merged over the existing manifest instead, so a
deploy under a separate id does not drop the debt contracts; the merge refuses
to list one contract name under two keys.

### Wiping Deployments

Use `wipe:all` when you want to clear all local Ignition state for Base and redeploy everything from scratch:

```bash
yarn wipe:all
```

This removes `ignition/deployments/chain-8453`. It does not delete on-chain contracts; it only resets this repo's local Ignition deployment journal and generated deployment artifacts for Base.

Shortcut scripts are available for common futures:

```bash
yarn wipe:leveraged-position
yarn wipe:safe-debt-manager
yarn wipe:safe-wrapper
yarn wipe:yield-manager
yarn wipe:yield-stack    # every yield future, in dependency order (see Redeploying the yield stack)
```

In short: use `wipe:all` for a clean redeploy of the whole Base deployment, and use `wipe` or a `wipe:*` shortcut only when you intentionally want to rerun one named future.

### Contract Verification

The `--verify` flag on `yarn deploy:1_core` may fail due to a known `hardhat-verify` v2.x bug with Etherscan's V2 API (the plugin's GET requests strip the `chainid` parameter). Use the standalone verification script instead:

```bash
yarn verify
# or equivalently:
npx hardhat run scripts/verifyAll.ts --network base
```

This script:

1. **Reads** deployed addresses from `ignition/deployments/chain-<chainId>/deployed_addresses.json` (or the journal named by `IGNITION_DEPLOYMENT_ID`)
2. **Reads** constructor args from `journal.jsonl` (no hardcoding needed)
3. **Checks** each contract via the Etherscan V2 API (skips already-verified)
4. **Submits** unverified contracts via `hardhat verify`
5. **Polls** the V2 API with retries (5 attempts, 10s apart) to confirm verification despite the plugin bug

### Bytecode match against the audited build

Explorer verification proves a source matches; the launch control is that the
code live on chain is the code the auditors signed off. `scripts/checkDeployedBytecode.ts`
compares `eth_getCode` of every contract in `deployments/base.json` with the
artifact this checkout compiles to, masking the immutables (constructor
arguments) and setting the CBOR metadata tail apart:

```bash
git checkout <audited tag>
yarn compile
AUDITED_COMMIT=<full-40-character-sha> RELEASE_CONFIG=/path/to/reviewed-config.json yarn check:bytecode
```

`EXACT` means the runtime template and metadata match; it does not verify
immutable values. Release mode also requires a clean audited checkout, a
fresh forced compile, Base chain 8453, all three savings contracts, and the
reviewed immutable values, live savings limits, switches, fees, operator and
wiring. It rejects partial `CONTRACTS` filters
and metadata drift. `RUNTIME` indicates matching runtime with different
metadata; `MISMATCH` names the first differing byte.

`RELEASE_CONFIG` is a JSON object with `chainId: 8453` and `contracts`, keyed
by `SafeYieldManager`, `SkySavingsYieldHandler`, and `ChainlinkSsrRateProvider`.
Each contract entry maps every getter in `RELEASE_GETTERS` in
`scripts/checkDeployedBytecode.ts` to its reviewed expected value as a string
(addresses, decimal integers or `"true"`/`"false"`). The top-level `operator`
is the approved registry operator address. The required `savings` object has
`maxToleranceBps` and `maxExposureBps` as decimal strings for the effective
limits, and `opensEnabled`, `closesEnabled`, `poolAllowed` as booleans for
the intended rollout stage. Review these values independently against
the approved deployment parameters; copying live reads would not validate
the intended configuration. Signer roles, Safe enablement, other protocols'
configuration and alert delivery still need the rollout checks and canary.

Two things trip the release run after a yield redeploy:

- Point `MANIFEST` at a file listing only the contracts of this release (the
  new manager, handlers and rate provider). Release mode accepts no `CONTRACTS`
  filter, and the full `deployments/base.json` also lists the debt contracts,
  whose live metadata differs from later checkouts (source text changed, code
  did not), so they report `RUNTIME` and fail the run.
- The deploy rewrites `deployments/base.json` (and possibly `abis/`), so the
  deploy checkout is dirty. Run the check from a clean worktree at the audited
  commit with the manifest outside it:
  `git worktree add ../rh-audit <full-sha>`, `yarn install --immutable` there,
  then `AUDITED_COMMIT=<full-sha> MANIFEST=/abs/path/release-manifest.json RELEASE_CONFIG=... yarn check:bytecode`.

For a diagnostic template comparison, use `CHECK_MODE=code-only`; only that
mode supports `CONTRACTS` and `ALLOW_METADATA_DRIFT`. It is not a release
approval. `MANIFEST` may point to the deployment's Ignition journal. Run
release verification after every deploy, before adopting its addresses.

The savings owner script preserves revocation during recovery. `withdraw`
and `redeem-direct` never enable the manager. A disabled manager also blocks
`close`. Only explicit onboarding with `ACTION=open CALLER=safe
ENABLE_MODULE=true` may prepend `enableModule`; dry-run prints that same
transaction bundle and identifies the authority grant.

### First-deploy canary

`scripts/canarySavings.ts` drives one small open and one full close of the
savings source through the deployed manager, the registry operator and the
live PSM3, and judges the result from balances, records and events:

```bash
IGNITION_DEPLOYMENT_ID=<id> CALLER=operator yarn canary:savings                 # preflight only (DRY_RUN=true)
IGNITION_DEPLOYMENT_ID=<id> CALLER=operator DRY_RUN=false USDC_AMOUNT=1 yarn canary:savings
```

Preflight (build registered, both switches on, pool param allow-listed,
module enabled on the Safe, oracle answering, PSM3 and the Safe funded) stops
the run before any transaction. A failed open is left in place for inspection,
and a run interrupted after a transaction was sent says what may be open and
how to close it.
Run it with backend schedulers stopped once both protocol switches are on and
the manager is unpaused: after the pauser enables them for a build registered
through `setYieldHandler`, or, for a freshly deployed manager (already on),
after the release checks, unpausing first if it was paused. Run it again after
every rollover. `CALLER=operator` needs the registry operator's key in this
environment; where that key lives only behind the signing gateway, use
`CALLER=safe` with a team Safe that enabled the new manager. These permissions are
global; there is no canary-only allow-list. Disable opens again on failure.
Treat a sender error or receipt timeout as an unknown transaction outcome,
even without a returned hash. Reconcile receipts, sender nonce and position
state before retrying.

### Monitoring and incident response

`docs/MONITORING.md` is the alert policy for admin and role changes: which
event on which contract pages whom, and how to set the rules up in Tenderly.
`docs/INCIDENT_RESPONSE.md` is the runbook: roles
and powers, severity, playbooks for a bad handler, an oracle outage, a drained
venue and a lost or leaked key, with the exit users keep in each case.

### Timelock Operations

Critical `ProtocolRegistry` setters (`setParaswapV6`, `setOperator`) carry `CRITICAL_ROLE` and revert unless `msg.sender` is the timelock, so they must be scheduled and executed through the `TimelockController` (2-day delay by default). Each script is a two-step flow: schedule, wait for the delay, then re-run with `EXECUTE=true` reusing the same `OPERATION_ID` printed during scheduling.

#### Finding the TimelockController address

`SafeDebtManager` does not store the timelock itself — it only keeps an immutable `registry` reference, and the `TimelockController` address lives on the `ProtocolRegistry` (`timelock()` getter). So given a deployed `SafeDebtManager`, resolve the timelock by hopping through the registry.

**On-chain (authoritative — this is the address the contracts actually enforce):**

```bash
# 1. Read the registry from the deployed SafeDebtManager
REGISTRY=$(cast call <SAFE_DEBT_MANAGER_ADDRESS> "registry()(address)" --rpc-url <BASE_RPC_URL>)

# 2. Read the timelock from that registry
cast call $REGISTRY "timelock()(address)" --rpc-url <BASE_RPC_URL>
```

`SafeDebtManager.registry()` and `ProtocolRegistry.timelock()` are both public getters, so any RPC reader (cast, ethers, a block explorer's "Read Contract" tab) works.

**Off-chain (from this repo's Ignition deployment):** the address is recorded under the `TimelockControllerModule#TimelockController` key — the timelock is a shared sub-module, so it keeps that stable ID regardless of which top-level module deployed it.

```bash
cat ignition/deployments/chain-8453/deployed_addresses.json
# → look for "TimelockControllerModule#TimelockController"
```

Use the resulting address as `TIMELOCK_ADDRESS` in the commands below.

**Updating the Paraswap address:**

```bash
# Schedule operation (requires proposer role)
TIMELOCK_ADDRESS=0x... PROTOCOL_REGISTRY_ADDRESS=0x... NEW_PARASWAP_ADDRESS=0x... \
yarn hardhat run scripts/timelockUpdateParaswap.ts --network base

# Wait for the timelock delay, then execute
EXECUTE=true OPERATION_ID="..." TIMELOCK_ADDRESS=0x... PROTOCOL_REGISTRY_ADDRESS=0x... NEW_PARASWAP_ADDRESS=0x... \
yarn hardhat run scripts/timelockUpdateParaswap.ts --network base
```

**Updating the operator address:**

```bash
# Schedule operation (requires proposer role)
TIMELOCK_ADDRESS=0x... PROTOCOL_REGISTRY_ADDRESS=0x... NEW_OPERATOR_ADDRESS=0x... \
yarn hardhat run scripts/timelockUpdateOperator.ts --network base

# Wait for the timelock delay, then execute (reuse the OPERATION_ID printed during scheduling)
EXECUTE=true OPERATION_ID="..." TIMELOCK_ADDRESS=0x... PROTOCOL_REGISTRY_ADDRESS=0x... NEW_OPERATOR_ADDRESS=0x... \
yarn hardhat run scripts/timelockUpdateOperator.ts --network base
```

### Yield / LP Operations Scripts

Operational scripts for driving a deployed `SafeYieldManager` from a user's own Safe (the `msg.sender == Safe` path of `onlyOperatorOrSafe`) live in `scripts/`:

- `openLpBySafe.ts` — opens an LP position (Uniswap V3 / Aerodrome / Uniswap V4 pool params supported)
- `closeLpBySafe.ts` — partial or full close
- `collectLpBySafe.ts` — mid-position fee harvest
- `switchLpBySafe.ts` — atomic move of a position to another allowed pool/protocol
- `lpSafeShared.ts` — shared ABIs/helpers (no entry point)

Each script documents its configuration constants in its header comment; set `SAFE_OWNER_PRIVATE_KEY` (or `DEPLOYER_PRIVATE_KEY`) in `.env` and run with `npx hardhat run scripts/<name>.ts --network base`.

## Security Features

The contracts include several security features:

### Access Control & Governance

- **Timelock Controller**: 2-day delay by default for critical operations (Paraswap and operator updates)
- **Hybrid Access Control**:
    - `DEFAULT_ADMIN_ROLE`: For routine operations (immediate execution)
    - `CRITICAL_ROLE`: For critical operations (requires timelock)
- **Operator Authorization**: Centralized operator management through ProtocolRegistry
    - Both `SafeDebtManager` and `LeveragedPosition` read operator from registry
    - Supports both operator-initiated and Safe owner-initiated transactions

### Smart Contract Security

- **Reentrancy Protection**: All state-changing functions protected via OpenZeppelin's `ReentrancyGuard`
- **Ownership Pattern**: Uses OpenZeppelin's `Ownable` for administrative functions
- **Safe ERC20 Operations**: Uses OpenZeppelin's `SafeERC20` for secure token transfers
- **Flash Loan Validation**: Validates Uniswap V3 pool callbacks via `CallbackValidation`

### Safe Integration Security

- **Authorization Check**: Only authorized callers (operator or Safe itself) can execute operations
- **Safe Multi-sig Support**: Safe owners must use multi-sig process to manage positions
- **No Individual Owner Calls**: Individual Safe owners cannot call directly (prevents malicious contract exploits)

### Additional Protections

- **Emergency Withdrawal**: Owner can withdraw stuck tokens in emergency situations
- **Protocol Fee Limits**: Maximum fee capped at 1% (100 basis points)
- **Pausable Contracts**: Designated pauser can pause operations in emergency situations
- **Input Validation**: Comprehensive checks on all function parameters
- **Whitelist System**: Only whitelisted tokens can be used in the protocol

## License

Business Source License 1.1 (BUSL-1.1)

Licensed under the Business Source License 1.1. After December 8, 2028 (4 years from initial release), the license converts to GPL-2.0-or-later.

See [LICENSE](./LICENSE) for details.

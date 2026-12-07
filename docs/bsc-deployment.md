# Deploying the Cash LP and Self Repay stack on BNB Smart Chain

This is the BNB Smart Chain (chain id 56) deployment of the contracts behind two Ratehopper agents:

- **Cash LP**: a Safe holds USDT, and the operator runs a PancakeSwap V3 ETH/USDT position for it.
- **Self Repay**: the Safe supplies ETH to Aave V3 BNB and borrows USDT. The operator runs the same position on the borrowed USDT and pays the collected fees onto the loan.

No Solidity in the existing contracts changes. The BSC deployment is:

- **New code:** the address constants, Ignition modules, `AgentIdRegistry` and `LpModuleSetup`.
- **Existing contracts,** configured for BSC.

## Release checklist

### Fork coverage

- The fork suites in `test/bsc/` exercise the Ignition modules against live BSC state.
    - **Cash LP:**
        - open, collect (with and without the fee swap) and close on the Pancake pool;
        - the TWAP floor refuses a manipulated Pancake price, while the in-kind withdraw still exits;
        - the owner withdraws through `SafeExecTransactionWrapper` with an EIP-712 signature, as a MultiSend batch.
    - **Self Repay:**
        - the owner's borrow is one signed batch through the wrapper: supply, borrow, enable SafeDebtManager, aToken approval;
        - the operator repays from the Safe, and a stranger cannot;
        - the operator cannot borrow, cannot sell collateral, and cannot run a debt swap once the flags are off;
        - the operator can do the full repay and return the collateral;
        - the owner can close through `LeveragedPosition` (flash loan + Paraswap), and the approval returns to 0.
    - **AgentIdRegistry:** unit tests, plus a fork test with a real Agent ID holder.
- **Provisioning:** Cash LP and Self Repay both create a Safe via `LpModuleSetup`, using the patched Zodiac Roles 2.1.1 mastercopy. The Self Repay owner enables the debt manager in the borrow transaction.

### What is left, in order

| #   | What                                                            | Who                     | How                                                                                                      |
| --- | --------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------- |
| 1   | **Review the BSC Safe initializer**                             | contract reviewers      | See [LpModuleSetup](#lpmodulesetup) for the provenance of the BSC implementation.                        |
| 2   | **Set the BSC governance Safes and treasury**                   | Tom decides the signers | Preflight checks the Safe addresses. `SafeDebtManager` and `LeveragedPosition` fix the pauser at deploy. |
| 3   | **Deploy and verify on mainnet**                                | deployer key holder     | Run [Deploy](#deploy) and [After deploy](#after-deploy). `EXPLORER_KEY` must cover chain 56.             |
| 4   | **Commit `deployments/bsc.json`** and save the Ignition journal | deployer                | `yarn deployments:sync:bsc` writes the manifest and exports the ABIs.                                    |
| 5   | **Wire the BSC addresses into the backend**                     | backend                 | Use `deployments/bsc.json` and point Roles proxy prediction on chain 56 at the patched mastercopy.       |

Open questions from the design, not blocking this repo:

- **Licence.** BUSL-1.1 is source-available, not OSI open source. Is that enough for the hackathon's "open-source" rule?
- **Self Repay repay path.** `SafeDebtManager.exit` accepts the registry operator as caller. The tests call it directly as the operator, so the Roles grant on SafeDebtManager that the design describes is not needed for the repay. Decide which path the backend uses.

### LpModuleSetup

`LpModuleSetup` is the helper that `Safe.setup()` delegatecalls when the backend creates a Safe. It enables the strategy modules and installs a Zodiac Roles proxy whose operator role has an empty surface.

- The Base helper at `0xC211c634a59f8dE0b8569978c0cDD9504bc11214` has Solidity 0.8.28 metadata with IPFS CID `Qmcp2gg3fE6sHzA2HTgt74uZqx9TRPQzzTyLgwVfMg6PFw`. The original Solidity could not be recovered from the available repository history, source verification services or IPFS gateways.
- [`contracts/safe/LpModuleSetup.sol`](../contracts/safe/LpModuleSetup.sol) is a compatible BSC implementation of the observed Base setup behavior. It uses the same `setup(address[] modules, uint256 rolesSaltNonce)` interface and the same `LP_OPERATOR` role key. It adds constructor checks that both Zodiac contracts have code.
- `BscLpModuleSetup` uses the canonical BSC Module Proxy Factory and [Zodiac Roles 2.1.1](https://docs.zodiac.eco/developers/roles/deployments#mastercopy). The operator comes from the same `SAFE_OPERATOR_ADDRESS` setting as the registry. Both the helper address and patched mastercopy must be reflected in the chain-56 backend provisioning flow.

### Admin roles on BSC

On Base, read on-chain on 2026-12-03:

- the admin / owner / pauser / timelock proposer is the Safe `0xc74fc973A0740Ca1ED6f8F31Ed56003A13D4F5F1` (2-of-6);
- the treasury is the EOA `0xF05474b4B7C84682574908A34D2B49d7277276d3`.

Check the addresses on BSC before reusing them. The preflight reads each configured governance Safe's owners and threshold.

Options for the multisigs:

- **Same signers as Base.** The Safe app's "add network" can create the same Safe on BSC at the same address. That works only if the Base Safe was created through the canonical factory with setup parameters the app can reproduce, so check in the app. If it cannot, create a new Safe with the same owners and threshold.
- **New Safes on BSC.**

The treasury can be an EOA: fees are 0, and raising them goes through the timelock.

## What gets deployed

| Contract | Module | Arguments / configuration |
| --- | --- | --- |
| TimelockController | `TimelockControllerModule` (via the others) | delay `TIMELOCK_DELAY` (default 48 h), proposer + executor `TIMELOCK_ADMIN` |
| ProtocolRegistry | `bsc/0_BscRegistry.ts` | native slot WBNB; Uniswap V3 BSC factory; operator `0x82e1…0d18`; Paraswap V6; whitelist ETH, USDT; admin role moved to `ADMIN_ADDRESS` |
| AaveV3DebtHandler | `bsc/1_BscCore.ts` | Aave V3 BNB Pool + PoolDataProvider, Uniswap V3 BSC factory, registry |
| SafeDebtManager | `bsc/1_BscCore.ts` | `[AAVE_V3]` only; pauser `PAUSER_ADDRESS`; ownership to `ADMIN_ADDRESS` |
| LeveragedPosition | `bsc/1_BscCore.ts` | `[AAVE_V3]` only; used only by the owner's Self Repay close |
| SafeExecTransactionWrapper | `bsc/1_BscCore.ts` | none |
| UniV3YieldHandler | `bsc/2_BscYieldManager.ts` | **twin factory**: Pancake NPM, USDT, Pancake SmartRouter, **Uniswap** V3 BSC factory |
| SafeYieldManager | `bsc/2_BscYieldManager.ts` | `usdc` = USDT, `weth` = WBNB (unused); protocol 0; one pool param `(ETH, USDT, 100)`; `minPoolLiquidity` 0; TWAP ref Uniswap ETH/USDT 0.05 %; fees 0 / 0, max 2000 |
| AgentIdRegistry | `bsc/3_BscAgentIdRegistry.ts` | Agent ID `0x60b9…022f` |
| LpModuleSetup | `bsc/4_BscLpModuleSetup.ts` | Zodiac Roles 2.1.1, Module Proxy Factory, operator and `keccak256("LP_OPERATOR")` |

Not deployed on BSC:

- the other debt handlers (Compound, Morpho, Fluid, Moonwell);
- Aerodrome, Uniswap V4 and Sky savings;
- the legacy `RatehopperUniV3Positions`.

All addresses live in [`contractAddresses.bsc.ts`](../contractAddresses.bsc.ts), apart from Base's [`contractAddresses.ts`](../contractAddresses.ts).

## The twin-factory setup (why the LP handler is built with Uniswap's factory)

**The problem.** PancakeSwap V3 pools return `feeProtocol` as `uint32` in `slot0`. Our `IUniswapV3Pool` declares it `uint8`, so decoding a Pancake `slot0` reverts. Every handler path that reads `slot0` would then revert when the handler's factory is Pancake's: open, swap legs, close with swap-back, and collect with fee swap. The fork test `cannot open when the handler is built with Pancake's own factory` shows it.

**The setup.** `UniV3YieldHandler` takes four arguments:

- Pancake's `NonfungiblePositionManager`;
- Pancake's `SmartRouter`;
- USDT;
- **Uniswap V3's BSC factory** as its factory argument.

**What each pool does:**

- **Validation reads the Uniswap pool.** The handler's pool checks (`_getPool` → `_validatePool`, and the swap-leg checks) read the Uniswap pool at the same `(ETH, USDT, 100)` key, `0xb125…7e26`. They check that the pool exists, trades the expected pair and is initialized. That pool's price is never used for amounts.
- **Funds go through the Pancake pool.** Mint, swap, collect, decrease and burn run on the Pancake pool `0x9F59…DA61`. The Pancake NPM and SmartRouter derive that pool themselves from `(token0, token1, fee)` through Pancake's PoolDeployer, so the operator cannot point a mint or a swap at another pool.
- **Price protection is unchanged.** Every swap leg is floored by the TWAP of the Uniswap ETH/USDT 0.05 % pool `0xf987…229c`, which has 1801 observations and trades every few seconds. The mint and decrease minimums still apply.

**What this gives up:**

- **No liquidity check on the Pancake pool itself.** `minPoolLiquidity` must stay **0**, because it would measure the thin twin, not the Pancake pool.
- **Only fee tiers that have a Uniswap twin.** Those are 100, 500 and 10000.

The guard that remains is the one-entry pool-param allow-list, `(ETH, USDT, 100)`.

The fork test `opens, collects and closes a real position on the Pancake pool` shows three things:

- the NFT is a Pancake position;
- the Pancake pool's liquidity grows by exactly the position's liquidity;
- a full close returns the USDT to the Safe.

## Deploy

Set these in the BSC checkout's `.env`. Use a fresh file so Base deployment overrides do not affect the BSC deployment.

```
DEPLOYER_PRIVATE_KEY=...
DEPLOYER_ADDRESS=0x...          # public deployment signer address for readback checks
BSC_RPC_URL=...                 # optional; defaults to https://bsc-rpc.publicnode.com
EXPLORER_KEY=...                # Etherscan V2 key; must cover chain 56 (check the plan)
ADMIN_ADDRESS=0x...             # multisig Safe on BSC: registry admin, SafeDebtManager/LeveragedPosition owner, SafeYieldManager admin
TIMELOCK_ADMIN=0x...            # multisig Safe on BSC: timelock proposer + executor (defaults to ADMIN_ADDRESS)
PAUSER_ADDRESS=0x...            # multisig Safe on BSC
TREASURY=0x...                  # BSC fee recipient
TIMELOCK_DELAY=172800           # seconds; this is also the default
# SAFE_OPERATOR_ADDRESS defaults to the KMS operator 0x82e1Ff9cc4A4b2E323177006fcE9b93703930d18
```

Use Node 22.23.4 and install with `yarn install --immutable`. Run `yarn preflight:bsc` with the intended release environment. It checks chain ID, dependency bytecode, pool lookups, TWAP history and freshness, Aave reserves, flash-pool USDT, governance Safe configuration and deployer funding. Confirm the displayed Safe owners and threshold with the signers, and compare the flash-pool balance with the intended Self Repay position sizes. The core deploy reruns preflight before broadcasting.

Run the deployment commands in order:

```
yarn deploy:bsc:core               # timelock + registry + debt side + wrapper
yarn deploy:bsc:yield_manager      # LP handler + SafeYieldManager (reuses the registry and timelock from the same journal)
yarn deploy:bsc:agent_id_registry
yarn deploy:bsc:lp_module_setup
yarn deployments:sync:bsc
```

These commands use `ignition/deployments/chain-56/`. Ignition deduplicates futures by ID, so the yield module reuses the registry and timelock deployed by the core module. `yarn deployments:sync:bsc` writes `deployments/bsc.json` and exports the ABIs. Verification runs independently and can be retried against the same journal after an explorer error.

**Gas estimates.** On the `bsc` network, `hardhat.config.ts` adds 20 % to every `eth_estimateGas`, because Ignition sends with the bare estimate and ignores `gasMultiplier`. `SafeYieldManager`'s constructor proves its TWAP reference answers through Uniswap's `observe`. That binary search costs slightly more or less depending on the block timestamp, so a bare estimate can run out of gas.

## After deploy

1. **Turn debt swap off.** Debt swap is out of scope on BSC, and no credit delegation is ever granted. The pauser multisig sends:
    - `SafeDebtManager.setProtocolEnabledForSwitchFrom(0 /* AAVE_V3 */, false)`
    - `SafeDebtManager.setProtocolEnabledForSwitchTo(0 /* AAVE_V3 */, false)`
2. **Read back and check on-chain.** Run the check with the same `.env` used for the deploy, plus `DEPLOYER_ADDRESS`, so it can confirm the deployer kept no admin role:

    ```
    DEPLOYER_ADDRESS=0x... yarn check:bsc
    ```

    It prints one PASS / FAIL line per role, link and parameter, and exits 1 on any FAIL. Among other things it checks:
    - the timelock delay, proposer and executor;
    - the registry operator, admin and whitelist;
    - the owners, pausers and fees of SafeDebtManager and LeveragedPosition;
    - that both debt-swap flags are off;
    - the twin-factory wiring of the LP handler;
    - the fees, allowed pool, liquidity floors, TWAP reference, window and minimum cardinality of SafeYieldManager;
    - the Agent ID address in AgentIdRegistry and the factory, mastercopy, operator and role key in LpModuleSetup.

    Its output is the source for the permissions page. Run it before step 1 as well: at that point only the two debt-swap flags may fail.

3. **Check the code is this checkout's.** This compares the runtime bytecode of every manifest entry with this build:

    ```
    MANIFEST=deployments/bsc.json CHECK_MODE=code-only npx hardhat run scripts/checkDeployedBytecode.ts --network bsc
    ```

4. **Verify source on BscScan.** Run `yarn verify:bsc` with the same journal and confirm the summary reports zero failures. The command exits nonzero if verification fails.
5. **Commit `deployments/bsc.json` and record the transactions.** Hand the contract addresses to the BNB backend branch in the monorepo.

### Rehearsal on a local fork

Rehearse the transaction and readback steps in a separate checkout with a local fork:

- `anvil --fork-url <BSC RPC> --chain-id 56 --port 8546`, with `BSC_RPC_URL=http://127.0.0.1:8546`;
- Anvil test keys for deployment and locally created Safes for a run through `yarn preflight:bsc`;
- the configuration and bytecode checks with the local RPC URL.

Keep the rehearsal journal and manifest in that checkout. Both the local fork and mainnet use chain ID 56.

A local chain-56 rehearsal at BSC block 137,903,879 produced 10 manifest entries, 10 bytecode matches and 78 passing configuration checks after the pauser transactions.

## Tests

```
yarn test:bsc                      # fork tests against BSC
npx hardhat test test/agentid/agentIdRegistry.ts
```

**Where the fork sits.** The BSC fork tests reset the in-process Hardhat network onto BSC. Without `BSC_FORK_BLOCK_NUMBER` they fork 20 blocks behind the head. Cash LP and Self Repay reuse a local deployment snapshot within each suite. Use a dedicated RPC if the public endpoint rate-limits the fork, and use an archive RPC when pinning an older block.

**Why the first block is mined at 1 gwei.** BSC blocks carry `baseFeePerGas` 0. The in-process network runs as chain 8453, so Ignition, which special-cases chain 56, would price at 0. The helper therefore mines one block at 1 gwei first.

**What the tests cover:**

- **Cash LP:**
  - the Ignition deploy;
  - open → collect → close on the live Pancake pool;
  - the Pancake-factory negative case.
- **Self Repay:**
  - the operator repays from the Safe onto the loan, and a stranger cannot;
  - the operator cannot borrow (no delegation) or close through `LeveragedPosition` (no aToken approval);
  - the operator's full repay plus collateral return, once the Safe holds the USDT;
  - the owner's close: aToken approval → `deleveragePosition` (flash loan from the Uniswap USDT/USDC 0.01 % pool, Paraswap ETH sale on PancakeSwap V3) → approval back to 0.

  The owner's close calls the live Paraswap API.

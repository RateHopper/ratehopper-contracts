# Deploying the Cash LP and Self Repay stack on BNB Smart Chain

This is the BNB Smart Chain (chain id 56) deployment of the contracts behind two Ratehopper agents:

- **Cash LP**: a Safe holds USDT, and the operator runs a PancakeSwap V3 ETH/USDT position for it.
- **Self Repay**: the Safe supplies ETH to Aave V3 BNB and borrows USDT. The operator runs the same position on the borrowed USDT and pays the collected fees onto the loan.

No Solidity in the existing contracts changes. The BSC deployment is:

- **New code:** the address constants, the Ignition modules, and one small new contract, `AgentIdRegistry`.
- **Existing contracts,** configured for BSC.

## Status and what is left (2026-12-03)

### Done and tested

- **Fork tests.** Everything in [What gets deployed](#what-gets-deployed) deploys through its Ignition module and passes the fork tests in `test/bsc/`. They run against live BSC state: the PancakeSwap pool, Aave V3 BNB, Paraswap, and the real Agent ID contract.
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
- **Deploy rehearsal.** The full mainnet sequence below was rehearsed on a local chain-56 fork:
  - `yarn check:bsc`: 69/69 after the pauser step;
  - bytecode check: 9/9.
- **Bug found in the rehearsal, now fixed in `TimelockControllerModule`.** A blank `TIMELOCK_DELAY=` line used to deploy a timelock with delay 0.

### What is left, in order

| # | What | Who | How |
| --- | --- | --- | --- |
| 1 | **`LpModuleSetup.sol` source** | whoever holds it (the design names `ratehopper-contest-contract`, which most of the team cannot see) | See [LpModuleSetup below](#lpmodulesetup-not-yet-in-this-repo). Without it the backend cannot create Safes on BSC. |
| 2 | **BSC multisig addresses** for `ADMIN_ADDRESS` / `TIMELOCK_ADMIN`, `PAUSER_ADDRESS` and `TREASURY` | Tom decides the signers | None of these exist on BSC yet. Details in [Admin roles](#admin-roles-on-bsc). The pauser of SafeDebtManager and LeveragedPosition has no setter, so it must be right at deploy. |
| 3 | **Mainnet deploy + verification** | deployer key holder | [Deploy](#deploy), then [After deploy](#after-deploy) steps 1–3. `EXPLORER_KEY` must be an Etherscan V2 key that covers chain 56 (tested OK). |
| 4 | **Commit `deployments/bsc.json`** and the deploy record | deployer | Written by the deploy scripts. |
| 5 | **Hand the addresses to the BNB backend branch** in the monorepo | backend | From `deployments/bsc.json`. |

Open questions from the design, not blocking this repo:

- **Licence.** BUSL-1.1 is source-available, not OSI open source. Is that enough for the hackathon's "open-source" rule?
- **Self Repay repay path.** `SafeDebtManager.exit` accepts the registry operator as caller. The tests call it directly as the operator, so the Roles grant on SafeDebtManager that the design describes is not needed for the repay. Decide which path the backend uses.

### LpModuleSetup (not yet in this repo)

`LpModuleSetup` is the helper that `Safe.setup()` delegatecalls when the backend creates a Safe. It enables the strategy modules and installs a Zodiac Roles proxy whose operator role has an empty surface.

- **On Base:** deployed at `0xC211c634a59f8dE0b8569978c0cDD9504bc11214`.
- **Constructor:** `(moduleProxyFactory, rolesMastercopy, operator, lpOperatorRoleKey)`.
- **Function the backend calls:** `setup(address[] modules, uint256 rolesSaltNonce)`. See `SafeProvisioningService` in the monorepo, `backend/src/safe-provisioning/safe-provisioning.service.ts`.
- **Source:** not verified on Sourcify or Blockscout, and an earlier review (2026-07-28) found it committed nowhere.

What is needed:

1. **The exact source.** That means the `.sol` file, its interfaces, and the compiler version and settings. Copy it unchanged into `contracts/` (e.g. `contracts/safe/LpModuleSetup.sol`). If the source cannot be found, writing a replacement is new unaudited code, which the design rules out, so that is a decision for Tom.
2. **An Ignition module `ignition/modules/bsc/4_BscLpModuleSetup.ts`,** with these arguments:
   - `BSC_ZODIAC_MODULE_PROXY_FACTORY_ADDRESS`;
   - `BSC_ZODIAC_ROLES_V2_MASTERCOPY_ADDRESS`;
   - `BSC_SAFE_OPERATOR_ADDRESS`;
   - `keccak256("LP_OPERATOR")`, the value of `LP_OPERATOR_ROLE_KEY` in the backend.

   Add a `deploy:bsc:lp_module_setup` script beside the others, and add its checks to `scripts/checkBscDeployment.ts`.
3. **A fork test.** Create a Safe through `SafeProxyFactory.createProxyWithNonce` with an initializer that delegatecalls `LpModuleSetup.setup([SafeYieldManager], salt)`, then run the Cash LP open and close on that Safe. In `test/bsc/` the Safes are currently created bare and the module is enabled by the owner.

### Admin roles on BSC

On Base, read on-chain on 2026-12-03:

- the admin / owner / pauser / timelock proposer is the Safe `0xc74fc973A0740Ca1ED6f8F31Ed56003A13D4F5F1` (2-of-6);
- the treasury is the EOA `0xF05474b4B7C84682574908A34D2B49d7277276d3`.

Neither exists on BSC.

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

Not deployed on BSC:

- the other debt handlers (Compound, Morpho, Fluid, Moonwell);
- Aerodrome, Uniswap V4 and Sky savings;
- the legacy `RatehopperUniV3Positions`.

The `LpModuleSetup` Safe-setup helper comes next, as a verbatim copy of the Base source.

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

Set these in `.env`:

```
DEPLOYER_PRIVATE_KEY=...
BSC_RPC_URL=...                 # optional; defaults to https://bsc-rpc.publicnode.com
EXPLORER_KEY=...                # Etherscan V2 key; must cover chain 56 (check the plan)
ADMIN_ADDRESS=0x...             # multisig Safe on BSC: registry admin, SafeDebtManager/LeveragedPosition owner, SafeYieldManager admin
TIMELOCK_ADMIN=0x...            # multisig Safe on BSC: timelock proposer + executor (defaults to ADMIN_ADDRESS)
PAUSER_ADDRESS=0x...            # multisig Safe on BSC
TREASURY=0x...                  # multisig Safe on BSC (fees are 0, but the address must be set)
# SAFE_OPERATOR_ADDRESS defaults to the KMS operator 0x82e1Ff9cc4A4b2E323177006fcE9b93703930d18
```

Then, in order:

```
yarn deploy:bsc:core               # timelock + registry + debt side + wrapper
yarn deploy:bsc:yield_manager      # LP handler + SafeYieldManager (reuses the registry and timelock from the same journal)
yarn deploy:bsc:agent_id_registry
yarn verify:bsc                    # re-checks / submits verification for everything in the chain-56 journal
```

All three modules write to the default journal `ignition/deployments/chain-56/`. Ignition deduplicates futures by ID, so the yield module reuses the registry and timelock that the core module deployed. Each deploy script runs `scripts/syncDeploymentAddresses.js` with `CHAIN_ID=56`, which writes [`deployments/bsc.json`](../deployments). Commit that file.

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
   - the fees, allowed pool, liquidity floor and TWAP reference of SafeYieldManager;
   - the Agent ID address in AgentIdRegistry.

   Its output is the source for the permissions page. Run it before step 1 as well: at that point only the two debt-swap flags may fail.
3. **Check the code is this checkout's.** This compares the runtime bytecode of every manifest entry with this build:

   ```
   MANIFEST=deployments/bsc.json CHECK_MODE=code-only npx hardhat run scripts/checkDeployedBytecode.ts --network bsc
   ```
4. **Hand the addresses to the BNB backend branch** in the monorepo, from `deployments/bsc.json`.

### Rehearsal on a local fork

The whole sequence above has been run end to end on a local fork:

- `anvil --fork-url <BSC RPC> --chain-id 56 --port 8546`, with `BSC_RPC_URL=http://127.0.0.1:8546`;
- anvil test keys standing in for the deployer and the multisigs;
- the deploy commands without `--verify`.

The result was 69/69 checks passing after the pauser step, and 9/9 bytecode matches. To repeat it, delete `ignition/deployments/chain-56/` and `deployments/bsc.json` afterwards. Otherwise the real deploy would find the rehearsal's journal and treat its contracts as already deployed.

## Tests

```
yarn test:bsc                      # fork tests against BSC
npx hardhat test test/agentid/agentIdRegistry.ts
```

**Where the fork sits.** The BSC fork tests reset the in-process network onto BSC. Without `BSC_FORK_BLOCK_NUMBER` they fork 20 blocks behind the head. The public RPC keeps about 10,000 blocks of state, so no archive node is needed. Pinning a block needs an archive RPC in `BSC_RPC_URL`.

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

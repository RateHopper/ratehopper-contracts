// BNB Smart Chain (chain id 56) addresses for the Cash LP and Self Repay
// deployment. Kept apart from contractAddresses.ts (Base) so a BSC module can
// never pick up a Base constant by accident. Verified by read-only RPC against
// BSC on 2026-11-20 / 2026-11-25 unless noted.

export const BSC_CHAIN_ID = 56;

// Tokens. On BSC "ETH" is the Binance-Peg ERC-20 and gas is BNB.
export const BSC_ETH_ADDRESS = "0x2170Ed0880ac9A755fd29B2688956BD959F933F8"; // Binance-Peg ETH, 18 dp
export const BSC_USDT_ADDRESS = "0x55d398326f99059fF775485246999027B3197955"; // Binance-Peg USDT, 18 dp, no EIP-2612
export const BSC_WBNB_ADDRESS = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";

// Uniswap V3 on BSC. Same POOL_INIT_CODE_HASH as Ethereum, so the debt side's
// flash-callback validation works against its pools.
export const BSC_UNISWAP_V3_FACTORY_ADDRESS = "0xdB1d10011AD0Ff90774D0C6Bb92e5C5c8b4461F7";

// PancakeSwap V3 periphery. The SmartRouter accepts the 7-field SwapRouter02
// exactInputSingle the yield handler encodes; Pancake's v3-periphery
// SwapRouter (0x1b81…) has a deadline field and must not be used.
export const BSC_PANCAKE_V3_FACTORY_ADDRESS = "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865";
export const BSC_PANCAKE_V3_POOL_DEPLOYER_ADDRESS = "0x41ff9AA7e16B8B1a8a8dc4f0eFacd93D02d071c9";
export const BSC_PANCAKE_V3_NPM_ADDRESS = "0x46A15B0b27311cedF172AB29E4f4766fbE7F4364";
export const BSC_PANCAKE_SMART_ROUTER_ADDRESS = "0x13f4EA83D0bd40E75C8222255bc855a974568Dd4";
export const BSC_PANCAKE_V3_QUOTER_V2_ADDRESS = "0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997";

// The LP venue: PancakeSwap V3 ETH/USDT 0.01 % (token0 ETH, token1 USDT).
export const BSC_LP_FEE_TIER = 100;
export const BSC_LP_TICK_SPACING = 1;
export const BSC_LP_MIN_POSITION_LIQUIDITY = 1_000_000_000n;
export const BSC_PANCAKE_ETH_USDT_100_POOL = "0x9F599F3D64a9D99eA21e68127Bb6CE99f893DA61";
// The Uniswap V3 pool at the same (ETH, USDT, 100) key. The yield handler is
// deployed with the Uniswap factory ("twin factory"), so its existence /
// pair / initialized checks read this pool while mint, swap, collect and burn
// run on the Pancake pool above. It is thin, so minPoolLiquidity stays 0.
export const BSC_UNISWAP_ETH_USDT_100_TWIN_POOL = "0xb125aa15ad943d96e813e4a06d0c34716f897e26";

// TWAP reference for the ETH swap floor: Uniswap V3 ETH/USDT 0.05 %
// (cardinality 1801). Pancake pools cannot serve here: their slot0 returns
// feeProtocol as uint32, which our IUniswapV3Pool decode rejects.
export const BSC_TWAP_REF_ETH_USDT_POOL = "0xf9878a5dd55edc120fde01893ea713a4f032229c";
export const BSC_TWAP_WINDOW = 1800;
export const BSC_TWAP_CARDINALITY = 60;

// Aave V3 BNB (re-read 2026-11-25 at block 135,574,271).
export const BSC_AAVE_V3_POOL_ADDRESS = "0x6807dc923806fE8Fd134338EABCA509979a7e0cB";
export const BSC_AAVE_V3_DATA_PROVIDER_ADDRESS = "0xc90Df74A7c16245c5F5C5870327Ceb38Fe5d5328";
export const BSC_AAVE_V3_ADDRESSES_PROVIDER = "0xff75B6da14FfbbfD355Daf7a2731456b3562Ba6D";
export const BSC_AAVE_V3_ORACLE_ADDRESS = "0x39bc1bfDa2130d6Bb6DBEfd366939b4c7aa7C697";
export const BSC_AAVE_A_ETH_ADDRESS = "0x2E94171493fAbE316b6205f1585779C887771E2F";
export const BSC_AAVE_VARIABLE_DEBT_USDT_ADDRESS = "0xF8bb2Be50647447Fb355e3a77b81be4db64107cd";

// Paraswap V6 (Augustus, same address on every chain). Used only by the
// owner's Self Repay close through LeveragedPosition.deleveragePosition.
export const BSC_PARASWAP_V6_ADDRESS = "0x6a000f20005980200259b80c5102003040001068";

// Flash-loan source for the owner's Self Repay close (LeveragedPosition
// borrows the USDT debt here). A canonical Uniswap V3 pool, so it passes the
// callback check against the registry's factory, and not the ETH/USDT pool
// the collateral sale may route through. ~247k USDT on 2026-12-03.
export const BSC_USDC_ADDRESS = "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d"; // Binance-Peg USDC, 18 dp
export const BSC_FLASH_POOL_USDT_USDC_100 = "0x2C3c320D49019D4f9A92352e947c7e5AcFE47D68";

// Safe 1.4.1 and Zodiac at their canonical BSC addresses.
export const BSC_SAFE_PROXY_FACTORY_ADDRESS = "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67";
export const BSC_SAFE_L2_SINGLETON_ADDRESS = "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762";
export const BSC_SAFE_FALLBACK_HANDLER_ADDRESS = "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99";
export const BSC_SAFE_MULTISEND_CALL_ONLY_ADDRESS = "0x9641d764fc13c8B624c04430C7356C1C7C8102e2";
// Roles 2.1.1, the patched mastercopy listed in Zodiac's chain-56 deployments.
export const BSC_ZODIAC_ROLES_V2_MASTERCOPY_ADDRESS = "0xF2964CE6161ce0e75964Fe7927cE114cb0B283D5";
export const BSC_ZODIAC_MODULE_PROXY_FACTORY_ADDRESS = "0x000000000000aDdB49795b0f9bA5BC298cDda236";
export const BSC_LP_OPERATOR_ROLE_KEY = "0xd4e44a3e2e27b9c744dd9638b4c144026f626f7fcd19d2358f2981329fb573d0"; // keccak256("LP_OPERATOR")

// SPACE ID "Agent ID" (ERC-721, symbol AI, non-transferable, one per user).
// The hackathon's own check is balanceOf(address) > 0.
export const BSC_AGENT_ID_ADDRESS = "0x60b9262456de011f7d15a54cdd8c48baaa8b022f";

// The KMS operator key, shared with Base; the BSC signing gateway is a
// separate Cloud Run service bound to chain 56.
export const BSC_SAFE_OPERATOR_ADDRESS = "0x82e1Ff9cc4A4b2E323177006fcE9b93703930d18";

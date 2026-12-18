// CovenantHouse v3 (Riser on TON) — shared opcode / encoding constants.
// Frontend, keeper and contract MUST agree on these exact values.
// Randomness is a keeper hash chain (Fortuna was removed in v3).

export const OP = {
  // House ops (pinned with the frontend)
  SetToken: 0x52495301, //            {token:address}   owner; correctable until wallet set
  SetHouseJettonWallet: 0x52495302, //{wallet:address}  owner, once, after SetToken
  SetDeadWallet: 0x52495303, //       {dead:address}    owner
  Withdraw: 0x52495304, //            {amount:coins}
  Play: 0x52495305, //                {game:uint8, choice:uint16, stake:coins, picks:uint64, playerSeed:uint256} attach >= 0.005 TON
  Reclaim: 0x52495306, //             DEPRECATED alias of TimeoutSettle {queryId:uint64} — use TimeoutSettle
  OwnerWithdrawBank: 0x52495307, //   {amount:coins}    owner, amount <= bank - reserved
  OwnerWithdrawTon: 0x52495308, //    {amount:coins}    owner, keeps >= 0.1 TON in house
  CommitChain: 0x52495309, //         {commitment:uint256, reveals:uint32, force?:bool} owner-or-keeper
  Reveal: 0x5249530a, //              {queryId:uint64, reveal:uint256} keeper only, oldest pending (FIFO)
  TimeoutSettle: 0x5249530b, //       {queryId:uint64}  anyone, after deadline; pays max payout
  SetKeeper: 0x5249530c, //           {keeper:address}  owner only
  FlushDead: 0x5249530d, //           {}                owner; send accrued deadPending to dead wallet

  // TEP-74 jetton
  JettonTransfer: 0x0f8a7ea5, //          house -> houseJettonWallet
  JettonTransferNotification: 0x7362d09c, // houseJettonWallet -> house

  // Forward-payload tags inside a jetton transfer to the house
  TagDeposit: 0x52495344, // "RISD" -> vault[sender] += amount
  TagFundBank: 0x52495346, // "RISF" -> bank += amount (owner sender only)
} as const;

export const GAME = {
  Dice: 0,
  Roulette: 1,
  Slots: 2,
  Plinko: 3,
  Keno: 4,
  Baccarat: 5,
  HiLo: 6,
} as const;

// Choice encodings for Play:
//   Dice:     0 under 7, 1 over 7, 2 exact 7, exact sum s (2..12) => 1 + s (3..13)
//   Roulette: straight n => n (0..36), 37 red, 38 black, 39 even, 40 odd,
//             41/42/43 first/second/third dozen
//   Slots:    0
//   Plinko:   0 low, 1 medium, 2 high
//   Keno:     choice = number of picks (1..10); picks mask bit n set for n in 1..40
//   Baccarat: 0 Player, 1 Banker, 2 Tie
//   HiLo:     0 Higher, 1 Lower
//
// Hash-chain randomness (see wrappers/chain.mjs for reference code):
//   H(x) = hash(cell(x:uint256))            (TON cell representation hash)
//   Chain links link1..linkN satisfy H(link(i+1)) == link(i); the keeper
//   commits commitment = H(link1) with reveals = N, then reveals link1,
//   link2, ... strictly in order, one per round, oldest pending first.
//   Play requires revealsLeft > pendingCount (each pending round owns a
//   reserved link) and a fresh random playerSeed:uint256 from the player.
//   beta = hash(cell(reveal:uint256, playerSeed:uint256, player:address,
//                    nonce:uint64, game:uint8, choice:uint16))
//          — one cell, fields in exactly that order, no refs.
//   lastOf(player) returns (beta, reveal, playerSeed, ...) so anyone can
//   recompute beta and the multiplier. On timeout beta = reveal = 0 and
//   timedOut = true; payout = the round's maxPayout.
//
// Beta stream (reproduce settlements off-chain, unchanged from v2):
//   rand(counter, n) = (hash(cell(beta:uint256, counter:uint32)) >> 192) % n
//   counter starts at 0, increments on every draw attempt incl. rejections.
//   Draw order: dice 2x n=6; roulette 1x n=37; slots 3x n=6;
//   plinko 8x n=2 (1 = right); keno rejection n=40 until 10 unique (value+1);
//   baccarat rejection n=52, deal P,B,P,B then thirds per rules;
//   hilo 2 distinct n=52. Card: rank = card % 13 (0=A..12=K), suit = card / 13.
//
// houseData() stack order (read in exactly this order):
//   0 owner:address            12 buybackBalance:coins
//   1 keeper:address           13 reserved:coins
//   2 tokenSet:bool            14 deadPending:coins
//   3 token:address?           15 chainActive:bool
//   4 walletSet:bool           16 chainCommitment:uint256
//   5 houseJettonWallet:addr?  17 revealsLeft:uint32
//   6 deadSet:bool             18 nextChainSet:bool
//   7 deadWallet:address?      19 nextCommitment:uint256 (0 if unset)
//   8 bank:coins               20 nextReveals:uint32
//   9 burned:coins             21 pendingCount:uint32
//  10 nonce:uint64             22 headNonce:uint64 (0 if none pending)
//  11 stakerPot:coins
//
// pendingOf(queryId) -> (found:bool, player:address?, stake:coins,
//   game:uint8, choice:uint16, deadline:uint64, playerSeed:uint256,
//   attached:coins, maxPayout:coins, linkIndex:uint32)
// lastOf(player) -> (found:bool, queryId:uint64, beta:uint256,
//   reveal:uint256, playerSeed:uint256, game:uint8, choice:uint16,
//   stake:coins, payout:coins, multX100:uint32, timedOut:bool)
// chainData() -> (active:bool, commitment:uint256, revealsLeft:uint32,
//   totalReveals:uint32, nextSet:bool, nextCommitment:uint256,
//   nextReveals:uint32, pendingCount:uint32, headNonce:uint64)

// Raw jetton units, 9 decimals assumed.
export const TOKEN_DECIMALS = 9;
export const MIN_STAKE = 1_000_000_000n; // 1 token
export const MAX_STAKE = 500_000_000_000_000n; // 500,000 tokens
export const KENO_MAX_STAKE = 10_000_000_000_000n; // 10,000 tokens
export const KENO_PAYOUT_CAP = 10_000_000_000_000n; // 10,000 tokens
// Dead-burn batch threshold: 10,000 RISER in raw units.
export const DEAD_FLUSH_THRESHOLD = 10_000_000_000_000n;

// TON amounts (nanotons).
export const MIN_PLAY_TON = 5_000_000n; // 0.005 TON attached to Play
export const REFUND_ALLOWANCE = 2_000_000n; // 0.002 kept; refund = attached - this
export const REFUND_RESERVE = 50_000_000n; // 0.05 house TON floor for refunds
export const JETTON_MSG_TON = 20_000_000n; // 0.02 on withdraw/bank jetton msgs
export const DEAD_MSG_TON = 10_000_000n; // 0.01 on dead-burn jetton msgs
export const PENDING_TTL_SECONDS = 600; // Play -> TimeoutSettle opens

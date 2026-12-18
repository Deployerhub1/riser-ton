// CovenantHouse v4 (Riser on TON) — shared opcode / encoding constants.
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
  // v4 interactive sessions (attach >= 0.005 TON to Start/Action/CloseLottery)
  StartSession: 0x5249530e, //        {game:uint8, stake:coins, playerSeed:uint256} games 7..11
  SessionAction: 0x5249530f, //       {action:uint8, arg:uint16, playerSeed:uint256}
  CloseAbandoned: 0x52495310, //      {player:address}  anyone, after 3600s player deadline
  // v4 locks / pilgrimage / staking (amounts from vault)
  Lock: 0x52495311, //                {amount:coins, days:uint16} days 7/30/90
  Pilgrimage: 0x52495312, //          {amount:coins, days:uint16} amount >= 1,000,000 RISER
  Unlock: 0x52495313, //              {lockId:uint64}   lock owner, after maturity only
  ClaimStakerRewards: 0x52495314, //  {}                claimable -> vault
  DistributeStakerPot: 0x52495315, // {}                anyone; fold undistributed into accumulator
  // v4 Chapel
  Tithe: 0x52495316, //               {paidScrolls:uint64} from vault, >= 5, 0.01 RISER/scroll
  LotteryEnter: 0x52495317, //        {scrolls:uint64, mode:uint8} 0 pay,1 burn,2 faith,3 tithe scrolls
  CloseLottery: 0x52495318, //        {}                owner-or-keeper; queues draw reveal

  // TEP-74 jetton
  JettonTransfer: 0x0f8a7ea5, //          house -> houseJettonWallet
  JettonTransferNotification: 0x7362d09c, // houseJettonWallet -> house

  // Forward-payload tags inside a jetton transfer to the house
  TagDeposit: 0x52495344, // "RISD" -> vault[sender] += amount
  TagFundBank: 0x52495346, // "RISF" -> bank += amount (owner sender only)
  TagTithe: 0x52495354, //    "RIST" -> whole scrolls fund lottery pot + credit tithe scrolls, remainder to vault
} as const;

export const GAME = {
  Dice: 0,
  Roulette: 1,
  Slots: 2,
  Plinko: 3,
  Keno: 4,
  Baccarat: 5,
  HiLo: 6,
  // v4 interactive sessions (StartSession, not Play)
  Mines: 7,
  Blackjack: 8,
  CasinoHoldem: 9,
  HeadsUp: 10,
  TwoSeat: 11,
} as const;

// SessionAction.action codes (0 = internal deal step, never sent by players)
export const ACTION = {
  Deal: 0,
  Hit: 1,
  Stand: 2,
  Double: 3, //   blackjack only, hard 9/10/11, escrows a second stake
  Split: 4, //    blackjack only, pair, escrows a second stake
  Pick: 5, //     mines, arg = tile 0..24
  Cashout: 6, //  mines, needs >= 1 safe pick
  Fold: 7, //     casino hold'em / heads-up
  Call: 8, //     hold'em: escrows 2x ante; heads-up: continue street
  Check: 9, //    heads-up: continue street (same effect as Call)
} as const;

// Pending-queue entry kinds (pendingOf kind field)
export const PENDING_KIND = { Single: 0, Session: 1, Lottery: 2 } as const;
// Session phases (sessionOf phase field)
export const SESSION_PHASE = { AwaitingReveal: 0, AwaitingPlayer: 1 } as const;

// Choice encodings for Play:
//   Dice:     0 under 7, 1 over 7, 2 exact 7, exact sum s (2..12) => 1 + s (3..13)
//   Roulette: straight n => n (0..36), 37 red, 38 black, 39 even, 40 odd,
//             41/42/43 first/second/third dozen
//   Slots:    0
//   Plinko:   0 low, 1 medium, 2 high
//   Keno:     choice = number of picks (1..10); picks mask bit n set for n in 1..40
//             ONLY a full card pays (partial hits pay 0), at the per-pick
//             multiplier KENO_MULT_X100[choice] below; NO payout cap —
//             payout = reserved = stake * mult exactly, and Play is
//             rejected unless the bank covers the full reserved amount.
//             Stake cap KENO_MAX_STAKE (10,000 tokens) still applies.
//   Baccarat: 0 Player (2x), 1 Banker (1.95x, 5% commission), 2 Tie (9x);
//             Player/Banker bets push (1x) on a tie.
//   HiLo:     0 Higher, 1 Lower — ONE blind call (first card is not shown
//             before the call; no streak/cash-out in the contract — the
//             frontend copy must say so). Hit 1.9x, rank match pushes 1x.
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
//   attached:coins, maxPayout:coins, linkIndex:uint32,
//   kind:uint8, sessionId:uint64, action:uint8, arg:uint16)
// lastOf(player) -> (found:bool, queryId:uint64, beta:uint256,
//   reveal:uint256, playerSeed:uint256, game:uint8, choice:uint16,
//   stake:coins, payout:coins, multX100:uint64, timedOut:bool)
//   (multX100 is uint64: keno 10-pick full card is 79,680,000,000)
// chainData() -> (active:bool, commitment:uint256, revealsLeft:uint32,
//   totalReveals:uint32, nextSet:bool, nextCommitment:uint256,
//   nextReveals:uint32, pendingCount:uint32, headNonce:uint64)

// Raw jetton units, 9 decimals assumed.
export const TOKEN_DECIMALS = 9;
export const MIN_STAKE = 1_000_000_000n; // 1 token
export const MAX_STAKE = 500_000_000_000_000n; // 500,000 tokens
export const KENO_MAX_STAKE = 10_000_000_000_000n; // 10,000 tokens
// Keno full-card multiplier x100 by pick count 1..10 (index 0 unused).
// Partial hits pay 0. RTP 95.00/92.31/94.74/91.91/93.98/93.99/93.97/
// 93.97/93.99/94.00%. No payout cap: reserved = stake * mult exactly
// and the bank-cover check at Play protects the house (a 10-pick
// 1-token play reserves 796,800,000 tokens, so it needs that bank).
// See README "Economics" for the exact table.
export const KENO_MULT_X100 = [
  0, 380, 1600, 7800, 40000, 245400, 1718000, 14600000, 160600000,
  2570000000, 79680000000,
] as const;
// Baccarat gross multipliers x100 by choice: Player 2x, Banker 1.95x
// (5% commission), Tie 9x. Player/Banker push (100) on a tie.
export const BACCARAT_MULT_X100 = [200, 195, 900] as const;
// Mines: cash-out multX100(safe) = round-half-up(97 * prod_{i<safe}
// (25-i)/(22-i)) — fair odds x 0.97 house edge (~97% RTP at any cash-out
// point). 22 safe auto-cashes at 223100 (2231x); session reserve 2231x.
export const MINES_MAX_MULT_X100 = 223100;
export const MINES_EDGE_X100 = 97; // 0.97 factor on fair odds
// Dead-burn batch threshold: 10,000 RISER in raw units.
export const DEAD_FLUSH_THRESHOLD = 10_000_000_000_000n;

// TON amounts (nanotons).
export const MIN_PLAY_TON = 5_000_000n; // 0.005 TON attached to Play
export const REFUND_ALLOWANCE = 2_000_000n; // 0.002 kept; refund = attached - this
export const REFUND_RESERVE = 50_000_000n; // 0.05 house TON floor for refunds
export const JETTON_MSG_TON = 20_000_000n; // 0.02 on withdraw/bank jetton msgs
export const DEAD_MSG_TON = 10_000_000n; // 0.01 on dead-burn jetton msgs
export const PENDING_TTL_SECONDS = 600; // Play -> TimeoutSettle opens

// ===== v4 interface spec (frontend/keeper MUST match exactly) =====
//
// Sessions: ONE active session per player (global). StartSession escrows
// stake vault->bank (two-seat escrows 2x stake; hold'em stake = ante) and
// reserves the max payout in `reserved` (mines 2231x, blackjack 5x,
// hold'em 105x ante, heads-up 1.96x, two-seat 5x). Stake ranges: mines/
// blackjack/two-seat 1..500,000; hold'em ante 1..5,000; heads-up
// 20..50,000 (all RISER). Mines starts in AwaitingPlayer (no deal
// reveal); other games queue a deal reveal. Every reveal-needing action
// queues ONE entry in the same FIFO pending queue as Play rounds and
// must carry a FRESH playerSeed. Attach >= 0.005 TON to StartSession and
// SessionAction; the attach excess (attach - 0.002) is refunded when
// that step resolves (reveal, immediate settle/advance, or timeout).
//   session beta = hash(cell(reveal:uint256, playerSeed:uint256,
//     player:address, sessionId:uint64, step:uint32, game:uint8,
//     action:uint8, arg:uint16)) — one cell, no refs.
//   Card draw within a step: counter starts 0, k = rand(beta,counter,
//     52-dealtCount), take k-th undealt card (dealtMask), counter++ per
//     card. rand = (hash(cell(beta,counter:uint32)) >> 192) % n.
//   Deal orders: blackjack P,P,dealerUp (hole only at dealer play, or
//     immediately if player natural); two-seat A,A,B,B,dealerUp;
//     hold'em hole,hole,flop x3 (call step: turn,river,dealer,dealer);
//     heads-up hole,hole (call/check: flop x3, turn, river+seat,seats).
//   Mines pick: draw = rand(beta,0,25-safeCount); mine iff draw < 3.
//     Cash-out multiplier x100 = round-half-up(97 * prod_{i<safe}
//     (25-i)/(22-i)) (fair odds x 0.97 edge); 22 safe auto-cashes at
//     2231x. Reserve = 2231x stake.
//   Blackjack: natural 2.5x (incl. split two-card 21, as original),
//     win 2x wager, push wager, dealer stands all 17s, double hard
//     9/10/11 only, split pair (aces: one card each then dealer).
//   Hold'em: fold loses ante; call escrows 2x ante; dealer must qualify
//     (pair of 4s+ or two-pair+): no-qualify pays 4x ante total, win 6x,
//     royal 105x, push 3x, lose 0. Heads-up: fold loses stake, showdown
//     win 1.96x (2% rake), push 1x. Two-seat: hit/stand per seat A then
//     B (no double/split), each seat settled vs dealer at stake.
// Keeper timeout: a session step not revealed within 600s can be
// TimeoutSettle'd by anyone -> player paid the session reserved max
// payout, no loss split, link not consumed. Player abandonment: after
// the 3600s player-action deadline anyone may CloseAbandoned -> mines
// pays accrued cash-out, other games forfeit wagered (loss split).
//
// Locks: Lock/Pilgrimage move amount vault->locked; days 7/30/90 weigh
// 100/150/200 (x100) for stake locks; pilgrimage (>= 1,000,000 RISER)
// credits faith = floor(amount * (20|60|150) / 1,000,000 RISER) at
// start and weighs 0. Unlock returns principal to vault at/after
// maturity only (early unlock always reverts). Staker rewards: the 10%
// loss share feeds rewardPerWeight (scale 1e18) over totalWeighted when
// stake locks are active, else stakerUndistributed (anyone folds it in
// with DistributeStakerPot). claimableOf is exact; ClaimStakerRewards
// moves it to vault and zeroes it (double-claim reverts, error 134).
//
// Chapel: scroll = 0.01 RISER. Tithe{paidScrolls>=5} pays from vault
// into the lottery pot and credits tithe scrolls: received =
// floor(paid*1.2) + floor(paid*(min(paid,500)-5)/495) (5->6, 500->1100,
// ratio capped 2.2x). LotteryEnter modes: 0 pay vault->pot, 1 burn
// vault->deadPending, 2 spend faith (1 faith = 1 scroll, pot unchanged),
// 3 spend tithe scroll balance. Entries merge per player per round.
// CloseLottery (owner/keeper, attach >= 0.005) queues a draw reveal;
// draw beta = hash(cell(reveal, round:uint64, totalScrolls:uint64)),
// winning scroll = rand(beta,0,totalScrolls) walked over entries in
// entry order; prize = 90% of pot to winner vault, 10% carries.
// Draw timeout reopens the round (entries/pot intact).
//
// Getters (stack order exact):
// sessionOf(player) -> (found, sessionId, game, phase, stake, wagered,
//   reservedAmt, step, deadline, pendingQueryId, dealtMask, cardsA,
//   cardsB, dealer, board, flags, openedMask, safeCount, playerSeed,
//   lastBeta, lastReveal)
//   packed hand: count bits 0..3, card i 6 bits at 4+6*i, card 0..51
//   rank=card%13 (0=A..12=K), suit=card/13. flags bit0 doubled, bit1
//   split, bit2 active hand B, bit3 hold'em called.
// locksOf(player) -> (count, headLockId, tailLockId, totalLocked)
// lockOf(id) -> (found, owner, amount, kind, days, weightX100, faith,
//   start, unlock, prev, next)   kind 0 stake, 1 pilgrimage
// faithOf(player), scrollsOf(player), claimableOf(player),
// stakeOf(player) -> (weighted, claimable, rewardDebt),
// activeSessionCount(), lockedTotal(), totalWeighted(),
// rewardPerWeight(), stakerUndistributed()
// lotteryData() -> (round, state, pot, carry, totalScrolls, entryCount,
//   headEntryId, tailEntryId, closeTime, lastWinnerEntryId, lastPrize)
// lotteryEntry(id) -> (found, player, round, scrolls, prev, next)
// lotteryEntryOf(player) -> (found, entryId, scrolls) current round
// pendingOf appends (kind, sessionId, action, arg) after v3 fields.
// houseData appends fields 23..30: sessionCount, lockedTotal,
//   totalWeighted, stakerUndistributed, lotteryPot, lotteryRound,
//   lotteryState, lotteryTotalScrolls. Fields 0..22 unchanged.
// lastOf also records session settlements (game 7..11, choice = final
//   action, stake = total wagered, queryId 0 for fold/cashout/abandon).
export const PLAYER_TTL_SECONDS = 3600;
export const HOLDEM_MAX_ANTE = 5_000_000_000_000n;
export const HEADSUP_MIN_STAKE = 20_000_000_000n;
export const HEADSUP_MAX_STAKE = 50_000_000_000_000n;
export const PILGRIMAGE_MIN = 1_000_000_000_000_000n; // 1,000,000 RISER
export const SCROLL_PRICE = 10_000_000n; // 0.01 RISER
export const REWARD_SCALE = 1_000_000_000_000_000_000n;

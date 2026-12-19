tolk 1.5

// CovenantHouse v5 — Covenant Floor (Riser) on TON.
//
// Dec 19, 2026 adversarial solvency audit fixes (tests/
// adversarial-audit.test.mjs): rich-bounce recredit for outbound
// jetton transfers (vault/bank/dead/buyback), jetton excesses
// accepted, 512 queue cap on session actions + 512 session cap,
// min attaches for dict-creating ops, lock minimum + per-owner cap,
// refundOwed TON reserve (owner sweep cannot take pending refunds),
// dead-wallet diversion guards, buyback exit op, lottery entries
// no-merge with prefix totals + binary-search draw + cleanup op,
// close-abandoned forfeit refused while player cannot act.
//
// v5 = v4 with the RTP retune in ../../RTP-v5-spec.md (94.5-95.5% RTP
// per bet/table; companion math/assertions in scripts/rtp-v5.mjs):
// every paytable below is the spec's v5 table, roulette gains column
// bets (choice 44..46), slots move to 20-stop weighted reels, keno
// pays partial-hit tiers capped at 10,000x, mines takes a variable
// mine count (3/5/10/15/20/24, StartSession trailing arg) at a 0.95
// exact-rational edge capped/reserved at 1,000x, and hi-lo gains a
// streak session (StartSession game 6; the single blind call stays as
// Play game 6) with edge taken once (M0=0.95), match push-continue,
// cashout after >=1 hit and a 20x cap/reserve. Blackjack win pays
// 1.88x per unit wagered solo / 1.93x two-seat (natural stays 2.5x),
// Casino Hold'em ante win 1.96x (3.96/5.96/push 3/royal 105 per ante),
// heads-up win 1.90x. Max multiples/reserves follow the spec, so the
// keeper-timeout liability is bounded by the same caps.
//
// v4 = v3 (7 single-shot tables, hash chain, vault/bank, loss split)
// PLUS everything that was preview/localStorage theatre in the app,
// now on-chain in one deploy (v3 was never deployed):
//   * interactive sessions: mines (7), blackjack (8), Casino Hold'em
//     (9), heads-up Hold'em (10), two-seat blackjack (11). One active
//     session per player (global). Each start/action that needs
//     randomness queues ONE reveal request in the same FIFO pending
//     queue as single-shot rounds and carries a FRESH playerSeed, so
//       beta = hash(cell(reveal, playerSeed, player, sessionId, step,
//                        game, action, arg))
//     Cards/tiles for future steps are never derivable from an earlier
//     reveal: each step's beta only deals that step's cards (drawn
//     without replacement from the session's dealt mask) or decides
//     that one mines pick. Dealer/opponent hole cards are not dealt
//     until the step where no player decision remains after them.
//   * locks (7/30/90d, weight 1/1.5/2) + pilgrimage (min 1,000,000
//     RISER locked, faith 20/60/150 per million credited at start,
//     principal returned at maturity — original locks, never burns).
//   * stakerPot distribution by weighted active stake locks via a
//     rewardPerWeight accumulator; ClaimStakerRewards to vault.
//   * Chapel: tithe (bulk scrolls, 5->6 scaling to 500->1100) and the
//     holy lottery (scroll = 0.01 RISER; pay/burn/faith/tithe-scroll
//     entries; close queues a chain reveal; draw pays 90% of pot to
//     one scroll, 10% carries). Competition/pay desk stay off-chain
//     (see README: adjudication / all-player leaderboard).
// Session keeper timeout (600s, anyone): pays the session's reserved
// max payout, no loss split, link not consumed (same house-fault rule
// as single rounds). Player abandonment: anyone may CloseAbandoned
// after the 3600s player-action deadline; mines pays its accrued
// cash-out, every other game forfeits the wagered amount (loss split
// applies). Reserved invariant covers single rounds + sessions.
//
// Port of the RISE CovenantHouse.sol vault/bank house to TON:
//   - game token is a Jetton (TEP-74), set by the owner (placeholder
//     until the real RISER jetton launches, exactly like the EVM version).
//     v2 guardrails kept: token/wallet can never be the owner, the keeper,
//     the house or the token itself, and the token can be CORRECTED while
//     the house jetton wallet is not set yet and no money has moved
//     (bank == 0, nonce == 0). Once the house jetton wallet is set, the
//     token is locked forever.
//   - randomness is a keeper hash chain (v3, replaces Fortuna): the
//     keeper pre-commits H(link1) for a chain link1..linkN where
//     H(x) = hash(cell(x:uint256)) and H(link(i+1)) == link(i). Each
//     round reserves one link; the keeper reveals links strictly in
//     order (FIFO, oldest pending round first) and the contract checks
//     H(reveal) == commitment before settling. The player mixes in their
//     own playerSeed at Play, so neither side alone controls the beta:
//       beta = hash(cell(reveal:uint256, playerSeed:uint256,
//                        player:address, nonce:uint64,
//                        game:uint8, choice:uint16))
//     If the keeper never reveals by an entry's deadline (600s plus a
//     per-queued-entry grace, see PENDING_QUEUE_GRACE), ANYONE can
//     TimeoutSettle
//     the round: the player is paid the round's max payout from the
//     reserved bank (house fault, no loss split) and the chain link is
//     NOT consumed — the next pending round uses the same link.
//   - players hold an internal vault balance (raw jetton units, 9 decimals
//     assumed); the house float is `bank`; losses split 70/15/10/5 between
//     bank / dead wallet (burn) / stakerPot / buybackBalance. The dead
//     15% accrues in `deadPending` and is only transferred to the dead
//     wallet in batches of >= 10,000 RISER (or on owner FlushDead).
//
// Accounting identity (jettons actually sitting in houseJettonWallet):
//   walletBalance == sum(vault[*]) + bank + stakerPot + buybackBalance
//                    + deadPending + lockedTotal + lotteryPot
// Pending stakes are escrowed inside `bank` (bank += stake at Play), and
// `reserved` tracks the sum of max payouts of all pending games so the bank
// can never promise more than it holds across concurrent games:
//   invariant: bank >= reserved, at all times.
// Chain invariant: revealsLeft >= pendingCount at all times (Play requires
// revealsLeft > pendingCount, i.e. every pending round owns a reserved
// link, so reveals can never run out mid-round).

// ===== Errors =====
const E_NOT_OWNER:        int = 100;
const E_ALREADY_SET:      int = 101;
const E_TOKEN_NOT_SET:    int = 102;
const E_WALLET_NOT_SET:   int = 103;
const E_NOT_JETTON_WALLET:int = 104;
const E_INSUFFICIENT_VAULT:int = 105;
const E_BANK_TOO_LOW:     int = 106;
const E_BAD_STAKE:        int = 107;
const E_BAD_GAME:         int = 108;
const E_BAD_CHOICE:       int = 109;
const E_TOO_LITTLE_TON:   int = 110;
const E_NO_PENDING:       int = 111;
const E_NOT_PLAYER:       int = 112;   // (v2 reclaim; unused in v3, kept for numbering)
const E_TOO_EARLY:        int = 113;
const E_ZERO_AMOUNT:      int = 114;
const E_TOKEN_FIRST:      int = 115;
const E_RESERVED:         int = 116;   // bank amount is reserved for pending payouts
const E_TON_RESERVE:      int = 117;   // would dip into the house TON reserve
const E_BAD_ADDRESS:      int = 118;   // token/wallet/keeper is owner, keeper, house or token
const E_NOT_KEEPER:       int = 119;   // Reveal from a non-keeper
const E_NO_CHAIN:         int = 120;   // no active chain, or no unreserved link left
const E_BAD_REVEAL:       int = 121;   // H(reveal) != commitment (incl. replayed reveals)
const E_BAD_CHAIN:        int = 122;   // zero commitment or zero reveals
const E_NEXT_CHAIN_SET:   int = 123;   // a next chain is already pre-committed
const E_NOT_OLDEST:       int = 124;   // Reveal queryId is not the oldest pending round
const E_SESSION_ACTIVE:   int = 125;   // player already has an active session
const E_NO_SESSION:       int = 126;   // no active session for sender/player
const E_BAD_ACTION:       int = 127;   // action not legal in this game/state
const E_SESSION_WAITING:  int = 128;   // session is awaiting a keeper reveal
const E_BAD_TERM:         int = 129;   // lock/pilgrimage days not 7/30/90
const E_LOCK_NOT_FOUND:   int = 130;
const E_LOCK_NOT_MATURE:  int = 131;   // early unlock (never allowed)
const E_NOT_LOCK_OWNER:   int = 132;
const E_PILGRIMAGE_MIN:   int = 133;   // below 1,000,000 RISER
const E_NO_REWARDS:       int = 134;   // nothing claimable / undistributed
const E_INSUFFICIENT_FAITH:int = 135;
const E_INSUFFICIENT_SCROLLS:int = 136;
const E_LOTTERY_CLOSED:   int = 137;   // entries while draw is queued
const E_NO_ENTRIES:       int = 138;   // close with zero scrolls entered
const E_BAD_MODE:         int = 139;   // lottery entry mode / tithe size
const E_TOO_MANY_ENTRIES: int = 140;   // lottery entry cap for the round
const E_NOT_ABANDONED:    int = 141;   // CloseAbandoned before player deadline
const E_QUEUE_FULL:       int = 142;   // pending queue at MAX_PENDING (single/lottery/start)
const E_KEEPER_CANNOT_PLAY: int = 143; // keeper wallet may not play/enter (it knows future links)
const E_PAUSED:           int = 144;   // owner paused new entries (leak/incident response)
const E_TOO_MANY_SESSIONS:int = 145;   // active session cap (queue/dict bound)
const E_TOO_MANY_LOCKS:   int = 146;   // per-owner lock cap (dict bound)

// ===== Constants =====
// Raw jetton units, 9 decimals assumed (1 token = 1_000_000_000).
const MIN_STAKE:      coins = 1000000000;            // 1 token
const MAX_STAKE:      coins = 500000000000000;       // 500,000 tokens
const KENO_MAX_STAKE: coins = 10000000000000;        // 10,000 tokens (stake cap only; no payout cap)

const MIN_PLAY_TON:   coins = ton("0.005"); // attached to Play (refund excess, see below)
const REFUND_ALLOWANCE:coins = ton("0.002"); // kept from the Play attach for gas/storage
const REFUND_RESERVE: coins = ton("0.05");  // refund never dips house TON below this
const JETTON_MSG_TON: coins = ton("0.02");  // attached to a withdraw/bank jetton transfer
const DEAD_MSG_TON:   coins = ton("0.01");  // attached to a dead-wallet burn transfer
const TON_RESERVE:    coins = ton("0.1");   // house TON floor for OwnerWithdrawTon
const PENDING_TTL:    int = 600;            // base seconds until TimeoutSettle opens
// Queue grace: an entry enqueued behind k others gets k * this many
// extra seconds. Without it, flooding the FIFO with cheap rounds makes
// tail entries pass their 600s deadline while an honest keeper is still
// draining the head — and TimeoutSettle pays MAX payout, so a flood
// could drain the reserved bank. 15s/entry is far above honest keeper
// throughput (one confirmed reveal per few seconds), so a live keeper
// always drains before any deadline; a dead keeper still pays max,
// just later for entries that queued behind others.
const PENDING_QUEUE_GRACE: int = 15;        // extra deadline seconds per queued entry ahead
const MAX_PENDING:    int = 512;            // cap on queued single/lottery/start entries
const MAX_CHAIN_REVEALS: int = 100000;      // CommitChain length cap (rotation cannot be parked forever)
const MAX_SESSIONS:     int = 512;          // active sessions cap (each can queue a reveal)
const MAX_LOCKS_PER_OWNER: int = 64;        // lock entries per owner (dict/storage bound)
const MIN_OP_TON:       coins = ton("0.01"); // min attach for state ops (storage rent buffer;
// compute gas is already attach-funded: too little attach out-of-gases
// before any state change, but dict entries rent against house TON)
// Dead-burn batching: transfer accrued deadPending only once it reaches
// 10,000 RISER = 10_000 * 10^9 raw units (owner FlushDead forces it).
const DEAD_FLUSH_THRESHOLD: coins = 10000000000000;

const TAG_DEPOSIT: int = 0x52495344;        // "RISD" forward-payload tag
const TAG_FUND:    int = 0x52495346;        // "RISF" forward-payload tag
const TAG_TITHE:   int = 0x52495354;        // "RIST" tithe deposit tag

// v4 constants
const PLAYER_TTL:     int = 3600;           // seconds to act in a session
const HOLDEM_MAX_ANTE:coins = 5000000000000;   // 5,000 tokens
const HEADSUP_MIN:    coins = 20000000000;     // 20 tokens
const HEADSUP_MAX:    coins = 50000000000000;  // 50,000 tokens
const PILGRIMAGE_MIN: coins = 1000000000000000; // 1,000,000 tokens
const SCROLL_PRICE:   coins = 10000000;        // 0.01 RISER per scroll
const REWARD_SCALE:   int = 1000000000000000000; // 1e18 accumulator scale
const LOTTERY_ENTRY_CAP: int = 1000;        // distinct entrants per round
const DAY_SECONDS:    int = 86400;

// Game ids
const GAME_DICE:     int = 0;
const GAME_ROULETTE: int = 1;
const GAME_SLOTS:    int = 2;
const GAME_PLINKO:   int = 3;
const GAME_KENO:     int = 4;
const GAME_BACCARAT: int = 5;
const GAME_HILO:     int = 6;
const GAME_MINES:    int = 7;
const GAME_BLACKJACK:int = 8;
const GAME_HOLDEM:   int = 9;   // Casino Hold'em
const GAME_HEADSUP:  int = 10;  // heads-up Hold'em (player = host)
const GAME_TWOSEAT:  int = 11;  // two-seat blackjack (both seats player's)

// Session actions (SessionAction.action; 0 is the internal start/deal)
const ACT_DEAL:    int = 0;
const ACT_HIT:     int = 1;
const ACT_STAND:   int = 2;
const ACT_DOUBLE:  int = 3;
const ACT_SPLIT:   int = 4;
const ACT_PICK:    int = 5;   // mines, arg = tile 0..24
const ACT_CASHOUT: int = 6;   // mines
const ACT_FOLD:    int = 7;   // hold'em / heads-up
const ACT_CALL:    int = 8;   // hold'em call 2x ante; heads-up continue
const ACT_CHECK:   int = 9;   // heads-up continue (same effect as call)
const ACT_HIGHER:  int = 10;  // hi-lo streak: call higher
const ACT_LOWER:   int = 11;  // hi-lo streak: call lower
// ACT_CASHOUT (6) is shared: mines (>=1 safe) and hi-lo streak (>=1 hit).

// Pending-queue entry kinds
const KIND_SINGLE:  int = 0;
const KIND_SESSION: int = 1;
const KIND_LOTTERY: int = 2;

// Session phases
const PHASE_REVEAL: int = 0;  // awaiting keeper reveal
const PHASE_PLAYER: int = 1;  // awaiting player action

// ===== Wire types =====
// Bodies are parsed manually in onInternalMessage; these structs document
// the exact wire layout (opcodes pinned with the frontend, see
// wrappers/opcodes.ts).
struct (0x52495301) SetToken            { token: address }
struct (0x52495302) SetHouseJettonWallet { wallet: address }
struct (0x52495303) SetDeadWallet       { dead: address }
struct (0x52495304) Withdraw            { amount: coins }
struct (0x52495305) Play {
    game:       uint8
    choice:     uint16
    stake:      coins
    picks:      uint64
    playerSeed: uint256     // v3: player entropy, mixed into beta
}
// 0x52495306 was v2 Reclaim; in v3 it is a deprecated ALIAS of
// TimeoutSettle (same body, same behaviour). Frontend: use 0x5249530B.
struct (0x52495307) OwnerWithdrawBank   { amount: coins }
struct (0x52495308) OwnerWithdrawTon    { amount: coins }
struct (0x52495309) CommitChain {
    commitment: uint256     // H(first link)
    reveals:    uint32      // number of links in the chain
    // optional trailing force:bool — owner-only, only when no round is
    // pending; replaces the active chain immediately (lost-secret
    // recovery). Absent bit = false. See README chain rules.
}
struct (0x5249530A) Reveal {
    queryId: uint64         // must be the oldest pending nonce (FIFO)
    reveal:  uint256        // next chain link; H(reveal) == commitment
}
struct (0x5249530B) TimeoutSettle       { queryId: uint64 }
struct (0x5249530C) SetKeeper           { keeper: address }
struct (0x5249530D) FlushDead           { } // owner: send accrued deadPending to dead wallet now
// --- v4 ---
struct (0x5249530E) StartSession {
    game:       uint8       // 6 hi-lo streak, 7 mines, 8 blackjack, 9 hold'em,
                            // 10 heads-up, 11 two-seat
    stake:      coins       // per-seat stake (two-seat escrows 2x; hold'em = ante)
    playerSeed: uint256     // fresh seed for the deal step
    // optional trailing arg:uint16 — mines mine count 3/5/10/15/20/24
    // (absent or 0 = 3, the v4 default); must be 0/absent for other games.
} // attach >= 0.005 TON
struct (0x5249530F) SessionAction {
    action:     uint8       // ACT_* above
    arg:        uint16      // mines tile, else 0 (hi-lo direction is the action)
    playerSeed: uint256     // fresh seed for this step (mixes into beta)
} // attach >= 0.005 TON
struct (0x52495310) CloseAbandoned      { player: address } // anyone, after player deadline
struct (0x52495311) LockStake                { amount: coins, days: uint16 } // from vault; 7/30/90
struct (0x52495312) Pilgrimage          { amount: coins, days: uint16 } // from vault; >= 1M RISER
struct (0x52495313) Unlock              { lockId: uint64 } // owner of lock, after maturity
struct (0x52495314) ClaimStakerRewards  { } // claimable -> vault
struct (0x52495315) DistributeStakerPot { } // anyone: fold undistributed pot into accumulator
struct (0x52495316) Tithe               { paidScrolls: uint64 } // from vault, >= 5
struct (0x52495317) LotteryEnter {
    scrolls:    uint64
    mode:       uint8       // 0 pay vault, 1 burn vault, 2 faith, 3 tithe scrolls
}
struct (0x52495318) CloseLottery        { } // owner only; queues draw reveal
struct (0x5249531A) OwnerWithdrawBuyback { amount: coins } // owner: buyback pot -> owner jettons
struct (0x5249531B) CleanupLottery      { fromId: uint64, count: uint16 } // anyone: delete old-round entries (<=128)
struct (0x52495319) SetPaused           { paused: bool } // owner only; blocks NEW entries, reveals/timeouts still drain

// TEP-74 inbound: sent by houseJettonWallet after a jetton transfer to us.
//   0x7362d09c queryId:uint64 amount:coins sender:address forwardPayload
// TEP-74 outbound JettonTransfer (0x0f8a7ea5) is built manually in
// sendJettonTransfer below.

// ===== Storage =====
struct PendingExtra {
    playerSeed: uint256
    attached:   coins       // TON attached to Play (refund base)
    maxPayout:  coins       // reserved for this round; timeout pays this
    linkIndex:  uint32      // 0-based index of the reserved link in the
                            // active chain at Play time (informational;
                            // a timeout ahead shifts later rounds onto
                            // earlier links — FIFO order is what binds)
    kind:       uint8       // KIND_SINGLE / KIND_SESSION / KIND_LOTTERY
    sessionId:  uint64      // session step only, else 0
    action:     uint8       // session action being revealed, else 0
    arg:        uint16      // session action arg (mines tile), else 0
}

struct Pending {
    player:     address
    stake:      coins
    game:       uint8
    choice:     uint16
    picks:      uint64
    deadline:   uint64
    extra:      Cell<PendingExtra>
    prev:       uint64      // pending linked list (nonce order), 0 = none
    next:       uint64
}

struct LastProof {
    beta:       uint256     // 0 on timeout
    reveal:     uint256     // 0 on timeout
    playerSeed: uint256
}

struct Last {
    queryId:  uint64
    proof:    Cell<LastProof>
    game:     uint8
    choice:   uint16
    stake:    coins
    payout:   coins
    multX100: uint64        // on timeout: effective maxPayout*100/stake
                            // (uint64: session timeouts reach 100,000)
    timedOut: bool
}

// Split across refs so no single cell exceeds 1023 bits.
struct Config {
    jettonMaster:     address   // placeholder (owner) until tokenSet
    tokenSet:         bool
    houseJettonWallet:address   // placeholder (owner) until walletSet
    walletSet:        bool
    deadWallet:       address   // placeholder (owner) until deadSet
    deadSet:          bool
}

struct Counters {
    bank:             coins
    burned:           coins     // dead amount actually transferred out
    nonce:            uint64
    stakerPot:        coins
    buybackBalance:   coins
    reserved:         coins     // sum of max payouts of pending games
    deadPending:      coins     // accrued dead cut, not yet transferred
    pendingCount:     uint32
    headNonce:        uint64    // oldest pending nonce, 0 = none
    tailNonce:        uint64    // newest pending nonce, 0 = none
}

struct Chain {
    commitment:       uint256   // H(next link to reveal); 0 if none
    revealsLeft:      uint32
    totalReveals:     uint32    // links in the active chain at activation
    active:           bool
    nextCommitment:   uint256   // pre-committed next chain; 0 if unset
    nextReveals:      uint32
    nextSet:          bool
    paused:           bool      // owner incident pause: no new entries
    refundOwed:       coins     // sum of (attached - allowance) over pending
                                // entries: TON owed back to players, never
                                // sweepable by OwnerWithdrawTon (lives here
                                // because the Counters cell is full)
    v4:               Cell<V4>  // v4 state hangs off the chain cell
                                // (root cell already uses its 4 refs)
}

// ===== v4 storage =====
// Packed card hand (uint128): bits 0..3 = card count, card i (0..51,
// rank = card % 13, 0=A..12=K; suit = card / 13) in 6 bits at 4 + 6*i.
struct SessionExtra {
    dealtMask:  uint64      // bit c set = card c already dealt (no replacement)
    cardsA:     uint128     // player hand / seat A / hold'em+heads-up hole
    cardsB:     uint128     // split hand B / seat B
    dealer:     uint128     // dealer hand / heads-up seat hole (dealt last)
    board:      uint128     // hold'em / heads-up board
    flags:      uint32      // bit0 doubled, bit1 split, bit2 active hand B,
                            // bit3 hold'em called
    openedMask: uint32      // mines: bit t set = tile t opened safe
    safeCount:  uint8       // mines safe picks so far
}
// v5 session state that does not fit SessionExtra's cell.
struct SessionExtra2 {
    mineCount:      uint8       // mines: 3/5/10/15/20/24, else 0
    hiloMultScaled: uint128     // hi-lo streak cumulative multiplier x1e18
                                // (starts 0.95e18; 0 for other games)
    hiloHits:       uint8       // hi-lo streak hits so far (matches don't count)
}
struct SessionProof {
    playerSeed: uint256     // seed of the most recent step
    lastBeta:   uint256     // beta of most recent reveal (0 if none)
    lastReveal: uint256     // reveal of most recent step (0 if none)
}
struct Session {
    id:           uint64
    game:         uint8
    phase:        uint8     // PHASE_REVEAL / PHASE_PLAYER
    stake:        coins     // per-seat stake / ante
    wagered:      coins     // total escrowed so far (in bank)
    reservedAmt:  coins     // this session's slice of `reserved`
    step:         uint32    // reveal steps queued so far (beta binds it)
    deadline:     uint64    // player-action deadline (PHASE_PLAYER)
    pendingQueryId: uint64  // queued reveal nonce (PHASE_REVEAL), else 0
    extra:        Cell<SessionExtra>
    proof:        Cell<SessionProof>
    extra2:       Cell<SessionExtra2>   // v5: mine count / hi-lo streak state
}
struct Lock {
    owner:      address
    amount:     coins
    kind:       uint8       // 0 stake lock, 1 pilgrimage
    days:       uint16      // 7 / 30 / 90
    weightX100: uint16      // 100/150/200 stake; 0 pilgrimage
    faith:      uint64      // faith credited at start (pilgrimage)
    start:      uint64
    unlock:     uint64
    prev:       uint64      // per-owner lock list
    next:       uint64
}
struct LockHead {
    head:       uint64
    tail:       uint64
    count:      uint32
    totalLocked:coins
}
struct StakeAcct {
    weighted:       coins   // sum amount*weight over active stake locks
    rewardDebt:     coins   // weighted * rewardPerWeight / SCALE at last settle
    claimableStored:coins   // settled, unclaimed rewards
}
struct LotteryEntry {
    player:     address
    round:      uint64
    scrolls:    uint64      // entries (1 scroll = 1 chance)
    prev:       uint64
    next:       uint64
    cumScrolls: uint64      // prefix total incl. this entry (binary-search draw)
}
// Per-player current-round lottery total (entries no longer merge, so
// the draw can binary-search cumScrolls; this keeps myScrolls exact).
struct LotteryMine {
    entryId:    uint64      // player's latest entry id this round
    round:      uint64
    scrolls:    uint64      // player's total scrolls this round
}
struct V4Counters {
    sessionNonce: uint64
    sessionCount: uint32
    lockNonce:    uint64
    lockedTotal:  coins     // sum of all lock principals held
    totalWeighted:coins     // sum of StakeAcct.weighted
    rewardPerWeight: uint256 // accumulator, scaled by REWARD_SCALE
    stakerUndistributed: coins // stakerPot share accrued with no stakers
}
struct Chapel {
    lotteryPot:   coins     // includes carry from previous round
    lotteryCarry: coins     // carry portion of the pot (informational)
    lotteryRound: uint64    // starts at 1
    lotteryState: uint8     // 0 open for entries, 1 draw queued
    lotteryCloseTime: uint64
    lotteryTotalScrolls: uint64
    lotteryEntryCount: uint32
    lotteryHead:  uint64
    lotteryTail:  uint64
    lotteryEntryNonce: uint64
    lastWinnerEntryId: uint64
    lastPrize:    coins
}
struct Maps2 {
    sessions:   map<address, Session>
    locks:      map<uint64, Lock>
    lockHeads:  map<address, LockHead>
    stakeAccts: map<address, StakeAcct>
}
struct Maps3 {
    faith:      map<address, uint64>
    scrolls:    map<address, uint64>   // tithe scroll balance
    lotteryEntries: map<uint64, LotteryEntry>
    lotteryEntryOf: map<address, LotteryMine> // player's round total (check round)
}
struct V4 {
    counters:   Cell<V4Counters>
    chapel:     Cell<Chapel>
    maps2:      Cell<Maps2>
    maps3:      Cell<Maps3>
}

struct Maps {
    vault:            map<address, coins>
    pending:          map<uint64, Pending>
    lastSettlement:   map<address, Last>
}

struct HouseStorage {
    owner:            address
    keeper:           address   // initially = owner at deploy
    config:           Cell<Config>
    counters:         Cell<Counters>
    maps:             Cell<Maps>
    chain:            Cell<Chain>
}

fun HouseStorage.load(): HouseStorage {
    return HouseStorage.fromCell(contract.getData());
}
fun HouseStorage.save(self) {
    contract.setData(self.toCell());
}

fun persist(s: HouseStorage, cfg: Config, cnt: Counters, maps: Maps, chain: Chain,
            v4c: V4Counters, chapel: Chapel, maps2: Maps2, maps3: Maps3) {
    s.config = cfg.toCell();
    s.counters = cnt.toCell();
    s.maps = maps.toCell();
    chain.v4 = V4 {
        counters: v4c.toCell(), chapel: chapel.toCell(),
        maps2: maps2.toCell(), maps3: maps3.toCell(),
    }.toCell();
    s.chain = chain.toCell();
    s.save();
}

fun vaultOfStorage(maps: Maps, who: address): coins {
    val r = maps.vault.get(who);
    if (!r.isFound) { return 0; }
    return r.loadValue();
}
// Zero balances delete the dict entry (storage rent bound).
fun setVault(maps: Maps, who: address, amount: coins): Maps {
    if (amount == 0) { maps.vault.delete(who); }
    else { maps.vault.set(who, amount); }
    return maps;
}

// H(x) for chain links: hash of the single-field cell (x:uint256).
fun chainHash(x: int): int {
    return beginCell().storeUint(x, 256).endCell().hash();
}

// beta cell layout (frontend/keeper MUST reproduce exactly, see README):
//   cell(reveal:uint256, playerSeed:uint256, player:address,
//        nonce:uint64, game:uint8, choice:uint16)  — one cell, no refs,
//   beta = that cell's representation hash as uint256.
fun betaFor(reveal: int, playerSeed: int, player: address,
            nonce: int, game: int, choice: int): int {
    return beginCell()
        .storeUint(reveal, 256)
        .storeUint(playerSeed, 256)
        .storeAddress(player)
        .storeUint(nonce, 64)
        .storeUint(game, 8)
        .storeUint(choice, 16)
        .endCell().hash();
}

// Session step beta layout (frontend/keeper MUST reproduce exactly):
//   cell(reveal:uint256, playerSeed:uint256, player:address,
//        sessionId:uint64, step:uint32, game:uint8, action:uint8,
//        arg:uint16) — one cell, no refs. playerSeed is FRESH per
// start/action, chosen after the chain commitment is fixed, so chain
// rotation mid-session cannot be ground against a known seed, and a
// step's beta reveals nothing about future steps' cards/tiles.
fun sessionBetaFor(reveal: int, playerSeed: int, player: address,
                   sessionId: int, step: int, game: int, action: int,
                   arg: int): int {
    return beginCell()
        .storeUint(reveal, 256)
        .storeUint(playerSeed, 256)
        .storeAddress(player)
        .storeUint(sessionId, 64)
        .storeUint(step, 32)
        .storeUint(game, 8)
        .storeUint(action, 8)
        .storeUint(arg, 16)
        .endCell().hash();
}

// Lottery draw beta: cell(reveal:uint256, round:uint64, totalScrolls:uint64)
fun lotteryBetaFor(reveal: int, round: int, totalScrolls: int): int {
    return beginCell()
        .storeUint(reveal, 256)
        .storeUint(round, 64)
        .storeUint(totalScrolls, 64)
        .endCell().hash();
}

// Activate the pre-committed next chain once the current one is exhausted
// (or never existed) and no round is pending. Returns updated chain.
fun maybeActivateNext(chain: Chain, pendingCount: int): Chain {
    if (chain.nextSet && pendingCount == 0
        && (!chain.active || chain.revealsLeft == 0)) {
        chain.commitment = chain.nextCommitment;
        chain.revealsLeft = chain.nextReveals;
        chain.totalReveals = chain.nextReveals;
        chain.active = true;
        chain.nextCommitment = 0;
        chain.nextReveals = 0;
        chain.nextSet = false;
    }
    return chain;
}

// Refund the Play attach excess: attached - 0.002 allowance, to the
// player, capped so the house keeps REFUND_RESERVE (0.05 TON) plus any
// other TON already committed to leave in this transaction
// (extraOutboundTon, e.g. a dead-burn jetton message). Never throws and
// never blocks settlement: if the cap leaves nothing, no refund is sent.
fun refundOwedOf(attached: coins): coins {
    if (attached <= REFUND_ALLOWANCE) { return 0; }
    return attached - REFUND_ALLOWANCE;
}
// owedFloor = refundOwed still owed to OTHER pending entries; a refund
// must never consume TON already owed to a different player.
fun sendAttachRefund(player: address, attached: coins, extraOutboundTon: coins,
                     owedFloor: coins) {
    if (attached <= REFUND_ALLOWANCE) { return; }
    var refund = attached - REFUND_ALLOWANCE;
    val floor = REFUND_RESERVE + extraOutboundTon + owedFloor;
    val bal = contract.getOriginalBalance();
    if (bal <= floor) { return; }
    val avail = bal - floor;
    if (refund > avail) { refund = avail; }
    if (refund <= 0) { return; }
    val msg = createMessage({
        bounce: BounceMode.NoBounce,
        value: refund,
        dest: player,
    });
    msg.send(SEND_MODE_REGULAR);
}

// ===== Beta stream (frontend must reproduce exactly) =====
// rand(counter, n) = (hash(cell(beta:uint256, counter:uint32)) >> 192) % n
// Counter starts at 0 and increments on EVERY draw attempt, including
// rejection-sampling retries. Draw order per game is documented in README.
fun rand(beta: int, counter: int, n: int): int {
    val h = beginCell().storeUint(beta, 256).storeUint(counter, 32).endCell().hash();
    return (h >> 192) % n;
}

fun popcount(x: int): int {
    var v = x;
    var c = 0;
    while (v > 0) {
        if ((v & 1) == 1) { c += 1; }
        v = v >> 1;
    }
    return c;
}

// ===== Multipliers (x100), RTP-v5-spec paytables (94.5-95.5% RTP) =====
fun diceWays(sum: int): int {
    // ways to make sum 2..12 with two dice
    if (sum == 2 || sum == 12) { return 1; }
    if (sum == 3 || sum == 11) { return 2; }
    if (sum == 4 || sum == 10) { return 3; }
    if (sum == 5 || sum == 9)  { return 4; }
    if (sum == 6 || sum == 8)  { return 5; }
    if (sum == 7)              { return 6; }
    return 0;
}

// Keno partial-hit paytable x100 (RTP-v5-spec §4.5): pick n of 40,
// draw 10; kenoMultX100(n, hits) is the gross multiplier for exactly
// `hits` hits (0 = no tier). JUI shape scaled to ~95% RTP per pick
// count (94.82-95.19%), every tier capped at 10,000x. There is NO
// absolute payout cap: payout = stake * mult exactly, reserved =
// stake * maxMult exactly (the top tier; tiers are non-decreasing in
// hits), and the bank-cover check at Play (bank + stake >= reserved
// + maxPay) protects the house — effective max stake is
// min(KENO_MAX_STAKE, (bank - reserved) / (maxMult - 1)), e.g. at
// 1,000,000 available a 9/10-pick caps at 100 tokens. The 10,000-token
// stake cap (KENO_MAX_STAKE) stays, per spec §5.
fun kenoMultX100(pickCount: int, hits: int): int {
    if (pickCount == 1) { if (hits == 1) { return 380; } return 0; }
    if (pickCount == 2) {
        if (hits == 1) { return 30; }
        if (hits == 2) { return 1450; }
        return 0;
    }
    if (pickCount == 3) {
        if (hits == 2) { return 215; }
        if (hits == 3) { return 5400; }
        return 0;
    }
    if (pickCount == 4) {
        if (hits == 2) { return 130; }
        if (hits == 3) { return 785; }
        if (hits == 4) { return 15700; }
        return 0;
    }
    if (pickCount == 5) {
        if (hits == 3) { return 485; }
        if (hits == 4) { return 4350; }
        if (hits == 5) { return 38800; }
        return 0;
    }
    if (pickCount == 6) {
        if (hits == 3) { return 215; }
        if (hits == 4) { return 860; }
        if (hits == 5) { return 21500; }
        if (hits == 6) { return 86200; }
        return 0;
    }
    if (pickCount == 7) {
        if (hits == 3) { return 165; }
        if (hits == 4) { return 550; }
        if (hits == 5) { return 4400; }
        if (hits == 6) { return 38500; }
        if (hits == 7) { return 275000; }
        return 0;
    }
    if (pickCount == 8) {
        if (hits == 4) { return 495; }
        if (hits == 5) { return 2480; }
        if (hits == 6) { return 14900; }
        if (hits == 7) { return 148700; }
        if (hits == 8) { return 495800; }
        return 0;
    }
    if (pickCount == 9) {
        if (hits == 5) { return 2000; }
        if (hits == 6) { return 10000; }
        if (hits == 7) { return 59900; }
        if (hits == 8) { return 399200; }
        if (hits == 9) { return 1000000; }        // 10,000x cap
        return 0;
    }
    // pickCount == 10
    if (hits == 5) { return 1010; }
    if (hits == 6) { return 5050; }
    if (hits == 7) { return 25300; }
    if (hits == 8) { return 126300; }
    if (hits == 9 || hits == 10) { return 1000000; } // 10,000x cap
    return 0;
}

// Max gross multiplier x100 per single-shot bet = reserve multiple =
// keeper-timeout liability multiple (spec §5).
fun maxMultX100(game: int, choice: int): int {
    if (game == GAME_DICE) {
        if (choice == 0 || choice == 1) { return 228; }   // under/over 7: 2.28x
        if (choice == 2) { return 570; }                  // exact 7: 5.70x
        // choice 3..13 = exact sum (choice - 1): 34.2/ways (95.00% RTP;
        // 3420/ways is an integer x100 value for every ways 1..6)
        return 3420 / diceWays(choice - 1);
    }
    if (game == GAME_ROULETTE) {
        if (choice <= 36) { return 3500; }                // straight 35x
        if (choice <= 40) { return 195; }                 // red/black/even/odd 1.95x
        return 293;                                       // dozens + columns 2.93x
    }
    if (game == GAME_SLOTS)    { return 6000; }           // triple 7 jackpot 60x
    if (game == GAME_PLINKO) {
        if (choice == 0) { return 537; }                  // low edge 5.37x
        if (choice == 1) { return 2017; }                 // medium edge 20.17x
        return 2781;                                      // high edge 27.81x
    }
    if (game == GAME_KENO)     { return kenoMultX100(choice, choice); } // top tier, <=10,000x
    if (game == GAME_BACCARAT) {
        if (choice == 2) { return 1010; }                 // tie 10.10x
        if (choice == 1) { return 186; }                  // banker 1.86x
        return 191;                                       // player 1.91x
    }
    return 190;                                           // hilo single-call hit 1.90x
}

fun maxPayout(game: int, choice: int, stake: coins): coins {
    // Exact for every game, keno included: no payout cap anywhere.
    return stake * maxMultX100(game, choice) / 100;
}

fun validChoice(game: int, choice: int, picks: int): bool {
    if (game == GAME_DICE)     { return choice <= 13; }
    if (game == GAME_ROULETTE) { return choice <= 46; } // +44/45/46 columns (v5)
    if (game == GAME_SLOTS)    { return choice == 0; }
    if (game == GAME_PLINKO)   { return choice <= 2; }
    if (game == GAME_KENO) {
        // choice = number of picks (1..10); picks mask has bit n set for
        // each picked number n in 1..40, and nothing outside that range.
        if (choice < 1 || choice > 10) { return false; }
        if ((picks & 1) != 0) { return false; }           // bit 0 unused
        if ((picks >> 41) != 0) { return false; }         // bits > 40 unused
        return popcount(picks) == choice;
    }
    if (game == GAME_BACCARAT) { return choice <= 2; }
    if (game == GAME_HILO)     { return choice <= 1; }
    return false;
}

// ===== Game settlement: beta -> multX100 =====
fun isRed(pocket: int): bool {
    return pocket == 1 || pocket == 3 || pocket == 5 || pocket == 7
        || pocket == 9 || pocket == 12 || pocket == 14 || pocket == 16
        || pocket == 18 || pocket == 19 || pocket == 21 || pocket == 23
        || pocket == 25 || pocket == 27 || pocket == 30 || pocket == 32
        || pocket == 34 || pocket == 36;
}

fun plinkoMult(choice: int, bucket: int): int {
    // v5 tables x100 (spec §4.4); bucket = number of right steps (0..8)
    if (choice == 0) {          // low:    5.37 2.02 1.06 0.96 0.48 0.96 1.06 2.02 5.37
        if (bucket == 0 || bucket == 8) { return 537; }
        if (bucket == 1 || bucket == 7) { return 202; }
        if (bucket == 2 || bucket == 6) { return 106; }
        if (bucket == 3 || bucket == 5) { return 96; }
        return 48;
    }
    if (choice == 1) {          // medium: 20.17 3.36 1.68 0.34 0.25 0.34 1.68 3.36 20.17
        if (bucket == 0 || bucket == 8) { return 2017; }
        if (bucket == 1 || bucket == 7) { return 336; }
        if (bucket == 2 || bucket == 6) { return 168; }
        if (bucket == 3 || bucket == 5) { return 34; }
        return 25;
    }
    // high: 27.81 3.84 1.44 0.29 0.19 0.29 1.44 3.84 27.81
    if (bucket == 0 || bucket == 8) { return 2781; }
    if (bucket == 1 || bucket == 7) { return 384; }
    if (bucket == 2 || bucket == 6) { return 144; }
    if (bucket == 3 || bucket == 5) { return 29; }
    return 19;
}

// Slots v5 (spec §4.3): one 20-stop strip per reel, rand(20) per reel.
// Symbol indices 0..5 = [STAR, CHY, BELL, GEM, BAR, 7] with strip
// weights [5,4,4,3,2,2]: stops 0-4 STAR, 5-8 CHY, 9-12 BELL,
// 13-15 GEM, 16-17 BAR, 18-19 SEVEN. Triples x100 by symbol:
// [400, 600, 800, 1000, 1500, 6000]; any exact pair 150. RTP 94.93%.
fun slotSymbol(stop: int): int {
    if (stop < 5) { return 0; }    // STAR x5
    if (stop < 9) { return 1; }    // CHY x4
    if (stop < 13) { return 2; }   // BELL x4
    if (stop < 16) { return 3; }   // GEM x3
    if (stop < 18) { return 4; }   // BAR x2
    return 5;                      // 7 x2
}
fun slotTripleX100(symbol: int): int {
    if (symbol == 0) { return 400; }   // STAR 4x
    if (symbol == 1) { return 600; }   // CHY 6x
    if (symbol == 2) { return 800; }   // BELL 8x
    if (symbol == 3) { return 1000; }  // GEM 10x
    if (symbol == 4) { return 1500; }  // BAR 15x
    return 6000;                       // 7 jackpot 60x
}

// Card index 0..51: rank = card % 13 (0=A .. 12=K), suit = card / 13.
fun baccaratPip(card: int): int {
    val rank = card % 13;
    if (rank == 0) { return 1; }        // ace
    if (rank >= 9) { return 0; }        // 10, J, Q, K
    return rank + 1;
}

fun bankerTakes(total: int, thirdPip: int): bool {
    if (total <= 2) { return true; }
    if (total == 3) { return thirdPip != 8; }
    if (total == 4) { return thirdPip >= 2 && thirdPip <= 7; }
    if (total == 5) { return thirdPip >= 4 && thirdPip <= 7; }
    if (total == 6) { return thirdPip == 6 || thirdPip == 7; }
    return false;
}

// Draw one distinct card; returns (card, nextCounter, usedMask).
fun drawCard(beta: int, counter: int, usedMask: int): (int, int, int) {
    var c = counter;
    var used = usedMask;
    while (true) {
        val card = rand(beta, c, 52);
        c += 1;
        val bit = 1 << card;
        if ((used & bit) == 0) {
            used = used | bit;
            return (card, c, used);
        }
    }
    return (0, c, used); // unreachable; satisfies the compiler
}

fun computeMultX100(game: int, choice: int, picks: int, beta: int): int {
    var counter = 0;

    if (game == GAME_DICE) {
        val d1 = rand(beta, counter, 6) + 1; counter += 1;
        val d2 = rand(beta, counter, 6) + 1; counter += 1;
        val sum = d1 + d2;
        if (choice == 0) { return sum < 7 ? 228 : 0; }
        if (choice == 1) { return sum > 7 ? 228 : 0; }
        if (choice == 2) { return sum == 7 ? 570 : 0; }
        // exact sum = choice - 1 (choice 3..13 -> sum 2..12): 34.2/ways
        if (sum == choice - 1) { return 3420 / diceWays(sum); }
        return 0;
    }

    if (game == GAME_ROULETTE) {
        val pocket = rand(beta, counter, 37); counter += 1;
        if (choice <= 36) { return pocket == choice ? 3500 : 0; }
        if (pocket == 0) { return 0; }            // zero loses outside bets
        if (choice == 37) { return isRed(pocket) ? 195 : 0; }
        if (choice == 38) { return isRed(pocket) ? 0 : 195; }
        if (choice == 39) { return pocket % 2 == 0 ? 195 : 0; }
        if (choice == 40) { return pocket % 2 == 1 ? 195 : 0; }
        if (choice == 41) { return pocket <= 12 ? 293 : 0; }
        if (choice == 42) { return pocket >= 13 && pocket <= 24 ? 293 : 0; }
        if (choice == 43) { return pocket >= 25 ? 293 : 0; } // third dozen
        // v5 columns: 44 = 1,4,..,34 (pocket%3==1), 45 = 2,5,..,35 (%3==2),
        // 46 = 3,6,..,36 (%3==0); same 12 pockets / 2.93x as a dozen
        if (choice == 44) { return pocket % 3 == 1 ? 293 : 0; }
        if (choice == 45) { return pocket % 3 == 2 ? 293 : 0; }
        return pocket % 3 == 0 ? 293 : 0;        // choice 46
    }

    if (game == GAME_SLOTS) {
        // v5: rand(20) per reel -> weighted strip symbol (slotSymbol)
        val a = slotSymbol(rand(beta, counter, 20)); counter += 1;
        val b = slotSymbol(rand(beta, counter, 20)); counter += 1;
        val c = slotSymbol(rand(beta, counter, 20)); counter += 1;
        if (a == b && b == c) { return slotTripleX100(a); }
        if (a == b || b == c || a == c) { return 150; } // any exact pair 1.5x
        return 0;
    }

    if (game == GAME_PLINKO) {
        var rights = 0;
        repeat (8) {
            if (rand(beta, counter, 2) == 1) { rights += 1; }
            counter += 1;
        }
        return plinkoMult(choice, rights);
    }

    if (game == GAME_KENO) {
        // draw 10 distinct numbers 1..40 by rejection; bit n = number n
        var drawMask = 0;
        var drawn = 0;
        while (drawn < 10) {
            val n = rand(beta, counter, 40) + 1;
            counter += 1;
            val bit = 1 << n;
            if ((drawMask & bit) == 0) {
                drawMask = drawMask | bit;
                drawn += 1;
            }
        }
        val hits = popcount(picks & drawMask);
        // v5 partial-hit tiers (0 below the lowest tier for the pick count)
        return kenoMultX100(choice, hits);
    }

    if (game == GAME_BACCARAT) {
        var used = 0;
        // deal order P, B, P, B, then third cards as the rules require
        val (p1, c1, u1) = drawCard(beta, counter, used);
        val (b1, c2, u2) = drawCard(beta, c1, u1);
        val (p2, c3, u3) = drawCard(beta, c2, u2);
        val (b2, c4, u4) = drawCard(beta, c3, u3);
        counter = c4;
        used = u4;
        var pt = (baccaratPip(p1) + baccaratPip(p2)) % 10;
        var bt = (baccaratPip(b1) + baccaratPip(b2)) % 10;
        if (pt < 8 && bt < 8) {
            var hasThird = false;
            var thirdPip = 0;
            if (pt <= 5) {
                val (p3, c5, u5) = drawCard(beta, counter, used);
                counter = c5;
                used = u5;
                thirdPip = baccaratPip(p3);
                hasThird = true;
                pt = (pt + thirdPip) % 10;
            }
            val bankerDraw = hasThird ? bankerTakes(bt, thirdPip) : bt <= 5;
            if (bankerDraw) {
                val (b3, c6, u6) = drawCard(beta, counter, used);
                counter = c6;
                used = u6;
                bt = (bt + baccaratPip(b3)) % 10;
            }
        }
        // winner: 0 player, 1 banker, 2 tie. choice uses the same encoding.
        var winner = 2;
        if (pt > bt) { winner = 0; }
        if (bt > pt) { winner = 1; }
        if (choice == 2) { return winner == 2 ? 1010 : 0; }  // tie 10.10x
        if (winner == 2) { return 100; }          // tie returns the wager
        // v5: player 1.91x, banker 1.86x (94.69% / 94.85% RTP)
        return winner == choice ? (choice == 1 ? 186 : 191) : 0;
    }

    // GAME_HILO: two distinct cards, rank compare, ace low .. king high
    var used2 = 0;
    val (first, hc1, hu1) = drawCard(beta, counter, used2);
    val (next, hc2, hu2) = drawCard(beta, hc1, hu1);
    val r1 = first % 13;
    val r2 = next % 13;
    if (r2 == r1) { return 100; }                 // match = push
    if (choice == 0) { return r2 > r1 ? 190 : 0; } // higher
    return r2 < r1 ? 190 : 0;                      // lower
}

// ===== Outbound jetton transfer (TEP-74) =====
// Rich bounce: if the house jetton wallet rejects the transfer, the
// bounce carries the full original body (amount, destination, and the
// kind encoded in queryId's top byte), so onBouncedMessage can
// recredit exactly what was debited. Kinds: 1 vault withdraw,
// 2 owner bank, 3 dead flush, 4 owner buyback. Low 56 bits carry a
// caller nonce (round queryId) for tracing; uniqueness is not needed.
const OUT_VAULT:   int = 1;
const OUT_BANK:    int = 2;
const OUT_DEAD:    int = 3;
const OUT_BUYBACK: int = 4;
fun sendJettonTransfer(wallet: address, amount: coins, destination: address,
                       queryId: int, value: coins, forwardTonAmount: coins) {
    val body = beginCell()
        .storeUint(0x0f8a7ea5, 32)          // jetton transfer opcode
        .storeUint(queryId, 64)
        .storeCoins(amount)
        .storeAddress(destination)
        .storeAddress(contract.getAddress()) // responseDestination = house
        .storeBool(false)                    // customPayload: none
        .storeCoins(forwardTonAmount)
        .storeBool(false)                    // forwardPayload: inline, empty
        .endCell();
    val msg = createMessage({
        bounce: BounceMode.RichBounceOnlyRootCell,
        value: value,
        dest: wallet,
        body: body,
    });
    msg.send(SEND_MODE_REGULAR);
}

// Forward-payload tag from a transfer notification. Accepts the payload as
// raw remaining bits (tag first), as TEP-74 Either-inline (0 bit + tag), or
// Either-ref (1 bit + ref cell holding the tag). Returns 0 if none/unknown.
fun parseForwardTag(payload: slice): int {
    if (payload.remainingBitsCount() >= 32) {
        var probe = payload;
        val raw = probe.loadUint(32);
        if (raw == TAG_DEPOSIT || raw == TAG_FUND || raw == TAG_TITHE) { return raw; }
    }
    if (payload.remainingBitsCount() >= 1) {
        var p = payload;
        val eitherBit = p.loadUint(1);
        if (eitherBit == 1) {
            if (p.remainingRefsCount() >= 1) {
                var refSlice = p.loadRef().beginParse();
                if (refSlice.remainingBitsCount() >= 32) {
                    val t = refSlice.loadUint(32);
                    if (t == TAG_DEPOSIT || t == TAG_FUND || t == TAG_TITHE) { return t; }
                }
            }
        } else {
            if (p.remainingBitsCount() >= 32) {
                val t = p.loadUint(32);
                if (t == TAG_DEPOSIT || t == TAG_FUND || t == TAG_TITHE) { return t; }
            }
        }
    }
    return 0;
}

// ===== v4 helpers =====
// Packed hands: count in bits 0..3, card i in 6 bits at 4 + 6*i.
fun handCount(packed: int): int { return packed & 15; }
fun handCard(packed: int, i: int): int { return (packed >> (4 + 6 * i)) & 63; }
fun handAdd(packed: int, card: int): int {
    val n = handCount(packed);
    return (packed & ~15) | (n + 1) | (card << (4 + 6 * n));
}
fun handOf2(a: int, b: int): int { return handAdd(handAdd(0, a), b); }
fun handOf1(a: int): int { return handAdd(0, a); }

// Blackjack total (ace 11, demoted while bust) — play.ts handTotal.
fun bjTotal(packed: int): int {
    var total = 0;
    var aces = 0;
    var i = 0;
    while (i < handCount(packed)) {
        val rank = handCard(packed, i) % 13;
        if (rank == 0) { aces += 1; total += 11; }
        else if (rank >= 9) { total += 10; }
        else { total += rank + 1; }
        i += 1;
    }
    while (total > 21 && aces > 0) { total -= 10; aces -= 1; }
    return total;
}
// Hard total with ace = 1 — play.ts canDouble basis.
fun bjHard(packed: int): int {
    var total = 0;
    var i = 0;
    while (i < handCount(packed)) {
        val rank = handCard(packed, i) % 13;
        if (rank == 0) { total += 1; }
        else if (rank >= 9) { total += 10; }
        else { total += rank + 1; }
        i += 1;
    }
    return total;
}
fun isNatural(packed: int): bool {
    return handCount(packed) == 2 && bjTotal(packed) == 21;
}
fun canDoubleHand(packed: int): bool {
    if (handCount(packed) != 2) { return false; }
    val hard = bjHard(packed);
    return hard == 9 || hard == 10 || hard == 11;
}

// Draw one card without replacement: k = rand(beta, counter,
// remaining), take the k-th undealt card. Only this step's beta is
// used; future cards stay unknown. Returns (card, counter+1, mask).
fun drawRemaining(beta: int, counter: int, dealtMask: int): (int, int, int) {
    val remaining = 52 - popcount(dealtMask);
    var k = rand(beta, counter, remaining);
    var card = 0;
    while (card < 52) {
        if ((dealtMask & (1 << card)) == 0) {
            if (k == 0) {
                return (card, counter + 1, dealtMask | (1 << card));
            }
            k -= 1;
        }
        card += 1;
    }
    return (0, counter + 1, dealtMask); // unreachable
}

// Dealer draws hole (if only the upcard is dealt) then hits below 17,
// standing on all 17s — play.ts dealerPlay.
fun dealerPlayPacked(beta: int, counter: int, dealtMask: int,
                     dealer: int): (int, int, int) {
    var c = counter;
    var mask = dealtMask;
    var hand = dealer;
    while (handCount(hand) < 2 || bjTotal(hand) < 17) {
        val (card, c2, m2) = drawRemaining(beta, c, mask);
        c = c2; mask = m2; hand = handAdd(hand, card);
    }
    return (hand, c, mask);
}

// Returned amount for one blackjack hand. A two-card 21 pays 2.5x
// (natural), including a split hand that makes 21 in two cards,
// exactly as the original; dealer natural pushes a player natural
// and beats every other hand (player 21 in 3+ cards pushes it).
// v5 win price is per unit WAGERED: winX100 = 188 solo / 193
// two-seat, so a doubled win returns 2 * 1.88 = 3.76x the initial
// stake and a push returns the full wager (2x if doubled). Natural
// pays 2.5x the per-hand stake (never doubled). Spec §4.9/§4.12.
fun bjHandPayout(stake: coins, player: int, dealer: int, doubled: bool,
                 winX100: int): coins {
    var wager: coins = stake;
    if (doubled) { wager = stake * 2; }
    val you = bjTotal(player);
    val house = bjTotal(dealer);
    val youNatural = isNatural(player) && !doubled;
    val houseNatural = isNatural(dealer);
    if (you > 21) { return 0; }
    if (youNatural && houseNatural) { return wager; }
    if (youNatural) { return stake * 250 / 100; }
    if (house > 21 || you > house) { return wager * winX100 / 100; }
    if (you == house) { return wager; }
    return 0;
}

// Mines v5 (spec §4.8): mine count m in {3,5,10,15,20,24} chosen at
// StartSession. Cash-out after `safe` safe picks pays the exact
// rational floor(stake * 95 * C(25,safe) / (100 * C(25-m,safe))) in
// raw units (no x100 rounding), i.e. 0.95 edge at every cash-out
// point / count (95.00% RTP), capped at 1,000x stake: a pick that
// reaches/crosses the cap (or opens the last safe tile) auto-cashes
// at min(formula, 1000x). Reserve is that capped max — except
// 24 mines, whose only step pays 23.75x, so it reserves 23.75x.
fun validMineCount(m: int): bool {
    return m == 3 || m == 5 || m == 10 || m == 15 || m == 20 || m == 24;
}
fun minesCashout(stake: coins, safe: int, mineCount: int): coins {
    if (safe == 0) { return 0; }
    var num = 1;   // C(25,safe) * safe!  (product form, exact)
    var den = 1;   // C(25-m,safe) * safe!
    var i = 0;
    while (i < safe) {
        num *= 25 - i;
        den *= 25 - mineCount - i;
        i += 1;
    }
    var payout = stake * 95 * num / (100 * den);
    if (payout > stake * 1000) { payout = stake * 1000; } // 1,000x cap
    return payout;
}

// Hi-lo streak v5 (spec §4.7): M0 = 0.95 (edge taken once); each hit
// multiplies M by (remaining - matchCards) / winningCards counted
// from the depleting deck and current rank; a match consumes the
// card and leaves M unchanged (push-continue); a miss loses the
// stake; cash out after >= 1 hit; reaching/crossing 20x auto-cashes
// at exactly 20x. RTP 95.00% at every cash-out point at/below cap.
// M is kept at 1e18 fixed point (not x100): per-step floor error is
// <1e-18 relative, so the payout is within 1 raw unit of the exact
// rational floor at any stake — no x100 drift.
const HILO_MULT_SCALE: int = 1000000000000000000; // 1e18
const HILO_MULT_START: int = 950000000000000000;  // M0 = 0.95
const HILO_MULT_CAP:   int = 20000000000000000000; // 20x
fun hiloCashout(stake: coins, multScaled: int): coins {
    var payout = stake * multScaled / HILO_MULT_SCALE;
    if (payout > stake * 20) { payout = stake * 20; }
    return payout;
}

// Session reserve (max payout = keeper-timeout liability) per game.
fun sessionReserve(game: int, stake: coins, mineCount: int): coins {
    if (game == GAME_HILO) { return stake * 20; }           // streak cap 20x
    if (game == GAME_MINES) {
        if (mineCount == 24) { return stake * 2375 / 100; } // only step 23.75x
        return stake * 1000;                                // 1,000x cap
    }
    if (game == GAME_BLACKJACK) { return stake * 5; }       // split naturals
    if (game == GAME_HOLDEM) { return stake * 105; }        // royal (per ante)
    if (game == GAME_HEADSUP) { return stake * 190 / 100; } // win 1.90x
    return stake * 5;                                       // two-seat naturals (per seat-stake)
}
fun sessionEscrow(game: int, stake: coins): coins {
    if (game == GAME_TWOSEAT) { return stake * 2; } // both seats post stake
    return stake;
}
fun validSessionStake(game: int, stake: coins): bool {
    if (game == GAME_HOLDEM) { return stake >= MIN_STAKE && stake <= HOLDEM_MAX_ANTE; }
    if (game == GAME_HEADSUP) { return stake >= HEADSUP_MIN && stake <= HEADSUP_MAX; }
    return stake >= MIN_STAKE && stake <= MAX_STAKE;
}

// ===== Poker (play.ts eval5 / bestHand / qualifies) =====
fun rankValue(card: int): int {
    val rank = card % 13;
    if (rank == 0) { return 14; }
    return rank + 1;
}
// Direct 7-card evaluation. Score ordering identical to play.ts
// bestHand/eval5: cat*1e10 + high*1e8 + sum(kick[i] * 15^(4-i)),
// kick = group ranks of the best five, count desc then rank desc.
// (Enumerating 21 five-card subsets exceeded the 1M gas tx limit.)
fun straightHighOf(mask: int): int {
    var hi = 14;
    while (hi >= 6) {
        if ((mask & (31 << (hi - 4))) == (31 << (hi - 4))) { return hi; }
        hi -= 1;
    }
    if ((mask & 16444) == 16444) { return 5; } // wheel A-5-4-3-2
    return 0;
}
fun straightKick(high: int): int {
    if (high == 5) {
        return 14 | (5 << 4) | (4 << 8) | (3 << 12) | (2 << 16);
    }
    return high | ((high - 1) << 4) | ((high - 2) << 8)
        | ((high - 3) << 12) | ((high - 4) << 16);
}
fun bestHandPacked(seven: int): int {
    var counts = 0;      // 3 bits per rank value 2..14
    var mask = 0;        // bit v = rank v present
    var suitCounts = 0;  // 3 bits per suit
    var suitMasks = 0;   // 15 bits per suit at suit*15, bit v = rank v
    var i = 0;
    while (i < 7) {
        val card = handCard(seven, i);
        val v = rankValue(card);
        val suit = card / 13;
        counts += 1 << ((v - 2) * 3);
        mask |= 1 << v;
        suitCounts += 1 << (suit * 3);
        suitMasks |= 1 << (suit * 15 + v);
        i += 1;
    }
    // group buckets by size, ranks descending, nibbles packed
    var b4 = 0; var len4 = 0;
    var b3 = 0; var len3 = 0;
    var b2 = 0; var len2 = 0;
    var b1 = 0; var len1 = 0;
    var v = 14;
    while (v >= 2) {
        val c = (counts >> ((v - 2) * 3)) & 7;
        if (c == 4) { b4 |= v << (4 * len4); len4 += 1; }
        else if (c == 3) { b3 |= v << (4 * len3); len3 += 1; }
        else if (c == 2) { b2 |= v << (4 * len2); len2 += 1; }
        else if (c == 1) { b1 |= v << (4 * len1); len1 += 1; }
        v -= 1;
    }
    var flushMask = 0;
    var suit = 0;
    while (suit < 4) {
        if (((suitCounts >> (suit * 3)) & 7) >= 5) {
            flushMask = (suitMasks >> (suit * 15)) & 32767;
        }
        suit += 1;
    }
    var cat = 0;
    var high = 0;
    var kick = 0;
    var kickLen = 0;
    val sfHigh = flushMask != 0 ? straightHighOf(flushMask) : 0;
    if (sfHigh > 0) {
        cat = 8; high = sfHigh; kick = straightKick(sfHigh); kickLen = 5;
    } else if (len4 > 0) {
        cat = 7;
        val kicker = len3 > 0 ? (b3 & 15)
            : len2 > 0 ? (b2 & 15) : (b1 & 15);
        kick = b4 | (kicker << 4); kickLen = 2; high = b4 & 15;
    } else if (len3 > 0 && (len2 > 0 || len3 > 1)) {
        cat = 6;
        val pairRank = len3 > 1 ? ((b3 >> 4) & 15) : (b2 & 15);
        kick = (b3 & 15) | (pairRank << 4); kickLen = 2; high = b3 & 15;
    } else if (flushMask != 0) {
        cat = 5;
        v = 14;
        while (v >= 2 && kickLen < 5) {
            if ((flushMask & (1 << v)) != 0) {
                kick |= v << (4 * kickLen);
                kickLen += 1;
            }
            v -= 1;
        }
        high = kick & 15;
    } else if (straightHighOf(mask) > 0) {
        cat = 4;
        high = straightHighOf(mask);
        kick = straightKick(high); kickLen = 5;
    } else if (len3 > 0) {
        cat = 3;
        kick = (b3 & 15) | ((b1 & 15) << 4) | (((b1 >> 4) & 15) << 8);
        kickLen = 3; high = b3 & 15;
    } else if (len2 >= 2) {
        cat = 2;
        var kicker = b1 & 15;
        if (len2 > 2 && ((b2 >> 8) & 15) > kicker) { kicker = (b2 >> 8) & 15; }
        kick = (b2 & 15) | (((b2 >> 4) & 15) << 4) | (kicker << 8);
        kickLen = 3; high = b2 & 15;
    } else if (len2 == 1) {
        cat = 1;
        kick = (b2 & 15) | ((b1 & 15) << 4) | (((b1 >> 4) & 15) << 8)
            | (((b1 >> 8) & 15) << 12);
        kickLen = 4; high = b2 & 15;
    } else {
        cat = 0;
        kick = b1 & 1048575; // top five single ranks (5 nibbles)
        kickLen = 5; high = b1 & 15;
    }
    var score = cat * 10000000000 + high * 100000000;
    var idx = 0;
    while (idx < kickLen) {
        var pow15 = 1;
        if (idx == 0) { pow15 = 50625; }
        else if (idx == 1) { pow15 = 3375; }
        else if (idx == 2) { pow15 = 225; }
        else if (idx == 3) { pow15 = 15; }
        score += ((kick >> (4 * idx)) & 15) * pow15;
        idx += 1;
    }
    return score;
}
fun combineHands(hole: int, board: int): int {
    var out = hole;
    var i = 0;
    while (i < handCount(board)) {
        out = handAdd(out, handCard(board, i));
        i += 1;
    }
    return out;
}
// Casino Hold'em dealer qualification (play.ts qualifies): a pair of
// fours or better, or any two-pair-or-better hand.
// score = bestHandPacked(seven), passed in to avoid recomputing it.
fun dealerQualifies(seven: int, score: int): bool {
    var seen = 0;
    var paired = 0;
    var i = 0;
    while (i < 7) {
        val v = rankValue(handCard(seven, i));
        if (v >= 4) {
            if ((seen & (1 << v)) != 0) { paired |= 1 << v; }
            seen |= 1 << v;
        }
        i += 1;
    }
    if (paired != 0) { return true; }
    return score >= 20000000000;
}

// ===== Shared settlement (single rounds + sessions) =====
// Pays `payout` bank -> vault. On a net loss with allowSplit, splits
// 70/15/10/5 (bank/dead/stakers/buyback, floor, remainder in bank);
// the staker share feeds the rewardPerWeight accumulator when stake
// locks are active, else accrues as stakerUndistributed. The dead
// cut accrues in deadPending and auto-flushes at the batch threshold.
// Returns (cnt, maps, v4c, deadFlushTon, actualPayout).
fun applyPayout(cnt: Counters, cfg: Config, maps: Maps, v4c: V4Counters,
                player: address, wagered: coins, payoutIn: coins,
                allowSplit: bool, burnQueryId: int)
        : (Counters, Maps, V4Counters, coins, coins) {
    var payout = payoutIn;
    if (payout > cnt.bank) { payout = cnt.bank; } // defensive; reserved covers it
    var deadFlushTon: coins = 0;
    if (payout >= wagered || !allowSplit) {
        cnt.bank -= payout;
    } else {
        val netLoss = wagered - payout;
        val deadPart = netLoss * 15 / 100;
        val stakerPart = netLoss * 10 / 100;
        val buybackPart = netLoss * 5 / 100;
        cnt.stakerPot += stakerPart;
        if (stakerPart > 0) {
            if (v4c.totalWeighted > 0) {
                v4c.rewardPerWeight += stakerPart * REWARD_SCALE / v4c.totalWeighted;
            } else {
                v4c.stakerUndistributed += stakerPart;
            }
        }
        cnt.buybackBalance += buybackPart;
        if (cfg.deadSet && deadPart > 0) {
            cnt.deadPending += deadPart;
            cnt.bank -= payout + deadPart + stakerPart + buybackPart;
            if (cnt.deadPending >= DEAD_FLUSH_THRESHOLD && cfg.walletSet
                && contract.getOriginalBalance() > REFUND_RESERVE + DEAD_MSG_TON) {
                val flushAmount = cnt.deadPending;
                cnt.deadPending = 0;
                cnt.burned += flushAmount;
                deadFlushTon = DEAD_MSG_TON;
                sendJettonTransfer(cfg.houseJettonWallet, flushAmount,
                    cfg.deadWallet,
                    (OUT_DEAD << 56) | (burnQueryId & 0x00FFFFFFFFFFFFFF),
                    DEAD_MSG_TON, 0);
            }
        } else {
            cnt.bank -= payout + stakerPart + buybackPart;
        }
    }
    if (payout > 0) {
        maps = setVault(maps, player, vaultOfStorage(maps, player) + payout);
    }
    return (cnt, maps, v4c, deadFlushTon, payout);
}

fun recordLast(maps: Maps, player: address, queryId: int, beta: int,
               reveal: int, playerSeed: int, game: int, choice: int,
               stake: coins, payout: coins, multX100: int,
               timedOut: bool): Maps {
    maps.lastSettlement.set(player, Last {
        queryId: queryId,
        proof: LastProof { beta: beta, reveal: reveal, playerSeed: playerSeed }.toCell(),
        game: game,
        choice: choice,
        stake: stake,
        payout: payout,
        multX100: multX100,
        timedOut: timedOut,
    });
    return maps;
}

// Enqueue one reveal request at the tail of the FIFO pending queue.
// Caller checks chain availability and moves reserved/stake first.
// Returns (cnt, maps, chain, queryId).
fun enqueuePending(cnt: Counters, maps: Maps, chain: Chain, player: address,
                   stake: coins, game: int, choice: int, picks: int,
                   playerSeed: int, attached: coins, maxPayout: coins,
                   kind: int, sessionId: int, action: int, arg: int)
        : (Counters, Maps, Chain, int) {
    cnt.nonce += 1;
    val queryId = cnt.nonce;
    val linkIndex = (chain.totalReveals - chain.revealsLeft) + cnt.pendingCount;
    maps.pending.set(queryId, Pending {
        player: player,
        stake: stake,
        game: game,
        choice: choice,
        picks: picks,
        // Deadline scales with queue position (see PENDING_QUEUE_GRACE):
        // cnt.pendingCount is the number of entries ahead of this one.
        deadline: blockchain.now() + PENDING_TTL
            + cnt.pendingCount * PENDING_QUEUE_GRACE,
        extra: PendingExtra {
            playerSeed: playerSeed,
            attached: attached,
            maxPayout: maxPayout,
            linkIndex: linkIndex,
            kind: kind,
            sessionId: sessionId,
            action: action,
            arg: arg,
        }.toCell(),
        prev: cnt.tailNonce,
        next: 0,
    });
    if (cnt.tailNonce != 0) {
        val tailFound = maps.pending.get(cnt.tailNonce);
        if (tailFound.isFound) {
            var tailP = tailFound.loadValue();
            tailP.next = queryId;
            maps.pending.set(cnt.tailNonce, tailP);
        }
    } else {
        cnt.headNonce = queryId;
    }
    cnt.tailNonce = queryId;
    cnt.pendingCount += 1;
    chain.refundOwed += refundOwedOf(attached);
    return (cnt, maps, chain, queryId);
}

// Unlink + delete a pending entry (any position).
fun unlinkPending(cnt: Counters, maps: Maps, chain: Chain, queryId: int,
                  p: Pending): (Counters, Maps, Chain) {
    maps.pending.delete(queryId);
    if (p.prev != 0) {
        val prevFound = maps.pending.get(p.prev);
        if (prevFound.isFound) {
            var prevP = prevFound.loadValue();
            prevP.next = p.next;
            maps.pending.set(p.prev, prevP);
        }
    } else {
        cnt.headNonce = p.next;
    }
    if (p.next != 0) {
        val nextFound = maps.pending.get(p.next);
        if (nextFound.isFound) {
            var nextP = nextFound.loadValue();
            nextP.prev = p.prev;
            maps.pending.set(p.next, nextP);
        }
    } else {
        cnt.tailNonce = p.prev;
    }
    cnt.pendingCount -= 1;
    val owed = refundOwedOf(p.extra.load().attached);
    chain.refundOwed = chain.refundOwed >= owed
        ? chain.refundOwed - owed : 0;
    return (cnt, maps, chain);
}

// ===== Locks / staking helpers =====
fun weightX100ForDays(days: int): int {
    if (days == 7) { return 100; }
    if (days == 30) { return 150; }
    if (days == 90) { return 200; }
    return 0;
}
fun faithPerMillionForDays(days: int): int {
    if (days == 7) { return 20; }
    if (days == 30) { return 60; }
    if (days == 90) { return 150; }
    return 0;
}
fun stakeAcctOf(maps2: Maps2, who: address): StakeAcct {
    val r = maps2.stakeAccts.get(who);
    if (!r.isFound) {
        return StakeAcct { weighted: 0, rewardDebt: 0, claimableStored: 0 };
    }
    return r.loadValue();
}
// Settle accrued rewards into claimableStored at the current
// accumulator; call before any weighted change and before claiming.
// Returns (maps2, acct) with acct already stored back.
fun settleStakeAcct(maps2: Maps2, v4c: V4Counters, who: address)
        : (Maps2, StakeAcct) {
    var acct = stakeAcctOf(maps2, who);
    val accrued = acct.weighted * v4c.rewardPerWeight / REWARD_SCALE;
    if (accrued > acct.rewardDebt) {
        acct.claimableStored += accrued - acct.rewardDebt;
    }
    acct.rewardDebt = accrued;
    maps2.stakeAccts.set(who, acct);
    return (maps2, acct);
}
fun claimableOfStorage(maps2: Maps2, v4c: V4Counters, who: address): coins {
    val acct = stakeAcctOf(maps2, who);
    val accrued = acct.weighted * v4c.rewardPerWeight / REWARD_SCALE;
    var pending: coins = 0;
    if (accrued > acct.rewardDebt) { pending = accrued - acct.rewardDebt; }
    return acct.claimableStored + pending;
}
// Tithe scrolls received for `paid` paid scrolls (paid >= 5):
// 5 -> 6 scaling linearly to 500 -> 1100, ratio capped at 2.2 beyond.
fun titheScrollsFor(paid: int): int {
    if (paid < 5) { return paid; }
    var capped = paid;
    if (capped > 500) { capped = 500; }
    // paid*1.2 + paid*(capped-5)/495, floored; at 500: 600+500=1100
    return paid * 120 / 100 + paid * (capped - 5) / 495;
}

// ===== Handlers =====
fun onInternalMessage(in: InMessage) {
    if (in.body.isEmpty()) { return; }      // deploy / plain TON top-up
    var body = in.body;
    val op = body.loadUint(32);
    val sender = in.senderAddress;
    var s = lazy HouseStorage.load();
    var cfg = s.config.load();
    var cnt = s.counters.load();
    var maps = s.maps.load();
    var chain = s.chain.load();
    var v4 = chain.v4.load();
    var v4c = v4.counters.load();
    var chapel = v4.chapel.load();
    var maps2 = v4.maps2.load();
    var maps3 = v4.maps3.load();

    // --- Jetton excesses (TEP-74): wallet returns leftover TON after an
    // outbound transfer. Accept silently; anyone else sending this op
    // changes nothing (their TON just joins the float).
    if (op == 0xd53276db) {
        return;
    }

    // --- Jetton transfer notification (deposit / fund bank) ---
    if (op == 0x7362d09c) {
        assert (cfg.walletSet && sender == cfg.houseJettonWallet)
            throw E_NOT_JETTON_WALLET;
        body.loadUint(64);                            // queryId (unused)
        val amount = body.loadCoins();
        val from = body.loadAddress();
        assert (amount > 0) throw E_ZERO_AMOUNT;
        val tag = parseForwardTag(body);
        if (tag == TAG_FUND && from == s.owner) {
            cnt.bank += amount;
        } else if (tag == TAG_TITHE && amount >= SCROLL_PRICE) {
            // Tithe deposit: whole scrolls fund the lottery pot and
            // credit tithe scrolls (bulk bonus at >= 5 paid); any
            // sub-scroll remainder goes to the sender's vault.
            val paid = amount / SCROLL_PRICE;
            val remainder = amount - paid * SCROLL_PRICE;
            chapel.lotteryPot += paid * SCROLL_PRICE;
            val scrollBal = maps3.scrolls.get(from);
            val haveScrolls: int = scrollBal.isFound ? scrollBal.loadValue() : 0;
            maps3.scrolls.set(from, haveScrolls + titheScrollsFor(paid));
            if (remainder > 0) {
                maps = setVault(maps, from, vaultOfStorage(maps, from) + remainder);
            }
        } else {
            // TAG_DEPOSIT, unknown/absent payload, or a non-owner using the
            // fund tag: credit the sender's vault. Funds must never vanish.
            maps = setVault(maps, from, vaultOfStorage(maps, from) + amount);
        }
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    // --- Owner admin ---
    if (op == 0x52495301) {                           // SetToken (correctable pre-wallet)
        assert (sender == s.owner) throw E_NOT_OWNER;
        val token = body.loadAddress();
        assert (token != s.owner && token != s.keeper
            && token != contract.getAddress()
            && (!cfg.deadSet || token != cfg.deadWallet)) throw E_BAD_ADDRESS;
        if (cfg.tokenSet) {
            // Correction window only: wallet not set and no money moved
            // anywhere (vault credits are impossible before walletSet,
            // so every pot must still be zero).
            assert (!cfg.walletSet && cnt.bank == 0 && cnt.nonce == 0
                && cnt.reserved == 0 && cnt.stakerPot == 0
                && cnt.buybackBalance == 0 && cnt.deadPending == 0
                && v4c.lockedTotal == 0 && chapel.lotteryPot == 0)
                throw E_ALREADY_SET;
        }
        cfg.jettonMaster = token;
        cfg.tokenSet = true;
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }
    if (op == 0x52495302) {                           // SetHouseJettonWallet, once
        assert (sender == s.owner) throw E_NOT_OWNER;
        assert (cfg.tokenSet) throw E_TOKEN_FIRST;
        assert (!cfg.walletSet) throw E_ALREADY_SET;
        val wallet = body.loadAddress();
        assert (wallet != s.owner && wallet != s.keeper
            && wallet != contract.getAddress()
            && wallet != cfg.jettonMaster
            && (!cfg.deadSet || wallet != cfg.deadWallet)) throw E_BAD_ADDRESS;
        cfg.houseJettonWallet = wallet;
        cfg.walletSet = true;
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }
    if (op == 0x52495303) {                           // SetDeadWallet
        assert (sender == s.owner) throw E_NOT_OWNER;
        val dead = body.loadAddress();
        // The dead cut is players' burn share: it must never point at
        // the owner/keeper/house/token/house jetton wallet, and once
        // any dead amount has accrued or burned the destination locks
        // (correct a wrong dead wallet only before play starts).
        assert (dead != contract.getAddress() && dead != s.owner
            && dead != s.keeper
            && (!cfg.tokenSet || dead != cfg.jettonMaster)
            && (!cfg.walletSet || dead != cfg.houseJettonWallet))
            throw E_BAD_ADDRESS;
        assert (!cfg.deadSet
            || (cnt.deadPending == 0 && cnt.burned == 0)) throw E_ALREADY_SET;
        cfg.deadWallet = dead;
        cfg.deadSet = true;
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }
    if (op == 0x5249530C) {                           // SetKeeper, owner only
        assert (sender == s.owner) throw E_NOT_OWNER;
        val keeper = body.loadAddress();
        assert (keeper != contract.getAddress()
            && (!cfg.tokenSet || keeper != cfg.jettonMaster)
            && (!cfg.walletSet || keeper != cfg.houseJettonWallet)
            && (!cfg.deadSet || keeper != cfg.deadWallet))
            throw E_BAD_ADDRESS;
        // A wallet that already holds a live session or a current-round
        // lottery entry must not become keeper: it would learn future
        // links while its own outcome is still undecided.
        assert (!maps2.sessions.get(keeper).isFound) throw E_BAD_ADDRESS;
        val keeperEntry = maps3.lotteryEntryOf.get(keeper);
        if (keeperEntry.isFound) {
            assert (keeperEntry.loadValue().round != chapel.lotteryRound)
                throw E_BAD_ADDRESS;
        }
        s.keeper = keeper;
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    // --- Owner pause: stop NEW entries (leak/incident response) ---
    // Reveal and TimeoutSettle keep working so pending entries drain at
    // their committed outcomes / max payout; Play, StartSession,
    // reveal-needing SessionAction, LotteryEnter and CloseLottery refuse.
    // Without this, a leaked chain stays bettable until it exhausts or
    // the owner can force-rotate with an empty queue.
    if (op == 0x52495319) {                           // SetPaused
        assert (sender == s.owner) throw E_NOT_OWNER;
        chain.paused = body.loadBool();
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    // --- Commit a hash chain (owner only; keeper prepares + reveals) ---
    // Rules (exact):
    //   * commitment != 0 and reveals > 0, else E_BAD_CHAIN.
    //   * Optional trailing force bit: owner only, pendingCount == 0;
    //     replaces the ACTIVE chain immediately (lost-secret recovery).
    //     A pre-committed next chain, if any, is kept.
    //   * Otherwise, if there is no active chain with links left
    //     (never committed, or exhausted) and no round is pending, the
    //     new chain becomes ACTIVE immediately.
    //   * Otherwise (active chain still has links) it is stored as the
    //     NEXT chain; if a next chain is already stored, E_NEXT_CHAIN_SET
    //     (no silent overwrite). The next chain activates automatically
    //     in the Reveal that exhausts the current chain with no rounds
    //     left pending (see maybeActivateNext).
    if (op == 0x52495309) {                           // CommitChain
        // OWNER ONLY. The keeper key is a hot key on a server: if it could
        // commit chains, whoever steals it could commit a chain THEY
        // generated (and therefore know every link of), wait for it to
        // activate, and win rounds at will from a fresh wallet. The keeper
        // only prepares chains and reveals; the owner commits the prepared
        // commitment from their own wallet.
        assert (sender == s.owner) throw E_NOT_OWNER;
        val commitment = body.loadUint(256);
        val reveals = body.loadUint(32);
        var force = false;
        if (body.remainingBitsCount() >= 1) { force = body.loadBool(); }
        assert (commitment != 0 && reveals > 0 && reveals <= MAX_CHAIN_REVEALS)
            throw E_BAD_CHAIN;
        if (force) {
            assert (sender == s.owner) throw E_NOT_OWNER;
            assert (cnt.pendingCount == 0) throw E_RESERVED;
            chain.commitment = commitment;
            chain.revealsLeft = reveals;
            chain.totalReveals = reveals;
            chain.active = true;
            // Force-rotation is the leak/garbage recovery path, so it also
            // DROPS any queued next chain: a leaked or unknown next chain
            // must never activate later behind the owner's back.
            chain.nextCommitment = 0;
            chain.nextReveals = 0;
            chain.nextSet = false;
        } else if ((!chain.active || chain.revealsLeft == 0)
                   && cnt.pendingCount == 0) {
            chain.commitment = commitment;
            chain.revealsLeft = reveals;
            chain.totalReveals = reveals;
            chain.active = true;
        } else {
            assert (!chain.nextSet) throw E_NEXT_CHAIN_SET;
            chain.nextCommitment = commitment;
            chain.nextReveals = reveals;
            chain.nextSet = true;
        }
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    // --- Withdraw vault balance as jettons ---
    if (op == 0x52495304) {
        assert (cfg.walletSet) throw E_WALLET_NOT_SET;
        // Attach must fund the outbound jetton message; otherwise each
        // withdraw drains the house TON float (excess returns to house).
        assert (in.valueCoins >= JETTON_MSG_TON) throw E_TOO_LITTLE_TON;
        val amount = body.loadCoins();
        assert (amount > 0) throw E_ZERO_AMOUNT;
        val bal = vaultOfStorage(maps, sender);
        assert (bal >= amount) throw E_INSUFFICIENT_VAULT;
        maps = setVault(maps, sender, bal - amount);
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        // 1 nanoton forward amount triggers the recipient's notification.
        sendJettonTransfer(cfg.houseJettonWallet, amount, sender,
            OUT_VAULT << 56, JETTON_MSG_TON, 1);
        return;
    }

    // --- Play a game: escrow stake, reserve one chain link ---
    if (op == 0x52495305) {
        // The keeper knows every future link; its wallet must never bet.
        // (This stops the bot wallet itself — chain-secret holders using
        // a fresh wallet remain a trust/monitoring matter, see
        // RANDOMNESS-SECURITY.md.)
        assert (sender != s.keeper) throw E_KEEPER_CANNOT_PLAY;
        assert (!chain.paused) throw E_PAUSED;
        assert (cnt.pendingCount < MAX_PENDING) throw E_QUEUE_FULL;
        assert (cfg.tokenSet) throw E_TOKEN_NOT_SET;
        assert (cfg.walletSet) throw E_WALLET_NOT_SET;
        assert (in.valueCoins >= MIN_PLAY_TON) throw E_TOO_LITTLE_TON;
        val game = body.loadUint(8);
        val choice = body.loadUint(16);
        val stake = body.loadCoins();
        val picks = body.loadUint(64);
        val playerSeed = body.loadUint(256);
        assert (game <= GAME_HILO) throw E_BAD_GAME;
        assert (validChoice(game, choice, picks)) throw E_BAD_CHOICE;
        assert (stake >= MIN_STAKE && stake <= MAX_STAKE) throw E_BAD_STAKE;
        if (game == GAME_KENO) {
            assert (stake <= KENO_MAX_STAKE) throw E_BAD_STAKE;
        }
        // Every pending round owns a reserved link; this round needs one
        // more unreserved link, so reveals can never run out mid-round.
        assert (chain.active && chain.revealsLeft > cnt.pendingCount)
            throw E_NO_CHAIN;
        val bal = vaultOfStorage(maps, sender);
        assert (bal >= stake) throw E_INSUFFICIENT_VAULT;

        val maxPay = maxPayout(game, choice, stake);
        // After escrow the bank must cover every pending max payout,
        // including this game's.
        assert (cnt.bank + stake >= cnt.reserved + maxPay) throw E_BANK_TOO_LOW;

        maps = setVault(maps, sender, bal - stake);
        cnt.bank += stake;
        cnt.reserved += maxPay;
        val (cntQ, mapsQ, chainQ, queryIdQ) = enqueuePending(cnt, maps, chain, sender,
            stake, game, choice, picks, playerSeed, in.valueCoins, maxPay,
            KIND_SINGLE, 0, 0, 0);
        cnt = cntQ;
        maps = mapsQ;
        chain = chainQ;
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    // --- Reveal the next chain link: settle the OLDEST pending entry ---
    // Keeper only, FIFO across single rounds, session steps and lottery
    // draws alike. H(reveal) must equal the current commitment.
    if (op == 0x5249530A) {                           // Reveal
        assert (sender == s.keeper) throw E_NOT_KEEPER;
        val queryId = body.loadUint(64);
        val reveal = body.loadUint(256);
        assert (cnt.pendingCount > 0 && cnt.headNonce != 0) throw E_NO_PENDING;
        assert (queryId == cnt.headNonce) throw E_NOT_OLDEST;
        assert (chain.active && chain.revealsLeft > 0) throw E_NO_CHAIN;
        assert (chainHash(reveal) == chain.commitment) throw E_BAD_REVEAL;
        val found = maps.pending.get(queryId);
        assert (found.isFound) throw E_NO_PENDING;
        val p = found.loadValue();
        val extra = p.extra.load();

        chain.commitment = reveal;
        chain.revealsLeft -= 1;
        val (cntU, mapsU, chainU) = unlinkPending(cnt, maps, chain, queryId, p);
        cnt = cntU;
        maps = mapsU;
        chain = chainU;

        if (extra.kind == KIND_SINGLE) {
            cnt.reserved -= extra.maxPayout;
            val beta = betaFor(reveal, extra.playerSeed, p.player, queryId,
                p.game, p.choice);
            val multX100 = computeMultX100(p.game, p.choice, p.picks, beta);
            val payout = p.stake * multX100 / 100; // exact, uncapped
            val (cntA, mapsA, v4cA, deadTon, actual) = applyPayout(cnt, cfg,
                maps, v4c, p.player, p.stake, payout, true, queryId);
            cnt = cntA; maps = mapsA; v4c = v4cA;
            maps = recordLast(maps, p.player, queryId, beta, reveal,
                extra.playerSeed, p.game, p.choice, p.stake, actual,
                multX100, false);
            chain = maybeActivateNext(chain, cnt.pendingCount);
            persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
            sendAttachRefund(p.player, extra.attached, deadTon, chain.refundOwed);
            return;
        }

        if (extra.kind == KIND_LOTTERY) {
            // Draw: one winning scroll out of lotteryTotalScrolls.
            val beta = lotteryBetaFor(reveal, chapel.lotteryRound,
                chapel.lotteryTotalScrolls);
            val winning = rand(beta, 0, chapel.lotteryTotalScrolls);
            // Entries are contiguous ids head..tail with prefix totals
            // cumScrolls; binary-search the first cumScrolls > winning.
            // (Linear scan measured 2.47M gas at the 1000-entry cap.)
            var lo = chapel.lotteryHead;
            var hi = chapel.lotteryTail;
            var winner = p.player; // overwritten below; entries exist
            while (lo < hi) {
                val mid = (lo + hi) / 2;
                val mf = maps3.lotteryEntries.get(mid);
                assert (mf.isFound) throw E_NO_ENTRIES;
                if (mf.loadValue().cumScrolls > winning) { hi = mid; }
                else { lo = mid + 1; }
            }
            val wf = maps3.lotteryEntries.get(lo);
            assert (wf.isFound) throw E_NO_ENTRIES;
            winner = wf.loadValue().player;
            chapel.lastWinnerEntryId = lo;
            val prize = chapel.lotteryPot * 90 / 100;
            val carry = chapel.lotteryPot - prize;
            chapel.lastPrize = prize;
            chapel.lotteryPot = carry;
            chapel.lotteryCarry = carry;
            chapel.lotteryRound += 1;
            chapel.lotteryState = 0;
            chapel.lotteryTotalScrolls = 0;
            chapel.lotteryEntryCount = 0;
            chapel.lotteryHead = 0;
            chapel.lotteryTail = 0;
            if (prize > 0) {
                maps = setVault(maps, winner, vaultOfStorage(maps, winner) + prize);
            }
            chain = maybeActivateNext(chain, cnt.pendingCount);
            persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
            sendAttachRefund(p.player, extra.attached, 0, chain.refundOwed);
            return;
        }

        // --- Session step ---
        val sessFound = maps2.sessions.get(p.player);
        assert (sessFound.isFound) throw E_NO_SESSION;
        var sess = sessFound.loadValue();
        assert (sess.id == extra.sessionId) throw E_NO_SESSION;
        var ex = sess.extra.load();
        var ex2 = sess.extra2.load();
        var proof = sess.proof.load();
        val beta = sessionBetaFor(reveal, extra.playerSeed, p.player,
            sess.id, sess.step, sess.game, extra.action, extra.arg);
        proof.playerSeed = extra.playerSeed;
        proof.lastBeta = beta;
        proof.lastReveal = reveal;
        var counter = 0;
        var settled = false;
        var payout: coins = 0;

        if (sess.game == GAME_HILO) {
            // Streak: deal shows the first card; higher/lower draws one
            // card without replacement from the depleting deck.
            if (extra.action == ACT_DEAL) {
                val (card, k1, m1) = drawRemaining(beta, counter, ex.dealtMask);
                counter = k1; ex.dealtMask = m1;
                ex.cardsA = handOf1(card);
            } else {
                val curRank = handCard(ex.cardsA, 0) % 13;
                // Count remaining / match / winning cards BEFORE the draw.
                var remaining = 0;
                var matchCards = 0;
                var winning = 0;
                var cardIdx = 0;
                while (cardIdx < 52) {
                    if ((ex.dealtMask & (1 << cardIdx)) == 0) {
                        remaining += 1;
                        val r = cardIdx % 13;
                        if (r == curRank) { matchCards += 1; }
                        else if (extra.action == ACT_HIGHER && r > curRank) { winning += 1; }
                        else if (extra.action == ACT_LOWER && r < curRank) { winning += 1; }
                    }
                    cardIdx += 1;
                }
                val (card, k1, m1) = drawRemaining(beta, counter, ex.dealtMask);
                counter = k1; ex.dealtMask = m1;
                val newRank = card % 13;
                if (newRank == curRank) {
                    // match: push-continue, multiplier/hits unchanged
                    ex.cardsA = handOf1(card);
                    if (remaining <= 1 && ex2.hiloHits > 0) {
                        settled = true; // deck exhausted
                        payout = hiloCashout(sess.stake, ex2.hiloMultScaled);
                    }
                } else if ((extra.action == ACT_HIGHER && newRank > curRank)
                        || (extra.action == ACT_LOWER && newRank < curRank)) {
                    // hit: M *= (remaining - match) / winning (winning > 0 here)
                    ex2.hiloMultScaled = ex2.hiloMultScaled
                        * (remaining - matchCards) / winning;
                    ex2.hiloHits += 1;
                    ex.cardsA = handOf1(card);
                    if (ex2.hiloMultScaled >= HILO_MULT_CAP) {
                        settled = true; // auto-cash at the 20x cap
                        payout = sess.stake * 20;
                    } else if (remaining <= 1) {
                        settled = true; // deck exhausted
                        payout = hiloCashout(sess.stake, ex2.hiloMultScaled);
                    }
                } else {
                    settled = true; // miss loses the stake
                    payout = 0;
                }
            }
        } else if (sess.game == GAME_MINES) {
            // Pick: mine with probability mineCount / remaining tiles.
            val remaining = 25 - ex.safeCount;
            val draw = rand(beta, 0, remaining);
            if (draw < ex2.mineCount) {
                settled = true;
                payout = 0;
            } else {
                ex.openedMask |= 1 << extra.arg;
                ex.safeCount += 1;
                // auto-cash on the last safe tile or at the 1,000x cap
                if (ex.safeCount >= 25 - ex2.mineCount
                        || minesCashout(sess.stake, ex.safeCount, ex2.mineCount)
                            >= sess.stake * 1000) {
                    settled = true;
                    payout = minesCashout(sess.stake, ex.safeCount, ex2.mineCount);
                }
            }
        } else if (sess.game == GAME_BLACKJACK) {
            if (extra.action == ACT_DEAL) {
                val (c1, k1, m1) = drawRemaining(beta, counter, ex.dealtMask);
                val (c2, k2, m2) = drawRemaining(beta, k1, m1);
                val (dup, k3, m3) = drawRemaining(beta, k2, m2);
                counter = k3; ex.dealtMask = m3;
                ex.cardsA = handOf2(c1, c2);
                ex.dealer = handOf1(dup);
                if (isNatural(ex.cardsA)) {
                    val (dealerHand, k4, m4) = dealerPlayPacked(beta, counter,
                        ex.dealtMask, ex.dealer);
                    counter = k4; ex.dealtMask = m4; ex.dealer = dealerHand;
                    settled = true;
                    payout = bjHandPayout(sess.stake, ex.cardsA, ex.dealer, false, 188);
                }
            } else if (extra.action == ACT_HIT) {
                val activeB = (ex.flags & 4) != 0;
                val (card, k1, m1) = drawRemaining(beta, counter, ex.dealtMask);
                counter = k1; ex.dealtMask = m1;
                if (activeB) { ex.cardsB = handAdd(ex.cardsB, card); }
                else { ex.cardsA = handAdd(ex.cardsA, card); }
                val activeHand = activeB ? ex.cardsB : ex.cardsA;
                val total = bjTotal(activeHand);
                val isSplit = (ex.flags & 2) != 0;
                if (total >= 21 && isSplit && !activeB) {
                    ex.flags |= 4; // advance to hand B
                } else if (total > 21 && !isSplit) {
                    settled = true;
                    payout = 0;
                } else if (total >= 21) {
                    // final hand done: dealer plays in this same step
                    val (dealerHand, k2, m2) = dealerPlayPacked(beta, counter,
                        ex.dealtMask, ex.dealer);
                    counter = k2; ex.dealtMask = m2; ex.dealer = dealerHand;
                    settled = true;
                    if (isSplit) {
                        payout = bjHandPayout(sess.stake, ex.cardsA, ex.dealer, false, 188)
                            + bjHandPayout(sess.stake, ex.cardsB, ex.dealer, false, 188);
                    } else {
                        payout = bjHandPayout(sess.stake, ex.cardsA, ex.dealer, false, 188);
                    }
                }
            } else if (extra.action == ACT_STAND) {
                val (dealerHand, k1, m1) = dealerPlayPacked(beta, counter,
                    ex.dealtMask, ex.dealer);
                counter = k1; ex.dealtMask = m1; ex.dealer = dealerHand;
                settled = true;
                if ((ex.flags & 2) != 0) {
                    payout = bjHandPayout(sess.stake, ex.cardsA, ex.dealer, false, 188)
                        + bjHandPayout(sess.stake, ex.cardsB, ex.dealer, false, 188);
                } else {
                    payout = bjHandPayout(sess.stake, ex.cardsA, ex.dealer, false, 188);
                }
            } else if (extra.action == ACT_DOUBLE) {
                val (card, k1, m1) = drawRemaining(beta, counter, ex.dealtMask);
                counter = k1; ex.dealtMask = m1;
                ex.cardsA = handAdd(ex.cardsA, card);
                settled = true;
                if (bjTotal(ex.cardsA) > 21) {
                    payout = 0;
                } else {
                    val (dealerHand, k2, m2) = dealerPlayPacked(beta, counter,
                        ex.dealtMask, ex.dealer);
                    counter = k2; ex.dealtMask = m2; ex.dealer = dealerHand;
                    payout = bjHandPayout(sess.stake, ex.cardsA, ex.dealer, true, 188);
                }
            } else if (extra.action == ACT_SPLIT) {
                val first = handCard(ex.cardsA, 0);
                val second = handCard(ex.cardsA, 1);
                val (c1, k1, m1) = drawRemaining(beta, counter, ex.dealtMask);
                val (c2, k2, m2) = drawRemaining(beta, k1, m1);
                counter = k2; ex.dealtMask = m2;
                ex.cardsA = handOf2(first, c1);
                ex.cardsB = handOf2(second, c2);
                if (first % 13 == 0) {
                    // split aces: one card each, then dealer plays
                    val (dealerHand, k3, m3) = dealerPlayPacked(beta, counter,
                        ex.dealtMask, ex.dealer);
                    counter = k3; ex.dealtMask = m3; ex.dealer = dealerHand;
                    settled = true;
                    payout = bjHandPayout(sess.stake, ex.cardsA, ex.dealer, false, 188)
                        + bjHandPayout(sess.stake, ex.cardsB, ex.dealer, false, 188);
                }
            }
        } else if (sess.game == GAME_TWOSEAT) {
            if (extra.action == ACT_DEAL) {
                val (a1, k1, m1) = drawRemaining(beta, counter, ex.dealtMask);
                val (a2, k2, m2) = drawRemaining(beta, k1, m1);
                val (b1, k3, m3) = drawRemaining(beta, k2, m2);
                val (b2, k4, m4) = drawRemaining(beta, k3, m3);
                val (dup, k5, m5) = drawRemaining(beta, k4, m4);
                counter = k5; ex.dealtMask = m5;
                ex.cardsA = handOf2(a1, a2);
                ex.cardsB = handOf2(b1, b2);
                ex.dealer = handOf1(dup);
                if (isNatural(ex.cardsA) && isNatural(ex.cardsB)) {
                    val (dealerHand, k6, m6) = dealerPlayPacked(beta, counter,
                        ex.dealtMask, ex.dealer);
                    counter = k6; ex.dealtMask = m6; ex.dealer = dealerHand;
                    settled = true;
                    payout = bjHandPayout(sess.stake, ex.cardsA, ex.dealer, false, 193)
                        + bjHandPayout(sess.stake, ex.cardsB, ex.dealer, false, 193);
                } else if (isNatural(ex.cardsA)) {
                    ex.flags |= 4; // seat A done, play seat B
                }
            } else if (extra.action == ACT_HIT) {
                val activeB = (ex.flags & 4) != 0;
                val (card, k1, m1) = drawRemaining(beta, counter, ex.dealtMask);
                counter = k1; ex.dealtMask = m1;
                if (activeB) { ex.cardsB = handAdd(ex.cardsB, card); }
                else { ex.cardsA = handAdd(ex.cardsA, card); }
                val activeHand = activeB ? ex.cardsB : ex.cardsA;
                if (bjTotal(activeHand) >= 21) {
                    if (!activeB && !isNatural(ex.cardsB)) {
                        ex.flags |= 4; // advance to seat B
                    } else {
                        val (dealerHand, k2, m2) = dealerPlayPacked(beta, counter,
                            ex.dealtMask, ex.dealer);
                        counter = k2; ex.dealtMask = m2; ex.dealer = dealerHand;
                        settled = true;
                        payout = bjHandPayout(sess.stake, ex.cardsA, ex.dealer, false, 193)
                            + bjHandPayout(sess.stake, ex.cardsB, ex.dealer, false, 193);
                    }
                }
            } else if (extra.action == ACT_STAND) {
                val (dealerHand, k1, m1) = dealerPlayPacked(beta, counter,
                    ex.dealtMask, ex.dealer);
                counter = k1; ex.dealtMask = m1; ex.dealer = dealerHand;
                settled = true;
                payout = bjHandPayout(sess.stake, ex.cardsA, ex.dealer, false, 193)
                    + bjHandPayout(sess.stake, ex.cardsB, ex.dealer, false, 193);
            }
        } else if (sess.game == GAME_HOLDEM) {
            if (extra.action == ACT_DEAL) {
                var mask = ex.dealtMask;
                var hole = 0;
                var board = 0;
                var i = 0;
                while (i < 2) {
                    val (card, k1, m1) = drawRemaining(beta, counter, mask);
                    counter = k1; mask = m1; hole = handAdd(hole, card);
                    i += 1;
                }
                i = 0;
                while (i < 3) {
                    val (card, k1, m1) = drawRemaining(beta, counter, mask);
                    counter = k1; mask = m1; board = handAdd(board, card);
                    i += 1;
                }
                ex.dealtMask = mask;
                ex.cardsA = hole;
                ex.board = board;
            } else if (extra.action == ACT_CALL) {
                // turn, river, then dealer hole — only after the call
                var mask = ex.dealtMask;
                var board = ex.board;
                var dealerHole = 0;
                var i = 0;
                while (i < 2) {
                    val (card, k1, m1) = drawRemaining(beta, counter, mask);
                    counter = k1; mask = m1; board = handAdd(board, card);
                    i += 1;
                }
                i = 0;
                while (i < 2) {
                    val (card, k1, m1) = drawRemaining(beta, counter, mask);
                    counter = k1; mask = m1; dealerHole = handAdd(dealerHole, card);
                    i += 1;
                }
                ex.dealtMask = mask;
                ex.board = board;
                ex.dealer = dealerHole;
                settled = true;
                val playerSeven = combineHands(ex.cardsA, ex.board);
                val dealerSeven = combineHands(ex.dealer, ex.board);
                val you = bestHandPacked(playerSeven);
                val house = bestHandPacked(dealerSeven);
                if (!dealerQualifies(dealerSeven, house)) {
                    payout = sess.stake * 396 / 100; // ante win 1.96x + call back
                } else {
                    if (you > house) {
                        val royal = you >= 80000000000 + 1400000000;
                        payout = royal ? sess.stake * 105 : sess.stake * 596 / 100; // ante 1.96x + call win 4x
                    } else if (you == house) {
                        payout = sess.stake * 3;
                    } else {
                        payout = 0;
                    }
                }
            }
        } else if (sess.game == GAME_HEADSUP) {
            if (extra.action == ACT_DEAL) {
                val (c1, k1, m1) = drawRemaining(beta, counter, ex.dealtMask);
                val (c2, k2, m2) = drawRemaining(beta, k1, m1);
                counter = k2; ex.dealtMask = m2;
                ex.cardsA = handOf2(c1, c2);
            } else if (extra.action == ACT_CALL || extra.action == ACT_CHECK) {
                val boardCount = handCount(ex.board);
                var mask = ex.dealtMask;
                var board = ex.board;
                if (boardCount == 0) {
                    var i = 0;
                    while (i < 3) {
                        val (card, k1, m1) = drawRemaining(beta, counter, mask);
                        counter = k1; mask = m1; board = handAdd(board, card);
                        i += 1;
                    }
                    ex.dealtMask = mask;
                    ex.board = board;
                } else if (boardCount == 3) {
                    val (card, k1, m1) = drawRemaining(beta, counter, mask);
                    counter = k1; ex.dealtMask = m1;
                    ex.board = handAdd(board, card);
                } else {
                    // river + seat hole, then showdown
                    val (river, k1, m1) = drawRemaining(beta, counter, mask);
                    val (s1, k2, m2) = drawRemaining(beta, k1, m1);
                    val (s2, k3, m3) = drawRemaining(beta, k2, m2);
                    counter = k3; ex.dealtMask = m3;
                    ex.board = handAdd(board, river);
                    ex.dealer = handOf2(s1, s2);
                    settled = true;
                    val you = bestHandPacked(combineHands(ex.cardsA, ex.board));
                    val seat = bestHandPacked(combineHands(ex.dealer, ex.board));
                    if (you > seat) { payout = sess.stake * 190 / 100; } // 1.90x, 5% rake
                    else if (you == seat) { payout = sess.stake; }
                    else { payout = 0; }
                }
            }
        }

        sess.extra = ex.toCell();
        sess.extra2 = ex2.toCell();
        sess.proof = proof.toCell();
        if (settled) {
            cnt.reserved -= sess.reservedAmt;
            maps2.sessions.delete(p.player);
            v4c.sessionCount -= 1;
            val (cntA, mapsA, v4cA, deadTon, actual) = applyPayout(cnt, cfg,
                maps, v4c, p.player, sess.wagered, payout, true, queryId);
            cnt = cntA; maps = mapsA; v4c = v4cA;
            maps = recordLast(maps, p.player, queryId, beta, reveal,
                extra.playerSeed, sess.game, extra.action, sess.wagered,
                actual, actual * 100 / sess.wagered, false);
            chain = maybeActivateNext(chain, cnt.pendingCount);
            persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
            sendAttachRefund(p.player, extra.attached, deadTon, chain.refundOwed);
            return;
        }
        sess.phase = PHASE_PLAYER;
        sess.pendingQueryId = 0;
        sess.deadline = blockchain.now() + PLAYER_TTL;
        maps2.sessions.set(p.player, sess);
        chain = maybeActivateNext(chain, cnt.pendingCount);
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        sendAttachRefund(p.player, extra.attached, 0, chain.refundOwed);
        return;
    }

    // --- TimeoutSettle (0x5249530B; 0x52495306 Reclaim is an alias) ---
    // Anyone, once now > deadline. Keeper fault: single rounds and
    // sessions pay their reserved max payout (no loss split, attach
    // refunded, chain link NOT consumed). A lottery draw instead
    // reopens the round for entries (no prize invented, pot intact).
    if (op == 0x5249530B || op == 0x52495306) {
        assert (in.valueCoins >= MIN_OP_TON) throw E_TOO_LITTLE_TON;
        val queryId = body.loadUint(64);
        val found = maps.pending.get(queryId);
        assert (found.isFound) throw E_NO_PENDING;
        val p = found.loadValue();
        val extra = p.extra.load();
        assert (blockchain.now() > p.deadline) throw E_TOO_EARLY;

        val (cntU, mapsU, chainU) = unlinkPending(cnt, maps, chain, queryId, p);
        cnt = cntU;
        maps = mapsU;
        chain = chainU;

        if (extra.kind == KIND_LOTTERY) {
            chapel.lotteryState = 0; // reopen; closer may close again
            chain = maybeActivateNext(chain, cnt.pendingCount);
            persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
            sendAttachRefund(p.player, extra.attached, 0, chain.refundOwed);
            return;
        }
        if (extra.kind == KIND_SESSION) {
            val sessFound = maps2.sessions.get(p.player);
            assert (sessFound.isFound) throw E_NO_SESSION;
            val sess = sessFound.loadValue();
            assert (sess.id == extra.sessionId) throw E_NO_SESSION;
            cnt.reserved -= sess.reservedAmt;
            maps2.sessions.delete(p.player);
            v4c.sessionCount -= 1;
            val (cntA, mapsA, v4cA, deadTon, actual) = applyPayout(cnt, cfg,
                maps, v4c, p.player, sess.wagered, sess.reservedAmt,
                false, queryId);
            cnt = cntA; maps = mapsA; v4c = v4cA;
            maps = recordLast(maps, p.player, queryId, 0, 0,
                extra.playerSeed, sess.game, extra.action, sess.wagered,
                actual, actual * 100 / sess.wagered, true);
            chain = maybeActivateNext(chain, cnt.pendingCount);
            persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
            sendAttachRefund(p.player, extra.attached, deadTon, chain.refundOwed);
            return;
        }
        cnt.reserved -= extra.maxPayout;
        cnt.bank -= extra.maxPayout;
        maps = setVault(maps, p.player,
            vaultOfStorage(maps, p.player) + extra.maxPayout);
        maps = recordLast(maps, p.player, queryId, 0, 0, extra.playerSeed,
            p.game, p.choice, p.stake, extra.maxPayout,
            extra.maxPayout * 100 / p.stake, true);
        chain = maybeActivateNext(chain, cnt.pendingCount);
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        sendAttachRefund(p.player, extra.attached, 0, chain.refundOwed);
        return;
    }

    // --- Owner flushes accrued dead cut below the batch threshold ---
    if (op == 0x5249530D) {                           // FlushDead
        assert (sender == s.owner) throw E_NOT_OWNER;
        assert (in.valueCoins >= DEAD_MSG_TON) throw E_TOO_LITTLE_TON;
        assert (cfg.walletSet) throw E_WALLET_NOT_SET;
        assert (cfg.deadSet) throw E_BAD_ADDRESS;
        assert (cnt.deadPending > 0) throw E_ZERO_AMOUNT;
        val flushAmount = cnt.deadPending;
        cnt.deadPending = 0;
        cnt.burned += flushAmount;
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        sendJettonTransfer(cfg.houseJettonWallet, flushAmount,
            cfg.deadWallet, OUT_DEAD << 56, DEAD_MSG_TON, 0);
        return;
    }

    // --- Owner withdraws bank jettons (never the reserved part) ---
    if (op == 0x52495307) {
        assert (sender == s.owner) throw E_NOT_OWNER;
        assert (cfg.tokenSet) throw E_TOKEN_NOT_SET;
        assert (cfg.walletSet) throw E_WALLET_NOT_SET;
        assert (in.valueCoins >= JETTON_MSG_TON) throw E_TOO_LITTLE_TON;
        val amount = body.loadCoins();
        assert (amount > 0) throw E_ZERO_AMOUNT;
        // Pending games have first claim: bank must keep covering reserved.
        assert (amount <= cnt.bank - cnt.reserved) throw E_RESERVED;
        cnt.bank -= amount;
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        sendJettonTransfer(cfg.houseJettonWallet, amount, s.owner,
            OUT_BANK << 56, JETTON_MSG_TON, 1);
        return;
    }

    // --- Owner sweeps house TON above the reserve floor ---
    if (op == 0x52495308) {
        assert (sender == s.owner) throw E_NOT_OWNER;
        val amount = body.loadCoins();
        assert (amount > 0) throw E_ZERO_AMOUNT;
        // contract balance here includes the TON attached to this message;
        // after sending `amount` out, at least TON_RESERVE plus every
        // pending player's owed attach refund must remain.
        assert (contract.getOriginalBalance() - amount
            >= TON_RESERVE + chain.refundOwed) throw E_TON_RESERVE;
        val msg = createMessage({
            bounce: BounceMode.Only256BitsOfBody,
            value: amount,
            dest: s.owner,
        });
        msg.send(SEND_MODE_REGULAR);
        return;
    }

    // --- Owner withdraws the buyback pot (5% loss share) ---
    // Previously buybackBalance accrued with no exit at all: jettons
    // locked forever. Owner-run buyback (buy/burn off-contract) is the
    // documented process; the amount can never exceed the pot.
    if (op == 0x5249531A) {                           // OwnerWithdrawBuyback
        assert (sender == s.owner) throw E_NOT_OWNER;
        assert (cfg.walletSet) throw E_WALLET_NOT_SET;
        assert (in.valueCoins >= JETTON_MSG_TON) throw E_TOO_LITTLE_TON;
        val amount = body.loadCoins();
        assert (amount > 0) throw E_ZERO_AMOUNT;
        assert (amount <= cnt.buybackBalance) throw E_RESERVED;
        cnt.buybackBalance -= amount;
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        sendJettonTransfer(cfg.houseJettonWallet, amount, s.owner,
            OUT_BUYBACK << 56, JETTON_MSG_TON, 1);
        return;
    }

    // ===== interactive sessions (v4 games 7-11 + v5 hi-lo streak 6) =====
    // One active session per player (global). Start escrows the stake
    // (two-seat: both seats) vault -> bank and reserves the session's
    // max payout; bank must cover reserved across single rounds and
    // sessions combined. Mines needs no deal reveal (tiles are decided
    // per pick), other games queue a deal step (hi-lo deal shows the
    // first card). Optional trailing arg:uint16 = mines mine count.
    if (op == 0x5249530E) {                           // StartSession
        assert (sender != s.keeper) throw E_KEEPER_CANNOT_PLAY;
        assert (!chain.paused) throw E_PAUSED;
        assert (cnt.pendingCount < MAX_PENDING) throw E_QUEUE_FULL;
        assert (v4c.sessionCount < MAX_SESSIONS) throw E_TOO_MANY_SESSIONS;
        assert (cfg.tokenSet) throw E_TOKEN_NOT_SET;
        assert (cfg.walletSet) throw E_WALLET_NOT_SET;
        assert (in.valueCoins >= MIN_PLAY_TON) throw E_TOO_LITTLE_TON;
        val game = body.loadUint(8);
        val stake = body.loadCoins();
        val playerSeed = body.loadUint(256);
        var startArg = 0;
        if (body.remainingBitsCount() >= 16) { startArg = body.loadUint(16); }
        assert (game == GAME_HILO
            || (game >= GAME_MINES && game <= GAME_TWOSEAT)) throw E_BAD_GAME;
        assert (validSessionStake(game, stake)) throw E_BAD_STAKE;
        // mines arg = mine count (absent/0 = 3, the v4 default);
        // every other game must send arg 0/absent
        var mineCount = 0;
        if (game == GAME_MINES) {
            mineCount = startArg == 0 ? 3 : startArg;
            assert (validMineCount(mineCount)) throw E_BAD_CHOICE;
        } else {
            assert (startArg == 0) throw E_BAD_CHOICE;
        }
        assert (!maps2.sessions.get(sender).isFound) throw E_SESSION_ACTIVE;
        val escrow = sessionEscrow(game, stake);
        val reserve = sessionReserve(game, stake, mineCount);
        val bal = vaultOfStorage(maps, sender);
        assert (bal >= escrow) throw E_INSUFFICIENT_VAULT;
        assert (cnt.bank + escrow >= cnt.reserved + reserve) throw E_BANK_TOO_LOW;
        // Mines queues no deal reveal, but still requires an unreserved
        // link so the first pick can always be queued.
        assert (chain.active && chain.revealsLeft > cnt.pendingCount)
            throw E_NO_CHAIN;
        maps = setVault(maps, sender, bal - escrow);
        cnt.bank += escrow;
        cnt.reserved += reserve;
        v4c.sessionNonce += 1;
        v4c.sessionCount += 1;
        var sess = Session {
            id: v4c.sessionNonce,
            game: game,
            phase: PHASE_PLAYER,
            stake: stake,
            wagered: escrow,
            reservedAmt: reserve,
            step: 0,
            deadline: blockchain.now() + PLAYER_TTL,
            pendingQueryId: 0,
            extra: SessionExtra {
                dealtMask: 0, cardsA: 0, cardsB: 0, dealer: 0, board: 0,
                flags: 0, openedMask: 0, safeCount: 0,
            }.toCell(),
            proof: SessionProof {
                playerSeed: playerSeed, lastBeta: 0, lastReveal: 0,
            }.toCell(),
            extra2: SessionExtra2 {
                mineCount: mineCount,
                hiloMultScaled: game == GAME_HILO ? HILO_MULT_START : 0,
                hiloHits: 0,
            }.toCell(),
        };
        if (game == GAME_MINES) {
            maps2.sessions.set(sender, sess);
            persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
            sendAttachRefund(sender, in.valueCoins, 0, chain.refundOwed);
            return;
        }
        sess.step = 1;
        sess.phase = PHASE_REVEAL;
        val (cntQ, mapsQ, chainQ, queryId) = enqueuePending(cnt, maps, chain, sender,
            stake, game, ACT_DEAL, 0, playerSeed, in.valueCoins, reserve,
            KIND_SESSION, sess.id, ACT_DEAL, 0);
        cnt = cntQ;
        maps = mapsQ;
        chain = chainQ;
        sess.pendingQueryId = queryId;
        maps2.sessions.set(sender, sess);
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    // Session action. Reveal-needing actions queue one FIFO reveal
    // (fresh playerSeed binds the step); fold/cashout/advance settle
    // or move on immediately and refund the attach excess at once.
    if (op == 0x5249530F) {                           // SessionAction
        assert (in.valueCoins >= MIN_PLAY_TON) throw E_TOO_LITTLE_TON;
        val action = body.loadUint(8);
        val arg = body.loadUint(16);
        val playerSeed = body.loadUint(256);
        val sessFound = maps2.sessions.get(sender);
        assert (sessFound.isFound) throw E_NO_SESSION;
        var sess = sessFound.loadValue();
        assert (sess.phase == PHASE_PLAYER) throw E_SESSION_WAITING;
        var ex = sess.extra.load();
        val ex2 = sess.extra2.load();
        val activeB = (ex.flags & 4) != 0;
        val isSplit = (ex.flags & 2) != 0;

        // --- immediate settlements / advances (no reveal) ---
        if ((sess.game == GAME_MINES || sess.game == GAME_HILO)
                && action == ACT_CASHOUT) {
            var payout: coins = 0;
            if (sess.game == GAME_MINES) {
                assert (ex.safeCount > 0) throw E_BAD_ACTION;
                payout = minesCashout(sess.stake, ex.safeCount, ex2.mineCount);
            } else {
                assert (ex2.hiloHits > 0) throw E_BAD_ACTION;
                payout = hiloCashout(sess.stake, ex2.hiloMultScaled);
            }
            cnt.reserved -= sess.reservedAmt;
            maps2.sessions.delete(sender);
            v4c.sessionCount -= 1;
            val proof = sess.proof.load();
            val (cntA, mapsA, v4cA, deadTon, actual) = applyPayout(cnt, cfg,
                maps, v4c, sender, sess.wagered, payout, true, 0);
            cnt = cntA; maps = mapsA; v4c = v4cA;
            maps = recordLast(maps, sender, 0, proof.lastBeta,
                proof.lastReveal, proof.playerSeed, sess.game, action,
                sess.wagered, actual, actual * 100 / sess.wagered, false);
            persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
            sendAttachRefund(sender, in.valueCoins, deadTon, chain.refundOwed);
            return;
        }
        if ((sess.game == GAME_HOLDEM || sess.game == GAME_HEADSUP)
            && action == ACT_FOLD) {
            cnt.reserved -= sess.reservedAmt;
            maps2.sessions.delete(sender);
            v4c.sessionCount -= 1;
            val proof = sess.proof.load();
            val (cntA, mapsA, v4cA, deadTon, actual) = applyPayout(cnt, cfg,
                maps, v4c, sender, sess.wagered, 0, true, 0);
            cnt = cntA; maps = mapsA; v4c = v4cA;
            maps = recordLast(maps, sender, 0, proof.lastBeta,
                proof.lastReveal, proof.playerSeed, sess.game, action,
                sess.wagered, actual, 0, false);
            persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
            sendAttachRefund(sender, in.valueCoins, deadTon, chain.refundOwed);
            return;
        }
        if (action == ACT_STAND && sess.game == GAME_BLACKJACK
            && isSplit && !activeB) {
            ex.flags |= 4;
            sess.extra = ex.toCell();
            sess.deadline = blockchain.now() + PLAYER_TTL;
            maps2.sessions.set(sender, sess);
            persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
            sendAttachRefund(sender, in.valueCoins, 0, chain.refundOwed);
            return;
        }
        if (action == ACT_STAND && sess.game == GAME_TWOSEAT && !activeB
            && !isNatural(ex.cardsB)) {
            ex.flags |= 4;
            sess.extra = ex.toCell();
            sess.deadline = blockchain.now() + PLAYER_TTL;
            maps2.sessions.set(sender, sess);
            persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
            sendAttachRefund(sender, in.valueCoins, 0, chain.refundOwed);
            return;
        }

        // Reveal-needing actions queue a new reveal against the chain:
        // refused while paused (cashout/fold/stand-advance above still work).
        // Queue cap applies here too: this was the one enqueue path with
        // no MAX_PENDING check, so session actions could flood past 512.
        assert (!chain.paused) throw E_PAUSED;
        assert (cnt.pendingCount < MAX_PENDING) throw E_QUEUE_FULL;
        // --- validate reveal-needing actions + extra escrows ---
        var extraEscrow: coins = 0;
        if (sess.game == GAME_HILO) {
            assert (action == ACT_HIGHER || action == ACT_LOWER)
                throw E_BAD_ACTION;
        } else if (sess.game == GAME_MINES) {
            assert (action == ACT_PICK) throw E_BAD_ACTION;
            assert (arg < 25) throw E_BAD_ACTION;
            assert ((ex.openedMask & (1 << arg)) == 0) throw E_BAD_ACTION;
        } else if (sess.game == GAME_BLACKJACK) {
            if (action == ACT_HIT || action == ACT_STAND) {
                // always legal on the active hand
            } else if (action == ACT_DOUBLE) {
                assert (!isSplit && canDoubleHand(ex.cardsA)) throw E_BAD_ACTION;
                extraEscrow = sess.stake;
            } else if (action == ACT_SPLIT) {
                assert (!isSplit && handCount(ex.cardsA) == 2
                    && handCard(ex.cardsA, 0) % 13 == handCard(ex.cardsA, 1) % 13)
                    throw E_BAD_ACTION;
                extraEscrow = sess.stake;
            } else {
                assert (false) throw E_BAD_ACTION;
            }
        } else if (sess.game == GAME_TWOSEAT) {
            assert (action == ACT_HIT || action == ACT_STAND) throw E_BAD_ACTION;
        } else if (sess.game == GAME_HOLDEM) {
            assert (action == ACT_CALL) throw E_BAD_ACTION;
            assert ((ex.flags & 8) == 0) throw E_BAD_ACTION;
            extraEscrow = sess.stake * 2;
        } else if (sess.game == GAME_HEADSUP) {
            assert (action == ACT_CALL || action == ACT_CHECK) throw E_BAD_ACTION;
        }
        assert (chain.active && chain.revealsLeft > cnt.pendingCount)
            throw E_NO_CHAIN;
        if (extraEscrow > 0) {
            val bal = vaultOfStorage(maps, sender);
            assert (bal >= extraEscrow) throw E_INSUFFICIENT_VAULT;
            maps = setVault(maps, sender, bal - extraEscrow);
            cnt.bank += extraEscrow;
            sess.wagered += extraEscrow;
            if (action == ACT_DOUBLE) { ex.flags |= 1; }
            if (action == ACT_SPLIT) { ex.flags |= 2; }
            if (action == ACT_CALL && sess.game == GAME_HOLDEM) { ex.flags |= 8; }
            sess.extra = ex.toCell();
        }
        sess.step += 1;
        sess.phase = PHASE_REVEAL;
        val (cntQ, mapsQ, chainQ, queryId) = enqueuePending(cnt, maps, chain, sender,
            sess.stake, sess.game, action, 0, playerSeed, in.valueCoins,
            sess.reservedAmt, KIND_SESSION, sess.id, action, arg);
        cnt = cntQ;
        maps = mapsQ;
        chain = chainQ;
        sess.pendingQueryId = queryId;
        maps2.sessions.set(sender, sess);
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    // Anyone closes an abandoned session after the player deadline:
    // mines / hi-lo streak pay their accrued cash-out (hi-lo needs
    // >=1 hit, else 0), other games forfeit the wager (loss split
    // applies). Awaiting-reveal sessions use TimeoutSettle.
    if (op == 0x52495310) {                           // CloseAbandoned
        assert (in.valueCoins >= MIN_OP_TON) throw E_TOO_LITTLE_TON;
        val player = body.loadAddress();
        val sessFound = maps2.sessions.get(player);
        assert (sessFound.isFound) throw E_NO_SESSION;
        val sess = sessFound.loadValue();
        assert (sess.phase == PHASE_PLAYER) throw E_SESSION_WAITING;
        assert (blockchain.now() > sess.deadline) throw E_NOT_ABANDONED;
        val ex = sess.extra.load();
        val ex2 = sess.extra2.load();
        var payout: coins = 0;
        if (sess.game == GAME_MINES) {
            payout = minesCashout(sess.stake, ex.safeCount, ex2.mineCount);
        } else if (sess.game == GAME_HILO && ex2.hiloHits > 0) {
            payout = hiloCashout(sess.stake, ex2.hiloMultScaled);
        }
        // A zero-payout close forfeits the wager. That is only fair if
        // the player could have acted: while paused, chainless, or
        // link-starved, reveal-needing actions refuse, so forfeiting
        // would punish the player for house/keeper downtime. Positive
        // cash-out closes always go through.
        if (payout == 0) {
            assert (!chain.paused) throw E_PAUSED;
            assert (chain.active && chain.revealsLeft > cnt.pendingCount)
                throw E_NO_CHAIN;
        }
        cnt.reserved -= sess.reservedAmt;
        maps2.sessions.delete(player);
        v4c.sessionCount -= 1;
        val proof = sess.proof.load();
        val (cntA, mapsA, v4cA, deadTon, actual) = applyPayout(cnt, cfg,
            maps, v4c, player, sess.wagered, payout, true, 0);
        cnt = cntA; maps = mapsA; v4c = v4cA;
        maps = recordLast(maps, player, 0, proof.lastBeta, proof.lastReveal,
            proof.playerSeed, sess.game, 0, sess.wagered, actual,
            actual * 100 / sess.wagered, false);
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    // ===== v4: locks + pilgrimage =====
    // Principal moves vault -> lockedTotal and returns to the vault at
    // maturity. No early unlock. Stake locks earn stakerPot share by
    // weighted amount; pilgrimage locks credit faith at start.
    if (op == 0x52495311 || op == 0x52495312) {       // Lock / Pilgrimage
        assert (in.valueCoins >= MIN_OP_TON) throw E_TOO_LITTLE_TON;
        val amount = body.loadCoins();
        val days = body.loadUint(16);
        val isPilgrimage = op == 0x52495312;
        // 1-raw-unit locks were free dict spam renting against house TON.
        assert (amount >= MIN_STAKE) throw E_ZERO_AMOUNT;
        assert (weightX100ForDays(days) > 0) throw E_BAD_TERM;
        if (isPilgrimage) {
            assert (amount >= PILGRIMAGE_MIN) throw E_PILGRIMAGE_MIN;
        }
        val bal = vaultOfStorage(maps, sender);
        assert (bal >= amount) throw E_INSUFFICIENT_VAULT;
        maps = setVault(maps, sender, bal - amount);
        v4c.lockedTotal += amount;
        v4c.lockNonce += 1;
        val lockId = v4c.lockNonce;
        val weightX100 = isPilgrimage ? 0 : weightX100ForDays(days);
        val faith = isPilgrimage
            ? amount * faithPerMillionForDays(days) / PILGRIMAGE_MIN : 0;
        val headFound = maps2.lockHeads.get(sender);
        var head = headFound.isFound ? headFound.loadValue()
            : LockHead { head: 0, tail: 0, count: 0, totalLocked: 0 };
        assert (head.count < MAX_LOCKS_PER_OWNER) throw E_TOO_MANY_LOCKS;
        maps2.locks.set(lockId, Lock {
            owner: sender,
            amount: amount,
            kind: isPilgrimage ? 1 : 0,
            days: days,
            weightX100: weightX100,
            faith: faith,
            start: blockchain.now(),
            unlock: blockchain.now() + days * DAY_SECONDS,
            prev: head.tail,
            next: 0,
        });
        if (head.tail != 0) {
            val tailFound = maps2.locks.get(head.tail);
            if (tailFound.isFound) {
                var tailLock = tailFound.loadValue();
                tailLock.next = lockId;
                maps2.locks.set(head.tail, tailLock);
            }
        } else {
            head.head = lockId;
        }
        head.tail = lockId;
        head.count += 1;
        head.totalLocked += amount;
        maps2.lockHeads.set(sender, head);
        if (isPilgrimage) {
            if (faith > 0) {
                val faithFound = maps3.faith.get(sender);
                val have: int = faithFound.isFound ? faithFound.loadValue() : 0;
                maps3.faith.set(sender, have + faith);
            }
        } else {
            val (maps2b, acct0) = settleStakeAcct(maps2, v4c, sender);
            maps2 = maps2b;
            var acct = acct0;
            val weightedAdd = amount * weightX100 / 100;
            acct.weighted += weightedAdd;
            v4c.totalWeighted += weightedAdd;
            acct.rewardDebt = acct.weighted * v4c.rewardPerWeight / REWARD_SCALE;
            maps2.stakeAccts.set(sender, acct);
        }
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }
    if (op == 0x52495313) {                           // Unlock
        assert (in.valueCoins >= MIN_OP_TON) throw E_TOO_LITTLE_TON;
        val lockId = body.loadUint(64);
        val lockFound = maps2.locks.get(lockId);
        assert (lockFound.isFound) throw E_LOCK_NOT_FOUND;
        val lock = lockFound.loadValue();
        assert (lock.owner == sender) throw E_NOT_LOCK_OWNER;
        assert (blockchain.now() >= lock.unlock) throw E_LOCK_NOT_MATURE;
        maps2.locks.delete(lockId);
        if (lock.prev != 0) {
            val prevFound = maps2.locks.get(lock.prev);
            if (prevFound.isFound) {
                var prevLock = prevFound.loadValue();
                prevLock.next = lock.next;
                maps2.locks.set(lock.prev, prevLock);
            }
        }
        if (lock.next != 0) {
            val nextFound = maps2.locks.get(lock.next);
            if (nextFound.isFound) {
                var nextLock = nextFound.loadValue();
                nextLock.prev = lock.prev;
                maps2.locks.set(lock.next, nextLock);
            }
        }
        val headFound = maps2.lockHeads.get(sender);
        if (headFound.isFound) {
            var head = headFound.loadValue();
            if (head.head == lockId) { head.head = lock.next; }
            if (head.tail == lockId) { head.tail = lock.prev; }
            head.count -= 1;
            head.totalLocked -= lock.amount;
            maps2.lockHeads.set(sender, head);
        }
        v4c.lockedTotal -= lock.amount;
        maps = setVault(maps, sender, vaultOfStorage(maps, sender) + lock.amount);
        if (lock.kind == 0) {
            val (maps2b, acct0) = settleStakeAcct(maps2, v4c, sender);
            maps2 = maps2b;
            var acct = acct0;
            val weightedSub = lock.amount * lock.weightX100 / 100;
            acct.weighted -= weightedSub;
            v4c.totalWeighted -= weightedSub;
            acct.rewardDebt = acct.weighted * v4c.rewardPerWeight / REWARD_SCALE;
            maps2.stakeAccts.set(sender, acct);
        }
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }
    if (op == 0x52495314) {                           // ClaimStakerRewards
        assert (in.valueCoins >= MIN_OP_TON) throw E_TOO_LITTLE_TON;
        val (maps2b, acct0) = settleStakeAcct(maps2, v4c, sender);
        maps2 = maps2b;
        var acct = acct0;
        val amount = acct.claimableStored;
        assert (amount > 0) throw E_NO_REWARDS;
        acct.claimableStored = 0;
        maps2.stakeAccts.set(sender, acct);
        cnt.stakerPot -= amount;
        maps = setVault(maps, sender, vaultOfStorage(maps, sender) + amount);
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }
    if (op == 0x52495315) {                           // DistributeStakerPot
        assert (in.valueCoins >= MIN_OP_TON) throw E_TOO_LITTLE_TON;
        assert (v4c.stakerUndistributed > 0 && v4c.totalWeighted > 0)
            throw E_NO_REWARDS;
        v4c.rewardPerWeight += v4c.stakerUndistributed * REWARD_SCALE
            / v4c.totalWeighted;
        v4c.stakerUndistributed = 0;
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    // ===== v4: Chapel — tithe + holy lottery =====
    if (op == 0x52495316) {                           // Tithe
        assert (in.valueCoins >= MIN_OP_TON) throw E_TOO_LITTLE_TON;
        val paidScrolls = body.loadUint(64);
        assert (paidScrolls >= 5 && paidScrolls <= 1000000) throw E_BAD_MODE;
        val cost = paidScrolls * SCROLL_PRICE;
        val bal = vaultOfStorage(maps, sender);
        assert (bal >= cost) throw E_INSUFFICIENT_VAULT;
        maps = setVault(maps, sender, bal - cost);
        chapel.lotteryPot += cost;
        val scrollFound = maps3.scrolls.get(sender);
        val have: int = scrollFound.isFound ? scrollFound.loadValue() : 0;
        maps3.scrolls.set(sender, have + titheScrollsFor(paidScrolls));
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }
    if (op == 0x52495317) {                           // LotteryEnter
        // No player seed in the draw: whoever knows the next link can
        // compute the winner for any entry size. Keeper wallet barred.
        assert (sender != s.keeper) throw E_KEEPER_CANNOT_PLAY;
        assert (!chain.paused) throw E_PAUSED;
        assert (in.valueCoins >= MIN_OP_TON) throw E_TOO_LITTLE_TON;
        val scrolls = body.loadUint(64);
        val mode = body.loadUint(8);
        assert (scrolls > 0) throw E_ZERO_AMOUNT;
        assert (mode <= 3) throw E_BAD_MODE;
        assert (chapel.lotteryState == 0) throw E_LOTTERY_CLOSED;
        assert (chapel.lotteryEntryCount < LOTTERY_ENTRY_CAP)
            throw E_TOO_MANY_ENTRIES;
        assert (scrolls <= 0xFFFFFFFFFFFFFFFF - chapel.lotteryTotalScrolls)
            throw E_BAD_MODE;
        if (mode == 0 || mode == 1) {
            val cost = scrolls * SCROLL_PRICE;
            val bal = vaultOfStorage(maps, sender);
            assert (bal >= cost) throw E_INSUFFICIENT_VAULT;
            maps = setVault(maps, sender, bal - cost);
            if (mode == 0) {
                chapel.lotteryPot += cost;      // paying fills the pot
            } else {
                cnt.deadPending += cost;        // burning still counts
            }
        } else if (mode == 2) {
            val faithFound = maps3.faith.get(sender);
            val have: int = faithFound.isFound ? faithFound.loadValue() : 0;
            assert (have >= scrolls) throw E_INSUFFICIENT_FAITH;
            if (have == scrolls) { maps3.faith.delete(sender); }
            else { maps3.faith.set(sender, have - scrolls); }
        } else {
            val scrollFound = maps3.scrolls.get(sender);
            val have: int = scrollFound.isFound ? scrollFound.loadValue() : 0;
            assert (have >= scrolls) throw E_INSUFFICIENT_SCROLLS;
            if (have == scrolls) { maps3.scrolls.delete(sender); }
            else { maps3.scrolls.set(sender, have - scrolls); }
        }
        // Entries no longer merge: each enter is its own entry with a
        // prefix total (cumScrolls) so the draw binary-searches instead
        // of scanning. The cap is entries per round (not distinct
        // players). Per-player round total lives in lotteryEntryOf.
        chapel.lotteryEntryNonce += 1;
        val entryId = chapel.lotteryEntryNonce;
        chapel.lotteryTotalScrolls += scrolls;
        maps3.lotteryEntries.set(entryId, LotteryEntry {
            player: sender,
            round: chapel.lotteryRound,
            scrolls: scrolls,
            prev: chapel.lotteryTail,
            next: 0,
            cumScrolls: chapel.lotteryTotalScrolls,
        });
        if (chapel.lotteryTail != 0) {
            val tailFound = maps3.lotteryEntries.get(chapel.lotteryTail);
            if (tailFound.isFound) {
                var tailEntry = tailFound.loadValue();
                tailEntry.next = entryId;
                maps3.lotteryEntries.set(chapel.lotteryTail, tailEntry);
            }
        } else {
            chapel.lotteryHead = entryId;
        }
        chapel.lotteryTail = entryId;
        chapel.lotteryEntryCount += 1;
        val mineFound = maps3.lotteryEntryOf.get(sender);
        var myScrolls = scrolls;
        if (mineFound.isFound) {
            val mine = mineFound.loadValue();
            if (mine.round == chapel.lotteryRound) {
                myScrolls += mine.scrolls;
            }
        }
        maps3.lotteryEntryOf.set(sender, LotteryMine {
            entryId: entryId, round: chapel.lotteryRound,
            scrolls: myScrolls,
        });
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }
    if (op == 0x52495318) {                           // CloseLottery
        // Owner only (not keeper): the keeper knows the draw link, so a
        // compromised keeper must not choose the close moment / total.
        assert (sender == s.owner) throw E_NOT_OWNER;
        assert (!chain.paused) throw E_PAUSED;
        assert (cnt.pendingCount < MAX_PENDING) throw E_QUEUE_FULL;
        assert (in.valueCoins >= MIN_PLAY_TON) throw E_TOO_LITTLE_TON;
        assert (chapel.lotteryState == 0) throw E_LOTTERY_CLOSED;
        assert (chapel.lotteryTotalScrolls > 0) throw E_NO_ENTRIES;
        assert (chain.active && chain.revealsLeft > cnt.pendingCount)
            throw E_NO_CHAIN;
        chapel.lotteryState = 1;
        chapel.lotteryCloseTime = blockchain.now();
        val (cntQ, mapsQ, chainQ, queryId) = enqueuePending(cnt, maps, chain, sender,
            0, 0, 0, 0, 0, in.valueCoins, 0, KIND_LOTTERY, 0, 0, 0);
        cnt = cntQ;
        maps = mapsQ;
        chain = chainQ;
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    if (op == 0x5249531B) {                           // CleanupLottery
        // Delete old-round lottery entries in batches so the entries
        // dict does not rent against house TON forever. Current-round
        // entries are never touched. Caller pays the attach.
        assert (in.valueCoins >= MIN_OP_TON) throw E_TOO_LITTLE_TON;
        val fromId = body.loadUint(64);
        val count = body.loadUint(16);
        assert (count > 0 && count <= 128) throw E_BAD_MODE;
        var id = fromId;
        var left = count;
        while (left > 0) {
            val ef = maps3.lotteryEntries.get(id);
            if (ef.isFound && ef.loadValue().round < chapel.lotteryRound) {
                maps3.lotteryEntries.delete(id);
            }
            id += 1;
            left -= 1;
        }
        persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
        return;
    }

    assert (false) throw 0xFFFF;                      // unknown opcode
}

fun onBouncedMessage(in: InMessageBounced) {
    // Outbound jetton transfers use rich bounce: the original body
    // (amount, destination, kind in queryId's top byte) comes back, so
    // a rejected transfer recredits exactly what was debited. Only a
    // bounce from the house jetton wallet is honoured; a bounced flag
    // cannot be forged by a normal message. Anything unparseable is
    // ignored (never throw here: the TON already came back).
    var s = lazy HouseStorage.load();
    var cfg = s.config.load();
    if (!cfg.walletSet || in.senderAddress != cfg.houseJettonWallet) {
        return;
    }
    var body = in.bouncedBody;
    if (body.remainingBitsCount() < 32) { return; }
    if (body.loadUint(32) != 0xfffffffe) { return; } // rich bounce only
    if (body.remainingRefsCount() < 1) { return; }
    var orig = body.loadRef().beginParse();
    if (orig.remainingBitsCount() < 96) { return; }
    if (orig.loadUint(32) != 0x0f8a7ea5) { return; } // jetton transfer
    val queryId = orig.loadUint(64);
    val kind = queryId >> 56;
    val amount = orig.loadCoins();
    val dest = orig.loadAddress();
    if (amount == 0) { return; }
    var cnt = s.counters.load();
    var maps = s.maps.load();
    var chain = s.chain.load();
    var v4 = chain.v4.load();
    var v4c = v4.counters.load();
    var chapel = v4.chapel.load();
    var maps2 = v4.maps2.load();
    var maps3 = v4.maps3.load();
    if (kind == OUT_VAULT) {
        maps = setVault(maps, dest, vaultOfStorage(maps, dest) + amount);
    } else if (kind == OUT_BANK) {
        cnt.bank += amount;
    } else if (kind == OUT_DEAD) {
        cnt.deadPending += amount;
        cnt.burned = cnt.burned >= amount ? cnt.burned - amount : 0;
    } else if (kind == OUT_BUYBACK) {
        cnt.buybackBalance += amount;
    } else {
        return;
    }
    persist(s, cfg, cnt, maps, chain, v4c, chapel, maps2, maps3);
}

// ===== Getters =====
get fun owner(): address { return HouseStorage.load().owner; }
get fun keeper(): address { return HouseStorage.load().keeper; }
get fun chainCommitment(): uint256 {
    return HouseStorage.load().chain.load().commitment;
}
get fun revealsLeft(): uint32 {
    return HouseStorage.load().chain.load().revealsLeft;
}
get fun nextChainSet(): bool {
    return HouseStorage.load().chain.load().nextSet;
}
get fun paused(): bool {
    return HouseStorage.load().chain.load().paused;
}
// (active, commitment, revealsLeft, totalReveals,
//  nextSet, nextCommitment, nextReveals, pendingCount, headNonce)
get fun chainData(): (bool, uint256, uint32, uint32, bool, uint256, uint32, uint32, uint64, bool) {
    val s = HouseStorage.load();
    val chain = s.chain.load();
    val cnt = s.counters.load();
    return (chain.active, chain.commitment, chain.revealsLeft,
        chain.totalReveals, chain.nextSet, chain.nextCommitment,
        chain.nextReveals, cnt.pendingCount, cnt.headNonce, chain.paused);
}
get fun token(): (bool, address?) {
    val cfg = HouseStorage.load().config.load();
    return (cfg.tokenSet, cfg.tokenSet ? cfg.jettonMaster : null);
}
get fun houseJettonWallet(): (bool, address?) {
    val cfg = HouseStorage.load().config.load();
    return (cfg.walletSet, cfg.walletSet ? cfg.houseJettonWallet : null);
}
get fun deadWallet(): (bool, address?) {
    val cfg = HouseStorage.load().config.load();
    return (cfg.deadSet, cfg.deadSet ? cfg.deadWallet : null);
}
get fun bank(): coins { return HouseStorage.load().counters.load().bank; }
get fun burned(): coins { return HouseStorage.load().counters.load().burned; }
get fun deadPending(): coins { return HouseStorage.load().counters.load().deadPending; }
get fun nonce(): uint64 { return HouseStorage.load().counters.load().nonce; }
get fun stakerPot(): coins { return HouseStorage.load().counters.load().stakerPot; }
get fun buybackBalance(): coins { return HouseStorage.load().counters.load().buybackBalance; }
get fun reserved(): coins { return HouseStorage.load().counters.load().reserved; }
get fun pendingCount(): uint32 { return HouseStorage.load().counters.load().pendingCount; }
get fun refundOwed(): coins { return HouseStorage.load().chain.load().refundOwed; }
get fun vaultOf(who: address): coins {
    return vaultOfStorage(HouseStorage.load().maps.load(), who);
}
// (found, player, stake, game, choice, deadline, playerSeed, attached,
//  maxPayout, linkIndex, kind, sessionId, action, arg) — v4 appends
//  kind/sessionId/action/arg after the v3 fields.
get fun pendingOf(queryId: uint64): (bool, address?, coins, uint8, uint16, uint64, uint256, coins, coins, uint32, uint8, uint64, uint8, uint16) {
    val maps = HouseStorage.load().maps.load();
    val r = maps.pending.get(queryId);
    if (!r.isFound) {
        return (false, null, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    }
    val p = r.loadValue();
    val extra = p.extra.load();
    return (true, p.player, p.stake, p.game, p.choice, p.deadline,
        extra.playerSeed, extra.attached, extra.maxPayout, extra.linkIndex,
        extra.kind, extra.sessionId, extra.action, extra.arg);
}
// (found, queryId, beta, reveal, playerSeed, game, choice, stake,
//  payout, multX100, timedOut) — beta/reveal are 0 on timeout; anyone
// can recompute beta from (reveal, playerSeed, player, queryId, game,
// choice) with the documented beta cell layout.
get fun lastOf(who: address): (bool, uint64, uint256, uint256, uint256, uint8, uint16, coins, coins, uint64, bool) {
    val maps = HouseStorage.load().maps.load();
    val r = maps.lastSettlement.get(who);
    if (!r.isFound) {
        return (false, 0, 0, 0, 0, 0, 0, 0, 0, 0, false);
    }
    val l = r.loadValue();
    val proof = l.proof.load();
    return (true, l.queryId, proof.beta, proof.reveal, proof.playerSeed,
        l.game, l.choice, l.stake, l.payout, l.multX100, l.timedOut);
}
// houseData stack order (frontend MUST read in exactly this order):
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
// v4 appends (v3 order above is unchanged):
//  23 sessionCount:uint32      27 lotteryPot:coins
//  24 lockedTotal:coins        28 lotteryRound:uint64
//  25 totalWeighted:coins      29 lotteryState:uint8 (0 open, 1 draw queued)
//  26 stakerUndistributed:coins 30 lotteryTotalScrolls:uint64
get fun houseData(): (address, address, bool, address?, bool, address?, bool, address?, coins, coins, uint64, coins, coins, coins, coins, bool, uint256, uint32, bool, uint256, uint32, uint32, uint64, uint32, coins, coins, coins, coins, uint64, uint8, uint64, bool) {
    val s = HouseStorage.load();
    val cfg = s.config.load();
    val cnt = s.counters.load();
    val chain = s.chain.load();
    val v4 = chain.v4.load();
    val v4c = v4.counters.load();
    val chapel = v4.chapel.load();
    return (s.owner, s.keeper, cfg.tokenSet,
        cfg.tokenSet ? cfg.jettonMaster : null,
        cfg.walletSet, cfg.walletSet ? cfg.houseJettonWallet : null,
        cfg.deadSet, cfg.deadSet ? cfg.deadWallet : null,
        cnt.bank, cnt.burned, cnt.nonce, cnt.stakerPot, cnt.buybackBalance,
        cnt.reserved, cnt.deadPending,
        chain.active, chain.commitment, chain.revealsLeft,
        chain.nextSet, chain.nextCommitment, chain.nextReveals,
        cnt.pendingCount, cnt.headNonce,
        v4c.sessionCount, v4c.lockedTotal, v4c.totalWeighted,
        v4c.stakerUndistributed, chapel.lotteryPot, chapel.lotteryRound,
        chapel.lotteryState, chapel.lotteryTotalScrolls, chain.paused);
}

// ===== v4 getters =====
fun loadV4Parts(): (V4Counters, Chapel, Maps2, Maps3) {
    val v4 = HouseStorage.load().chain.load().v4.load();
    return (v4.counters.load(), v4.chapel.load(), v4.maps2.load(),
        v4.maps3.load());
}
get fun activeSessionCount(): uint32 {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    return v4c.sessionCount;
}
get fun lockedTotal(): coins {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    return v4c.lockedTotal;
}
get fun totalWeighted(): coins {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    return v4c.totalWeighted;
}
get fun rewardPerWeight(): uint256 {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    return v4c.rewardPerWeight;
}
get fun stakerUndistributed(): coins {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    return v4c.stakerUndistributed;
}
// sessionOf(player) -> (found, sessionId, game, phase, stake, wagered,
//  reservedAmt, step, deadline, pendingQueryId, dealtMask, cardsA,
//  cardsB, dealer, board, flags, openedMask, safeCount, playerSeed,
//  lastBeta, lastReveal, mineCount, hiloMultScaled, hiloHits).
//  v5 appends mineCount (mines, else 0), hiloMultScaled (hi-lo streak
//  cumulative multiplier x1e18 as uint128, starts 0.95e18, else 0) and hiloHits.
//  Packed hands: count bits 0..3, card i in 6 bits at 4+6*i; card
//  rank = card % 13 (0=A..12=K), suit = card/13. Hi-lo current card is
//  cardsA (one card). flags: bit0 doubled, bit1 split, bit2 active
//  hand B, bit3 called.
get fun sessionOf(who: address): (bool, uint64, uint8, uint8, coins, coins, coins, uint32, uint64, uint64, uint64, uint128, uint128, uint128, uint128, uint32, uint32, uint8, uint256, uint256, uint256, uint8, uint128, uint8) {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    val r = maps2.sessions.get(who);
    if (!r.isFound) {
        return (false, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    }
    val sess = r.loadValue();
    val ex = sess.extra.load();
    val ex2 = sess.extra2.load();
    val proof = sess.proof.load();
    return (true, sess.id, sess.game, sess.phase, sess.stake, sess.wagered,
        sess.reservedAmt, sess.step, sess.deadline, sess.pendingQueryId,
        ex.dealtMask, ex.cardsA, ex.cardsB, ex.dealer, ex.board, ex.flags,
        ex.openedMask, ex.safeCount, proof.playerSeed, proof.lastBeta,
        proof.lastReveal, ex2.mineCount, ex2.hiloMultScaled, ex2.hiloHits);
}
// locksOf(player) -> (count, headLockId, tailLockId, totalLocked);
// walk lockOf(id).next from head to enumerate (0 = end).
get fun locksOf(who: address): (uint32, uint64, uint64, coins) {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    val r = maps2.lockHeads.get(who);
    if (!r.isFound) { return (0, 0, 0, 0); }
    val head = r.loadValue();
    return (head.count, head.head, head.tail, head.totalLocked);
}
// lockOf(id) -> (found, owner, amount, kind, days, weightX100, faith,
//  start, unlock, prev, next); kind 0 stake, 1 pilgrimage.
get fun lockOf(lockId: uint64): (bool, address?, coins, uint8, uint16, uint16, uint64, uint64, uint64, uint64, uint64) {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    val r = maps2.locks.get(lockId);
    if (!r.isFound) { return (false, null, 0, 0, 0, 0, 0, 0, 0, 0, 0); }
    val lock = r.loadValue();
    return (true, lock.owner, lock.amount, lock.kind, lock.days,
        lock.weightX100, lock.faith, lock.start, lock.unlock, lock.prev,
        lock.next);
}
get fun faithOf(who: address): uint64 {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    val r = maps3.faith.get(who);
    if (!r.isFound) { return 0; }
    return r.loadValue();
}
get fun scrollsOf(who: address): uint64 {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    val r = maps3.scrolls.get(who);
    if (!r.isFound) { return 0; }
    return r.loadValue();
}
get fun claimableOf(who: address): coins {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    return claimableOfStorage(maps2, v4c, who);
}
// stakeOf(player) -> (weighted, claimable, rewardDebt)
get fun stakeOf(who: address): (coins, coins, coins) {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    val acct = stakeAcctOf(maps2, who);
    return (acct.weighted, claimableOfStorage(maps2, v4c, who),
        acct.rewardDebt);
}
// lotteryData() -> (round, state, pot, carry, totalScrolls, entryCount,
//  headEntryId, tailEntryId, closeTime, lastWinnerEntryId, lastPrize)
get fun lotteryData(): (uint64, uint8, coins, coins, uint64, uint32, uint64, uint64, uint64, uint64, coins) {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    return (chapel.lotteryRound, chapel.lotteryState, chapel.lotteryPot,
        chapel.lotteryCarry, chapel.lotteryTotalScrolls,
        chapel.lotteryEntryCount, chapel.lotteryHead, chapel.lotteryTail,
        chapel.lotteryCloseTime, chapel.lastWinnerEntryId, chapel.lastPrize);
}
// lotteryEntry(id) -> (found, player, round, scrolls, prev, next)
get fun lotteryEntry(entryId: uint64): (bool, address?, uint64, uint64, uint64, uint64) {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    val r = maps3.lotteryEntries.get(entryId);
    if (!r.isFound) { return (false, null, 0, 0, 0, 0); }
    val entry = r.loadValue();
    return (true, entry.player, entry.round, entry.scrolls, entry.prev,
        entry.next);
}
// lotteryEntryOf(player) -> (found, entryId, scrolls) for current round
get fun lotteryEntryOf(who: address): (bool, uint64, uint64) {
    val (v4c, chapel, maps2, maps3) = loadV4Parts();
    val r = maps3.lotteryEntryOf.get(who);
    if (!r.isFound) { return (false, 0, 0); }
    val mine = r.loadValue();
    if (mine.round != chapel.lotteryRound) { return (false, 0, 0); }
    return (true, mine.entryId, mine.scrolls);
}

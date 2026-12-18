tolk 1.5

// CovenantHouse v3 — Covenant Floor (Riser) on TON.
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
//     If the keeper never reveals within 600s, ANYONE can TimeoutSettle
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
//                    + deadPending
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
const E_NOT_KEEPER:       int = 119;   // Reveal/CommitChain from a non-keeper (CommitChain: non owner-or-keeper)
const E_NO_CHAIN:         int = 120;   // no active chain, or no unreserved link left
const E_BAD_REVEAL:       int = 121;   // H(reveal) != commitment (incl. replayed reveals)
const E_BAD_CHAIN:        int = 122;   // zero commitment or zero reveals
const E_NEXT_CHAIN_SET:   int = 123;   // a next chain is already pre-committed
const E_NOT_OLDEST:       int = 124;   // Reveal queryId is not the oldest pending round

// ===== Constants =====
// Raw jetton units, 9 decimals assumed (1 token = 1_000_000_000).
const MIN_STAKE:      coins = 1000000000;            // 1 token
const MAX_STAKE:      coins = 500000000000000;       // 500,000 tokens
const KENO_MAX_STAKE: coins = 10000000000000;        // 10,000 tokens
const KENO_PAYOUT_CAP:coins = 10000000000000;        // 10,000 tokens

const MIN_PLAY_TON:   coins = ton("0.005"); // attached to Play (refund excess, see below)
const REFUND_ALLOWANCE:coins = ton("0.002"); // kept from the Play attach for gas/storage
const REFUND_RESERVE: coins = ton("0.05");  // refund never dips house TON below this
const JETTON_MSG_TON: coins = ton("0.02");  // attached to a withdraw/bank jetton transfer
const DEAD_MSG_TON:   coins = ton("0.01");  // attached to a dead-wallet burn transfer
const TON_RESERVE:    coins = ton("0.1");   // house TON floor for OwnerWithdrawTon
const PENDING_TTL:    int = 600;            // seconds until TimeoutSettle opens
// Dead-burn batching: transfer accrued deadPending only once it reaches
// 10,000 RISER = 10_000 * 10^9 raw units (owner FlushDead forces it).
const DEAD_FLUSH_THRESHOLD: coins = 10000000000000;

const TAG_DEPOSIT: int = 0x52495344;        // "RISD" forward-payload tag
const TAG_FUND:    int = 0x52495346;        // "RISF" forward-payload tag

// Game ids
const GAME_DICE:     int = 0;
const GAME_ROULETTE: int = 1;
const GAME_SLOTS:    int = 2;
const GAME_PLINKO:   int = 3;
const GAME_KENO:     int = 4;
const GAME_BACCARAT: int = 5;
const GAME_HILO:     int = 6;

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
    multX100: uint32        // on timeout: effective maxPayout*100/stake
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

fun persist(s: HouseStorage, cfg: Config, cnt: Counters, maps: Maps, chain: Chain) {
    s.config = cfg.toCell();
    s.counters = cnt.toCell();
    s.maps = maps.toCell();
    s.chain = chain.toCell();
    s.save();
}

fun vaultOfStorage(maps: Maps, who: address): coins {
    val r = maps.vault.get(who);
    if (!r.isFound) { return 0; }
    return r.loadValue();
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
fun sendAttachRefund(player: address, attached: coins, extraOutboundTon: coins) {
    if (attached <= REFUND_ALLOWANCE) { return; }
    var refund = attached - REFUND_ALLOWANCE;
    val floor = REFUND_RESERVE + extraOutboundTon;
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

// ===== Multipliers (x100), mirroring Riser-original play.ts / tables.ts =====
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

fun maxMultX100(game: int, choice: int): int {
    if (game == GAME_DICE) {
        if (choice == 0 || choice == 1) { return 230; }   // under/over 7
        if (choice == 2) { return 576; }                  // exact 7
        // choice 3..13 = exact sum (choice - 1), 36x at 96% / ways
        return 3456 / diceWays(choice - 1);
    }
    if (game == GAME_ROULETTE) {
        if (choice <= 36) { return 3600; }                // straight
        if (choice <= 40) { return 200; }                 // red/black/even/odd
        return 300;                                       // dozens
    }
    if (game == GAME_SLOTS)    { return 2500; }           // triple 7
    if (game == GAME_PLINKO) {
        if (choice == 0) { return 560; }                  // low edge
        if (choice == 1) { return 1300; }                 // medium edge
        return 2900;                                      // high edge
    }
    if (game == GAME_KENO)     { return 8000; }           // full card (capped)
    if (game == GAME_BACCARAT) {
        if (choice == 2) { return 900; }                  // tie
        return 200;                                       // player/banker
    }
    return 190;                                           // hilo hit
}

fun maxPayout(game: int, choice: int, stake: coins): coins {
    var p = stake * maxMultX100(game, choice) / 100;
    if (game == GAME_KENO && p > KENO_PAYOUT_CAP) { p = KENO_PAYOUT_CAP; }
    return p;
}

fun validChoice(game: int, choice: int, picks: int): bool {
    if (game == GAME_DICE)     { return choice <= 13; }
    if (game == GAME_ROULETTE) { return choice <= 43; }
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
    // tables from play.ts, x100; bucket = number of right steps (0..8)
    if (choice == 0) {          // low:    5.6 2.1 1.1 1 0.5 1 1.1 2.1 5.6
        if (bucket == 0 || bucket == 8) { return 560; }
        if (bucket == 1 || bucket == 7) { return 210; }
        if (bucket == 2 || bucket == 6) { return 110; }
        if (bucket == 3 || bucket == 5) { return 100; }
        return 50;
    }
    if (choice == 1) {          // medium: 13 3 1.3 0.7 0.4 0.7 1.3 3 13
        if (bucket == 0 || bucket == 8) { return 1300; }
        if (bucket == 1 || bucket == 7) { return 300; }
        if (bucket == 2 || bucket == 6) { return 130; }
        if (bucket == 3 || bucket == 5) { return 70; }
        return 40;
    }
    // high: 29 4 1.5 0.3 0.2 0.3 1.5 4 29
    if (bucket == 0 || bucket == 8) { return 2900; }
    if (bucket == 1 || bucket == 7) { return 400; }
    if (bucket == 2 || bucket == 6) { return 150; }
    if (bucket == 3 || bucket == 5) { return 30; }
    return 20;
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
        if (choice == 0) { return sum < 7 ? 230 : 0; }
        if (choice == 1) { return sum > 7 ? 230 : 0; }
        if (choice == 2) { return sum == 7 ? 576 : 0; }
        // exact sum = choice - 1 (choice 3..13 -> sum 2..12)
        if (sum == choice - 1) { return 3456 / diceWays(sum); }
        return 0;
    }

    if (game == GAME_ROULETTE) {
        val pocket = rand(beta, counter, 37); counter += 1;
        if (choice <= 36) { return pocket == choice ? 3600 : 0; }
        if (pocket == 0) { return 0; }            // zero loses outside bets
        if (choice == 37) { return isRed(pocket) ? 200 : 0; }
        if (choice == 38) { return isRed(pocket) ? 0 : 200; }
        if (choice == 39) { return pocket % 2 == 0 ? 200 : 0; }
        if (choice == 40) { return pocket % 2 == 1 ? 200 : 0; }
        if (choice == 41) { return pocket <= 12 ? 300 : 0; }
        if (choice == 42) { return pocket >= 13 && pocket <= 24 ? 300 : 0; }
        return pocket >= 25 ? 300 : 0;            // choice 43, third dozen
    }

    if (game == GAME_SLOTS) {
        // reels 0..5 = [7, BAR, GEM, BELL, CHY, STAR]
        val a = rand(beta, counter, 6); counter += 1;
        val b = rand(beta, counter, 6); counter += 1;
        val c = rand(beta, counter, 6); counter += 1;
        if (a == b && b == c) {
            if (a == 0) { return 2500; }          // triple 7
            if (a == 1) { return 1000; }          // triple BAR
            if (a == 2 || a == 3) { return 500; } // GEM / BELL
            return 200;                           // CHY / STAR
        }
        if (a == b || b == c || a == c) { return 150; }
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
        return hits == choice ? 8000 : 0;         // full card only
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
        if (choice == 2) { return winner == 2 ? 900 : 0; }
        if (winner == 2) { return 100; }          // tie returns the wager
        return winner == choice ? 200 : 0;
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
        bounce: BounceMode.Only256BitsOfBody,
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
        if (raw == TAG_DEPOSIT || raw == TAG_FUND) { return raw; }
    }
    if (payload.remainingBitsCount() >= 1) {
        var p = payload;
        val eitherBit = p.loadUint(1);
        if (eitherBit == 1) {
            if (p.remainingRefsCount() >= 1) {
                var refSlice = p.loadRef().beginParse();
                if (refSlice.remainingBitsCount() >= 32) {
                    val t = refSlice.loadUint(32);
                    if (t == TAG_DEPOSIT || t == TAG_FUND) { return t; }
                }
            }
        } else {
            if (p.remainingBitsCount() >= 32) {
                val t = p.loadUint(32);
                if (t == TAG_DEPOSIT || t == TAG_FUND) { return t; }
            }
        }
    }
    return 0;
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
        } else {
            // TAG_DEPOSIT, unknown/absent payload, or a non-owner using the
            // fund tag: credit the sender's vault. Funds must never vanish.
            maps.vault.set(from, vaultOfStorage(maps, from) + amount);
        }
        persist(s, cfg, cnt, maps, chain);
        return;
    }

    // --- Owner admin ---
    if (op == 0x52495301) {                           // SetToken (correctable pre-wallet)
        assert (sender == s.owner) throw E_NOT_OWNER;
        val token = body.loadAddress();
        assert (token != s.owner && token != s.keeper
            && token != contract.getAddress()) throw E_BAD_ADDRESS;
        if (cfg.tokenSet) {
            // Correction window only: wallet not set, no bank, no plays.
            assert (!cfg.walletSet && cnt.bank == 0 && cnt.nonce == 0
                && cnt.reserved == 0) throw E_ALREADY_SET;
        }
        cfg.jettonMaster = token;
        cfg.tokenSet = true;
        persist(s, cfg, cnt, maps, chain);
        return;
    }
    if (op == 0x52495302) {                           // SetHouseJettonWallet, once
        assert (sender == s.owner) throw E_NOT_OWNER;
        assert (cfg.tokenSet) throw E_TOKEN_FIRST;
        assert (!cfg.walletSet) throw E_ALREADY_SET;
        val wallet = body.loadAddress();
        assert (wallet != s.owner && wallet != s.keeper
            && wallet != contract.getAddress()
            && wallet != cfg.jettonMaster) throw E_BAD_ADDRESS;
        cfg.houseJettonWallet = wallet;
        cfg.walletSet = true;
        persist(s, cfg, cnt, maps, chain);
        return;
    }
    if (op == 0x52495303) {                           // SetDeadWallet
        assert (sender == s.owner) throw E_NOT_OWNER;
        val dead = body.loadAddress();
        assert (dead != contract.getAddress()) throw E_BAD_ADDRESS;
        cfg.deadWallet = dead;
        cfg.deadSet = true;
        persist(s, cfg, cnt, maps, chain);
        return;
    }
    if (op == 0x5249530C) {                           // SetKeeper, owner only
        assert (sender == s.owner) throw E_NOT_OWNER;
        val keeper = body.loadAddress();
        assert (keeper != contract.getAddress()
            && (!cfg.tokenSet || keeper != cfg.jettonMaster)
            && (!cfg.walletSet || keeper != cfg.houseJettonWallet))
            throw E_BAD_ADDRESS;
        s.keeper = keeper;
        persist(s, cfg, cnt, maps, chain);
        return;
    }

    // --- Commit a hash chain (owner or keeper) ---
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
        assert (sender == s.owner || sender == s.keeper) throw E_NOT_KEEPER;
        val commitment = body.loadUint(256);
        val reveals = body.loadUint(32);
        var force = false;
        if (body.remainingBitsCount() >= 1) { force = body.loadBool(); }
        assert (commitment != 0 && reveals > 0) throw E_BAD_CHAIN;
        if (force) {
            assert (sender == s.owner) throw E_NOT_OWNER;
            assert (cnt.pendingCount == 0) throw E_RESERVED;
            chain.commitment = commitment;
            chain.revealsLeft = reveals;
            chain.totalReveals = reveals;
            chain.active = true;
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
        persist(s, cfg, cnt, maps, chain);
        return;
    }

    // --- Withdraw vault balance as jettons ---
    if (op == 0x52495304) {
        assert (cfg.walletSet) throw E_WALLET_NOT_SET;
        val amount = body.loadCoins();
        assert (amount > 0) throw E_ZERO_AMOUNT;
        val bal = vaultOfStorage(maps, sender);
        assert (bal >= amount) throw E_INSUFFICIENT_VAULT;
        maps.vault.set(sender, bal - amount);
        persist(s, cfg, cnt, maps, chain);
        // 1 nanoton forward amount triggers the recipient's notification.
        sendJettonTransfer(cfg.houseJettonWallet, amount, sender, 0,
            JETTON_MSG_TON, 1);
        return;
    }

    // --- Play a game: escrow stake, reserve one chain link ---
    if (op == 0x52495305) {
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

        maps.vault.set(sender, bal - stake);
        cnt.bank += stake;
        cnt.reserved += maxPay;
        cnt.nonce += 1;
        val queryId = cnt.nonce;
        val linkIndex = (chain.totalReveals - chain.revealsLeft)
            + cnt.pendingCount;
        maps.pending.set(queryId, Pending {
            player: sender,
            stake: stake,
            game: game,
            choice: choice,
            picks: picks,
            deadline: blockchain.now() + PENDING_TTL,
            extra: PendingExtra {
                playerSeed: playerSeed,
                attached: in.valueCoins,
                maxPayout: maxPay,
                linkIndex: linkIndex,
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
        persist(s, cfg, cnt, maps, chain);
        return;
    }

    // --- Reveal the next chain link: settle the OLDEST pending round ---
    // Keeper only. queryId must be the head (oldest) pending nonce, so
    // links are consumed strictly in chain order; H(reveal) must equal
    // the current commitment, which also makes replayed reveals fail
    // (the commitment has already advanced past them).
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

        // Consume the link and pop the head of the pending queue.
        chain.commitment = reveal;
        chain.revealsLeft -= 1;
        maps.pending.delete(queryId);
        cnt.headNonce = p.next;
        if (p.next != 0) {
            val nextFound = maps.pending.get(p.next);
            if (nextFound.isFound) {
                var nextP = nextFound.loadValue();
                nextP.prev = 0;
                maps.pending.set(p.next, nextP);
            }
        } else {
            cnt.tailNonce = 0;
        }
        cnt.pendingCount -= 1;
        cnt.reserved -= extra.maxPayout;

        val beta = betaFor(reveal, extra.playerSeed, p.player, queryId,
            p.game, p.choice);
        val multX100 = computeMultX100(p.game, p.choice, p.picks, beta);
        var payout = p.stake * multX100 / 100;
        if (p.game == GAME_KENO && payout > KENO_PAYOUT_CAP) {
            payout = KENO_PAYOUT_CAP;
        }
        if (payout > cnt.bank) { payout = cnt.bank; } // defensive; invariant covers it

        var deadFlushTon: coins = 0;
        if (payout >= p.stake) {
            // win or push: no split
            cnt.bank -= payout;
        } else {
            // Loss split of netLoss: 70% bank / 15% dead / 10% stakers /
            // 5% buyback. Floor rounding; the remainder stays in bank.
            // The dead cut ACCRUES in deadPending and is transferred to
            // the dead wallet only in batches >= DEAD_FLUSH_THRESHOLD
            // (10,000 RISER) or on owner FlushDead.
            val netLoss = p.stake - payout;
            val deadPart = netLoss * 15 / 100;
            val stakerPart = netLoss * 10 / 100;
            val buybackPart = netLoss * 5 / 100;
            cnt.stakerPot += stakerPart;
            cnt.buybackBalance += buybackPart;
            if (cfg.deadSet && deadPart > 0) {
                cnt.deadPending += deadPart;
                cnt.bank -= payout + deadPart + stakerPart + buybackPart;
                if (cnt.deadPending >= DEAD_FLUSH_THRESHOLD && cfg.walletSet
                    && contract.getOriginalBalance()
                        > REFUND_RESERVE + DEAD_MSG_TON) {
                    val flushAmount = cnt.deadPending;
                    cnt.deadPending = 0;
                    cnt.burned += flushAmount;
                    deadFlushTon = DEAD_MSG_TON;
                    sendJettonTransfer(cfg.houseJettonWallet, flushAmount,
                        cfg.deadWallet, queryId, DEAD_MSG_TON, 0);
                }
            } else {
                // no dead wallet: the 15% stays in bank
                cnt.bank -= payout + stakerPart + buybackPart;
            }
        }
        if (payout > 0) {
            maps.vault.set(p.player, vaultOfStorage(maps, p.player) + payout);
        }
        maps.lastSettlement.set(p.player, Last {
            queryId: queryId,
            proof: LastProof {
                beta: beta,
                reveal: reveal,
                playerSeed: extra.playerSeed,
            }.toCell(),
            game: p.game,
            choice: p.choice,
            stake: p.stake,
            payout: payout,
            multX100: multX100,
            timedOut: false,
        });
        chain = maybeActivateNext(chain, cnt.pendingCount);
        persist(s, cfg, cnt, maps, chain);
        sendAttachRefund(p.player, extra.attached, deadFlushTon);
        return;
    }

    // --- TimeoutSettle (0x5249530B; 0x52495306 Reclaim is an alias) ---
    // Anyone, once now > deadline. Keeper fault: pay the round's max
    // payout to the player's vault from the reserved bank, NO loss
    // split, refund the attach excess, and do NOT consume the chain
    // link — the next pending round (new head) reveals against the
    // same commitment. FIFO note: deadlines increase with nonce, so a
    // later round can only time out after every earlier round's
    // deadline has also passed; settling a non-head round is allowed
    // and simply unlinks it from the queue.
    if (op == 0x5249530B || op == 0x52495306) {
        val queryId = body.loadUint(64);
        val found = maps.pending.get(queryId);
        assert (found.isFound) throw E_NO_PENDING;
        val p = found.loadValue();
        val extra = p.extra.load();
        assert (blockchain.now() > p.deadline) throw E_TOO_EARLY;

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
        cnt.reserved -= extra.maxPayout;
        cnt.bank -= extra.maxPayout;
        maps.vault.set(p.player,
            vaultOfStorage(maps, p.player) + extra.maxPayout);
        maps.lastSettlement.set(p.player, Last {
            queryId: queryId,
            proof: LastProof {
                beta: 0,
                reveal: 0,
                playerSeed: extra.playerSeed,
            }.toCell(),
            game: p.game,
            choice: p.choice,
            stake: p.stake,
            payout: extra.maxPayout,
            multX100: extra.maxPayout * 100 / p.stake,
            timedOut: true,
        });
        chain = maybeActivateNext(chain, cnt.pendingCount);
        persist(s, cfg, cnt, maps, chain);
        sendAttachRefund(p.player, extra.attached, 0);
        return;
    }

    // --- Owner flushes accrued dead cut below the batch threshold ---
    if (op == 0x5249530D) {                           // FlushDead
        assert (sender == s.owner) throw E_NOT_OWNER;
        assert (cfg.walletSet) throw E_WALLET_NOT_SET;
        assert (cfg.deadSet) throw E_BAD_ADDRESS;
        assert (cnt.deadPending > 0) throw E_ZERO_AMOUNT;
        val flushAmount = cnt.deadPending;
        cnt.deadPending = 0;
        cnt.burned += flushAmount;
        persist(s, cfg, cnt, maps, chain);
        sendJettonTransfer(cfg.houseJettonWallet, flushAmount,
            cfg.deadWallet, 0, DEAD_MSG_TON, 0);
        return;
    }

    // --- Owner withdraws bank jettons (never the reserved part) ---
    if (op == 0x52495307) {
        assert (sender == s.owner) throw E_NOT_OWNER;
        assert (cfg.tokenSet) throw E_TOKEN_NOT_SET;
        assert (cfg.walletSet) throw E_WALLET_NOT_SET;
        val amount = body.loadCoins();
        assert (amount > 0) throw E_ZERO_AMOUNT;
        // Pending games have first claim: bank must keep covering reserved.
        assert (amount <= cnt.bank - cnt.reserved) throw E_RESERVED;
        cnt.bank -= amount;
        persist(s, cfg, cnt, maps, chain);
        sendJettonTransfer(cfg.houseJettonWallet, amount, s.owner, 0,
            JETTON_MSG_TON, 1);
        return;
    }

    // --- Owner sweeps house TON above the reserve floor ---
    if (op == 0x52495308) {
        assert (sender == s.owner) throw E_NOT_OWNER;
        val amount = body.loadCoins();
        assert (amount > 0) throw E_ZERO_AMOUNT;
        // contract balance here includes the TON attached to this message;
        // after sending `amount` out, at least TON_RESERVE must remain.
        assert (contract.getOriginalBalance() - amount >= TON_RESERVE) throw E_TON_RESERVE;
        val msg = createMessage({
            bounce: BounceMode.Only256BitsOfBody,
            value: amount,
            dest: s.owner,
        });
        msg.send(SEND_MODE_REGULAR);
        return;
    }

    assert (false) throw 0xFFFF;                      // unknown opcode
}

fun onBouncedMessage(in: InMessageBounced) {
    // Jetton withdraw/burn bounces are NOT auto-recredited (see README
    // known limits): the house must keep enough TON float that outbound
    // jetton transfers do not bounce, and reconcile manually if one does.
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
// (active, commitment, revealsLeft, totalReveals,
//  nextSet, nextCommitment, nextReveals, pendingCount, headNonce)
get fun chainData(): (bool, uint256, uint32, uint32, bool, uint256, uint32, uint32, uint64) {
    val s = HouseStorage.load();
    val chain = s.chain.load();
    val cnt = s.counters.load();
    return (chain.active, chain.commitment, chain.revealsLeft,
        chain.totalReveals, chain.nextSet, chain.nextCommitment,
        chain.nextReveals, cnt.pendingCount, cnt.headNonce);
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
get fun vaultOf(who: address): coins {
    return vaultOfStorage(HouseStorage.load().maps.load(), who);
}
// (found, player, stake, game, choice, deadline, playerSeed, attached,
//  maxPayout, linkIndex)
get fun pendingOf(queryId: uint64): (bool, address?, coins, uint8, uint16, uint64, uint256, coins, coins, uint32) {
    val maps = HouseStorage.load().maps.load();
    val r = maps.pending.get(queryId);
    if (!r.isFound) {
        return (false, null, 0, 0, 0, 0, 0, 0, 0, 0);
    }
    val p = r.loadValue();
    val extra = p.extra.load();
    return (true, p.player, p.stake, p.game, p.choice, p.deadline,
        extra.playerSeed, extra.attached, extra.maxPayout, extra.linkIndex);
}
// (found, queryId, beta, reveal, playerSeed, game, choice, stake,
//  payout, multX100, timedOut) — beta/reveal are 0 on timeout; anyone
// can recompute beta from (reveal, playerSeed, player, queryId, game,
// choice) with the documented beta cell layout.
get fun lastOf(who: address): (bool, uint64, uint256, uint256, uint256, uint8, uint16, coins, coins, uint32, bool) {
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
get fun houseData(): (address, address, bool, address?, bool, address?, bool, address?, coins, coins, uint64, coins, coins, coins, coins, bool, uint256, uint32, bool, uint256, uint32, uint32, uint64) {
    val s = HouseStorage.load();
    val cfg = s.config.load();
    val cnt = s.counters.load();
    val chain = s.chain.load();
    return (s.owner, s.keeper, cfg.tokenSet,
        cfg.tokenSet ? cfg.jettonMaster : null,
        cfg.walletSet, cfg.walletSet ? cfg.houseJettonWallet : null,
        cfg.deadSet, cfg.deadSet ? cfg.deadWallet : null,
        cnt.bank, cnt.burned, cnt.nonce, cnt.stakerPot, cnt.buybackBalance,
        cnt.reserved, cnt.deadPending,
        chain.active, chain.commitment, chain.revealsLeft,
        chain.nextSet, chain.nextCommitment, chain.nextReveals,
        cnt.pendingCount, cnt.headNonce);
}

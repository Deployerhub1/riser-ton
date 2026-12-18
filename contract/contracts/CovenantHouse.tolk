tolk 1.5

// CovenantHouse — Covenant Floor (Riser) on TON.
//
// Port of the RISE CovenantHouse.sol vault/bank house to TON:
//   - game token is a Jetton (TEP-74), set by the owner (placeholder
//     until the real RISER jetton launches, exactly like the EVM version).
//     v2 guardrails: token/wallet can never be the owner, the house or
//     Fortuna, and the token can be CORRECTED while the house jetton
//     wallet is not set yet and no money has moved (bank == 0, nonce == 0;
//     vault deposits are impossible before the wallet is set). Once the
//     house jetton wallet is set, the token is locked forever. (v1 locked
//     a mistaken owner-address token forever; that house was abandoned.)
//   - randomness via Fortuna, TON's threshold-BLS VRF. The Fortuna address
//     is pinned at deploy; there is deliberately no SetFortuna.
//   - players hold an internal vault balance (raw jetton units, 9 decimals
//     assumed); the house float is `bank`; losses split 70/15/10/5 between
//     bank / dead wallet (burn) / stakerPot / buybackBalance.
//
// Receiver-safety (Fortuna): VrfCallback arrives bounce:false, so the
// callback handler NEVER throws for game-logic reasons. Spoofed senders and
// unknown queryIds are ignored silently; a stuck request can be reclaimed
// by the player after its deadline instead.
//
// Accounting identity (jettons actually sitting in houseJettonWallet):
//   walletBalance == sum(vault[*]) + bank + stakerPot + buybackBalance
// Pending stakes are escrowed inside `bank` (bank += stake at Play), and
// `reserved` tracks the sum of max payouts of all pending games so the bank
// can never promise more than it holds across concurrent games:
//   invariant: bank >= reserved, at all times.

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
const E_NOT_PLAYER:       int = 112;
const E_TOO_EARLY:        int = 113;
const E_ZERO_AMOUNT:      int = 114;
const E_TOKEN_FIRST:      int = 115;
const E_RESERVED:         int = 116;   // bank amount is reserved for pending payouts
const E_TON_RESERVE:      int = 117;   // would dip into the house TON reserve
const E_BAD_ADDRESS:      int = 118;   // token/wallet is owner, house, Fortuna or token itself

// ===== Constants =====
// Raw jetton units, 9 decimals assumed (1 token = 1_000_000_000).
const MIN_STAKE:      coins = 1000000000;            // 1 token
const MAX_STAKE:      coins = 500000000000000;       // 500,000 tokens
const KENO_MAX_STAKE: coins = 10000000000000;        // 10,000 tokens
const KENO_PAYOUT_CAP:coins = 10000000000000;        // 10,000 tokens

const MIN_PLAY_TON:   coins = ton("0.3");   // attached to Play
const PLAY_RESERVE:   coins = ton("0.05");  // kept by house for gas/storage
const CALLBACK_GAS:   coins = ton("0.05");  // asked back from Fortuna
const JETTON_MSG_TON: coins = ton("0.1");   // attached to a withdraw transfer
const DEAD_MSG_TON:   coins = ton("0.05");  // attached to a burn transfer
const TON_RESERVE:    coins = ton("0.1");   // house TON floor (gas/storage/VRF callbacks)
const PENDING_TTL:    int = 3600;           // seconds until Reclaim opens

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
// Fortuna (byte-identical to fortuna templates/consumer.tolk — do not edit)
struct (0x00000050) VrfCallback {
    queryId: uint64
    beta:    uint256
}
struct (0x00000030) RequestRandomness {
    queryId:     uint64
    seed:        uint256
    callbackGas: coins
}

// House admin / player ops (opcodes pinned with the frontend, see
// wrappers/opcodes.ts). Bodies are parsed manually in onInternalMessage so
// the callback path can be fully revert-proof; these structs document the
// exact wire layout.
struct (0x52495301) SetToken            { token: address }
struct (0x52495302) SetHouseJettonWallet { wallet: address }
struct (0x52495303) SetDeadWallet       { dead: address }
struct (0x52495304) Withdraw            { amount: coins }
struct (0x52495305) Play {
    game:   uint8
    choice: uint16
    stake:  coins
    picks:  uint64
}
struct (0x52495306) Reclaim             { queryId: uint64 }
struct (0x52495307) OwnerWithdrawBank   { amount: coins }
struct (0x52495308) OwnerWithdrawTon    { amount: coins }

// TEP-74 inbound: sent by houseJettonWallet after a jetton transfer to us.
//   0x7362d09c queryId:uint64 amount:coins sender:address forwardPayload
// TEP-74 outbound JettonTransfer (0x0f8a7ea5) is built manually in
// sendJettonTransfer below.

// ===== Storage =====
struct Pending {
    player:   address
    stake:    coins
    game:     uint8
    choice:   uint16
    picks:    uint64
    deadline: uint64
}

struct Last {
    queryId:  uint64
    beta:     uint256
    game:     uint8
    choice:   uint16
    stake:    coins
    payout:   coins
    multX100: uint32
}

// Split across refs so no single cell exceeds 1023 bits: five addresses
// alone would not fit in the root cell.
struct Config {
    jettonMaster:     address   // placeholder (owner) until tokenSet; Tolk address cannot hold addr_none
    tokenSet:         bool
    houseJettonWallet:address   // placeholder (owner) until walletSet
    walletSet:        bool
    deadWallet:       address   // placeholder (owner) until deadSet
    deadSet:          bool
}

struct Counters {
    bank:             coins
    burned:           coins
    nonce:            uint64
    stakerPot:        coins
    buybackBalance:   coins
    reserved:         coins     // sum of max payouts of pending games
}

struct Maps {
    vault:            map<address, coins>
    pending:          map<uint64, Pending>
    lastSettlement:   map<address, Last>
}

struct HouseStorage {
    owner:            address
    fortuna:          address
    config:           Cell<Config>
    counters:         Cell<Counters>
    maps:             Cell<Maps>
}

fun HouseStorage.load(): HouseStorage {
    return HouseStorage.fromCell(contract.getData());
}
fun HouseStorage.save(self) {
    contract.setData(self.toCell());
}

fun vaultOfStorage(maps: Maps, who: address): coins {
    val r = maps.vault.get(who);
    if (!r.isFound) { return 0; }
    return r.loadValue();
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

    // --- Fortuna callback: revert-proof, never throws ---
    if (op == 0x50) {
        if (sender != s.fortuna) { return; }          // spoof: ignore
        if (body.remainingBitsCount() < 64 + 256) { return; }
        val queryId = body.loadUint(64);
        val beta = body.loadUint(256);
        val found = maps.pending.get(queryId);
        if (!found.isFound) { return; }               // unknown: ignore
        val p = found.loadValue();
        maps.pending.delete(queryId);
        cnt.reserved -= maxPayout(p.game, p.choice, p.stake);

        val multX100 = computeMultX100(p.game, p.choice, p.picks, beta);
        var payout = p.stake * multX100 / 100;
        if (p.game == GAME_KENO && payout > KENO_PAYOUT_CAP) {
            payout = KENO_PAYOUT_CAP;
        }
        // Defensive clamp: bank >= reserved invariant already guarantees
        // payout <= bank; never let accounting go negative in a callback.
        if (payout > cnt.bank) { payout = cnt.bank; }

        if (payout >= p.stake) {
            // win or push: no split
            cnt.bank -= payout;
        } else {
            // loss split of netLoss: 70% bank / 15% dead / 10% stakers /
            // 5% buyback. Floor rounding; the remainder stays in bank.
            val netLoss = p.stake - payout;
            val deadPart = netLoss * 15 / 100;
            val stakerPart = netLoss * 10 / 100;
            val buybackPart = netLoss * 5 / 100;
            cnt.stakerPot += stakerPart;
            cnt.buybackBalance += buybackPart;
            if (cfg.deadSet && deadPart > 0) {
                cnt.burned += deadPart;
                cnt.bank -= payout + deadPart + stakerPart + buybackPart;
                if (cfg.walletSet) {
                    sendJettonTransfer(cfg.houseJettonWallet, deadPart,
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
            beta: beta,
            game: p.game,
            choice: p.choice,
            stake: p.stake,
            payout: payout,
            multX100: multX100,
        });
        s.config = cfg.toCell();
        s.counters = cnt.toCell();
        s.maps = maps.toCell();
        s.save();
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
        } else {
            // TAG_DEPOSIT, unknown/absent payload, or a non-owner using the
            // fund tag: credit the sender's vault. Funds must never vanish.
            maps.vault.set(from, vaultOfStorage(maps, from) + amount);
        }
        s.config = cfg.toCell();
        s.counters = cnt.toCell();
        s.maps = maps.toCell();
        s.save();
        return;
    }

    // --- Owner admin ---
    if (op == 0x52495301) {                           // SetToken (correctable pre-wallet)
        assert (sender == s.owner) throw E_NOT_OWNER;
        val token = body.loadAddress();
        assert (token != s.owner && token != contract.getAddress()
            && token != s.fortuna) throw E_BAD_ADDRESS;
        if (cfg.tokenSet) {
            // Correction window only: wallet not set, no bank, no plays.
            // Vault deposits cannot exist yet (notifications require the
            // wallet), so nothing is denominated in the old token.
            assert (!cfg.walletSet && cnt.bank == 0 && cnt.nonce == 0
                && cnt.reserved == 0) throw E_ALREADY_SET;
        }
        cfg.jettonMaster = token;
        cfg.tokenSet = true;
        s.config = cfg.toCell();
        s.counters = cnt.toCell();
        s.maps = maps.toCell();
        s.save();
        return;
    }
    if (op == 0x52495302) {                           // SetHouseJettonWallet, once
        assert (sender == s.owner) throw E_NOT_OWNER;
        assert (cfg.tokenSet) throw E_TOKEN_FIRST;
        assert (!cfg.walletSet) throw E_ALREADY_SET;
        val wallet = body.loadAddress();
        // Once-only (deposits can land immediately after, so no safe
        // correction window) — reject every obviously-wrong address.
        assert (wallet != s.owner && wallet != contract.getAddress()
            && wallet != cfg.jettonMaster && wallet != s.fortuna)
            throw E_BAD_ADDRESS;
        cfg.houseJettonWallet = wallet;
        cfg.walletSet = true;
        s.config = cfg.toCell();
        s.counters = cnt.toCell();
        s.maps = maps.toCell();
        s.save();
        return;
    }
    if (op == 0x52495303) {                           // SetDeadWallet
        assert (sender == s.owner) throw E_NOT_OWNER;
        cfg.deadWallet = body.loadAddress();
        cfg.deadSet = true;
        s.config = cfg.toCell();
        s.counters = cnt.toCell();
        s.maps = maps.toCell();
        s.save();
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
        s.config = cfg.toCell();
        s.counters = cnt.toCell();
        s.maps = maps.toCell();
        s.save();
        // 1 nanoton forward amount triggers the recipient's notification.
        sendJettonTransfer(cfg.houseJettonWallet, amount, sender, 0,
            JETTON_MSG_TON, 1);
        return;
    }

    // --- Play a game: escrow stake, request Fortuna randomness ---
    if (op == 0x52495305) {
        assert (cfg.tokenSet) throw E_TOKEN_NOT_SET;
        assert (cfg.walletSet) throw E_WALLET_NOT_SET;
        assert (in.valueCoins >= MIN_PLAY_TON) throw E_TOO_LITTLE_TON;
        val game = body.loadUint(8);
        val choice = body.loadUint(16);
        val stake = body.loadCoins();
        val picks = body.loadUint(64);
        assert (game <= GAME_HILO) throw E_BAD_GAME;
        assert (validChoice(game, choice, picks)) throw E_BAD_CHOICE;
        assert (stake >= MIN_STAKE && stake <= MAX_STAKE) throw E_BAD_STAKE;
        if (game == GAME_KENO) {
            assert (stake <= KENO_MAX_STAKE) throw E_BAD_STAKE;
        }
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
        val nowTs = blockchain.now();
        maps.pending.set(queryId, Pending {
            player: sender,
            stake: stake,
            game: game,
            choice: choice,
            picks: picks,
            deadline: nowTs + PENDING_TTL,
        });
        val seed = beginCell()
            .storeAddress(sender)
            .storeUint(queryId, 64)
            .storeUint(nowTs, 64)
            .endCell().hash();
        val req = createMessage({
            bounce: BounceMode.NoBounce,
            value: in.valueCoins - PLAY_RESERVE,
            dest: s.fortuna,
            body: RequestRandomness {
                queryId: queryId,
                seed: seed,
                callbackGas: CALLBACK_GAS,
            },
        });
        req.send(SEND_MODE_REGULAR);
        s.config = cfg.toCell();
        s.counters = cnt.toCell();
        s.maps = maps.toCell();
        s.save();
        return;
    }

    // --- Reclaim a stuck game after its deadline ---
    if (op == 0x52495306) {
        val queryId = body.loadUint(64);
        val found = maps.pending.get(queryId);
        assert (found.isFound) throw E_NO_PENDING;
        val p = found.loadValue();
        assert (sender == p.player) throw E_NOT_PLAYER;
        assert (blockchain.now() > p.deadline) throw E_TOO_EARLY;
        maps.pending.delete(queryId);
        cnt.reserved -= maxPayout(p.game, p.choice, p.stake);
        cnt.bank -= p.stake;
        maps.vault.set(p.player, vaultOfStorage(maps, p.player) + p.stake);
        s.config = cfg.toCell();
        s.counters = cnt.toCell();
        s.maps = maps.toCell();
        s.save();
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
        s.config = cfg.toCell();
        s.counters = cnt.toCell();
        s.maps = maps.toCell();
        s.save();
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
get fun fortuna(): address { return HouseStorage.load().fortuna; }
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
get fun nonce(): uint64 { return HouseStorage.load().counters.load().nonce; }
get fun stakerPot(): coins { return HouseStorage.load().counters.load().stakerPot; }
get fun buybackBalance(): coins { return HouseStorage.load().counters.load().buybackBalance; }
get fun reserved(): coins { return HouseStorage.load().counters.load().reserved; }
get fun vaultOf(who: address): coins {
    return vaultOfStorage(HouseStorage.load().maps.load(), who);
}
get fun pendingOf(queryId: uint64): (bool, address?, coins, uint8, uint16, uint64) {
    val maps = HouseStorage.load().maps.load();
    val r = maps.pending.get(queryId);
    if (!r.isFound) {
        return (false, null, 0, 0, 0, 0);
    }
    val p = r.loadValue();
    return (true, p.player, p.stake, p.game, p.choice, p.deadline);
}
get fun lastOf(who: address): (bool, uint64, uint256, uint8, uint16, coins, coins, uint32) {
    val maps = HouseStorage.load().maps.load();
    val r = maps.lastSettlement.get(who);
    if (!r.isFound) {
        return (false, 0, 0, 0, 0, 0, 0, 0);
    }
    val l = r.loadValue();
    return (true, l.queryId, l.beta, l.game, l.choice, l.stake, l.payout, l.multX100);
}
get fun houseData(): (address, address, bool, address?, bool, address?, bool, address?, coins, coins, uint64, coins, coins, coins) {
    val s = HouseStorage.load();
    val cfg = s.config.load();
    val cnt = s.counters.load();
    return (s.owner, s.fortuna, cfg.tokenSet,
        cfg.tokenSet ? cfg.jettonMaster : null,
        cfg.walletSet, cfg.walletSet ? cfg.houseJettonWallet : null,
        cfg.deadSet, cfg.deadSet ? cfg.deadWallet : null,
        cnt.bank, cnt.burned, cnt.nonce, cnt.stakerPot, cnt.buybackBalance, cnt.reserved);
}

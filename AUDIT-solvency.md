# Riser TON — adversarial solvency/security audit (contract)

Dec 19, 2026. Scope: `contract/contracts/CovenantHouse.tolk` (live v5
house `0QAQJAMFGdyNHjrHrvwrw5uRae9IrOR3gdnYn8duTeHFiKhQ` is previous
code; this audits the pending security-fix code incl. pause +
owner-only CommitChain). Attackers: players, malicious owner/keeper
within privileges, fake jettons. Evidence:
`contract/tests/adversarial-audit.test.mjs` (sandbox, mock bouncing
jetton wallet) plus pre-fix probes. No push/deploy.

## Fixed

1. **HIGH — jetton bounce stranded funds.** Withdraw/bank/dead-flush
   debited accounting, then a bounced jetton transfer was ignored
   (`onBouncedMessage` empty): proven 1,000 RISER vault debit with no
   recredit (the known stranded-surplus class). Fix: rich bounce
   (`RichBounceOnlyRootCell`) carries amount/destination/kind
   (queryId top byte: 1 vault, 2 bank, 3 dead, 4 buyback);
   `onBouncedMessage` recredits exactly, only for bounces from the
   house jetton wallet. Jetton excesses (0xd53276db) previously threw
   0xFFFF; now accepted silently.
2. **HIGH — queue cap bypass + unbounded sessions.** SessionAction was
   the one enqueue path with no `MAX_PENDING` check: proven
   pending=513 at a full 512 queue. Mines sessions also started
   without bound (no deal reveal), each later able to queue. Fix:
   session actions respect 512 (error 142, retry within player TTL);
   active sessions capped at 512 (error 145).
3. **HIGH — lottery draw gas.** Linear winner scan measured 711k gas
   at the 1,000-entry cap (keeper attach 0.05 TON cannot fund that on
   mainnet; draw would out-of-gas, timeout-reopen forever). Fix:
   entries no longer merge; each carries prefix total `cumScrolls`;
   draw binary-searches (~log2 n dict reads; 65-entry draw asserted
   <120k gas and exact winner). Cap is now 1,000 entries/round;
   `lotteryEntryOf` still returns the player's round total.
   `CleanupLottery` (0x5249531B) deletes old-round entries in batches
   so the dict does not rent forever.
4. **MEDIUM — buyback pot locked forever.** `buybackBalance` (5% of
   losses) had no exit op. Fix: `OwnerWithdrawBuyback` (0x5249531A),
   amount ≤ pot, bounce recredits. Owner decision still needed on
   buy/burn process + copy; contract now permits it.
5. **MEDIUM — owner TON sweep took player refunds.** Play attach
   refunds were capped by house float and `OwnerWithdrawTon` could
   drain to 0.1 TON: proven refund 0.069 of 0.998 owed. Fix:
   `refundOwed` tracked per pending entry (Chain cell; Counters cell
   is full), refunds never consume other players' owed TON, owner
   sweep keeps 0.1 + refundOwed. Getter `refundOwed()`.
6. **MEDIUM — dead-wallet diversion.** `SetDeadWallet` accepted the
   owner and could be repointed any time: proven flush of accrued
   dead cut to owner. Fix: rejects owner/keeper/house/token/house
   jetton wallet; destination locks once dead amount accrues/burns
   (first set always allowed — lottery burn can accrue first).
   Token/wallet/keeper setters also reject the dead wallet; token
   correction window now requires every pot zero.
7. **MEDIUM — dict/storage spam.** 1-raw-unit locks, unlimited locks
   per owner, and zero-attach state ops created dict entries renting
   against house TON. Compute gas itself is attach-funded (attach
   0.001 out-of-gases, exit -14, no state change — disproves pure
   compute drain), but outbound jetton messages (0.02) came from the
   float. Fix: min attach 0.01 for Lock/Pilgrimage/Unlock/Claim/
   Distribute/Tithe/LotteryEnter/CloseAbandoned/TimeoutSettle/
   CleanupLottery, ≥0.02 Withdraw/OwnerWithdrawBank/Buyback, ≥0.01
   FlushDead (app already attaches these amounts); lock minimum
   1 RISER; ≤64 locks/owner (146); zero vault/faith/scrolls entries
   deleted.
8. **MEDIUM — abandonment forfeit during house downtime.**
   CloseAbandoned forfeited blackjack etc. after 3600s even while
   paused/chainless, when the player could not act. Fix: zero-payout
   close refused while paused or no unreserved link; positive
   mines/hi-lo cash-out closes always allowed. Residual race: after
   restoration anyone can close before the player moves (deadline
   already passed) — player must act promptly on unpause.

## Proven sound / accepted

- **Reserved invariant:** Play/StartSession check
  `bank + escrow ≥ reserved + maxPay`; session extra escrows
  (double/split/call) stay inside start reserves (BJ 5x, hold'em
  105x, two-seat 5x/seat-stake, mines 1000x/23.75x, hi-lo 20x).
  512 concurrent rounds + session: bank ≥ reserved throughout;
  owner bank withdraw limited to bank − reserved. Mixed-op fuzz
  asserts accounting identity
  `Σvault + bank + stakerPot + buyback + deadPending + locked +
  lotteryPot = in − out` and bank ≥ reserved at every step.
- **Payout caps/rounding:** payout = floor(stake·mult/100) ≤ reserved
  max for every game; loss split floors, remainder in bank;
  mines/hi-lo exact-rational floors capped at reserve; accumulator
  rounding favours house, claims ≤ pot, double-claim reverts.
  Overflow probes (lottery scrolls 2^64−1, tithe >1M, keno max stake
  without cover, lock > vault) all reject.
- **Fake jetton / spoofing:** notifications only from the exact
  `houseJettonWallet` address (spoof exits 104, no credit); fund tag
  only credits bank for owner sender; bounce flag cannot be forged
  by a normal message and bounce sender must be the jetton wallet.
  Contract cannot verify the wallet matches the token master
  on-chain — deploy checklist/app validation must read
  `get_wallet_address(house)` (owner setting a fake wallet is owner
  rug, same class as bank withdrawal).
- **Double-spend:** vault/lock/claim/session/pending state deletes
  or debits before outbound messages; sequential message processing.
- **Timeouts:** queue-grace deadlines (600 + 15×ahead) + 512 cap;
  timeout pays max, link unconsumed; lottery timeout reopens.
  Non-head timeout is allowed; deadlines are not strictly monotonic
  after drains, but each entry's own deadline is keeper-fault based.
- **Distribute capture (accepted):** staker share accrued with no
  stakers (`stakerUndistributed`) is captured by whoever locks
  before `DistributeStakerPot` — proven full capture by a late
  locker, bounded by pot. No staker victim existed; mitigate by
  seeding a stake lock at launch / distributing promptly.
- **Owner/keeper trust (accepted, see RANDOMNESS-SECURITY.md):**
  owner can withdraw unreserved bank, set keeper (not to a live
  session/lottery holder), pause, force-rotate, play/enter/lock
  themselves; keeper can withhold reveals (timeout pays max) but
  cannot commit chains, play, enter, or close the lottery from its
  wallet. Chain-secret holder with a fresh wallet remains the
  critical residual — monitoring/rotation, per-round payout cap
  policy still recommended before mainnet value.
- **Storage rent residual:** per-player records (lastSettlement,
  faith/scrolls/stake/lock-head, lotteryEntryOf) persist by design;
  bounded by min attaches/caps above. Monitor house TON float;
  run CleanupLottery after draws.
- **Deposit notification with tiny forward TON:** below ~0.002 the
  notification out-of-gases and jettons strand uncredited in the
  house wallet (sender's loss, house surplus); app forwards 0.05.
  Not rejected in-contract, to avoid stranding honest deposits.

## Migration notes

- New code hash
  `D93CA680D9B06A6692013C7F036A10DE4BAF60E85EF846B7D92B417018467437`;
  predicted testnet house (owner=keeper
  `0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3`):
  `0QDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCSub`
  (bounceable `kQDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCXZe`). Storage layout changed: Chain cell
  gains `paused` + `refundOwed` coins; LotteryEntry gains
  `cumScrolls`; `lotteryEntryOf` value is a struct. Init builders
  updated in `contract/wrappers/init.mjs` and
  `app/src/lib/deploy-house.ts`; app code re-embedded.
- Live v5 house cannot be upgraded in place (TON): deploy new house,
  set token/wallet/dead (dead must not be owner — use a burn
  address), fund bank, owner commits chain, point app/keeper at new
  address. Old house: owner-withdraw bank/TON, players withdraw
  vault/unlock; stranded surplus from past bounces stays in the old
  house jetton wallet (manual reconciliation only).
- App compatibility: attach amounts already meet new minimums;
  lottery `myScrolls` unchanged; entryCount now counts entries, not
  distinct entrants (copy should say entries). Buyback withdraw has
  no UI yet (opcode constant added).

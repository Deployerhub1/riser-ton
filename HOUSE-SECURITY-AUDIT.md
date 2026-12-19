# House Security Audit — Riser TON (2026-12-19)

Adversarial audit: attacker players, malicious keeper operator, compromised
backend, RPC manipulation. Contract + keeper + frontend + ops. Exploits were
proven/disproven in sandbox before fixing. Nothing pushed/deployed by audit;
contract fixes require a new house deploy (no in-place upgrade).

## Plain verdict — is the randomness real? Who knows what, when?

**Real against everyone except the chain-secret holder.**

- **Public / other players:** know only the hash commitment on-chain. Future
  results are preimages — unreadable. Copy-seed, front-run, replay, and
  ordering attacks checked clean: beta binds reveal + player seed + player +
  nonce + game + choice (session step / lottery round+total likewise), FIFO
  reveal order is contract-enforced, keeper cannot reorder.
- **Player:** knows own seed, cannot know the unrevealed link, so cannot
  predict or grind the outcome before betting.
- **House/owner:** cannot change an outcome after a bet (commitment fixed,
  abort = timeout pays max payout). Owner-only chain commit (fixed) means a
  stolen keeper key alone cannot author a rigged chain.
- **Keeper backend/operator:** knows every future link before the chain
  displays anything — inherent to a hash chain. Compromise of keeper process,
  Railway account/env/volume, or chain file+key lets an attacker grind seeds
  from a fresh wallet and win until pause/rotation. This is the residual
  trust. It is smaller than the existing house-bank trust, but it is real:
  win-rate anomaly monitoring, per-round payout-cap policy, Railway 2FA and
  pause-first playbook are operational must-dos before mainnet value.

## Fixed in code (ranked)

### Critical/High
1. Keeper-key-only chain authorship — CommitChain now owner-only; keeper
   prepares commitment, owner commits on House desk (verify character-for-
   character). Stolen keeper key can only reveal/withhold (bounded by pending
   max payouts) + take its float.
2. Jetton bounce stranded funds — rich-bounce recredit for vault/bank/dead/
   buyback withdrawals (proven 1,000 RISER stranding class fixed); jetton
   excess messages accepted instead of throwing.
3. Bounced Reveal leaking next link — pre-reveal fresh verification, deadline
   margin (keeper timeout-settles instead of racing), HTTPS-only RPC, optional
   independent verify RPC (set for mainnet), fail-closed.
4. Queue-cap bypass + unbounded sessions — session actions respect 512
   pending cap; active sessions capped 512.
5. Lottery draw gas (711k at cap → stuck draw) — prefix totals + binary
   search; 1,000 entries/round cap; CleanupLottery pruning.
6. Single-RPC trust feeding signing prompts (frontend) — dual-reader verified
   getters (toncenter + TonAPI must agree, fail-closed) for deposit/fund/
   SetToken/SetJettonWallet/owner checks; optional VITE_RISER_TOKEN_ADDRESS pin.
7. Dead wallet = owner settable — refused in contract + frontend (also
   keeper/token/jetton-wallet); destination locks once dead cut accrues.

### Medium
8. Pause + leak rotation: owner SetPaused blocks new play while pending
   drains; force-rotate drops queued next chain.
9. Buyback pot locked forever — OwnerWithdrawBuyback added (owner process/copy
   decision pending, no UI yet).
10. Owner TON sweep taking player refunds — refundOwed tracked; sweep keeps
    0.1 + refundOwed.
11. Dict/storage spam — min attaches on state ops, lock min 1 RISER, ≤64
    locks/owner, zero entries deleted.
12. Abandonment forfeit during house downtime — refused while paused/
    chainless; positive cash-outs always allowed.
13. Verify panel fooling/false-alarm — seed must match locally sent seed,
    no default-0 game/choice, account-tagged stored rounds, shape-validated
    localStorage.
14. Double-submit/wrong-network sends — send mutex + chain re-check.
15. Tithe UI: 1,000,000 cap enforced, balance readback polling, keeper-wallet
    tithe blocked (scrolls would strand), honest attach-not-returned copy,
    "How tithe scrolls work" Chapel panel + Wallet balance display.

### Low
16. Security headers (frame-ancestors/base-uri/object-src/form-action, HSTS,
    nosniff, referrer/permissions policy), unused @ton/ton removed, explorer
    URL encoding, log scrubbing, spent-link pruning, chain file bound to
    house+network, health ok:false on unknown-next/needs-owner-commit.

## Proven sound
Reserved invariant under 512 concurrent rounds+sessions (bank ≥ reserved);
mixed-op accounting identity fuzz; payout caps/rounding favour house; claims
≤ pot, double-claim rejects; spoofed jetton notification rejects; overflow
probes reject; modulo bias negligible; session future secrecy (hole cards
dealt last); AES-256-GCM chain storage (fresh IV, atomic 0600, refuse-on-
corrupt); seed generation 256-bit crypto.getRandomValues fresh per round/step,
no logging/analytics; no secrets in repo files (env names/placeholders only —
GitHub history not locally auditable, check secret scanning before mainnet);
owner ops contract-enforced sender==owner.

## Tithe scrolls — verified working
1 scroll = 0.01 RISER from vault into lottery pot.
received = floor(paid×1.2) + floor(paid×(min(paid,500)−5)/495):
5→6, 10→12, 50→64, 100→139, 250→423, 500→1,100, 1,000→2,200 (bonus ~20%→120%).
Scrolls are a house-recorded balance (not a token), spendable as lottery
entries (1 scroll = 1 chance), no expiry/transfer/refund, unspent carry across
rounds, double-spend rejects. Live v5: round 1 open, pot 0, nobody tithed yet.

## Residual / accepted / owner decisions
- Chain-secret holder betting (above) — monitoring + payout cap + pause
  playbook required before mainnet.
- Display reads single-reader (misstate/block, not theft; contract enforces).
- Distribute-capture by late locker bounded by pot — seed a stake lock at
  launch.
- Fake jetton-wallet setting is owner-rug class — verify
  get_wallet_address(house) at deploy.
- deploy-kit/ stale phrase-in-terminal kit — delete recommended.
  Riser-original/ hard-coded preview secret — rotate if ever shared.
- npm audit could not run in this environment — run before mainnet.

## Deploy identity / migration
New code hash D93CA680D9B06A6692013C7F036A10DE4BAF60E85EF846B7D92B417018467437;
predicted testnet house 0QDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCSub
(owner=keeper initially). Live v5 0QAQJAMFGdyNHjrHrvwrw5uRae9IrOR3gdnYn8duTeHFiKhQ
cannot upgrade in place. Order: deploy new house → SetKeeper → keeper prepares
chain, owner commits → SetToken → verify + SetHouseJettonWallet → SetDeadWallet
(burn address, never owner) → fund bank → point app/keeper env. Old house:
withdraw/unlock; stranded bounce surplus manual reconciliation. Fresh keeper
mnemonic/chain-key for mainnet, never reuse testnet pair; set
KEEPER_VERIFY_RPC_ENDPOINT + TONCENTER_API_KEY; token pin env at launch.

Tests: contract 83/83, keeper 69/69, app typecheck + build pass.
Detail: RANDOMNESS-SECURITY.md, AUDIT-solvency.md, app/README.md checklist.

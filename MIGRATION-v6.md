# Riser TON — v5 → v6 house migration (testnet)

Prepared 2026-12-19. Ibrahim only signs; Scop/parent pushes code and flips
env vars. Nothing in this migration touches mainnet.

## Addresses (verified by derivation, 2026-12-19)

| Thing | Address |
|---|---|
| Live v5 house (previous code) | `0QAQJAMFGdyNHjrHrvwrw5uRae9IrOR3gdnYn8duTeHFiKhQ` |
| **New v6 house (predicted, not deployed)** | **`0QDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCSub`** |
| v6 bounceable form | `kQDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCXZe` |
| v6 raw | `0:c55bf8ab6dc1b71024c43e96159ffe8c998a2b69e60a61fcdfa8222d365a0209` |
| Owner wallet (testnet) | `0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3` |
| Keeper bot wallet (funded, ~0.91 GRAM) | `0QD7jsaTSmAB-V2u-ZbWSxdcqwUVRi6tvRdAi2ZsZF8lrGK3` |
| Test RISER jetton master | `0QBGLdsY1W4L3qpLMDNUnt5RCXuzleFhMkey9nJPOK95_QSd` |

v6 code hash `D93CA680D9B06A6692013C7F036A10DE4BAF60E85EF846B7D92B417018467437`,
embedded in `app/src/lib/deploy-house.ts` (matches
`contract/build/CovenantHouse.compiled.json`). Derivation re-verified with
`contract/scripts/deploy.mjs` (owner = keeper at init, so the address
depends on the owner wallet alone). The v6 address currently does not
exist on testnet — that is expected; step 6 creates it.

## What carries over, what does not (plainly)

The house contract cannot be upgraded in place. v6 starts empty.

**Moves by hand (steps 2 and 9):** bank RISER and vault RISER — withdraw
from v5 to the owner wallet, then fund/deposit into v6. Same test RISER
token, so nothing is lost.

**Stays behind on v5 (testnet-acceptable, decided):**

- Locks + pilgrimage: 1,001,000 test RISER locked (1,000,000 pilgrimage
  7-day + 1,000 stake), faith 20. Locks cannot move before maturity
  (~2026-12-25 for the 7-day locks). They stay claimable on v5 after
  maturity — the v5 house keeps existing; only the site/keeper stop
  pointing at it. To claim later, point the site back at v5 temporarily
  or ask Scop. Faith does not transfer; earn fresh faith on v6 if wanted.
- Staker pot 10 / buyback 5 / dead-pending 15 test RISER: dust from the
  two rehearsal rounds. Leave them, or claim/distribute on v5 before
  step 3. Not worth blocking migration.
- The 1,000 test RISER surplus stranded in the v5 house jetton wallet
  (bounced withdrawal, pre-fix code): unrecoverable on v5, exactly the
  bug v6 fixes. Test tokens — write it off.
- v5 fairness chain (49,998 reveals left) and its secrets: abandoned.
  **Old chain secrets must never be reused on v6** — the keeper refuses
  to load a chain file bound to a different house, and step 4 gives it a
  fresh chain file. The old encrypted file stays on the Railway volume
  untouched as a record; it is never loaded again.

## Exact order

### Phase A — parent/Scop (no signatures)

1. **Push the v6 code** (app + contract + keeper + docs; file list in the
   prep report). Site env still points at v5, keeper env still points at
   v5 with the old chain file — live v5 play is undisturbed. Keeper
   redeploys from GitHub; health gains `preparedCommitment` /
   `preparedReveals` / `needsOwnerCommit` fields (null/false on v5).

### Phase B — Ibrahim signs on v5 (site still on v5)

2. **Empty v5 into the owner wallet**, in this order, on the live site:
   - House desk → *Take RISER out of the bank* → **Take all available**
     (~4,999,068 test RISER; preview shows only the 0.02 GRAM gas leg).
   - Wallet page → withdraw vault (~9,998,901 test RISER) to wallet.
   - House desk → *Take TON out of the house* → take all available
     (0.1 GRAM always stays; that residue is abandoned with v5).
   - Optional: claim staker rewards / distribute pot if wanted.
   - Do **not** try to unlock the pilgrimage/locks early — there is no
     early unlock, by design. They stay on v5 (see above).
   - Stop playing v5 after this. No pending rounds/sessions may be open
     (desk shows rounds waiting = 0, live hands = 0).

### Phase C — parent/Scop flips env (no signatures)

3. **Vercel:** `VITE_HOUSE_ADDRESS=0QDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCSub`
   (production + preview), redeploy. Keep `VITE_TON_NETWORK=testnet`,
   `VITE_OWNER_ADDRESS`, `VITE_KEEPER_ADDRESS` unchanged;
   `VITE_RISER_TOKEN_ADDRESS` stays unset on testnet.
   Site now shows House Deploy + migration checklist (v6 not deployed).
4. **Railway keeper env — change both together, then restart/redeploy:**
   - `HOUSE_ADDRESS=0QDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCSub`
     (exact non-bounceable form above; the chain file binding compares
     the string).
   - `KEEPER_CHAIN_FILE=/data/keeper-chain-v6.enc.json` (**fresh file** —
     this is the chain reset; old secrets never carry over).
   - Keep `NETWORK=testnet`, `KEEPER_MNEMONIC`, `KEEPER_CHAIN_KEY`,
     `TON_RPC_ENDPOINT` as they are. Recommended if not already set:
     `KEEPER_CHAIN_LENGTH=10000`, `KEEPER_ROTATE_BELOW=500`.
   - Until step 6 deploys v6, keeper cycles error on house reads and
     health is not ok — expected. After deploy it generates a fresh
     10,000-link chain, persists it encrypted, and health shows
     `needsOwnerCommit: true` with `preparedCommitment` /
     `preparedReveals`. It cannot commit the chain itself (owner-only).

### Phase D — Ibrahim signs on v6 (checklist on House desk ticks each)

5. Hard-refresh the site, connect the owner wallet (Gram/My Wallet,
   testnet). House page shows the migration checklist + Deploy panel.
   Confirm the panel's predicted address is exactly
   `0QDFW_irbcG3ECTEPpYVn_6MmYoraeYKYfzfqCItNloCCSub` before signing.
6. **Deploy house** — 0.5 testnet GRAM, approve in wallet. Refresh;
   desk opens, checklist step 1 ticks.
7. **Set token** — field is prefilled with test RISER
   `0QBGLdsY1W4L3qpLMDNUnt5RCXuzleFhMkey9nJPOK95_QSd`. Tap *Check token*,
   confirm it reads RISER / 9 decimals, tap *Confirm — set this token*.
8. **Set house jetton wallet** — *Read it from the token*, check the
   filled address, *Set house jetton wallet*. ⚠️ This locks the token
   forever; only sign if step 7 showed the right token.
9. **Set dead wallet** — a real burn address nobody controls:
   - Best: generate a brand-new wallet address offline, copy the
     address, and destroy/never save its recovery phrase. Nobody can
     ever spend from it, and jetton flushes to it work normally.
   - Never the owner wallet, keeper, house, token, or house jetton
     wallet — desk and contract both refuse those.
   - Check character for character, tap *Check dead wallet*, then
     *Confirm — set this dead wallet*. It locks once any burn cut
     accrues, so get it right before playing.
10. **Set keeper** — field prefilled with the bot wallet
    `0QD7jsaTSmAB-V2u-ZbWSxdcqwUVRi6tvRdAi2ZsZF8lrGK3` (already funded).
    Tap *Set keeper*, approve. (If the bot float ever drops under
    ~0.2 GRAM, top it up with 1 testnet GRAM.)
11. **Commit the prepared chain** — open keeper health
    (`https://riser-keeper-production.up.railway.app/health`), wait for
    `needsOwnerCommit: true`, copy `preparedCommitment` (64 hex) and
    `preparedReveals` (10000) into the House desk form, check the
    commitment character for character, tap *Commit chain*, approve.
    Only the owner can do this — a stolen keeper key cannot slip in a
    chain it knows. Tables go live once this lands.
12. **Fund the bank** — House desk *Fund the bank*, e.g. 5,000,000 test
    RISER (from what was withdrawn in step 2). Carries 0.15 GRAM gas.
13. **Play test** — Wallet page deposit e.g. 100,000 test RISER to
    vault, then one small round (dice/slots, stake 100). Expect:
    waiting-for-reveal a few seconds, settled result, verify panel
    shows commitment → reveal → seed, reveals-left ticks down from
    10,000. Screenshot Scop the settled round + House desk.

### Phase E — verify (Scop, on-chain)

14. Getters on v6: owner = Ibrahim testnet wallet, keeper = bot wallet,
    token = test RISER, house jetton wallet set, dead wallet = the burn
    address from step 9, bank = funded amount, revealsLeft ≈ 9,999
    after the test round, nonce = 1. Keeper health `ok: true`,
    `needsOwnerCommit: false`. Distribution of the test round split
    70/15/10/5 if it lost.

## Rollback / if something stalls

- Before step 3: nothing changed; v5 keeps running.
- After step 3 but before step 6: flip `VITE_HOUSE_ADDRESS` back to v5
  and redeploy; flip keeper env back to v5 house + old chain file
  (`/data/keeper-chain.enc.json`) and restart. v5 chain resumes.
- After step 6: v6 exists but is empty until steps 7–12; v5 funds
  already withdrawn sit safely in the owner wallet. No step before
  step 8 is irreversible; step 8 locks the token, step 9 locks the
  dead wallet once burn accrues.
- Keeper health `needsOwnerCommit` never turns true: check keeper logs
  for house-binding refusal (wrong `HOUSE_ADDRESS` string form or old
  chain file path) and RPC 429s. Do not reuse the old chain file to
  "fix" it — fresh chain only.

## Mainnet note

Same order later with mainnet values: real RISER from the launchpad set
once at step 7 (pin `VITE_RISER_TOKEN_ADDRESS`), fresh keeper wallet +
chain key + chain file, `TONCENTER_API_KEY` + independent verify RPC,
Railway 2FA, win-rate anomaly alerts, external audit before real value.

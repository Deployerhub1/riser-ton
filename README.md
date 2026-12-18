# Riser on TON — Covenant Floor

Copy of Deployerhub1/Riser (Covenant Floor, RISE) rebuilt on TON.
Randomness: provably-fair hash chain (v3, Dec 18 2026 — Fortuna VRF was
removed at the owner's direction: ~0.16-0.20 GRAM/round in oracle fees was
loss-making; hash-chain randomness costs ~0, player attaches 0.005 GRAM
network fee with the unused part refunded, net ~0.002-0.0035/round).
Game token: RISER Jetton (TEP-74, 9 decimals), set on the house by the
owner (token correctable until the house jetton wallet is set, then locked;
launchpad RISER later for mainnet, test RISER on testnet).

How fairness works, plainly: the keeper commits a chain of 50,000 hashes
on-chain before any round. Each round the player's wallet mixes in a fresh
seed; the keeper reveals the next link; the contract checks the reveal
hashes to the commitment and derives the outcome from reveal + player seed.
The house cannot change or grind outcomes (the player seed does not exist
when the chain is committed), and if the keeper does not reveal within
10 minutes anyone can settle the round at max payout. Every round can be
verified by anyone from the reveal, seed, and commitment shown in the app.

- `app/` — Vite React frontend, TON Connect wallet, verify panel, chain
  status. Build: `cd app && npm install && npm run build`. Env:
  VITE_TON_NETWORK, VITE_HOUSE_ADDRESS, VITE_OWNER_ADDRESS.
- `contract/` — Tolk CovenantHouse v4 (code hash
  `C5A3A944FE786B06A6CD22ECA51115168DA12EE469DE7B6A8DA50AFD19324D08`),
  sandbox tests 53/53, print-only deploy script. Predicted testnet house
  (owner=keeper 0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3):
  `0QCWoF5pHxSAxqIK0ciqD7IK1YJU1ZFicMq853RIJt_OgbIc`.
  Compile: `cd contract && npm install && npm run compile && npm test`.
- `keeper/` — Node keeper bot: generates/commits hash chains (encrypted at
  rest), reveals per round, rotation, health endpoint. See keeper/README.md
  (Railway deploy, volume required, bot wallet env-only, ~1 GRAM float).
- `Riser-original/` — untouched clone of the RISE original for reference.

Live on-chain when house+token+bank+chain are set: ALL 12 tables.
Single-shot (dice, roulette, slots, plinko, keno, baccarat, hilo) settle
from one reveal; interactive (mines, blackjack, Casino Hold'em, heads-up,
two-seat) are on-chain sessions — every hit/pick/street is a signed action
settled by the next chain link, so future cards/tiles are never derivable
from an earlier reveal. Locks 7/30/90 (weight = amount x 1/1.5/2),
pilgrimage + faith, staker-pot claims, tithe scrolls and the holy lottery
are on-chain too (see AUDIT-v4.md; competition/pay desk remain honestly
labelled off-chain). Loss split 70 bank / 15 dead (batched burn) / 10
staker pot (distributed by weighted locks) / 5 buyback. Economics fixes
vs original: keno per-pick full-card table (was 2000% RTP at 1 pick),
baccarat banker 1.95x (was 101% RTP), mines fair x0.97.

Deploy order (owner wallet signs; keeper is a low-balance bot wallet):
1. Deploy house v4 (owner = keeper initially in init data).
2. SetKeeper to the keeper bot wallet; start keeper; it commits chain #1.
3. SetToken (RISER Jetton) -> read get_wallet_address(house) ->
   SetHouseJettonWallet -> SetDeadWallet -> fund bank.
4. Set VITE_HOUSE_ADDRESS to the v4 house, deploy app (Vercel).
5. Audit before mainnet value. Keeper downtime past 10 min pays players
   max payout — monitor keeper /health.

Testnet: owner 0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3;
v4 house predicted 0QCWoF5pHxSAxqIK0ciqD7IK1YJU1ZFicMq853RIJt_OgbIc
(not yet deployed; v3 0QBaB49fcw_zwxRPfww9LqptT5HAH4yEYBicpFifOLHzPOwy
superseded before deploy). Old houses abandoned: v1
0QAGsPhBOciTuMhnejMXPmOF1LMwZpt6JtjE4bkJE84lncUA (token mistakenly set to
owner wallet), v2 0QDEPXQOWVXQcpMKCN8IDArpMDYoCkpTpWsXXRgiT6n2yUVk
(Fortuna design, bank funded with test RISER — owner-withdraw before
abandoning). Mainnet owner UQA6edzzStY7scTPMoDLhFM9DiZKkeIviXmUtaZbMwuykCIk;
recompute mainnet house for v4 code before mainnet.


House v4 testnet: 0QCWoF5pHxSAxqIK0ciqD7IK1YJU1ZFicMq853RIJt_OgbIc

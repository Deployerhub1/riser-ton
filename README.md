# Riser on TON — Covenant Floor

Exact copy of Deployerhub1/Riser (Covenant Floor, RISE) rebuilt on TON.
Randomness: Fortuna threshold-BLS VRF (live mainnet
UQAao6PxnFWUAPfPRPbWwe6ZZxMPrBhEhp4ISmwP1rIp8OLc, testnet
0QAHAhzkfTlT0xW4jL2tCkaOJRBPaWvASmdv8oVNsOHnkeYT). Game token: RISER Jetton
(TEP-74, 9 decimals assumed), set on the house by the owner (v2: token
correctable until the house jetton wallet is set, then locked).

- `app/` — Vite React frontend, exact UI/styles/copy, TON Connect wallet.
  Build: `cd app && npm install && npm run build`. Env: VITE_TON_NETWORK,
  VITE_HOUSE_ADDRESS (empty until house deployed; rounds are labelled preview).
- `contract/` — Tolk CovenantHouse v2 (code hash
  `6F4290025753D18540D462814F403806E8D832C1BD7B1EE8EBD508521339F7DD`) +
  sandbox tests (19/19) + print-only deploy
  script. Compile: `cd contract && npm install && npm run compile && npm test`.
- `Riser-original/` — untouched clone of the RISE original for reference.

Live on-chain when house+token+bank are set: dice, roulette, slots, plinko,
keno, baccarat, hilo settle from the Fortuna beta at the original payouts;
loss split 70 bank / 15 dead / 10 staker pot / 5 buyback; reclaim after 1h if
VRF never answers. Blackjack, mines, hold'em, heads-up, two-seat settle
on-device for now (labelled in UI) — phase 2 is stateful on-chain rounds.

Deploy order (owner wallet signs; no keys in code):
1. Testnet house deploy (contract/scripts/deploy.mjs prints address/StateInit).
2. SetToken (RISER Jetton master) -> read get_wallet_address(house) ->
   SetHouseJettonWallet -> SetDeadWallet -> fund bank.
3. Set VITE_HOUSE_ADDRESS, deploy app (Vercel), fix tonconnect manifest URL
   to the real domain.
4. Audit before mainnet value. Fortuna has no slashing yet; operator liveness
   is the trust assumption, mitigated by the 1h reclaim.

Owner wallet (Ibrahim, Dec 17 2026): UQA6edzzStY7scTPMoDLhFM9DiZKkeIviXmUtaZbMwuykCIk
(uninitialized, 0 TON on mainnet+testnet when checked — fund before deploy).
RISER Jetton will be created later on a launchpad; set it on the house once
it exists. Predicted house addresses with the mainnet owner above must be
recomputed for v2 code before mainnet (old v1 predictions are stale).
Testnet (owner 0QCV3K0pACeXF2KtrPRxVJ21ZHG2-zrCHWr51WpFdOZI7jK3): v2 house
0QDEPXQOWVXQcpMKCN8IDArpMDYoCkpTpWsXXRgiT6n2yUVk — deploy this and point
VITE_HOUSE_ADDRESS at it. The v1 testnet house
0QAGsPhBOciTuMhnejMXPmOF1LMwZpt6JtjE4bkJE84lncUA is abandoned (owner wallet
mistakenly set as token, v1 SetToken once-only; ~0.6 testnet TON stranded,
recoverable only by temporarily pointing VITE_HOUSE_ADDRESS back at it and
using OwnerWithdrawTon). Test RISER jetton (already created + minted):
0QBGLdsY1W4L3qpLMDNUnt5RCXuzleFhMkey9nJPOK95_QSd.

House v2 testnet: 0QDEPXQOWVXQcpMKCN8IDArpMDYoCkpTpWsXXRgiT6n2yUVk (v1 abandoned after wrong-token set).

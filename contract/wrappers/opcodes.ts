// CovenantHouse (Riser on TON) — shared opcode / encoding constants.
// Frontend and contract MUST agree on these exact values.

export const OP = {
  // Fortuna VRF (byte-identical to Fortuna's wire types)
  RequestRandomness: 0x00000030, // house -> Fortuna {queryId:uint64, seed:uint256, callbackGas:coins}
  VrfCallback: 0x00000050, //       Fortuna -> house {queryId:uint64, beta:uint256}

  // House ops (pinned with the frontend)
  SetToken: 0x52495301, //            {token:address}   owner; correctable until wallet set (v2)
  SetHouseJettonWallet: 0x52495302, //{wallet:address}  owner, once, after SetToken
  SetDeadWallet: 0x52495303, //       {dead:address}    owner
  Withdraw: 0x52495304, //            {amount:coins}
  Play: 0x52495305, //                {game:uint8, choice:uint16, stake:coins, picks:uint64}
  Reclaim: 0x52495306, //             {queryId:uint64}
  OwnerWithdrawBank: 0x52495307, //   {amount:coins}    owner, amount <= bank - reserved
  OwnerWithdrawTon: 0x52495308, //    {amount:coins}    owner, keeps >= 0.1 TON in house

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
// Beta stream (reproduce settlements off-chain):
//   rand(counter, n) = (hash(cell(beta:uint256, counter:uint32)) >> 192) % n
//   counter starts at 0, increments on every draw attempt incl. rejections.
//   Draw order: dice 2x n=6; roulette 1x n=37; slots 3x n=6;
//   plinko 8x n=2 (1 = right); keno rejection n=40 until 10 unique (value+1);
//   baccarat rejection n=52, deal P,B,P,B then thirds per rules;
//   hilo 2 distinct n=52. Card: rank = card % 13 (0=A..12=K), suit = card / 13.

export const FORTUNA_MAINNET = 'UQAao6PxnFWUAPfPRPbWwe6ZZxMPrBhEhp4ISmwP1rIp8OLc';
export const FORTUNA_TESTNET = '0QAHAhzkfTlT0xW4jL2tCkaOJRBPaWvASmdv8oVNsOHnkeYT';

// Raw jetton units, 9 decimals assumed.
export const TOKEN_DECIMALS = 9;
export const MIN_STAKE = 1_000_000_000n; // 1 token
export const MAX_STAKE = 500_000_000_000_000n; // 500,000 tokens
export const KENO_MAX_STAKE = 10_000_000_000_000n; // 10,000 tokens
export const KENO_PAYOUT_CAP = 10_000_000_000_000n; // 10,000 tokens

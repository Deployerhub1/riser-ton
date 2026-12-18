import { beginCell } from '@ton/core';

// Initial HouseStorage cell (v3). Layout MUST match
// contracts/CovenantHouse.tolk:
//   root:     owner, keeper, ^Config, ^Counters, ^Maps, ^Chain
//             keeper defaults to owner at deploy (SetKeeper to change).
//   Config:   jettonMaster, tokenSet, houseJettonWallet, walletSet,
//             deadWallet, deadSet. Unset addresses hold the owner as a
//             placeholder (Tolk `address` cannot store addr_none); the
//             bool flags say whether each is really set.
//   Counters: bank, burned, nonce, stakerPot, buybackBalance, reserved,
//             deadPending, pendingCount, headNonce, tailNonce
//   Maps:     vault, pending, lastSettlement (empty maps = 0 bit each)
//   Chain:    commitment, revealsLeft, totalReveals, active,
//             nextCommitment, nextReveals, nextSet (all zero/false:
//             no chain until the first CommitChain)
export function houseInitData({ owner, keeper = owner }) {
  const config = beginCell()
    .storeAddress(owner) // jettonMaster placeholder
    .storeBit(false) //    tokenSet
    .storeAddress(owner) // houseJettonWallet placeholder
    .storeBit(false) //    walletSet
    .storeAddress(owner) // deadWallet placeholder
    .storeBit(false) //    deadSet
    .endCell();
  const counters = beginCell()
    .storeCoins(0n) //   bank
    .storeCoins(0n) //   burned
    .storeUint(0, 64) // nonce
    .storeCoins(0n) //   stakerPot
    .storeCoins(0n) //   buybackBalance
    .storeCoins(0n) //   reserved
    .storeCoins(0n) //   deadPending
    .storeUint(0, 32) // pendingCount
    .storeUint(0, 64) // headNonce
    .storeUint(0, 64) // tailNonce
    .endCell();
  const maps = beginCell()
    .storeBit(false) // vault: empty map
    .storeBit(false) // pending: empty map
    .storeBit(false) // lastSettlement: empty map
    .endCell();
  const chain = beginCell()
    .storeUint(0n, 256) // commitment
    .storeUint(0, 32) //   revealsLeft
    .storeUint(0, 32) //   totalReveals
    .storeBit(false) //    active
    .storeUint(0n, 256) // nextCommitment
    .storeUint(0, 32) //   nextReveals
    .storeBit(false) //    nextSet
    .endCell();
  return beginCell()
    .storeAddress(owner)
    .storeAddress(keeper)
    .storeRef(config)
    .storeRef(counters)
    .storeRef(maps)
    .storeRef(chain)
    .endCell();
}

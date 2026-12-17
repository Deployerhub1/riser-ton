import { beginCell } from '@ton/core';

// Initial HouseStorage cell. Layout MUST match contracts/CovenantHouse.tolk:
//   root:     owner, fortuna, ^Config, ^Counters, ^Maps
//   Maps:     vault, pending, lastSettlement (empty maps = 0 bit each)
//   Config:   jettonMaster, tokenSet, houseJettonWallet, walletSet,
//             deadWallet, deadSet. Unset addresses hold the owner as a
//             placeholder (Tolk `address` is a fixed 267-bit internal
//             address and cannot store addr_none); the bool flags say
//             whether each is really set, getters return null until then.
//   Counters: bank, burned, nonce, stakerPot, buybackBalance, reserved
// Empty maps serialize as a single zero bit.
export function houseInitData({ owner, fortuna }) {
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
    .endCell();
  const maps = beginCell()
    .storeBit(false) // vault: empty map
    .storeBit(false) // pending: empty map
    .storeBit(false) // lastSettlement: empty map
    .endCell();
  return beginCell()
    .storeAddress(owner)
    .storeAddress(fortuna)
    .storeRef(config)
    .storeRef(counters)
    .storeRef(maps)
    .endCell();
}

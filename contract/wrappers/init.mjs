import { beginCell } from '@ton/core';

// Initial HouseStorage cell (v5; layout unchanged from v4 — v5
// session state lives in session cells, not init data). Layout MUST match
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
//             nextCommitment, nextReveals, nextSet, paused, ^V4
//   V4:       ^V4Counters, ^Chapel, ^Maps2, ^Maps3
//   V4Counters: sessionNonce, sessionCount, lockNonce, lockedTotal,
//             totalWeighted, rewardPerWeight, stakerUndistributed
//   Chapel:   lotteryPot, lotteryCarry, lotteryRound (=1), lotteryState,
//             lotteryCloseTime, lotteryTotalScrolls, lotteryEntryCount,
//             lotteryHead, lotteryTail, lotteryEntryNonce,
//             lastWinnerEntryId, lastPrize
//   Maps2:    sessions, locks, lockHeads, stakeAccts (empty)
//   Maps3:    faith, scrolls, lotteryEntries, lotteryEntryOf (empty)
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
  const v4Counters = beginCell()
    .storeUint(0, 64) // sessionNonce
    .storeUint(0, 32) // sessionCount
    .storeUint(0, 64) // lockNonce
    .storeCoins(0n) //   lockedTotal
    .storeCoins(0n) //   totalWeighted
    .storeUint(0n, 256) // rewardPerWeight
    .storeCoins(0n) //   stakerUndistributed
    .endCell();
  const chapel = beginCell()
    .storeCoins(0n) //   lotteryPot
    .storeCoins(0n) //   lotteryCarry
    .storeUint(1, 64) // lotteryRound starts at 1
    .storeUint(0, 8) //  lotteryState: open
    .storeUint(0, 64) // lotteryCloseTime
    .storeUint(0, 64) // lotteryTotalScrolls
    .storeUint(0, 32) // lotteryEntryCount
    .storeUint(0, 64) // lotteryHead
    .storeUint(0, 64) // lotteryTail
    .storeUint(0, 64) // lotteryEntryNonce
    .storeUint(0, 64) // lastWinnerEntryId
    .storeCoins(0n) //   lastPrize
    .endCell();
  const maps2 = beginCell()
    .storeBit(false) // sessions
    .storeBit(false) // locks
    .storeBit(false) // lockHeads
    .storeBit(false) // stakeAccts
    .endCell();
  const maps3 = beginCell()
    .storeBit(false) // faith
    .storeBit(false) // scrolls
    .storeBit(false) // lotteryEntries
    .storeBit(false) // lotteryEntryOf
    .endCell();
  const v4 = beginCell()
    .storeRef(v4Counters)
    .storeRef(chapel)
    .storeRef(maps2)
    .storeRef(maps3)
    .endCell();
  const chain = beginCell()
    .storeUint(0n, 256) // commitment
    .storeUint(0, 32) //   revealsLeft
    .storeUint(0, 32) //   totalReveals
    .storeBit(false) //    active
    .storeUint(0n, 256) // nextCommitment
    .storeUint(0, 32) //   nextReveals
    .storeBit(false) //    nextSet
    .storeBit(false) //    paused
    .storeCoins(0n) //     refundOwed
    .storeRef(v4)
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

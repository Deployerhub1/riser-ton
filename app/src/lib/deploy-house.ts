import { Address, beginCell, Cell, contractAddress, storeStateInit } from "@ton/core";
import { NETWORK, parseAddress } from "@/lib/chain";

/**
 * The compiled CovenantHouse v3 code (hash-chain fairness), exactly
 * as built from contract/contracts/CovenantHouse.tolk (Tolk 1.5.0).
 * Code hash: 1A7B749506D9F4B0B34F54815BA2D7B1F285B55F2EAEBDA4DD7F1E8C30B83C68
 * Embedded so the owner can deploy the house from the connected
 * wallet in one tap. No keys ever leave the wallet; the wallet signs
 * the deploy. If the contract is rebuilt, re-embed codeBoc64 and
 * codeHashHex from contract/build/CovenantHouse.compiled.json and
 * confirm houseInitData against contract/wrappers/init.mjs.
 */
export const HOUSE_CODE_READY = true;

const HOUSE_CODE_BOC =
  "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";

export const HOUSE_CODE_HASH = "1A7B749506D9F4B0B34F54815BA2D7B1F285B55F2EAEBDA4DD7F1E8C30B83C68";

/**
 * Initial house storage for v3, matching contract/wrappers/init.mjs:
 * root owner, keeper, ^Config, ^Counters, ^Maps, ^Chain. The keeper
 * starts as the owner; the owner can point it at a dedicated keeper
 * wallet from the house desk with SetKeeper. Counters and chain start
 * at zero — no fairness chain is committed at deploy, so live rounds
 * stay shut until the first chain is committed.
 */
export function houseInitData(owner: Address, keeper: Address = owner): Cell {
  const config = beginCell()
    .storeAddress(owner) // jettonMaster placeholder until tokenSet
    .storeBit(false)
    .storeAddress(owner) // houseJettonWallet placeholder until walletSet
    .storeBit(false)
    .storeAddress(owner) // deadWallet placeholder until deadSet
    .storeBit(false)
    .endCell();
  const counters = beginCell()
    .storeCoins(0n) // bank
    .storeCoins(0n) // burned
    .storeUint(0, 64) // nonce
    .storeCoins(0n) // stakerPot
    .storeCoins(0n) // buybackBalance
    .storeCoins(0n) // reserved
    .storeCoins(0n) // deadPending
    .storeUint(0, 32) // pendingCount
    .storeUint(0, 64) // headNonce
    .storeUint(0, 64) // tailNonce
    .endCell();
  const maps = beginCell().storeBit(false).storeBit(false).storeBit(false).endCell();
  const chain = beginCell()
    .storeUint(0n, 256) // commitment
    .storeUint(0, 32) // revealsLeft
    .storeUint(0, 32) // totalReveals
    .storeBit(false) // active
    .storeUint(0n, 256) // nextCommitment
    .storeUint(0, 32) // nextReveals
    .storeBit(false) // nextSet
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

export type HouseDeploy = {
  /** Predicted house address for this owner on this network. */
  address: string;
  /** StateInit, base64, ready for TonConnect. */
  stateInit: string;
};

/**
 * Work out the house address and deploy package for an owner wallet.
 * Keeper starts as the owner, so the address is derived from the
 * owner alone.
 */
export function houseDeployFor(ownerValue: string): HouseDeploy | null {
  const owner = parseAddress(ownerValue);
  if (!owner) return null;
  const code = Cell.fromBase64(HOUSE_CODE_BOC);
  const data = houseInitData(owner, owner);
  const address = contractAddress(0, { code, data });
  const stateInit = beginCell().store(storeStateInit({ code, data })).endCell();
  return {
    address: address.toString({ bounceable: false, testOnly: NETWORK === "testnet" }),
    stateInit: stateInit.toBoc().toString("base64"),
  };
}

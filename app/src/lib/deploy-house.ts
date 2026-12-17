import { Address, beginCell, Cell, contractAddress, storeStateInit } from "@ton/core";
import { FORTUNA_ADDRESS, NETWORK, parseAddress } from "@/lib/chain";

/**
 * The compiled CovenantHouse code, exactly as built from
 * contract/contracts/CovenantHouse.tolk (Tolk 1.5.0).
 * Code hash: DF4C64244B1389A24D0E4B714AE6DEE9D12353B55276AD2396D1F4EF266C0BFD
 * This lets the owner deploy the house from the connected wallet in one
 * tap. No keys ever leave the wallet; Tonkeeper signs the deploy.
 */
const HOUSE_CODE_BOC =
  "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" +
  "SVNGusMA4pLbMeAwkTDi4g==";

export const HOUSE_CODE_HASH = "DF4C64244B1389A24D0E4B714AE6DEE9D12353B55276AD2396D1F4EF266C0BFD";

/** Initial house storage. Layout matches the contract and wrappers/init.mjs. */
function houseInitData(owner: Address, fortuna: Address): Cell {
  const config = beginCell()
    .storeAddress(owner)
    .storeBit(false)
    .storeAddress(owner)
    .storeBit(false)
    .storeAddress(owner)
    .storeBit(false)
    .endCell();
  const counters = beginCell()
    .storeCoins(0n)
    .storeCoins(0n)
    .storeUint(0, 64)
    .storeCoins(0n)
    .storeCoins(0n)
    .storeCoins(0n)
    .endCell();
  const maps = beginCell().storeBit(false).storeBit(false).storeBit(false).endCell();
  return beginCell()
    .storeAddress(owner)
    .storeAddress(fortuna)
    .storeRef(config)
    .storeRef(counters)
    .storeRef(maps)
    .endCell();
}

export type HouseDeploy = {
  /** Predicted house address for this owner on this network. */
  address: string;
  /** StateInit, base64, ready for TonConnect. */
  stateInit: string;
};

/** Work out the house address and deploy package for an owner wallet. */
export function houseDeployFor(ownerValue: string): HouseDeploy | null {
  const owner = parseAddress(ownerValue);
  const fortuna = parseAddress(FORTUNA_ADDRESS);
  if (!owner || !fortuna) return null;
  const code = Cell.fromBase64(HOUSE_CODE_BOC);
  const data = houseInitData(owner, fortuna);
  const address = contractAddress(0, { code, data });
  const stateInit = beginCell().store(storeStateInit({ code, data })).endCell();
  return {
    address: address.toString({ bounceable: false, testOnly: NETWORK === "testnet" }),
    stateInit: stateInit.toBoc().toString("base64"),
  };
}

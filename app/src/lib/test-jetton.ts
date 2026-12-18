import { Address, beginCell, contractAddress, Dictionary, storeStateInit, Cell } from "@ton/core";
import { NETWORK, parseAddress } from "@/lib/chain";

/**
 * One-tap TEST jetton for testnet rehearsal only.
 *
 * The minter and wallet code cells below are the standard TEP-74 jetton
 * contracts exactly as shipped by @ton-community/assets-sdk 0.0.5
 * (JettonMinter.code / JettonWallet.code) — embedded, not hand-rolled:
 *   minter code hash 0571976c63ec1b7550230a2609dbedb36e1b64ef8d022a16b34ea57063185b2f
 *   wallet code hash a760d629d5343e76d045017d9dc216fc8a307a8377815feb2b0a5c490e733486
 * This is a throwaway test token so the house can be rehearsed end to
 * end. The real RISER is created later on a launchpad and set on the
 * mainnet house; nothing here touches mainnet.
 */

const MINTER_CODE_B64 =
  "te6cckECDgEAAqMAART/APSkE/S88sgLAQIBYgILAgLMAwoB9dkGOASS+B8ADoaYGAuNhJL4HwfSB9IBj9ABi465D9ABj9ABg51N" +
  "oAAWmP6Z/2omh9AH0gamoYQAqpOF1HGZqamxsommOC+XAkgX0gfQBqGBBoQDBrkP0AGBKIGigheASKUCgZ5CgCfQEsZ4tmZmT2qn" +
  "BBCD3uy+8pOF1AQE9I7gNjc3AfoA+kD4KFQSBnBUIBNUFAPIUAT6AljPFgHPFszJIsjLARL0APQAywDJ+QBwdMjLAsoHy//J0FAG" +
  "xwXy4EqhA0VFyFAE+gJYzxbMzMntVAH6QDAg1wsBwwCRW+MN4IIQLHa5c1JwuuMCNTc3I8AD4wI1AsAEBQYICQA+ghDVMnbbcIAQ" +
  "yMsFUAPPFiL6AhLLassfyz/JgEL7AAH+Nl8DggiYloAVoBW88uBLAvpA0wAwlcghzxbJkW3ighDRc1QAcIAYyMsFUAXPFiT6AhTL" +
  "ahPLHxTLPyP6RDBwuo4z+ChEA3BUIBNUFAPIUAT6AljPFgHPFszJIsjLARL0APQAywDJ+QBwdMjLAsoHy//J0M8WlmwicAHLAeL0" +
  "AAcACsmAQPsAADQzUDXHBfLgSQP6QDBZyFAE+gJYzxbMzMntVABCjhhRJMcF8uBJ1DBDAMhQBPoCWM8WzMzJ7VTgXwWED/LwAJOz" +
  "8FCIBuCoQCaoKAeQoAn0BLGeLAOeLZmSRZGWAiXoAegBlgGSQfIA4OmRlgWUD5f/k6DvADGRlgqxniygCfQEJ5bWJZmZkuP2AQID" +
  "emAMDQB9rbz2omh9AH0gamoYNhj8FAC4KhAJqgoB5CgCfQEsZ4sA54tmZJFkZYCJegB6AGWAZPyAODpkZYFlA+X/5OhAAB+vFvai" +
  "aH0AfSBqahg/qpBAkHLobw==" ;
const WALLET_CODE_B64 =
  "te6cckECEgEAAzQAART/APSkE/S88sgLAQIBYgIRAgLMAwYCAdQEBQDDCDHAJJfBOAB0NMDAXGwlRNfA/AL4PpA+kAx+gAxcdch+" +
  "gAx+gAwc6m0AALTH4IQD4p+pVIgupUxNFnwCOCCEBeNRRlSILqWMUREA/AJ4DWCEFlfB7y6k1nwCuBfBIQP8vCAAET6RDBwuvLhT" +
  "YAIBSAcOAgEgCAoB8QD0z/6APpAIfAB7UTQ+gD6QPpA1DBRNqFSKscF8uLBKML/8uLCVDRCcFQgE1QUA8hQBPoCWM8WAc8WzMkiy" +
  "MsBEvQA9ADLAMkg+QBwdMjLAsoHy//J0AT6QPQEMfoAINdJwgDy4sR3gBjIywVQCM8WcPoCF8trE8yAJAK6CEBeNRRnIyx8Zyz9Q" +
  "B/oCIs8WUAbPFiX6AlADzxbJUAXMI5FykXHiUAioE6CCCOThwKoAggiYloCgoBS88uLFBMmAQPsAECPIUAT6AljPFgHPFszJ7VQD" +
  "9ztRND6APpA+kDUMAjTP/oAUVGgBfpA+kBTW8cFVHNtcFQgE1QUA8hQBPoCWM8WAc8WzMkiyMsBEvQA9ADLAMn5AHB0yMsCygfL/" +
  "8nQUA3HBRyx8uLDCvoAUaihggiYloCCCJiWgBK2CKGCCOThwKAYoSfjDyXXCwHDACOALDA0AcFJ5oBihghBzYtCcyMsfUjDLP1j6" +
  "AlAHzxZQB88WyXGAEMjLBSTPFlAG+gIVy2oUzMlx+wAQJBAjAA4QSRA4N18EAHbCALCOIYIQ1TJ223CAEMjLBVAIzxZQBPoCFstq" +
  "EssfEss/yXL7AJM1bCHiA8hQBPoCWM8WAc8WzMntVAIBIA8QANs7UTQ+gD6QPpA1DAH0z/6APpAMFFRoVJJxwXy4sEnwv/y4sKCC" +
  "OThwKoAFqAWvPLiw4IQe92X3sjLHxXLP1AD+gIizxYBzxbJcYAYyMsFJM8WcPoCy2rMyYBA+wBAE8hQBPoCWM8WAc8WzMntVIACD" +
  "IAg1yHtRND6APpA+kDUMATTH4IQF41FGVIguoIQe92X3hO6ErHy4sXTPzH6ADAToFAjyFAE+gJYzxYBzxbMye1UgABug9gXaiaH0" +
  "AfSB9IGoYfCn2Es=" ;

export const TEST_RISER_SUPPLY = 10_000_000n * 10n ** 9n;

// TEP-64 on-chain metadata keys are sha256(field name), precomputed.
const METADATA: [string, string][] = [
  ["82a3537ff0dbce7eec35d69edc3a189ee6f17d82f353a553f9aa96cb0be3ce89", "RISER"],
  ["b76a7ca153c24671658335bbd08946350ffc621fa1c516e7123095d4ffd5c581", "RISER"],
  ["ee80fd2f1e03480e2282363596ee752d7bb27f50776b95086a0279189675923e", "9"],
  [
    "c9046f7a37ad0ea7cee73355984fa5428982f8b37c8f7bcec91f7ac71a7cd104",
    "Test RISER for Covenant Floor testnet rehearsal. Not the launchpad token.",
  ],
];

function contentCell(): Cell {
  const dict = Dictionary.empty(Dictionary.Keys.Buffer(32), Dictionary.Values.Cell());
  for (const [keyHex, value] of METADATA) {
    dict.set(
      Buffer.from(keyHex, "hex"),
      beginCell().storeUint(0, 8).storeStringTail(value).endCell(),
    );
  }
  return beginCell().storeUint(0, 8).storeDict(dict).endCell();
}

export type TestJettonDeploy = {
  /** Jetton master (minter) address, friendly testnet form. */
  address: string;
  /** StateInit, base64, ready for TonConnect. */
  stateInit: string;
  /** Mint message body, base64, ready for TonConnect. */
  mintPayload: string;
};

/**
 * Deterministic test-jetton deploy package for an owner wallet.
 * Address depends only on owner + fixed metadata, so the panel can
 * show it before anything is signed, and re-deriving always matches.
 * Returns null off testnet or for an unreadable owner address.
 */
export function testJettonDeployFor(owner: string): TestJettonDeploy | null {
  if (NETWORK !== "testnet") return null;
  const admin = parseAddress(owner);
  if (!admin) return null;
  const code = Cell.fromBase64(MINTER_CODE_B64);
  const walletCode = Cell.fromBase64(WALLET_CODE_B64);
  // Minter data: totalSupply, admin, content ref, jetton wallet code ref.
  const data = beginCell()
    .storeCoins(0)
    .storeAddress(admin)
    .storeRef(contentCell())
    .storeRef(walletCode)
    .endCell();
  const address = contractAddress(0, { code, data });
  const stateInit = beginCell().store(storeStateInit({ code, data })).endCell();
  // Mint opcode 21: queryId, to, walletForwardValue, ref(internal transfer).
  const internalTransfer = beginCell()
    .storeUint(0x178d4519, 32)
    .storeUint(0, 64)
    .storeCoins(TEST_RISER_SUPPLY)
    .storeAddress(address)
    .storeAddress(admin)
    .storeCoins(0)
    .storeMaybeRef(null)
    .endCell();
  const mintPayload = beginCell()
    .storeUint(21, 32)
    .storeUint(0, 64)
    .storeAddress(admin)
    .storeCoins(50_000_000n)
    .storeRef(internalTransfer)
    .endCell();
  return {
    address: address.toString({ bounceable: false, testOnly: true }),
    stateInit: stateInit.toBoc().toString("base64"),
    mintPayload: mintPayload.toBoc().toString("base64"),
  };
}

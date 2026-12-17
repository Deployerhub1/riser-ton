import { useState } from "react";
import { Field, Figure, Ghost, Panel, Pill } from "@/components/ui";
import { explorerAddressUrl, HOUSE_ADDRESS, sameAddress } from "@/lib/chain";
import { jettonWalletOf, useFloor } from "@/lib/floor-store";
import { shortAddr } from "@/lib/utils";

export function HousePage() {
  const account = useFloor((s) => s.account);
  const owner = useFloor((s) => s.owner);
  const houseRead = useFloor((s) => s.houseRead);
  const bank = useFloor((s) => s.bank);
  const burned = useFloor((s) => s.burned);
  const nonce = useFloor((s) => s.nonce);
  const stakerPot = useFloor((s) => s.stakerPot);
  const buyback = useFloor((s) => s.buyback);
  const dead = useFloor((s) => s.dead);
  const token = useFloor((s) => s.token);
  const fortuna = useFloor((s) => s.fortuna);
  const houseJettonWallet = useFloor((s) => s.houseJettonWallet);
  const setToken = useFloor((s) => s.setToken);
  const setDead = useFloor((s) => s.setDead);
  const setJettonWallet = useFloor((s) => s.setJettonWallet);
  const fundBank = useFloor((s) => s.fundBank);
  const [tokenInput, setTokenInput] = useState("");
  const [deadInput, setDeadInput] = useState("");
  const [walletInput, setWalletInput] = useState("");
  const [walletNote, setWalletNote] = useState("");
  const [fund, setFund] = useState("");

  const isOwner = sameAddress(account, owner);
  const tokenSet = Boolean(token);
  const walletSet = Boolean(houseJettonWallet);

  async function findHouseWallet() {
    if (!token || !HOUSE_ADDRESS) {
      setWalletNote("Set the RISER token first. The house jetton wallet comes from that token.");
      return;
    }
    setWalletNote("Asking the RISER token for the house jetton wallet.");
    try {
      const found = await jettonWalletOf(token, HOUSE_ADDRESS);
      if (found) {
        setWalletInput(found);
        setWalletNote("Found it and filled it in below. Check it, then set it once.");
      } else {
        setWalletNote("The token did not answer with a house jetton wallet. Nothing was filled in.");
      }
    } catch {
      setWalletNote("The token could not be read just now. Nothing was filled in.");
    }
  }

  if (houseRead === "not-deployed") {
    return (
      <div>
        <p className="eyebrow">Owner only</p>
        <h1 className="page-title">House not deployed yet</h1>
        <p className="lede">
          The house contract is not deployed on TON yet, so there is no owner to read and no desk
          to open. Once it is deployed and its address is set for this site, this page opens for
          the owner wallet.
        </p>
      </div>
    );
  }
  if (houseRead === "reading") {
    return <p className="text-muted">Reading the owner from the house.</p>;
  }
  if (!isOwner) {
    return (
      <div>
        <p className="eyebrow">Owner only</p>
        <h1 className="page-title">House desk closed</h1>
        <p className="lede">This page opens only when the owner wallet is connected. The owner is {shortAddr(owner)}.</p>
      </div>
    );
  }

  return (
    <div className="grid gap-4">
      <div>
        <p className="eyebrow">Owner</p>
        <h1 className="page-title">House</h1>
        <p className="lede">One owner. That address funds the bank. There is no second signer.</p>
      </div>
      <Panel>
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-3">
          <Figure label="Bank" value={bank ?? "Unread"} hint={bank === "0" ? "Empty" : "RISER"} />
          <Figure label="Burned" value={burned ?? "Unread"} hint="RISER" />
          <Figure label="Nonce" value={nonce ?? "Unread"} />
          <Figure label="Staker pot" value={stakerPot ?? "Unread"} hint="RISER" />
          <Figure label="Buyback" value={buyback ?? "Unread"} hint="RISER" />
          <Figure label="Dead wallet" value={shortAddr(dead)} />
        </div>
        <p className="mt-4 text-xs text-muted">
          House{" "}
          <a className="text-lime" href={explorerAddressUrl(HOUSE_ADDRESS)} target="_blank" rel="noreferrer">
            {HOUSE_ADDRESS}
          </a>
        </p>
        {fortuna ? (
          <p className="mt-2 text-xs text-muted">
            Fortuna VRF{" "}
            <a className="text-lime" href={explorerAddressUrl(fortuna)} target="_blank" rel="noreferrer">
              {fortuna}
            </a>
            . Each live round carries 0.35 TON from the player for the Fortuna fee, the answer
            coming back, and a small reserve. The stake itself comes out of the vault in RISER.
          </p>
        ) : null}
      </Panel>

      <Panel>
        <h2 className="text-base font-bold">RISER address</h2>
        <p className="mt-2 text-xs text-muted">
          {tokenSet ? `Already set to ${token}. It cannot be replaced.` : "Paste the Jetton token address. This can be set once."}
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Token</span>
            <Field
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="Paste the full TON address"
              disabled={tokenSet}
              aria-label="RISER token address"
            />
          </label>
          <Pill disabled={tokenSet || !tokenInput} onClick={() => void setToken(tokenInput.trim())}>
            Set token
          </Pill>
        </div>
      </Panel>

      <Panel>
        <h2 className="text-base font-bold">House jetton wallet</h2>
        <p className="mt-2 text-xs text-muted">
          {walletSet
            ? `Already set to ${houseJettonWallet}. It cannot be replaced.`
            : "On TON the house holds RISER in its own jetton wallet. Read that wallet from the RISER token for the house address, paste it here, and set it once. Use the button below to read it for you, then check what it filled in before you set it."}
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">House jetton wallet</span>
            <Field
              value={walletInput}
              onChange={(e) => setWalletInput(e.target.value)}
              placeholder="Paste the full TON address"
              disabled={walletSet}
              aria-label="House jetton wallet address"
            />
          </label>
          <Ghost disabled={walletSet || !tokenSet} onClick={() => void findHouseWallet()}>
            Read it from the token
          </Ghost>
          <Pill disabled={walletSet || !walletInput} onClick={() => void setJettonWallet(walletInput.trim())}>
            Set house jetton wallet
          </Pill>
        </div>
        {walletNote ? <p className="mt-3 text-xs text-muted">{walletNote}</p> : null}
      </Panel>

      <Panel>
        <h2 className="text-base font-bold">Dead wallet</h2>
        <p className="mt-2 text-xs text-muted">Set once. 15% of a net loss is sent here.</p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Address</span>
            <Field value={deadInput} onChange={(e) => setDeadInput(e.target.value)} placeholder="Paste the full TON address" aria-label="Dead wallet" />
          </label>
          <Pill disabled={!deadInput} onClick={() => void setDead(deadInput.trim())}>
            Set dead wallet
          </Pill>
        </div>
      </Panel>

      <Panel>
        <h2 className="text-base font-bold">Fund the bank</h2>
        <p className="mt-2 text-xs text-muted">Wins are paid from this balance. Funding sends RISER from your wallet to the house and needs the token set first. It carries 0.15 TON for gas.</p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Amount</span>
            <Field inputMode="decimal" value={fund} onChange={(e) => setFund(e.target.value)} placeholder="Amount" aria-label="Bank funding amount" />
          </label>
          <Pill disabled={!tokenSet || !fund} onClick={() => void fundBank(fund)}>
            Fund
          </Pill>
        </div>
      </Panel>
    </div>
  );
}

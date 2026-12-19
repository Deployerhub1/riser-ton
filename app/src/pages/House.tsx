import { useEffect, useMemo, useState } from "react";
import { useTonConnectUI, useTonWallet } from "@tonconnect/ui-react";
import { Address, beginCell } from "@ton/core";
import { Field, Figure, Ghost, Panel, Pill } from "@/components/ui";
import {
  explorerAddressUrl,
  HOUSE_ADDRESS,
  KEEPER_BOT_ADDRESS,
  NETWORK,
  OWNER_ADDRESS,
  sameAddress,
} from "@/lib/chain";
import { HOUSE_CODE_READY, houseDeployFor } from "@/lib/deploy-house";
import { shortHex } from "@/lib/fairness";
import {
  formatUnits,
  jettonWalletOf,
  parseUnits,
  useFloor,
  validateJettonMaster,
  type JettonInfo,
} from "@/lib/floor-store";
import { readAccount } from "@/lib/reads";
import { testJettonDeployFor } from "@/lib/test-jetton";
import { shortAddr } from "@/lib/utils";

/**
 * One-tap house deploy for the owner. A wallet alone cannot attach a
 * contract to a transfer, so this page builds the exact deploy package
 * for the connected wallet and asks the wallet to sign it. The connected
 * wallet becomes the house owner, so connect the wallet you mean to own
 * the house with, on the network shown, with at least 0.6 TON for the
 * 0.5 TON deploy plus gas.
 */
function DeployPanel() {
  const account = useFloor((s) => s.account);
  const ton = useFloor((s) => s.ton);
  const connect = useFloor((s) => s.connect);
  const refresh = useFloor((s) => s.refresh);
  const [tonConnectUI] = useTonConnectUI();
  const wallet = useTonWallet();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [houseState, setHouseState] = useState<"unknown" | "empty" | "live">("unknown");
  const [walletActive, setWalletActive] = useState<boolean | null>(null);
  const [activating, setActivating] = useState(false);

  const deploy = useMemo(() => (account ? houseDeployFor(account) : null), [account]);
  const wantChain = NETWORK === "testnet" ? "-3" : "-239";
  const wrongNetwork = Boolean(wallet && wallet.account.chain !== wantChain);
  const balance = ton == null ? null : Number(ton);
  const lowBalance = balance != null && balance < 0.6;
  const pinnedMatches = Boolean(deploy && HOUSE_ADDRESS && sameAddress(deploy.address, HOUSE_ADDRESS));

  useEffect(() => {
    let cancelled = false;
    setHouseState("unknown");
    if (!deploy) return;
    readAccount(Address.parse(deploy.address))
      .then((state) => {
        if (!cancelled) setHouseState(state.state === "active" ? "live" : "empty");
      })
      .catch(() => {
        if (!cancelled) setHouseState("unknown");
      });
    return () => {
      cancelled = true;
    };
  }, [deploy]);

  useEffect(() => {
    let cancelled = false;
    setWalletActive(null);
    if (!account) return;
    readAccount(Address.parse(account))
      .then((state) => {
        if (!cancelled) setWalletActive(state.state === "active");
      })
      .catch(() => {
        if (!cancelled) setWalletActive(null);
      });
    return () => {
      cancelled = true;
    };
  }, [account]);

  async function activateWallet() {
    if (!account || activating) return;
    setActivating(true);
    setNote("Asking your wallet to send 0.01 TON to itself. Approve it in your wallet — this switches your wallet on.");
    try {
      const self = Address.parse(account).toString({
        bounceable: false,
        testOnly: NETWORK === "testnet",
      });
      await tonConnectUI.sendTransaction({
        validUntil: Math.floor(Date.now() / 1000) + 300,
        network: wantChain,
        from: wallet?.account.address,
        messages: [{ address: self, amount: "10000000" }],
      });
      setNote("Activation sent. Give it a few seconds — your wallet is now switched on, then tap Deploy house.");
      window.setTimeout(() => {
        setWalletActive(true);
        void refresh();
      }, 6000);
    } catch {
      setNote("The wallet did not approve it, so nothing was sent and no TON moved.");
    } finally {
      setActivating(false);
    }
  }

  async function deployHouse() {
    if (!deploy || busy || wrongNetwork || houseState === "live") return;
    setBusy(true);
    setNote("Asking your wallet to sign the deploy. Check the amount and address there, then approve.");
    try {
      await tonConnectUI.sendTransaction({
        validUntil: Math.floor(Date.now() / 1000) + 300,
        network: wantChain,
        from: wallet?.account.address,
        messages: [
          {
            address: deploy.address,
            amount: "500000000",
            stateInit: deploy.stateInit,
            payload: beginCell().endCell().toBoc().toString("base64"),
          },
        ],
      });
      setNote(
        "Deploy sent. Give it a few seconds, then refresh this page. If the house desk does not open, send Scop the house address below so the site can be pointed at it.",
      );
      window.setTimeout(() => void refresh(), 6000);
    } catch {
      setNote("The wallet did not approve it, so nothing was sent and no TON moved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel className="deploy-panel">
      <p className="eyebrow">Owner deploy · one tap</p>
      <h2 className="panel-title">Deploy the house on {NETWORK}</h2>
      <ol className="deploy-steps">
        <li>
          <b>1</b> Connect the owner wallet
        </li>
        <li>
          <b>2</b> Tap Deploy house below
        </li>
        <li>
          <b>3</b> Approve in your wallet — 0.5 {NETWORK} TON
        </li>
      </ol>
      <p className="mt-2 text-xs text-muted">
        Connect the wallet that will own the house, on {NETWORK}, with at least 0.6 {NETWORK} TON.
        The deploy itself carries 0.5 TON into the house. Your wallet signs it here; no keys are
        shared with this site.
      </p>
      <p className="mt-3 text-xs text-muted">
        If your wallet extension's confirmation preview hangs on loading — this happens with the
        Keeper extension — the recommended route is the My Wallet extension instead. It is the
        same owner wallet, just a different extension signing for it:
      </p>
      <ol className="mt-2 grid list-decimal gap-1 pl-5 text-xs text-muted">
        <li>
          Install My Wallet from{" "}
          <a className="text-lime" href="https://mywallet.io" target="_blank" rel="noreferrer">
            mywallet.io
          </a>
          .
        </li>
        <li>
          Import your existing wallet inside the My Wallet extension only — type your recovery
          phrase into the extension itself, never into this site or any chat.
        </li>
        <li>When it asks for the wallet format, choose the TON format.</li>
        <li>
          Open Settings in My Wallet, tap the version number 5 times, then switch the network to
          Testnet.
        </li>
        <li>
          Before signing anything, check the address My Wallet shows matches your owner wallet
          address exactly, character for character. If it differs, stop — that is a different
          wallet, and the house would belong to it instead.
        </li>
        <li>Come back here, connect with My Wallet, and deploy.</li>
      </ol>
      <p className="mt-2 text-xs text-muted">
        Or disconnect and reconnect by phone QR instead (Connect wallet → your wallet → Mobile,
        then scan the code with the wallet app on your phone) — same wallet, and signing works
        there too.
      </p>
      {!account ? (
        <div className="mt-4">
          <Pill className="big-cta" onClick={() => void connect()}>Connect owner wallet</Pill>
        </div>
      ) : (
        <div className="mt-4 grid gap-3">
          <p className="text-xs text-muted">
            Owner wallet: {account}
            {balance != null ? ` · balance ${ton} TON` : ""}
          </p>
          {deploy ? (
            <p className="text-xs text-muted">
              Your house will live at{" "}
              <a className="text-lime" href={explorerAddressUrl(deploy.address)} target="_blank" rel="noreferrer">
                {deploy.address}
              </a>
              {houseState === "live"
                ? " — it is already live there, so do not deploy again."
                : houseState === "empty"
                  ? " — nothing is there yet, ready to deploy."
                  : "."}
            </p>
          ) : null}
          {wrongNetwork ? (
            <p className="text-xs text-loss">
              This wallet is connected on the wrong network. Switch your wallet to {NETWORK},
              then reconnect. In My Wallet that is Settings → tap the version number 5 times →
              Testnet.
            </p>
          ) : null}
          {lowBalance ? (
            <p className="text-xs text-loss">
              Balance is under 0.6 TON. Faucet this exact wallet address first (@testgiver_ton_bot
              on Telegram for testnet), then come back.
            </p>
          ) : null}
          {deploy && HOUSE_ADDRESS && !pinnedMatches ? (
            <p className="text-xs text-muted">
              Heads up: this site is currently pointed at a different house address (
              {shortAddr(HOUSE_ADDRESS)}). Deploying is still fine; afterwards send Scop the house
              address above so the site can be pointed at your house.
            </p>
          ) : null}
          {walletActive === false ? (
            <div className="grid gap-2">
              <p className="text-xs text-muted">
                Step 0 — your wallet has never sent a transaction, so it is not switched on yet,
                and your wallet cannot preview the deploy until it is. Send 0.01 TON to yourself
                first (it comes straight back to you, minus a tiny fee), approve it in your
                wallet, then deploy. If the preview hangs, use the My Wallet route above.
              </p>
              <Pill className="big-cta" disabled={activating || wrongNetwork} onClick={() => void activateWallet()}>
                {activating ? "Waiting for wallet…" : "Step 0: Activate wallet (0.01 TON to myself)"}
              </Pill>
            </div>
          ) : null}
          {!HOUSE_CODE_READY ? (
            <p className="text-xs text-muted">
              The house code in this site is being updated to the fairness-chain build, so deploy
              is shut for a moment. The address above is worked out from your owner wallet with
              you as the first keeper; once the new code is in, this button opens and the house
              can be deployed in one tap.
            </p>
          ) : null}
          <div>
            <Pill
              className="big-cta deploy-cta"
              disabled={!HOUSE_CODE_READY || busy || wrongNetwork || lowBalance || houseState === "live" || !deploy}
              onClick={() => void deployHouse()}
            >
              {busy ? "Waiting for wallet…" : `Deploy house (0.5 ${NETWORK} TON)`}
            </Pill>
          </div>
          {note ? <p className="text-xs text-muted">{note}</p> : null}
        </div>
      )}
    </Panel>
  );
}


/**
 * Testnet-only rehearsal token. The real RISER comes from a launchpad
 * later; this creates a throwaway standard jetton (name/symbol RISER,
 * 9 decimals, 10,000,000 minted to the owner) so deposit, fund, play
 * and withdraw can be rehearsed end to end before mainnet.
 */
function TestJettonPanel() {
  const account = useFloor((s) => s.account);
  const setToken = useFloor((s) => s.setToken);
  const [tonConnectUI] = useTonConnectUI();
  const wallet = useTonWallet();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"create" | "mint" | null>(null);
  const [jettonLive, setJettonLive] = useState<boolean | null>(null);
  const deploy = useMemo(() => (account ? testJettonDeployFor(account) : null), [account]);

  useEffect(() => {
    let cancelled = false;
    setJettonLive(null);
    if (!deploy) return;
    readAccount(Address.parse(deploy.address))
      .then((state) => {
        if (!cancelled) setJettonLive(state.state === "active");
      })
      .catch(() => {
        if (!cancelled) setJettonLive(null);
      });
    return () => {
      cancelled = true;
    };
  }, [deploy]);

  if (!deploy || !account) return null;

  async function send(kind: "create" | "mint") {
    if (!deploy || busy) return;
    setBusy(kind);
    setNote(
      kind === "create"
        ? "Asking your wallet to create the test RISER jetton. Check the address there, then approve — 0.1 testnet TON."
        : "Asking your wallet to mint 10,000,000 test RISER to you. Approve it in your wallet — 0.1 testnet TON.",
    );
    try {
      await tonConnectUI.sendTransaction({
        validUntil: Math.floor(Date.now() / 1000) + 300,
        network: "-3",
        from: wallet?.account.address,
        messages: [
          kind === "create"
            ? {
                address: deploy.address,
                amount: "100000000",
                stateInit: deploy.stateInit,
                payload: beginCell().endCell().toBoc().toString("base64"),
              }
            : { address: deploy.address, amount: "100000000", payload: deploy.mintPayload },
        ],
      });
      setNote(
        kind === "create"
          ? "Create sent. Give it a few seconds, then tap Mint below."
          : "Mint sent. Give it a few seconds, then set it as the house token below.",
      );
      if (kind === "create") window.setTimeout(() => setJettonLive(true), 6000);
    } catch {
      setNote("The wallet did not approve it, so nothing was sent and no TON moved.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel>
      <p className="eyebrow">Testnet rehearsal</p>
      <h2 className="panel-title">Create test RISER</h2>
      <p className="mt-2 text-xs text-muted">
        This is a throwaway test token for rehearsing the house on testnet — it is{" "}
        <b>not</b> the launchpad RISER, and it never touches mainnet. Standard jetton, name and
        symbol RISER, 9 decimals, you are its admin, and 10,000,000 are minted to your wallet.
        Two wallet approvals: create (0.1 testnet TON), then mint (0.1 testnet TON).
      </p>
      <p className="mt-3 text-xs text-muted">
        Test RISER will live at{" "}
        <a className="text-lime" href={explorerAddressUrl(deploy.address)} target="_blank" rel="noreferrer">
          {deploy.address}
        </a>
        {jettonLive === true
          ? " — already created, so go straight to Mint (or set it as the house token if you already minted)."
          : jettonLive === false
            ? " — not created yet."
            : "."}
      </p>
      <div className="mt-4 flex flex-col gap-3 sm:flex-row">
        <Pill disabled={busy != null || jettonLive === true} onClick={() => void send("create")}>
          {busy === "create" ? "Waiting for wallet…" : "1. Create test RISER"}
        </Pill>
        <Pill disabled={busy != null || jettonLive === false} onClick={() => void send("mint")}>
          {busy === "mint" ? "Waiting for wallet…" : "2. Mint 10,000,000 to me"}
        </Pill>
        <Pill disabled={jettonLive === false} onClick={() => void setToken(deploy.address)}>
          3. Set as house token
        </Pill>
      </div>
      <p className="mt-3 text-xs text-muted">
        After step 3, use “Read it from the token” in the house jetton wallet panel below, set
        that once, then fund the bank and deposit to your vault.
      </p>
      {note ? <p className="mt-3 text-xs text-muted">{note}</p> : null}
    </Panel>
  );
}

/**
 * Migration / first-setup checklist. Each line ticks itself from live
 * house reads, in the exact order the owner signs them. Shown until
 * every step is done; then it disappears and the desk is just the desk.
 * Full runbook: MIGRATION-v6.md in the repo.
 */
function SetupChecklist({ deployed }: { deployed: boolean }) {
  const token = useFloor((s) => s.token);
  const houseJettonWallet = useFloor((s) => s.houseJettonWallet);
  const dead = useFloor((s) => s.dead);
  const keeper = useFloor((s) => s.keeper);
  const account = useFloor((s) => s.account);
  const chainCommitment = useFloor((s) => s.chainCommitment);
  const revealsLeft = useFloor((s) => s.revealsLeft);
  const bank = useFloor((s) => s.bank);
  const keeperIsBot = Boolean(keeper && KEEPER_BOT_ADDRESS && sameAddress(keeper, KEEPER_BOT_ADDRESS));
  const chainLive = Boolean(chainCommitment && revealsLeft != null && revealsLeft > 0);
  const bankFunded = bank != null && bank !== "0";
  const steps: Array<{ done: boolean; label: string }> = [
    { done: deployed, label: "Deploy the house below (0.5 GRAM, owner wallet signs)" },
    { done: Boolean(token), label: "Set the RISER token (prefilled on testnet — Check, then Confirm)" },
    { done: Boolean(houseJettonWallet), label: "Set the house jetton wallet (“Read it from the token”, then set once — this locks the token forever)" },
    { done: Boolean(dead), label: "Set the dead wallet to a burn address nobody controls (never your own wallet)" },
    {
      done: keeperIsBot,
      label: KEEPER_BOT_ADDRESS
        ? `Set keeper to the bot wallet ${shortAddr(KEEPER_BOT_ADDRESS)} (already funded; prefilled below)`
        : "Set the keeper bot wallet",
    },
    {
      done: chainLive,
      label: "Commit the prepared fairness chain (copy preparedCommitment + preparedReveals from the keeper health page into the form below — only you can commit)",
    },
    { done: bankFunded, label: "Fund the bank (wins are paid from it)" },
    { done: chainLive && bankFunded, label: "Deposit to your vault on the Wallet page and play one small round" },
  ];
  if (deployed && steps.every((s) => s.done)) return null;
  const next = steps.findIndex((s) => !s.done);
  return (
    <Panel>
      <p className="eyebrow">House setup · sign in this order</p>
      <h2 className="panel-title">Migration checklist</h2>
      <ol className="mt-3 grid gap-2 text-xs leading-relaxed">
        {steps.map((step, i) => (
          <li key={step.label} className={step.done ? "text-muted" : i === next ? "text-parchment" : "text-muted"}>
            <b>{step.done ? "✓" : i === next ? "→" : "·"}</b> {i + 1}. {step.label}
            {i === next && !step.done ? " — this is your next signature." : ""}
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs text-muted">
        Tables stay preview until the chain is committed and the bank is funded. Nothing here
        moves mainnet funds — this house is on {NETWORK}.
        {account && keeper && sameAddress(keeper, account) && !keeperIsBot
          ? " Right now the keeper still points at your owner wallet, so the bot cannot reveal yet."
          : ""}
      </p>
    </Panel>
  );
}

/**
 * The House feature is the dev's alone; the rest of the site stays normal
 * for everyone. A non-owner (or disconnected) visit to /house simply lands
 * back on the Floor — no closed-desk page, nothing that reads as locking
 * the site. Replace (not push) so the back button does not loop here.
 */
function RedirectToFloor() {
  useEffect(() => {
    window.history.replaceState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, []);
  return null;
}

export function HousePage() {
  const account = useFloor((s) => s.account);
  const owner = useFloor((s) => s.owner);
  const houseRead = useFloor((s) => s.houseRead);
  const bank = useFloor((s) => s.bank);
  const reserved = useFloor((s) => s.reserved);
  const houseTon = useFloor((s) => s.houseTon);
  const burned = useFloor((s) => s.burned);
  const nonce = useFloor((s) => s.nonce);
  const stakerPot = useFloor((s) => s.stakerPot);
  const buyback = useFloor((s) => s.buyback);
  const dead = useFloor((s) => s.dead);
  const token = useFloor((s) => s.token);
  const keeper = useFloor((s) => s.keeper);
  const chainCommitment = useFloor((s) => s.chainCommitment);
  const revealsLeft = useFloor((s) => s.revealsLeft);
  const nextChainSet = useFloor((s) => s.nextChainSet);
  const nextReveals = useFloor((s) => s.nextReveals);
  const pendingCount = useFloor((s) => s.pendingCount);
  const sessionCount = useFloor((s) => s.sessionCount);
  const lockedTotal = useFloor((s) => s.lockedTotal);
  const totalWeighted = useFloor((s) => s.totalWeighted);
  const stakerUndistributed = useFloor((s) => s.stakerUndistributed);
  const lottery = useFloor((s) => s.lottery);
  const closeLottery = useFloor((s) => s.closeLottery);
  const deadPending = useFloor((s) => s.deadPending);
  const setKeeper = useFloor((s) => s.setKeeper);
  const commitChain = useFloor((s) => s.commitChain);
  const paused = useFloor((s) => s.paused);
  const setPaused = useFloor((s) => s.setPaused);
  const houseJettonWallet = useFloor((s) => s.houseJettonWallet);
  const setToken = useFloor((s) => s.setToken);
  const setDead = useFloor((s) => s.setDead);
  const setJettonWallet = useFloor((s) => s.setJettonWallet);
  const fundBank = useFloor((s) => s.fundBank);
  const withdrawBank = useFloor((s) => s.withdrawBank);
  const withdrawHouseTon = useFloor((s) => s.withdrawHouseTon);
  const refresh = useFloor((s) => s.refresh);
  const [tokenInput, setTokenInput] = useState("");
  const [tokenCheck, setTokenCheck] = useState<{ address: string; info: JettonInfo } | null>(null);
  const [tokenNote, setTokenNote] = useState("");
  const [checkingToken, setCheckingToken] = useState(false);
  const [deadInput, setDeadInput] = useState("");
  const [deadConfirm, setDeadConfirm] = useState<string | null>(null);
  const [keeperInput, setKeeperInput] = useState(KEEPER_BOT_ADDRESS);
  const [keeperCopied, setKeeperCopied] = useState(false);
  const [commitmentInput, setCommitmentInput] = useState("");
  const [revealsInput, setRevealsInput] = useState("10000");
  const [forceCommit, setForceCommit] = useState(false);
  const [walletInput, setWalletInput] = useState("");
  const [walletNote, setWalletNote] = useState("");
  const [fund, setFund] = useState("");
  const [takeBank, setTakeBank] = useState("");
  const [takeTon, setTakeTon] = useState("");

  const isOwner = sameAddress(account, owner);
  // With VITE_OWNER_ADDRESS set, deploy and the desk are owner-only always.
  const isOwnerWallet = sameAddress(account, OWNER_ADDRESS) || isOwner;
  const bankUnits = bank == null ? null : parseUnits(bank);
  const reservedUnits = reserved == null ? null : parseUnits(reserved);
  const withdrawable =
    bankUnits != null && reservedUnits != null
      ? formatUnits(bankUnits > reservedUnits ? bankUnits - reservedUnits : 0n)
      : null;
  const houseTonUnits = houseTon == null ? null : parseUnits(houseTon);
  const tonWithdrawable =
    houseTonUnits != null
      ? formatUnits(houseTonUnits > 100_000_000n ? houseTonUnits - 100_000_000n : 0n)
      : null;
  const tokenSet = Boolean(token);
  const walletSet = Boolean(houseJettonWallet);
  // Prefill with the test RISER this site created, so the owner never
  // has to paste (or mispaste) the token address on testnet.
  const testJetton = useMemo(
    () => (NETWORK === "testnet" && account ? testJettonDeployFor(account) : null),
    [account],
  );
  useEffect(() => {
    if (!walletSet && testJetton && !tokenInput) setTokenInput(testJetton.address);
    // Only the first prefill; never overwrite what the owner typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testJetton, walletSet]);

  async function checkThenSetToken() {
    const candidate = tokenInput.trim();
    if (!candidate || checkingToken) return;
    if (tokenCheck && tokenCheck.address === candidate) {
      setTokenCheck(null);
      setTokenNote("");
      await setToken(candidate);
      return;
    }
    setCheckingToken(true);
    setTokenNote("Checking that address really is a jetton token…");
    try {
      const info = await validateJettonMaster(candidate);
      setTokenCheck({ address: candidate, info });
      setTokenNote("");
    } catch (error) {
      setTokenCheck(null);
      setTokenNote(error instanceof Error ? error.message : "That address could not be checked.");
    } finally {
      setCheckingToken(false);
    }
  }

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

  if (OWNER_ADDRESS && !isOwnerWallet) return <RedirectToFloor />;
  if (houseRead === "unread") {
    return (
      <div className="grid gap-6">
        <section className="masthead">
          <div className="masthead-row">
            <h1 className="mega-title">
              The <span className="mega-gold">House</span>
            </h1>
            <p className="masthead-note">Reading failed</p>
          </div>
          <div className="status-chips" aria-label="House status">
            <span className="status-chip gold">
              <span className="dot" aria-hidden="true" />
              House is deployed — reading it failed
            </span>
            <span className="status-chip">TON {NETWORK}</span>
          </div>
          <p className="lede masthead-lede">
            The house contract is live at {shortAddr(HOUSE_ADDRESS)}, but the network reader did
            not answer just now, so the desk cannot open yet. This is a reading problem, not a
            missing house — do not deploy again. Tap retry in a few seconds.
          </p>
          <div className="mt-4">
            <Pill className="big-cta" onClick={() => void refresh()}>
              Retry reading the house
            </Pill>
          </div>
        </section>
      </div>
    );
  }
  if (houseRead === "not-deployed") {
    return (
      <div className="grid gap-6">
        <section className="masthead">
          <div className="masthead-row">
            <h1 className="mega-title">
              House <span className="mega-gold">Deploy</span>
            </h1>
            <p className="masthead-note">Not deployed yet</p>
          </div>
          <div className="status-chips" aria-label="House status">
            <span className="status-chip gold">
              <span className="dot" aria-hidden="true" />
              House not deployed on {NETWORK} yet
            </span>
            <span className="status-chip">Deploy carries 0.5 TON</span>
            <span className="status-chip">Keep 0.6 TON for deploy + gas</span>
            <span className="status-chip gold">✦ Fairness chain house</span>
          </div>
          <p className="lede masthead-lede">
            The house contract is not answering on {NETWORK} yet, so there is no desk to open.
            Deploy it below with the owner wallet. Once it is live and this site points at it,
            this page becomes the house desk.
          </p>
        </section>
        <SetupChecklist deployed={false} />
        <DeployPanel />
      </div>
    );
  }
  if (houseRead === "reading") {
    return <p className="text-muted">Reading the owner from the house.</p>;
  }
  // Pinned owner wallet keeps desk access even if a reader misreports
  // the on-chain owner; every owner send still re-checks ownership
  // against both readers, and the contract enforces it regardless.
  if (!isOwner && !sameAddress(account, OWNER_ADDRESS)) return <RedirectToFloor />;

  return (
    <div className="grid gap-6">
      <div>
        <p className="eyebrow">Owner</p>
        <h1 className="mega-title">
          The <span className="mega-gold">House</span>
        </h1>
        <p className="lede">One owner. That address funds the bank. There is no second signer.</p>
      </div>
      <SetupChecklist deployed />
      <Panel>
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-3">
          <Figure label="Bank" value={bank ?? "Unread"} hint={bank === "0" ? "Empty" : "RISER"} />
          <Figure label="Set aside for playing rounds" value={reserved ?? "Unread"} hint="RISER" />
          <Figure label="You can take out" value={withdrawable ?? "Unread"} hint="RISER" />
          <Figure label="TON in the house" value={houseTon ?? "Unread"} hint="TON" />
          <Figure label="Burned" value={burned ?? "Unread"} hint="RISER" />
          <Figure label="Nonce" value={nonce ?? "Unread"} />
          <Figure label="Staker pot" value={stakerPot ?? "Unread"} hint="RISER" />
          <Figure label="Buyback" value={buyback ?? "Unread"} hint="RISER" />
          <Figure label="Dead wallet" value={shortAddr(dead)} />
          <Figure label="Dead cut waiting to burn" value={deadPending ?? "Unread"} hint="RISER" />
          <Figure label="Rounds waiting for reveal" value={pendingCount == null ? "Unread" : String(pendingCount)} />
          <Figure label="Live hands (sessions)" value={sessionCount == null ? "Unread" : String(sessionCount)} />
          <Figure label="Locked principal" value={lockedTotal ?? "Unread"} hint="RISER in locks + pilgrimage" />
          <Figure label="Total lock weight" value={totalWeighted ?? "Unread"} hint="amount × term weight" />
          <Figure label="Staker share waiting" value={stakerUndistributed ?? "Unread"} hint="RISER, shareable from Wallet" />
          <Figure label="Lottery pot" value={lottery ? `${lottery.round} · ${lottery.totalScrolls} scrolls` : "Unread"} hint={lottery ? (lottery.state === 1 ? "round closed, draw queued" : "round open") : undefined} />
        </div>
        {lottery && lottery.state === 0 && lottery.totalScrolls !== "0" ? (
          <div className="mt-4">
            <Ghost onClick={() => void closeLottery()}>Close lottery round and draw</Ghost>
            <p className="mt-2 text-xs text-muted">
              Queues the draw reveal: one scroll wins 90% of the pot, 10% carries. The keeper can
              close it too.
            </p>
          </div>
        ) : null}
        <p className="mt-4 text-xs text-muted">
          House{" "}
          <a className="text-lime" href={explorerAddressUrl(HOUSE_ADDRESS)} target="_blank" rel="noreferrer">
            {HOUSE_ADDRESS}
          </a>
        </p>
        <p className="mt-2 text-xs text-muted">
          Each live round and each interactive move carries a 0.005 GRAM network fee, unused part returned. The stake itself comes out of the vault in RISER.
        </p>
      </Panel>

      <Panel>
        <h2 className="panel-title">Keeper and fairness chain</h2>
        <p className="mt-2 text-xs leading-relaxed text-muted">
          The keeper reveals the house secret for each round. Keeper now:{" "}
          {keeper ? (
            <a className="text-lime" href={explorerAddressUrl(keeper)} target="_blank" rel="noreferrer">
              {keeper}
            </a>
          ) : (
            "unread"
          )}
          {keeper && sameAddress(keeper, account)
            ? " — that is your owner wallet. Point it at a dedicated keeper wallet when the reveal service is running."
            : "."}
        </p>
        <p className="mt-2 text-xs leading-relaxed text-muted">
          {chainCommitment && revealsLeft != null && revealsLeft > 0 ? (
            <>
              Fairness chain committed. Commitment{" "}
              <span className="mono" title={chainCommitment}>{shortHex(chainCommitment)}</span> ·{" "}
              {revealsLeft.toLocaleString()} reveals left
              {pendingCount != null ? `, ${pendingCount} reserved for rounds playing now` : ""}.
              {nextChainSet
                ? ` The next chain is already committed (${(nextReveals ?? 0).toLocaleString()} reveals) and takes over when this one empties.`
                : " No next chain is committed yet — commit one before this chain empties or live rounds pause."}
            </>
          ) : (
            "No fairness chain is committed right now, so every table is preview-only. Two owner steps open live play — the keeper does the rest by itself:"
          )}
        </p>
        {!(chainCommitment && revealsLeft != null && revealsLeft > 0) && KEEPER_BOT_ADDRESS ? (
          <div className="mt-3 grid gap-2 text-xs leading-relaxed text-muted">
            <p>
              <strong className="text-parchment">Step 1 — fund the keeper bot</strong> with 1{" "}
              {NETWORK === "testnet" ? "testnet " : ""}GRAM for reveal gas:{" "}
              <span className="mono break-all text-lime">{KEEPER_BOT_ADDRESS}</span>{" "}
              <button
                type="button"
                className="text-lime underline"
                onClick={() => {
                  void navigator.clipboard?.writeText(KEEPER_BOT_ADDRESS);
                  setKeeperCopied(true);
                }}
              >
                {keeperCopied ? "Copied" : "Copy address"}
              </button>
            </p>
            <p>
              <strong className="text-parchment">Step 2 — set it as keeper</strong> below (the address
              is already filled in), and confirm in your owner wallet.
              {keeper && sameAddress(keeper, KEEPER_BOT_ADDRESS)
                ? " Done — the house already points at the keeper bot."
                : keeper && sameAddress(keeper, account)
                  ? " Right now the house still points at your owner wallet, so no chain can commit."
                  : ""}
            </p>
            <p>
              <strong className="text-parchment">Step 3 — commit the prepared chain below.</strong>{" "}
              The keeper prepares the fairness chain and shows its commitment on its health page
              (<span className="mono">preparedCommitment</span>). Paste that commitment and its
              reveal count into the form below and confirm in your owner wallet — only you can
              commit a chain, so a stolen keeper key can never slip in a chain it knows. Then
              every table goes live.
            </p>
          </div>
        ) : null}
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Keeper wallet</span>
            <Field value={keeperInput} onChange={(e) => setKeeperInput(e.target.value)} placeholder="Paste the full TON address" aria-label="Keeper wallet address" />
          </label>
          <Pill disabled={!keeperInput} onClick={() => void setKeeper(keeperInput.trim())}>
            Set keeper
          </Pill>
        </div>
        <p className="mt-3 text-xs text-muted">
          Only set a wallet you control — it holds the chain secrets and reveals one per round.
          The house itself and the RISER token are refused here.
        </p>
        <div className="mt-5 grid gap-3 border-t border-line pt-4">
          <p className="text-xs leading-relaxed text-muted">
            <strong className="text-parchment">Commit the prepared fairness chain.</strong> Copy{" "}
            <span className="mono">preparedCommitment</span> and{" "}
            <span className="mono">preparedReveals</span> from the keeper health page. Commit
            before the current chain empties (the keeper asks when under 500 reveals are left).
            Force-commit is only for leak recovery with no round pending — it replaces the live
            chain and drops any queued next chain.
          </p>
          <label className="grid gap-1">
            <span className="label">Prepared commitment (64 hex characters)</span>
            <Field value={commitmentInput} onChange={(e) => setCommitmentInput(e.target.value)} placeholder="Paste preparedCommitment from keeper health" aria-label="Prepared commitment" />
          </label>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="grid flex-1 gap-1">
              <span className="label">Reveals</span>
              <Field value={revealsInput} onChange={(e) => setRevealsInput(e.target.value)} placeholder="10000" aria-label="Reveals" />
            </label>
            <label className="flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" checked={forceCommit} onChange={(e) => setForceCommit(e.target.checked)} />
              Force (leak recovery, no round pending)
            </label>
            <Pill disabled={!commitmentInput.trim()} onClick={() => void commitChain(commitmentInput, Number(revealsInput), forceCommit)}>
              Commit chain
            </Pill>
          </div>
          <div className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center">
            <p className="flex-1 text-xs leading-relaxed text-muted">
              {paused
                ? "The house is PAUSED — no new rounds or entries. Pending rounds still settle."
                : "Pause stops new rounds and entries at once (pending rounds still settle). Use it first if a chain secret may have leaked."}
            </p>
            <Pill onClick={() => void setPaused(!paused)}>{paused ? "Unpause house" : "Pause house"}</Pill>
          </div>
        </div>
      </Panel>

      {NETWORK === "testnet" && !walletSet ? <TestJettonPanel /> : null}

      <Panel>
        <h2 className="panel-title">RISER address</h2>
        <p className="mt-2 text-xs text-muted">
          {walletSet
            ? `Set to ${token}. The house jetton wallet is set, so the token is locked forever.`
            : tokenSet
              ? `Currently set to ${token}. Until the house jetton wallet is set and money moves, a wrong token can still be corrected below.`
              : "Paste the Jetton token address — the jetton master, not your wallet. The site checks it really is a jetton before anything is sent."}
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Token</span>
            <Field
              value={tokenInput}
              onChange={(e) => {
                setTokenInput(e.target.value);
                setTokenCheck(null);
                setTokenNote("");
              }}
              placeholder="Paste the full TON address"
              disabled={walletSet}
              aria-label="RISER token address"
            />
          </label>
          <Pill
            disabled={walletSet || !tokenInput || checkingToken}
            onClick={() => void checkThenSetToken()}
          >
            {checkingToken
              ? "Checking…"
              : tokenCheck
                ? "Confirm — set this token"
                : tokenSet
                  ? "Check and correct token"
                  : "Check token"}
          </Pill>
        </div>
        {tokenCheck ? (
          <p className="mt-3 text-xs text-muted">
            That address answers as a jetton:{" "}
            <b>
              {tokenCheck.info.name ?? "unnamed"}
              {tokenCheck.info.symbol ? ` (${tokenCheck.info.symbol})` : ""}
            </b>
            , {tokenCheck.info.decimals ?? "unknown"} decimals, supply{" "}
            {formatUnits(tokenCheck.info.totalSupply)}. If that is the RISER you mean, tap
            Confirm. It locks forever once the house jetton wallet is set.
          </p>
        ) : null}
        {tokenNote ? <p className="mt-3 text-xs text-loss">{tokenNote}</p> : null}
      </Panel>

      <Panel>
        <h2 className="panel-title">House jetton wallet</h2>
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
        <h2 className="panel-title">Dead wallet</h2>
        <p className="mt-2 text-xs text-muted">
          15% of a net loss is sent here to burn.{" "}
          {dead
            ? `Currently set to ${dead}. Changing it redirects every future burn cut, so only change it if that address is wrong.`
            : "Not set yet — the burn cut accrues in the house until it is."}{" "}
          Use a burn address nobody controls — never your owner wallet, the keeper, or any wallet
          you hold keys to, or the cut is not burned at all. This desk refuses those addresses.
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Address</span>
            <Field
              value={deadInput}
              onChange={(e) => {
                setDeadInput(e.target.value);
                setDeadConfirm(null);
              }}
              placeholder="Paste the full TON address"
              aria-label="Dead wallet"
            />
          </label>
          <Pill
            disabled={!deadInput}
            onClick={() => {
              const candidate = deadInput.trim();
              if (deadConfirm !== candidate) {
                setDeadConfirm(candidate);
                return;
              }
              setDeadConfirm(null);
              void setDead(candidate);
            }}
          >
            {deadConfirm ? "Confirm — set this dead wallet" : dead ? "Check and change dead wallet" : "Check dead wallet"}
          </Pill>
        </div>
        {deadConfirm ? (
          <p className="mt-3 text-xs text-muted">
            The burn cut will go to <span className="mono break-all">{deadConfirm}</span>. Check it
            character for character — it must be an address nobody can spend from — then tap
            Confirm and approve in your wallet.
          </p>
        ) : null}
      </Panel>

      <Panel>
        <h2 className="panel-title">Fund the bank</h2>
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

      <Panel>
        <h2 className="panel-title">Take RISER out of the bank</h2>
        <p className="mt-2 text-xs text-muted">
          Sends RISER from the house bank back to your owner wallet. Bank: {bank ?? "unread"} RISER.
          Set aside for rounds still playing: {reserved ?? "unread"} RISER — that part can never be
          taken out until those rounds settle. You can take out up to {withdrawable ?? "—"} RISER
          right now. It carries 0.02 GRAM for gas — your wallet preview shows only that GRAM
          leg, because the RISER leg moves inside the house, from its jetton wallet to yours. The
          GRAM in the house is its gas float for jetton messages and refunds; take spare GRAM out
          with the panel below (0.1 GRAM always stays).
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Amount (RISER)</span>
            <Field inputMode="decimal" value={takeBank} onChange={(e) => setTakeBank(e.target.value)} placeholder="Amount" aria-label="Bank withdrawal amount" />
          </label>
          <Ghost disabled={!withdrawable || withdrawable === "0"} onClick={() => setTakeBank(withdrawable ?? "")}>
            Take all available
          </Ghost>
          <Pill disabled={!walletSet || !takeBank} onClick={() => void withdrawBank(takeBank)}>
            Withdraw to my wallet
          </Pill>
        </div>
        {!walletSet ? (
          <p className="mt-3 text-xs text-muted">Set the house jetton wallet above first — RISER leaves the house through it.</p>
        ) : null}
      </Panel>

      <Panel>
        <h2 className="panel-title">Take TON out of the house</h2>
        <p className="mt-2 text-xs text-muted">
          The house holds {houseTon ?? "unread"} TON for gas and reveals. You can take out
          up to {tonWithdrawable ?? "—"} TON — at least 0.1 TON always stays in the house so rounds
          can keep settling.
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="grid flex-1 gap-1">
            <span className="label">Amount (TON)</span>
            <Field inputMode="decimal" value={takeTon} onChange={(e) => setTakeTon(e.target.value)} placeholder="Amount" aria-label="House TON withdrawal amount" />
          </label>
          <Ghost disabled={!tonWithdrawable || tonWithdrawable === "0"} onClick={() => setTakeTon(tonWithdrawable ?? "")}>
            Take all available
          </Ghost>
          <Pill disabled={!takeTon} onClick={() => void withdrawHouseTon(takeTon)}>
            Withdraw TON to my wallet
          </Pill>
        </div>
      </Panel>
    </div>
  );
}

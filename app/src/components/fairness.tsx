import { useEffect, useMemo, useState } from "react";
import { Address } from "@ton/core";
import { Panel, Pill } from "@/components/ui";
import { checkBeta, checkRevealAncestry, parseUint256Hex, shortHex } from "@/lib/fairness";
import { sameAddress } from "@/lib/chain";
import { useFloor } from "@/lib/floor-store";

/** Reveals left in the fairness chain, or the preparing state. */
export function ChainChip() {
  const houseRead = useFloor((s) => s.houseRead);
  const chainCommitment = useFloor((s) => s.chainCommitment);
  const revealsLeft = useFloor((s) => s.revealsLeft);
  const pendingCount = useFloor((s) => s.pendingCount);
  if (houseRead !== "live") return null;
  if (!chainCommitment || revealsLeft == null || revealsLeft <= 0) {
    return <span className="status-chip gold">✦ House is preparing the next fairness chain</span>;
  }
  const allReserved = pendingCount != null && revealsLeft <= pendingCount;
  return (
    <span className="status-chip gold">
      ✦ Fairness chain · {revealsLeft.toLocaleString()} reveal{revealsLeft === 1 ? "" : "s"} left
      {allReserved ? " · all reserved for playing rounds" : ""}
    </span>
  );
}

/** Plain-language fairness explainer. */
export function FairnessExplainer() {
  return (
    <Panel>
      <p className="eyebrow">Fairness, in the open</p>
      <h2 className="panel-title">How every round is decided</h2>
      <ol className="mt-3 grid list-decimal gap-2 pl-5 text-sm leading-relaxed text-muted">
        <li>
          Before any round is played, the house locks in a long chain of secrets on TON and
          publishes only a fingerprint of the next one. That fingerprint is the commitment — it
          cannot be changed afterwards.
        </li>
        <li>
          When you play, your browser makes a fresh secret seed for that round and sends it with
          your bet. The house has never seen it before your bet lands.
        </li>
        <li>
          The house then reveals its next secret. Anyone can hash that reveal and check it gives
          back the fingerprint that was locked in before the round — so the house could not swap
          its secret after seeing your bet.
        </li>
        <li>
          Your seed and the house reveal are mixed together to decide the round. The house
          cannot swap or grind its secret after seeing your bet, and the table shows the check
          for every settled round.
        </li>
        <li>
          If the house does not reveal by the round's deadline (10 minutes, plus a little extra
          for every round queued ahead of yours), the round does not hang: anyone can settle it,
          and it pays the maximum payout for that bet, straight into your vault.
        </li>
      </ol>
      <p className="mt-3 text-sm leading-relaxed text-muted">
        Each live round carries a 0.005 GRAM network fee, unused part returned. Your stake itself
        comes out of your RISER vault, and wins return to that vault.
      </p>
    </Panel>
  );
}

function VerifyRow({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="grid gap-0.5">
      <span className="label">{label}</span>
      <span className="mono break-all text-[11px] leading-relaxed text-muted" title={value ?? undefined}>
        {value ? shortHex(value) : "not captured on this device"}
      </span>
    </div>
  );
}

/**
 * Check one settled round in the browser: the reveal must hash back
 * to the commitment from before the round, and the beta must come
 * from that reveal mixed with the player's seed.
 */
export function VerifyPanel() {
  const verification = useFloor((s) => s.lastVerification);
  const account = useFloor((s) => s.account);
  // A round stored on this device belongs to the wallet that played
  // it; never present another wallet's round as yours.
  const mine = Boolean(
    verification && account && verification.player && sameAddress(account, verification.player),
  );
  const revealOk = useMemo(() => {
    if (!mine || !verification) return null;
    const commitment = parseUint256Hex(verification.commitmentBefore);
    const reveal = parseUint256Hex(verification.reveal);
    // Ancestry distance is rounds queued ahead; cap the walk so a
    // bogus stored commitment cannot spin the page hashing.
    return commitment != null && reveal != null
      ? checkRevealAncestry(commitment, reveal, 5000)
      : null;
  }, [mine, verification]);
  if (!verification || !mine) return null;

  const reveal = parseUint256Hex(verification.reveal);
  const seed = parseUint256Hex(verification.playerSeed);
  const beta = parseUint256Hex(verification.beta);
  let betaOk: boolean | null = null;
  if (
    beta != null && reveal != null && seed != null && verification.player &&
    verification.game != null && verification.choice != null
  ) {
    try {
      betaOk = checkBeta(
        beta,
        reveal,
        seed,
        Address.parse(verification.player),
        BigInt(verification.queryId),
        BigInt(verification.game),
        BigInt(verification.choice),
      );
    } catch {
      betaOk = null;
    }
  }

  return (
    <div className="grid gap-3 border-t border-line pt-3">
      <p className="eyebrow">Check this round · #{verification.queryId}</p>
      {verification.timedOut ? (
        <p className="text-xs leading-relaxed text-muted">
          The house did not reveal in time, so this round paid its maximum payout of{" "}
          {verification.payout} RISER. There is no reveal to check — the timeout itself is the
          proof, and the payout is in your vault.
        </p>
      ) : (
        <>
          <VerifyRow label="Commitment before the reveal" value={verification.commitmentBefore} />
          <VerifyRow label="House reveal" value={verification.reveal} />
          <VerifyRow label="Your seed" value={verification.playerSeed} />
          <VerifyRow label="Round beta (reveal + your seed + round details)" value={verification.beta} />
          <p className="text-xs leading-relaxed text-muted">
            {revealOk == null
              ? "The commitment captured on this device is not an earlier link of this reveal's chain (it may have been read after the reveal, or from the previous chain), so that half of the check cannot be shown here. The house contract itself only settles a round when the reveal hashes to the live commitment."
              : revealOk === "direct"
                ? "✓ Hashing the reveal gives back the commitment that was on-chain before it. The house secret was locked in before you played."
                : "✓ Hashing the reveal back through the chain reaches the commitment captured before you played — rounds ahead of yours in the queue used the links in between. The house secret was locked in before you played."}
          </p>
          <p className="text-xs leading-relaxed text-muted">
            {betaOk == null
              ? "The beta read from the house is shown above."
              : betaOk
                ? "✓ The beta is exactly the hash of the reveal, your seed, your wallet and the round details, and the table result is drawn from that beta. Your seed helped decide it."
                : "✗ The beta does not match the reveal and seed shown. Do not trust this round — tell the house."}
          </p>
          <p className="text-xs text-muted">Payout read from the house: {verification.payout} RISER, returned to your vault. The commitment and your seed above were captured on this device before the reveal; the reveal and beta are read back from the house.</p>
        </>
      )}
    </div>
  );
}

/**
 * A round waiting for its reveal. Before the deadline it simply
 * waits; after it, the maximum payout can be claimed by anyone.
 */
export function PendingRoundBanner() {
  const storedPending = useFloor((s) => s.pendingRound);
  const account = useFloor((s) => s.account);
  // Only the wallet that sent the round sees its claim banner
  // (records from before account tagging have no account: show them).
  const pending =
    storedPending && (!storedPending.account || sameAddress(storedPending.account, account))
      ? storedPending
      : null;
  const timeoutSettle = useFloor((s) => s.timeoutSettle);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [claiming, setClaiming] = useState(false);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [pending]);

  if (!pending) return null;
  const deadline = pending.deadline;
  const secondsLeft = deadline == null ? null : deadline - now;
  const elapsedSeconds =
    pending.sentAt != null ? Math.max(0, Math.floor(now - pending.sentAt / 1000)) : null;
  const timedOut = secondsLeft != null && secondsLeft <= 0;

  return (
    <div className="grid gap-2 border-t border-line pt-3" role="status">
      {timedOut ? (
        <>
          <p className="text-sm leading-relaxed text-parchment">
            House didn't reveal in time — claim max payout
            {pending.queryId ? ` for round #${pending.queryId}` : ""}. It pays{" "}
            {pending.maxPayout ? `${pending.maxPayout} RISER` : "the maximum for your bet"} into
            your vault.
          </p>
          <div>
            <Pill
              disabled={claiming || !pending.queryId}
              onClick={() => {
                if (!pending.queryId) return;
                setClaiming(true);
                void timeoutSettle(pending.queryId).finally(() => setClaiming(false));
              }}
            >
              {claiming ? "Waiting for wallet…" : "Claim max payout"}
            </Pill>
          </div>
          {!pending.queryId ? (
            <p className="text-xs text-muted">
              Still reading the round number from the house. Refresh in a few seconds, or claim it
              from the wallet page with its round number.
            </p>
          ) : null}
        </>
      ) : (
        <p className="text-sm leading-relaxed text-muted">
          Waiting for the house reveal…
          {pending.queryId ? ` Round #${pending.queryId}.` : ""}{" "}
          {elapsedSeconds != null
            ? `${elapsedSeconds}s so far — usually under 10 seconds once your round is on TON.`
            : "Usually under 10 seconds once your round is on TON."}
          {elapsedSeconds != null && elapsedSeconds > 25
            ? " This one is taking longer than usual; your stake and the maximum payout stay set aside in the house either way."
            : ""}
          {secondsLeft != null
            ? ` If it has not revealed in ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}, you can claim the maximum payout here.`
            : ""}
        </p>
      )}
    </div>
  );
}

import { checkSessionBeta } from "@/lib/fairness";
import type { SessionState, StepProof } from "@/lib/floor-store";

/**
 * Check the latest revealed step of a live hand: the reveal must hash
 * back to the commitment captured before it, and the beta must be the
 * hash of reveal + your seed + session, step, game, action and tile.
 * The action/tile come from what this browser sent (the house stores
 * the seed, beta and reveal; it does not restate the action).
 */
export function SessionVerifyPanel({
  session,
  proof,
  account,
}: {
  session: SessionState | null;
  proof: StepProof | null;
  account: string | null;
}) {
  const betaHex = session?.lastBeta ?? null;
  const revealHex = session?.lastReveal ?? null;
  // (no early return above the hooks below)
  // This device's sent seed is the anchor; the house-read seed is
  // only a fallback for a step sent elsewhere. A mismatch means the
  // proof does not belong to this step.
  const proofMine = Boolean(
    proof && session && proof.sessionId === session.id &&
      (!proof.account || sameAddress(proof.account, account)),
  );
  const seedHex = (proofMine ? proof?.seed : null) ?? session?.playerSeed ?? null;
  const beta = parseUint256Hex(betaHex);
  const reveal = parseUint256Hex(revealHex);
  const seed = parseUint256Hex(seedHex);
  const commitment = parseUint256Hex(proofMine ? proof?.commitmentBefore : null);
  const revealOk = useMemo(
    () =>
      commitment != null && reveal != null ? checkRevealAncestry(commitment, reveal, 5000) : null,
    [commitment, reveal],
  );
  if (!betaHex || !revealHex) return null;
  let betaOk: boolean | null = null;
  if (beta != null && reveal != null && seed != null && account && session && proof && proofMine) {
    try {
      betaOk = checkSessionBeta(
        beta, reveal, seed, Address.parse(account),
        BigInt(session.id), BigInt(proof.step), BigInt(session.game),
        BigInt(proof.action), BigInt(proof.arg),
      );
    } catch {
      betaOk = null;
    }
  }
  return (
    <div className="grid gap-3 border-t border-line pt-3">
      <p className="eyebrow">Check this step{proofMine && proof ? ` · step ${proof.step}` : ""}</p>
      <VerifyRow label="Commitment before the reveal" value={proofMine ? (proof?.commitmentBefore ?? null) : null} />
      <VerifyRow label="House reveal" value={revealHex} />
      <VerifyRow label="Your seed for this step" value={seedHex} />
      <VerifyRow label="Step beta (reveal + your seed + hand details)" value={betaHex} />
      <p className="text-xs leading-relaxed text-muted">
        {revealOk == null
          ? "The commitment captured on this device is not an earlier link of this reveal's chain, so that half of the check cannot be shown here. The beta check below is the one for this step."
          : revealOk === "direct"
            ? "✓ Hashing the reveal gives back the commitment that was on-chain before it. The house secret was locked in before you moved."
            : "✓ Hashing the reveal back through the chain reaches the commitment captured before you moved — steps ahead of yours in the queue used the links in between."}
      </p>
      <p className="text-xs leading-relaxed text-muted">
        {betaOk == null
          ? "The beta read from the house is shown above. This device did not send the step, so it cannot restate the move it belongs to."
          : betaOk
            ? "✓ The beta is exactly the hash of the reveal, your seed and this hand's step and move — and the cards or tile above are drawn from that beta."
            : "✗ The beta does not match the reveal, seed and move shown. Do not trust this step — tell the house."}
      </p>
    </div>
  );
}

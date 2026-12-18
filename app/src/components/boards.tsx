import { useEffect, useRef, useState } from "react";
import { KENO_MULTS, statedExactSum, type TableDef, WAYS } from "@/data/tables";
import {
  applySessionStep,
  bestHand,
  bjPayout,
  canDouble,
  dealBaccarat,
  dealHiLo,
  dealerPlay,
  draw,
  drawKeno,
  dropPlinko,
  freshDeck,
  handTotal,
  mineMult,
  placeMines,
  rollDice,
  settleHoldemCards,
  spinSlots,
  spinWheel,
  unpackHand,
  unpackTiles,
  type Card,
  type Show,
  type Suit,
} from "@/lib/play";
import { ACTION, GAME_IDS, HOUSE_ADDRESS, isSessionTable, tableForGame } from "@/lib/chain";
import { formatUnits, parseUnits, readLast, readPending, readSession, useFloor, type SessionState } from "@/lib/floor-store";
import { cn } from "@/lib/utils";
import { PendingRoundBanner, SessionVerifyPanel, VerifyPanel } from "@/components/fairness";

const REDS = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);

type Phase = "idle" | "dealing" | "live" | "settled";

type BjLive = {
  deck: Card[];
  hands: Card[][];
  active: number;
  dealer: Card[];
  doubled: boolean;
  splitAces: boolean;
};

export function Board({ table }: { table: TableDef }) {
  const [mark, setMark] = useState<string | null>(table.id === "slots" || table.id === "mines" || table.id === "blackjack" || table.id === "two-seat" || table.id === "holdem" || table.id === "heads-up" ? "ready" : null);
  const [picks, setPicks] = useState<number[]>([]);
  const [stake, setStake] = useState(table.min.replaceAll(",", ""));
  const [phase, setPhase] = useState<Phase>("idle");
  const [show, setShow] = useState<Show | null>(null);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<number[]>([]);
  const [mines, setMines] = useState<number[]>([]);
  const [bj, setBj] = useState<BjLive | null>(null);
  const [hole, setHole] = useState<Card[] | null>(null);
  const [flop, setFlop] = useState<Card[] | null>(null);
  const [note, setNote] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [pendingDeadline, setPendingDeadline] = useState<number | null>(null);
  const [hu, setHu] = useState<{ deck: Card[]; hole: Card[]; board: Card[]; seat: Card[] } | null>(null);
  const [settledSession, setSettledSession] = useState<SessionState | null>(null);
  const prevSession = useRef<SessionState | null>(null);
  const account = useFloor((s) => s.account);
  const token = useFloor((s) => s.token);
  const houseRead = useFloor((s) => s.houseRead);
  const vaultRaw = useFloor((s) => s.vaultRaw);
  const chainCommitment = useFloor((s) => s.chainCommitment);
  const revealsLeft = useFloor((s) => s.revealsLeft);
  const chainActive = useFloor((s) => s.chainActive);
  const pendingCount = useFloor((s) => s.pendingCount);
  const pendingRound = useFloor((s) => s.pendingRound);
  const playOnChain = useFloor((s) => s.playOnChain);
  const session = useFloor((s) => s.session);
  const stepProof = useFloor((s) => s.stepProof);
  const startSession = useFloor((s) => s.startSession);
  const sessionAction = useFloor((s) => s.sessionAction);
  const closeAbandoned = useFloor((s) => s.closeAbandoned);
  const timeoutSettle = useFloor((s) => s.timeoutSettle);
  const refresh = useFloor((s) => s.refresh);
  const refreshV4 = useFloor((s) => s.refreshV4);

  const sessionTable = isSessionTable(table.id);
  const stakeUnits = parseUnits(stake || "0");
  const escrowUnits = stakeUnits == null ? null : table.id === "two-seat" ? stakeUnits * 2n : stakeUnits;
  const vaultCovers =
    vaultRaw != null && escrowUnits != null && escrowUnits > 0n && BigInt(vaultRaw) >= escrowUnits;
  const mySession = session && session.game === GAME_IDS[table.id] ? session : null;
  const otherSession = session && !mySession ? session : null;
  const chainReady = Boolean(
    chainCommitment &&
      chainActive !== false &&
      revealsLeft != null &&
      revealsLeft > (pendingCount ?? 0),
  );
  const allReserved = Boolean(
    chainCommitment && revealsLeft != null && revealsLeft > 0 && !chainReady,
  );
  const otherwiseLive = Boolean(
    HOUSE_ADDRESS && houseRead === "live" && token && account && vaultCovers && !otherSession,
  );
  const live = otherwiseLive && chainReady;
  const liveSession = Boolean(mySession);

  useEffect(() => {
    if (phase !== "dealing") return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const spin = window.setInterval(() => setTick((n) => n + 1), reduce ? 1000 : 90);
    // A live TON round settles when the house reveals, not on this timer.
    const done = waiting ? undefined : window.setTimeout(() => finish(), reduce ? 0 : 1100);
    return () => {
      window.clearInterval(spin);
      if (done) window.clearTimeout(done);
    };
    // finish closes over the current mark and stake on purpose
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, waiting]);

  // Live hand: poll sessionOf while this table (or any session) is open,
  // so the deal, each reveal and the settlement land on screen by themselves.
  useEffect(() => {
    if (!account || houseRead !== "live" || !sessionTable) return;
    void refreshV4();
    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const fresh = await readSession(account);
          const before = useFloor.getState().session;
          useFloor.setState({ session: fresh });
          if (fresh?.phase === 0 && fresh.pendingQueryId !== "0") {
            const pending = await readPending(BigInt(fresh.pendingQueryId)).catch(() => null);
            setPendingDeadline(pending?.deadline ?? null);
          } else {
            setPendingDeadline(null);
          }
          if (before && (!fresh || fresh.phase !== before.phase)) void refresh();
        } catch {
          /* one failed read changes nothing on the table */
        }
      })();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [account, houseRead, sessionTable, refresh, refreshV4]);

  useEffect(() => {
    if (!mySession) return;
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [mySession]);

  // A session that disappears has settled (or timed out / been closed):
  // read lastOf and show the final cards rebuilt from that step's beta.
  useEffect(() => {
    const before = prevSession.current;
    if (mySession) {
      prevSession.current = mySession;
      return;
    }
    if (!before || !account || before.game !== GAME_IDS[table.id]) return;
    prevSession.current = null;
    void (async () => {
      try {
        const last = await readLast(account);
        if (!last || Number(last.game) !== before.game) return;
        const payout = Number(formatUnits(last.payout));
        const wagered = Number(formatUnits(last.stake));
        const proof = useFloor.getState().stepProof;
        const immediate = proof != null && (proof.action === ACTION.Cashout || proof.action === ACTION.Fold);
        let cards = {
          cardsA: unpackHand(BigInt(before.cardsA)),
          cardsB: unpackHand(BigInt(before.cardsB)),
          dealer: unpackHand(BigInt(before.dealer)),
          board: unpackHand(BigInt(before.board)),
          opened: unpackTiles(BigInt(before.openedMask)),
          safeCount: before.safeCount,
        };
        if (!last.timedOut && !immediate && proof && last.beta !== 0n) {
          cards = applySessionStep(before.game, { ...cards, dealtMask: BigInt(before.dealtMask), flags: before.flags }, proof.action, proof.arg, last.beta);
        }
        // Fold/cashout settle without a reveal: lastOf then carries the
        // previous step's beta, which was already checked while live.
        setSettledSession({
          ...before,
          phase: 1,
          playerSeed: immediate ? before.playerSeed : last.playerSeed != null ? last.playerSeed.toString(16).padStart(64, "0") : before.playerSeed,
          lastBeta: immediate ? null : last.beta !== 0n ? last.beta.toString(16).padStart(64, "0") : null,
          lastReveal: immediate ? null : last.reveal != null && last.reveal !== 0n ? last.reveal.toString(16).padStart(64, "0") : null,
        });
        setOpen(cards.opened);
        settle({
          stake: wagered,
          result: last.timedOut
            ? "Maximum payout — house did not reveal"
            : payout > wagered
              ? `Settled on TON · ${formatUnits(last.payout)} RISER back`
              : payout === wagered
                ? "Push — stake back to your vault"
                : "Settled on TON",
          payout,
          tone: payout > wagered ? "gain" : payout === wagered ? "push" : "loss",
          cards: cards.cardsA,
          other: cards.cardsB.length ? cards.cardsB : undefined,
          dealer: cards.dealer.length ? cards.dealer : undefined,
          board: cards.board.length ? cards.board : undefined,
          mines: before.game === 7 && payout === 0 ? [] : undefined,
        });
        void refresh();
      } catch {
        /* the payout is in the vault either way; refresh shows it */
        void refresh();
      }
    })();
    // settle is stable enough for this one-shot transition
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mySession, account, table.id]);

  function amount() {
    const value = Number(stake);
    const min = Number(table.min.replaceAll(",", ""));
    const max = Number(table.max.replaceAll(",", ""));
    if (!Number.isFinite(value) || value < min || value > max) return null;
    return value;
  }

  function begin() {
    if (phase === "dealing" || phase === "live" || liveSession || busy) return;
    if (otherSession) {
      setNote(`You have a live hand at ${tableForGame(otherSession.game) ?? "another table"}. Finish that hand first — one live hand per wallet.`);
      return;
    }
    if (table.id === "keno" && picks.length === 0) {
      setNote("Mark 1 to 10 numbers.");
      return;
    }
    if (!mark) {
      setNote("Mark a side first.");
      return;
    }
    if (amount() == null) {
      setNote(`Stake must be ${table.min} to ${table.max} RISER.`);
      return;
    }
    setNote("");
    setShow(null);
    setSettledSession(null);
    setOpen([]);
    if (sessionTable && live) {
      const chosenStake = amount();
      if (chosenStake == null) return;
      setBusy(true);
      setPhase("live");
      void startSession(table.id, chosenStake).then((sent) => {
        setBusy(false);
        if (!sent) {
          setPhase("idle");
          setNote("The hand did not start. Read the message at the top of the page before trying again.");
        }
      });
      return;
    }
    setPhase("dealing");
    if (live && mark) {
      const chosenMark = mark;
      const chosenStake = amount();
      const chosenPicks = [...picks];
      if (chosenStake == null) return;
      setWaiting(true);
      void (async () => {
        const settled = await playOnChain(table.id, chosenMark, chosenStake, chosenPicks);
        setWaiting(false);
        if (settled) settle(settled);
        else {
          setPhase("idle");
          setNote(
            useFloor.getState().pendingRound
              ? "Your round is still with the house. If it does not reveal in time, claim the maximum payout below."
              : "The round did not settle on this table. Read the message at the top of the page before playing again.",
          );
        }
      })();
    }
  }

  function finish() {
    const stake = amount();
    if (stake == null || !mark) {
      setPhase("idle");
      return;
    }
    if (table.id === "dice") settle(rollDice(mark, stake));
    else if (table.id === "roulette") settle(spinWheel(mark, stake));
    else if (table.id === "slots") settle(spinSlots(stake));
    else if (table.id === "plinko") settle(dropPlinko(mark, stake));
    else if (table.id === "keno") settle(drawKeno(picks, stake));
    else if (table.id === "baccarat") settle(dealBaccarat(mark, stake));
    else if (table.id === "hilo") settle(dealHiLo(mark, stake));
    else if (table.id === "heads-up") {
      const deck = freshDeck();
      setHu({ deck, hole: [draw(deck), draw(deck)], board: [], seat: [draw(deck), draw(deck)] });
      setPhase("live");
    } else if (table.id === "two-seat") {
      const deck = freshDeck();
      const hands = [[draw(deck), draw(deck)], [draw(deck), draw(deck)]];
      const dealer = [draw(deck), draw(deck)];
      if (handTotal(hands[0]).total === 21 && handTotal(hands[1]).total === 21) {
        const played = dealerPlay(deck, dealer);
        const a = bjPayout(stake, hands[0], played, false);
        const b = bjPayout(stake, hands[1], played, false);
        settle({ stake: stake * 2, result: `Seat A 21 · seat B 21 · dealer ${handTotal(played).total}`, payout: Math.round((a.payout + b.payout) * 100) / 100, tone: "gain", cards: hands[0], other: hands[1], dealer: played });
      } else {
        setBj({ deck, hands, active: handTotal(hands[0]).total === 21 ? 1 : 0, dealer, doubled: false, splitAces: false });
        setPhase("live");
      }
    }
    else if (table.id === "mines") {
      setMines(placeMines());
      setOpen([]);
      setPhase("live");
    } else if (table.id === "blackjack") {
      const deck = freshDeck();
      const hands = [[draw(deck), draw(deck)]];
      const dealer = [draw(deck), draw(deck)];
      const you = handTotal(hands[0]).total;
      const house = handTotal(dealer).total;
      if (you === 21 || house === 21) settle(bjPayout(stake, hands[0], dealer, false));
      else {
        setBj({ deck, hands, active: 0, dealer, doubled: false, splitAces: false });
        setPhase("live");
      }
    } else if (table.id === "holdem") {
      const deck = freshDeck();
      setHole([draw(deck), draw(deck)]);
      setFlop([draw(deck), draw(deck), draw(deck)]);
      setBj({ deck, hands: [], active: 0, dealer: [draw(deck), draw(deck)], doubled: false, splitAces: false });
      setPhase("live");
    }
  }

  function settle(next: Show) {
    setShow(next);
    setPhase("settled");
    setBj(null);
    setHu(null);
  }

  async function act(action: number, arg = 0) {
    if (busy || !mySession || mySession.phase !== 1) return;
    setBusy(true);
    setNote("");
    const sent = await sessionAction(action, arg);
    setBusy(false);
    if (!sent) setNote("That move did not go through. Read the message at the top of the page; your hand is unchanged.");
  }

  function cashMines() {
    const stake = amount() ?? 0;
    const safe = open.length;
    if (!safe) {
      setNote("Turn a tile, or the round is still open.");
      return;
    }
    const mult = mineMult(safe);
    settle({
      stake,
      result: `${safe} safe`,
      payout: Math.round(stake * mult * 100) / 100,
      tone: "gain",
      mines,
    });
  }

  function revealMine(index: number) {
    if (table.id === "mines" && mySession) {
      if (mySession.phase !== 1 || unpackTiles(BigInt(mySession.openedMask)).includes(index)) return;
      void act(ACTION.Pick, index);
      return;
    }
    if (phase !== "live" || table.id !== "mines" || open.includes(index)) return;
    if (mines.includes(index)) {
      settle({
        stake: amount() ?? 0,
        result: "Mine",
        payout: 0,
        tone: "loss",
        mines,
      });
      setOpen([...open, index]);
      return;
    }
    setOpen([...open, index]);
  }

  function hit() {
    if (!bj || (table.id !== "blackjack" && table.id !== "two-seat")) return;
    const deck = [...bj.deck];
    const hands = bj.hands.map((hand) => [...hand]);
    hands[bj.active].push(draw(deck));
    const total = handTotal(hands[bj.active]).total;
    const next = { ...bj, deck, hands, doubled: false };
    if (table.id === "two-seat" && total >= 21 && bj.active === 0 && handTotal(hands[1]).total !== 21) {
      setBj({ ...next, active: 1 });
    } else if (total > 21 && table.id === "blackjack" && bj.hands.length === 1) standFrom(next);
    else if (total >= 21) standFrom(next);
    else setBj(next);
  }

  function stand() {
    if (!bj) return;
    standFrom(bj);
  }

  function standFrom(live: BjLive) {
    const stake = amount() ?? 0;
    if (live.active < live.hands.length - 1) {
      setBj({ ...live, active: live.active + 1 });
      return;
    }
    const dealer = dealerPlay([...live.deck], [...live.dealer]);
    if (table.id === "two-seat") {
      const a = bjPayout(stake, live.hands[0], dealer, false);
      const b = bjPayout(stake, live.hands[1], dealer, false);
      const payout = Math.round((a.payout + b.payout) * 100) / 100;
      settle({
        stake: stake * 2,
        result: `Seat A ${handTotal(live.hands[0]).total} · seat B ${handTotal(live.hands[1]).total} · dealer ${handTotal(dealer).total}`,
        payout,
        tone: payout === 0 ? "loss" : payout === stake * 2 ? "push" : "gain",
        cards: live.hands[0],
        other: live.hands[1],
        dealer,
      });
    } else if (live.hands.length === 1) settle(bjPayout(stake, live.hands[0], dealer, live.doubled));
    else {
      const a = bjPayout(stake, live.hands[0], dealer, false);
      const b = bjPayout(stake, live.hands[1], dealer, false);
      const payout = Math.round((a.payout + b.payout) * 100) / 100;
      settle({
        stake,
        result: `Hand A ${handTotal(live.hands[0]).total} · hand B ${handTotal(live.hands[1]).total} · dealer ${handTotal(dealer).total}`,
        payout,
        tone: payout === 0 ? "loss" : payout === stake * 2 ? "push" : "gain",
        cards: live.hands[0],
        other: live.hands[1],
        dealer,
      });
    }
  }

  function doubleDown() {
    if (!bj) return;
    const deck = [...bj.deck];
    const hands = bj.hands.map((hand) => [...hand]);
    hands[bj.active].push(draw(deck));
    standFrom({ ...bj, deck, hands, doubled: true });
  }

  function split() {
    if (!bj) return;
    const deck = [...bj.deck];
    const [first, second] = bj.hands[0];
    const aces = first.rank === "A";
    const hands = [
      [first, draw(deck)],
      [second, draw(deck)],
    ];
    if (aces) {
      const dealer = dealerPlay(deck, [...bj.dealer]);
      const stake = amount() ?? 0;
      const a = bjPayout(stake, hands[0], dealer, false);
      const b = bjPayout(stake, hands[1], dealer, false);
      const payout = Math.round((a.payout + b.payout) * 100) / 100;
      settle({
        stake,
        result: `Aces split · ${handTotal(hands[0]).total} and ${handTotal(hands[1]).total} · dealer ${handTotal(dealer).total}`,
        payout,
        tone: payout === 0 ? "loss" : payout === stake * 2 ? "push" : "gain",
        cards: hands[0],
        other: hands[1],
        dealer,
      });
      return;
    }
    setBj({ ...bj, deck, hands, active: 0 });
  }

  function foldHoldem() {
    const stake = amount() ?? 0;
    settle({ stake, result: "Folded", payout: 0, tone: "loss", cards: hole ?? [], board: flop ?? [] });
  }

  function callHoldem() {
    const stake = amount() ?? 0;
    if (!bj || !hole || !flop) return;
    const deck = [...bj.deck];
    const board = [...flop, draw(deck), draw(deck)];
    settle(settleHoldemCards(stake, hole, board, bj.dealer));
  }

  function streetHeads() {
    if (!hu) return;
    const stake = amount() ?? 0;
    const deck = [...hu.deck];
    if (hu.board.length === 0) {
      setHu({ ...hu, deck, board: [draw(deck), draw(deck), draw(deck)] });
    } else if (hu.board.length === 3) {
      setHu({ ...hu, deck, board: [...hu.board, draw(deck)] });
    } else {
      const board = [...hu.board, draw(deck)];
      const you = bestHand([...hu.hole, ...board]);
      const seat = bestHand([...hu.seat, ...board]);
      if (you === seat) settle({ stake, result: "Split pot — stake back", payout: stake, tone: "push", cards: hu.hole, other: hu.seat, board });
      else if (you > seat) settle({ stake, result: "You win. Rake 2%.", payout: Math.round(stake * 1.96 * 100) / 100, tone: "gain", cards: hu.hole, other: hu.seat, board });
      else settle({ stake, result: "Seat wins", payout: 0, tone: "loss", cards: hu.hole, other: hu.seat, board });
    }
  }

  function foldHeads() {
    settle({ stake: amount() ?? 0, result: "Folded", payout: 0, tone: "loss", cards: hu?.hole ?? [], board: hu?.board ?? [] });
  }

  const dealing = phase === "dealing";
  const dice = show?.dice ?? (dealing && table.id === "dice" ? (([1 + (tick % 6), 1 + ((tick * 3) % 6)] as [number, number])) : ([1, 1] as [number, number]));
  const reels = show?.reels ?? (dealing ? (["7", "BAR", "GEM"] as [string, string, string]) : undefined);
  const status = mySession
    ? mySession.phase === 0
      ? "Waiting for the house reveal…"
      : "Your move — live on TON"
    : waiting
      ? "Waiting for the house reveal…"
      : phase === "dealing"
        ? "Dealing"
        : phase === "live"
          ? liveSession
            ? "Live on TON"
            : "In play · preview"
          : phase === "settled"
            ? "Settled"
            : "Idle";
  const liveCards = mySession
    ? {
        a: unpackHand(BigInt(mySession.cardsA)),
        b: unpackHand(BigInt(mySession.cardsB)),
        dealer: unpackHand(BigInt(mySession.dealer)),
        board: unpackHand(BigInt(mySession.board)),
        opened: unpackTiles(BigInt(mySession.openedMask)),
      }
    : null;
  const activeB = mySession ? (mySession.flags & 4) !== 0 : bj?.active === 1;
  const isSplit = mySession ? (mySession.flags & 2) !== 0 : (bj?.hands.length ?? 0) > 1;

  return (
    <div className="game-layout">
      <div>
        <article className="felt-card">
          <div className="felt-top">
            <h2 className="felt-name">{table.name}</h2>
            <span className="status">
              <span className={cn("dot", phase !== "idle" && phase !== "settled" && "is-live", phase === "settled" && "is-settled")} />
              {status}
            </span>
          </div>
          <div className={cn("stage", show && `is-${show.tone}`, dealing && "is-dealing")}>
            {table.id === "roulette" && <Wheel pocket={show?.pocket} spinning={dealing} />}
            {table.id === "dice" && (
              <div className="flex gap-3">
                <Die face={dice[0]} />
                <Die face={dice[1]} />
              </div>
            )}
            {table.id === "slots" && <Machine reels={reels ?? ["—", "—", "—"]} spinning={dealing} tick={tick} />}
            {table.id === "plinko" && <PlinkoBoard bucket={show?.bucket} spinning={dealing} />}
            {table.id === "keno" && <KenoGrid picks={picks} draw={show?.draw} onToggle={toggleKeno} locked={phase === "dealing" || phase === "live"} />}
            {table.id === "mines" && (
              <MineGrid
                mines={mySession ? [] : phase === "settled" || show?.tone === "loss" ? mines : []}
                open={liveCards ? liveCards.opened : open}
                live={mySession ? mySession.phase === 1 && !busy : phase === "live"}
                onReveal={revealMine}
              />
            )}
            {table.id === "blackjack" && (
              <CardRow
                cards={liveCards?.a ?? show?.cards ?? bj?.hands[bj.active] ?? []}
                dealer={liveCards?.dealer ?? show?.dealer ?? (bj ? [bj.dealer[0]] : [])}
                other={liveCards && liveCards.b.length ? liveCards.b : show?.other}
                otherLabel={isSplit ? "Hand B" : "Seat"}
                labels={[isSplit ? "Hand A" : "You", "Dealer"]}
              />
            )}
            {table.id === "two-seat" && (
              <CardRow
                cards={liveCards?.a ?? show?.cards ?? bj?.hands[0] ?? []}
                dealer={liveCards?.dealer ?? show?.dealer ?? (bj ? [bj.dealer[0]] : [])}
                other={liveCards?.b ?? show?.other ?? bj?.hands[1]}
                otherLabel="Seat B"
                labels={["Seat A", "Dealer"]}
              />
            )}
            {table.id === "baccarat" && <CardRow cards={show?.cards ?? []} dealer={show?.dealer} labels={["Player", "Banker"]} />}
            {table.id === "hilo" && <CardRow cards={show?.cards ?? (dealing ? [] : [])} />}
            {table.id === "holdem" && (
              <CardRow cards={liveCards?.a ?? show?.cards ?? hole ?? []} dealer={liveCards?.dealer ?? show?.dealer} board={liveCards?.board ?? show?.board ?? flop ?? []} labels={["You", "Dealer"]} />
            )}
            {table.id === "heads-up" && (
              <CardRow
                cards={liveCards?.a ?? show?.cards ?? hu?.hole ?? []}
                other={liveCards && liveCards.dealer.length ? liveCards.dealer : show?.other}
                board={liveCards?.board ?? show?.board ?? hu?.board ?? []}
                labels={["You", "Seat"]}
              />
            )}
            <div className="stage-result text-center" key={show ? `${show.tone}-${show.result}-${show.payout}` : phase}>
              <div className={cn("stage-num", show && `is-${show.tone}`)}>
                {mySession
                  ? mySession.phase === 0
                    ? "House is revealing…"
                    : table.id === "mines"
                      ? `${mySession.safeCount} safe · cash out ${mineMult(mySession.safeCount)}×`
                      : "Your move"
                  : show
                    ? show.result
                    : phase === "live"
                      ? "Open"
                      : "—"}
              </div>
              <div className="stage-label">
                {mySession
                  ? `Live on TON · wagered ${formatUnits(BigInt(mySession.wageredRaw))} RISER · up to ${formatUnits(BigInt(mySession.reservedRaw))} RISER set aside`
                  : show
                    ? show.tone === "gain"
                      ? "Win"
                      : show.tone === "loss"
                        ? "Loss"
                        : "Push"
                    : phase === "dealing"
                      ? "Dealing"
                      : "No result"}
              </div>
            </div>
          </div>
        </article>

        <div className="controls">
          <div className="grid gap-3">
            <label className="grid gap-1">
              <span className="label">Stake · RISER · {table.min} to {table.max}</span>
              <input className="field" inputMode="decimal" value={stake} onChange={(e) => setStake(e.target.value)} aria-label="Stake in RISER" disabled={phase === "dealing" || phase === "live" || liveSession} />
            </label>
            {table.id === "roulette" && <Choices current={mark} options={[...Array.from({ length: 37 }, (_, n) => `straight ${n}`), "red", "black", "even", "odd", "1st dozen", "2nd dozen", "3rd dozen"]} onPick={setMark} wide />}
            {table.id === "dice" && (
              <div className="grid gap-1">
                <Choices current={mark} options={["under", "over", "seven"]} labels={["Under 7", "Over 7", "Exact 7"]} onPick={setMark} />
                <Choices current={mark} options={Array.from({ length: 11 }, (_, i) => `sum ${i + 2}`)} labels={Array.from({ length: 11 }, (_, i) => String(i + 2))} onPick={setMark} />
              </div>
            )}
            {table.id === "slots" && <Paytable />}
            {table.id === "plinko" && <Choices current={mark} options={["low", "medium", "high"]} onPick={setMark} />}
            {table.id === "keno" && (
              <p className="mono text-xs text-muted">
                {picks.length
                  ? `${picks.length} pick${picks.length === 1 ? "" : "s"} · full card pays ${KENO_MULTS[picks.length - 1].toLocaleString()}×${
                      Number(stake) * KENO_MULTS[picks.length - 1] > 500_000
                        ? ` — a full card would pay ${(Number(stake) * KENO_MULTS[picks.length - 1]).toLocaleString()} RISER, so the bank must hold that much or the round is refused`
                        : ""
                    }`
                  : "Mark 1 to 10 numbers. Only a full card pays; partial hits pay nothing."}
              </p>
            )}
            {table.id === "baccarat" && <Choices current={mark} options={["Player", "Banker", "Tie"]} labels={["Player 2×", "Banker 1.95×", "Tie 9×"]} onPick={setMark} />}
            {table.id === "hilo" && (
              <>
                <Choices current={mark} options={["Higher", "Lower"]} onPick={setMark} />
                <p className="text-xs text-muted">One blind call: neither card is shown before you call. A hit pays 1.9×, the same rank pushes.</p>
              </>
            )}
            {table.id === "mines" && phase === "live" && !mySession && (
              <button type="button" className="pill" onClick={cashMines}>
                Cash out {mineMult(open.length)}×
              </button>
            )}
            {(table.id === "blackjack" || table.id === "two-seat") && phase === "live" && bj && !mySession && (
              <div className="flex flex-wrap gap-2">
                <button type="button" className="pill" onClick={hit}>Hit</button>
                <button type="button" className="ghost" onClick={stand}>Stand</button>
                {table.id === "blackjack" && canDouble(bj.hands[bj.active]) && bj.hands.length === 1 && (
                  <button type="button" className="ghost" onClick={doubleDown}>Double</button>
                )}
                {table.id === "blackjack" && bj.hands.length === 1 && bj.hands[0][0]?.rank === bj.hands[0][1]?.rank && (
                  <button type="button" className="ghost" onClick={split}>Split</button>
                )}
                {table.id === "two-seat" && <span className="text-xs text-muted">Playing seat {bj.active === 0 ? "A" : "B"}</span>}
              </div>
            )}
            {table.id === "holdem" && phase === "live" && !mySession && (
              <div className="flex flex-wrap gap-2">
                <button type="button" className="pill" onClick={callHoldem}>Call 2×</button>
                <button type="button" className="ghost" onClick={foldHoldem}>Fold</button>
              </div>
            )}
            {table.id === "heads-up" && phase === "live" && hu && !mySession && (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="pill" onClick={streetHeads}>
                  {hu.board.length === 0 ? "Call — see the flop" : hu.board.length === 3 ? "Check — see the turn" : "Check — river and showdown"}
                </button>
                <button type="button" className="ghost" onClick={foldHeads}>Fold</button>
              </div>
            )}
            {mySession && <LiveControls session={mySession} busy={busy} now={now} pendingDeadline={pendingDeadline} onAct={act} onTimeout={() => void timeoutSettle(mySession.pendingQueryId)} onClose={() => void closeAbandoned()} />}
            {otherSession && (
              <p className="text-xs text-loss">
                You have a live hand at another table. Finish that hand first — one live hand per wallet, so this table cannot start until it settles.
              </p>
            )}
            {table.id === "dice" && mark?.startsWith("sum ") && (
              <p className="mono text-xs text-muted">{WAYS[Number(mark.slice(4))]} ways · {statedExactSum(Number(mark.slice(4)))?.toFixed(2)}×</p>
            )}
            <Receipt stake={stake} show={show} />
            {note ? <p className="text-xs text-loss">{note}</p> : null}
            {phase !== "live" && !liveSession && (
              <button type="button" className="pill" onClick={begin} disabled={phase === "dealing" || busy}>
                {waiting ? "Waiting for the house reveal…" : phase === "dealing" ? "Dealing" : sessionTable && live ? "Start hand on TON" : live ? "Play on TON" : "Play preview"}
              </button>
            )}
            <p className="text-xs text-muted">
              {liveSession
                ? "This hand is live on TON. Every move — each hit, pick, call or check — is its own wallet confirmation: 0.005 GRAM network fee, unused part returned. The house reveals its next secret after each move, and wins return to your vault."
                : live
                  ? sessionTable
                    ? `Live on TON. Starting sends your stake from your vault and a fresh seed from your browser to the house. After that, every move signs in your wallet (0.005 GRAM each, unused part returned) and the house reveals its next secret for that move.${revealsLeft != null ? ` Fairness chain: ${revealsLeft.toLocaleString()} reveals left.` : ""}`
                    : `Live on TON. Play sends this round and a fresh seed from your browser to the house, the house reveals its next secret, and the payout returns to your vault. 0.005 GRAM network fee, unused part returned.${revealsLeft != null ? ` Fairness chain: ${revealsLeft.toLocaleString()} reveals left.` : ""}`
                  : otherwiseLive && allReserved
                    ? "Every reveal in the current fairness chain is reserved for a round already playing. Live rounds open again as soon as one settles — this round is a preview and no RISER moves."
                    : otherwiseLive
                      ? "House is preparing the next fairness chain. Live rounds open again as soon as it is committed — this round is a preview and no RISER moves."
                      : "Preview round — clearly a preview: no RISER moves. Live play opens when the house and the RISER token are live on TON, your wallet is connected, and your vault covers the stake."}
            </p>
            {pendingRound ? <PendingRoundBanner /> : null}
            <SessionVerifyPanel session={mySession ?? settledSession} proof={stepProof} account={account} />
            <VerifyPanel />
          </div>
        </div>
      </div>
      <aside className="side-rail">
        <h2>Stated rules</h2>
        <ul>
          {table.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
        <p className="mt-4 text-xs text-muted">The result is on this table as soon as the round lands. Lime is a gain. Wine is a loss.</p>
      </aside>
    </div>
  );

  function toggleKeno(n: number) {
    if (phase === "dealing" || phase === "live") return;
    const next = picks.includes(n) ? picks.filter((x) => x !== n) : picks.length >= 10 ? picks : [...picks, n];
    setPicks(next);
    setMark(next.length ? "keno" : null);
  }
}


function countdown(seconds: number) {
  const abs = Math.abs(seconds);
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const sec = abs % 60;
  return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${String(sec).padStart(2, "0")}s` : `${sec}s`;
}

/** Buttons for a live session, enabled exactly when the contract allows the move. */
function LiveControls({
  session,
  busy,
  now,
  pendingDeadline,
  onAct,
  onTimeout,
  onClose,
}: {
  session: SessionState;
  busy: boolean;
  now: number;
  pendingDeadline: number | null;
  onAct: (action: number, arg?: number) => Promise<void>;
  onTimeout: () => void;
  onClose: () => void;
}) {
  const stake = formatUnits(BigInt(session.stakeRaw));
  const activeB = (session.flags & 4) !== 0;
  const isSplit = (session.flags & 2) !== 0;
  const cardsA = unpackHand(BigInt(session.cardsA));
  const board = unpackHand(BigInt(session.board));
  if (session.phase === 0) {
    const left = pendingDeadline == null ? null : pendingDeadline - now;
    return (
      <div className="grid gap-2">
        <p className="text-xs text-muted" role="status">
          Sent to TON. Waiting for the house to reveal its next secret for this step
          {left != null && left > 0 ? ` — if it has not revealed in ${countdown(left)}, you can claim the maximum payout of ${formatUnits(BigInt(session.reservedRaw))} RISER.` : "."}
        </p>
        {left != null && left <= 0 && session.pendingQueryId !== "0" ? (
          <div>
            <button type="button" className="pill" onClick={onTimeout}>
              Claim max payout {formatUnits(BigInt(session.reservedRaw))} RISER
            </button>
          </div>
        ) : null}
      </div>
    );
  }
  const moveLeft = session.deadline - now;
  const btn = (label: string, action: number, primary = false, arg = 0) => (
    <button key={label} type="button" className={primary ? "pill" : "ghost"} disabled={busy} onClick={() => void onAct(action, arg)}>
      {busy ? "Waiting for wallet…" : label}
    </button>
  );
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {session.game === 7 && (
          <>
            <span className="text-xs text-muted">
              Tap a tile to pick it — each pick signs in your wallet. {session.safeCount} safe so far.
            </span>
            {session.safeCount >= 1
              ? btn(`Cash out ${mineMult(session.safeCount)}× · ${formatUnits((BigInt(session.stakeRaw) * BigInt(Math.round(mineMult(session.safeCount) * 100))) / 100n)} RISER`, ACTION.Cashout, true)
              : null}
          </>
        )}
        {(session.game === 8 || session.game === 11) && (
          <>
            {btn(`Hit${session.game === 11 ? ` seat ${activeB ? "B" : "A"}` : isSplit ? ` hand ${activeB ? "B" : "A"}` : ""}`, ACTION.Hit, true)}
            {btn("Stand", ACTION.Stand)}
            {session.game === 8 && !isSplit && canDouble(cardsA) ? btn(`Double (+${stake} RISER)`, ACTION.Double) : null}
            {session.game === 8 && !isSplit && cardsA.length === 2 && cardsA[0].rank === cardsA[1].rank
              ? btn(`Split (+${stake} RISER)`, ACTION.Split)
              : null}
          </>
        )}
        {session.game === 9 && (
          <>
            {btn(`Call ${formatUnits(BigInt(session.stakeRaw) * 2n)} RISER`, ACTION.Call, true)}
            {btn(`Fold — lose ${stake} RISER ante`, ACTION.Fold)}
          </>
        )}
        {session.game === 10 && (
          <>
            {btn(board.length === 0 ? "Call — see the flop" : board.length === 3 ? "Check — see the turn" : "Check — river and showdown", board.length === 0 ? ACTION.Call : ACTION.Check, true)}
            {btn(`Fold — lose ${stake} RISER`, ACTION.Fold)}
          </>
        )}
      </div>
      <p className="text-xs text-muted">
        {moveLeft > 0
          ? `Your move. You have ${countdown(moveLeft)} before anyone may close this hand as abandoned${session.game === 7 ? " (mines then pays its cash-out value)" : " (the wager is then forfeited)"}.`
          : "The hour to move has passed. You may still move until someone closes the hand as abandoned."}
      </p>
      {moveLeft <= 0 ? (
        <div>
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>
            {session.game === 7 ? "Close and take the cash-out value" : "Close abandoned hand"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Receipt({ stake, show }: { stake: string; show: Show | null }) {
  const tone = show?.tone;
  return (
    <p className={cn("mono text-xs", tone === "gain" && "text-lime", tone === "loss" && "text-loss", !tone && "text-muted")}>
      Stake {stake || "—"} RISER · Result {show?.result ?? "—"} · Payout {show ? `${show.payout} RISER` : "—"}
    </p>
  );
}

function Choices({
  current,
  options,
  labels,
  onPick,
  wide,
}: {
  current: string | null;
  options: string[];
  labels?: string[];
  onPick: (value: string) => void;
  wide?: boolean;
}) {
  return (
    <div className={cn("grid gap-1", wide ? "grid-cols-6 sm:grid-cols-10" : "grid-cols-3")}>
      {options.map((option, index) => (
        <button key={option} type="button" className={cn("pick", current === option && "is-on")} onClick={() => onPick(option)}>
          {labels?.[index] ?? (option.startsWith("straight ") ? option.slice(9) : option)}
        </button>
      ))}
    </div>
  );
}

function Die({ face }: { face: number }) {
  const on = new Set(
    face === 1 ? [4] : face === 2 ? [0, 8] : face === 3 ? [0, 4, 8] : face === 4 ? [0, 2, 6, 8] : face === 5 ? [0, 2, 4, 6, 8] : [0, 2, 3, 5, 6, 8],
  );
  return (
    <div className="die" aria-hidden="true">
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} className={cn("pip", !on.has(i) && "off")} />
      ))}
    </div>
  );
}

function Wheel({ pocket, spinning }: { pocket?: number; spinning: boolean }) {
  const stops = Array.from({ length: 37 }, (_, n) => {
    const color = n === 0 ? "#238052" : REDS.has(n) ? "#9e3f41" : "#141b17";
    return `${color} ${(n / 37) * 360}deg ${((n + 1) / 37) * 360}deg`;
  }).join(", ");
  const turn = pocket == null ? 0 : 1440 - ((pocket + 0.5) / 37) * 360;
  return (
    <div className="wheel-wrap" aria-hidden="true">
      <div className="pointer" />
      <div className={cn("wheel", spinning && "is-spin")} style={{ background: `conic-gradient(${stops})`, transform: spinning ? undefined : `rotate(${turn}deg)` }} />
    </div>
  );
}

function Machine({ reels, spinning, tick }: { reels: string[]; spinning: boolean; tick: number }) {
  const strip = ["7", "BAR", "GEM", "BELL", "CHY", "STAR"];
  const shown = spinning ? [0, 1, 2].map((i) => strip[(tick + i) % strip.length]) : reels;
  return (
    <div className="machine" aria-hidden="true">
      {shown.map((glyph, i) => (
        <div key={i} className="reel">
          {glyph}
        </div>
      ))}
    </div>
  );
}

function Paytable() {
  const rows = [
    ["7 7 7", "25×"],
    ["BAR BAR BAR", "10×"],
    ["GEM or BELL", "5×"],
    ["Other triple", "2×"],
    ["Any pair", "1.5×"],
  ];
  return (
    <ul>
      {rows.map(([name, pay]) => (
        <li key={name} className="flex justify-between border-t border-line py-1 text-xs">
          <span>{name}</span>
          <span className="mono text-parchment">{pay}</span>
        </li>
      ))}
    </ul>
  );
}

function PlinkoBoard({ bucket, spinning }: { bucket?: number; spinning: boolean }) {
  const pegs = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < row + 3; col++) {
      pegs.push({ row, col, left: `calc(50% - ${(row + 2) * 8}px + ${col * 16}px)`, top: 16 + row * 18 });
    }
  }
  return (
    <div>
      <div className="plinko" aria-hidden="true">
        {pegs.map((peg) => (
          <span key={`${peg.row}-${peg.col}`} className="peg" style={{ left: peg.left, top: peg.top }} />
        ))}
        <span className={cn("ball", spinning && "is-drop")} style={bucket == null ? undefined : { left: 16 + bucket * 30 }} />
      </div>
      <div className="mt-2 grid grid-cols-9 gap-1">
        {Array.from({ length: 9 }, (_, i) => (
          <div key={i} className={cn("bucket", bucket === i && "is-on")}>
            {i}
          </div>
        ))}
      </div>
    </div>
  );
}

function KenoGrid({
  picks,
  draw,
  onToggle,
  locked,
}: {
  picks: number[];
  draw?: number[];
  onToggle: (n: number) => void;
  locked: boolean;
}) {
  return (
    <div className="grid w-full max-w-md grid-cols-5 gap-1.5 sm:grid-cols-8 sm:gap-1">
      {Array.from({ length: 40 }, (_, i) => i + 1).map((n) => {
        const picked = picks.includes(n);
        const drawn = draw?.includes(n);
        return (
          <button key={n} type="button" className={cn("keno", picked && "is-on", drawn && picked && "is-hit", drawn && !picked && "is-draw")} onClick={() => onToggle(n)} disabled={locked}>
            {n}
          </button>
        );
      })}
    </div>
  );
}

function MineGrid({
  mines,
  open,
  live,
  onReveal,
}: {
  mines: number[];
  open: number[];
  live: boolean;
  onReveal: (index: number) => void;
}) {
  return (
    <div className="grid w-full max-w-xs grid-cols-5 gap-1">
      {Array.from({ length: 25 }, (_, i) => {
        const revealed = open.includes(i) || mines.includes(i);
        const mine = mines.includes(i);
        return (
          <button key={i} type="button" className={cn("mine", revealed && !mine && "is-safe", mine && "is-hit")} onClick={() => onReveal(i)} disabled={!live || open.includes(i)}>
            {mine ? "•" : revealed ? "✓" : ""}
          </button>
        );
      })}
    </div>
  );
}

function CardRow({
  cards,
  dealer,
  other,
  board,
  labels,
  otherLabel,
}: {
  cards: Card[];
  dealer?: Card[];
  other?: Card[];
  board?: Card[];
  labels?: [string, string];
  otherLabel?: string;
}) {
  return (
    <div className="grid justify-items-center gap-2">
      {board && board.length > 0 ? (
        <div className="flex gap-1">
          {board.map((card, i) => (
            <Face key={`b${i}`} card={card} />
          ))}
        </div>
      ) : null}
      <div className="flex flex-wrap justify-center gap-4">
        <Pile label={labels?.[0] ?? "You"} cards={cards} />
        {other ? <Pile label={otherLabel ?? "Seat"} cards={other} /> : null}
        {dealer ? <Pile label={labels?.[1] ?? "Dealer"} cards={dealer} /> : null}
      </div>
    </div>
  );
}

function Pile({ label, cards }: { label: string; cards: Card[] }) {
  if (!cards.length) return null;
  return (
    <div>
      <div className="eyebrow mb-1 text-center">{label}</div>
      <div className="flex gap-1">
        {cards.map((card, i) => (
          <Face key={i} card={card} />
        ))}
      </div>
    </div>
  );
}

function Face({ card }: { card: Card }) {
  const suit = card.suit;
  const glyph = suit === "heart" ? "♥" : suit === "diamond" ? "♦" : suit === "club" ? "♣" : "♠";
  return (
    <div className={cn("card-face", suit as Suit)}>
      {card.rank}
      {glyph}
    </div>
  );
}

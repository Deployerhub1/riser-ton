import type { TableId } from "@/data/tables";

/**
 * Pure CSS/SVG art headers for the lobby cards — one little scene per table,
 * drawn with divs and glyphs only. No external images, no copied assets.
 * Everything here is decorative; the card text carries the meaning.
 */
export function TableArt({ id }: { id: TableId }) {
  return (
    <div className={`art art-${id}`} aria-hidden="true">
      {scene(id)}
    </div>
  );
}

function Card({ rank, suit, tone, className = "" }: { rank: string; suit: string; tone: "lime" | "wine" | "gold"; className?: string }) {
  return (
    <span className={`art-card tone-${tone} ${className}`}>
      <b>{rank}</b>
      <i>{suit}</i>
    </span>
  );
}

function Die({ pips, className = "" }: { pips: number[]; className?: string }) {
  return (
    <span className={`art-die ${className}`}>
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} className={pips.includes(i) ? "on" : ""} />
      ))}
    </span>
  );
}

function scene(id: TableId) {
  switch (id) {
    case "roulette":
      return (
        <>
          <span className="art-wheel">
            <span className="art-wheel-hub">0</span>
          </span>
          <span className="art-ball-dot" />
          <span className="art-caption">0 – 36</span>
        </>
      );
    case "dice":
      return (
        <>
          <Die pips={[0, 4, 8]} className="tilt-l" />
          <Die pips={[0, 2, 6, 8]} className="tilt-r" />
          <span className="art-caption">UNDER · SEVEN · OVER</span>
        </>
      );
    case "slots":
      return (
        <span className="art-reels">
          <i className="hot">7</i>
          <i>BAR</i>
          <i className="hot">7</i>
        </span>
      );
    case "plinko":
      return (
        <span className="art-plinko">
          {[1, 2, 3, 4, 5].map((row) => (
            <span key={row} className="art-peg-row">
              {Array.from({ length: row }, (_, i) => (
                <i key={i} className={row === 3 && i === 1 ? "lit" : ""} />
              ))}
            </span>
          ))}
          <span className="art-buckets">
            <i>◆</i>
            <i>◆</i>
            <i>◆</i>
            <i>◆</i>
            <i>◆</i>
          </span>
        </span>
      );
    case "keno":
      return (
        <span className="art-keno">
          {Array.from({ length: 40 }, (_, i) => (
            <i key={i} className={[2, 7, 13, 21, 30].includes(i) ? "lit" : ""}>
              {i + 1}
            </i>
          ))}
        </span>
      );
    case "baccarat":
      return (
        <>
          <Card rank="9" suit="♥" tone="wine" className="tilt-l" />
          <Card rank="8" suit="♠" tone="lime" className="tilt-r" />
          <span className="art-caption">PLAYER · BANKER · TIE</span>
        </>
      );
    case "hilo":
      return (
        <>
          <Card rank="7" suit="♦" tone="gold" className="tilt-l" />
          <span className="art-arrows">
            <i>▲</i>
            <i>▼</i>
          </span>
          <Card rank="?" suit="♣" tone="lime" className="tilt-r face-down" />
        </>
      );
    case "mines":
      return (
        <span className="art-mines">
          {Array.from({ length: 25 }, (_, i) => (
            <i key={i} className={i === 6 || i === 17 ? "mine" : [0, 1, 5, 10, 11].includes(i) ? "safe" : ""}>
              {i === 6 || i === 17 ? "✸" : [0, 1, 5, 10, 11].includes(i) ? "◆" : ""}
            </i>
          ))}
        </span>
      );
    case "blackjack":
      return (
        <>
          <Card rank="A" suit="♠" tone="lime" className="tilt-l" />
          <Card rank="K" suit="♥" tone="wine" className="tilt-r" />
          <span className="art-caption">NATURAL PAYS 3 : 2</span>
        </>
      );
    case "holdem":
      return (
        <>
          <Card rank="A" suit="♠" tone="lime" className="tilt-l" />
          <Card rank="K" suit="♠" tone="lime" className="tilt-r" />
          <span className="art-flop">
            <i>Q♠</i>
            <i>J♠</i>
            <i>10♠</i>
          </span>
        </>
      );
    case "heads-up":
      return (
        <>
          <span className="art-stack">
            <i />
            <i />
            <i />
          </span>
          <span className="art-vs">VS</span>
          <span className="art-stack gold">
            <i />
            <i />
            <i />
          </span>
        </>
      );
    case "two-seat":
      return (
        <>
          <span className="art-seat">
            <Card rank="10" suit="♣" tone="lime" />
            <em>SEAT 1</em>
          </span>
          <span className="art-seat">
            <Card rank="9" suit="♦" tone="gold" />
            <em>SEAT 2</em>
          </span>
        </>
      );
  }
}

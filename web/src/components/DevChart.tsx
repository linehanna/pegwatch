import type { ScenarioStep } from "../types";
import type { Trade } from "../game/engine";
import { fmtHour } from "../format";

interface Props {
  steps: ScenarioStep[];
  /** Index of the last revealed hour; later hours are hidden (the future). */
  upTo: number;
  trades?: Trade[];
}

const W = 760;
const H_DEV = 230;
const H_SCORE = 70;
const PAD = { l: 52, r: 12, t: 12, b: 26 };

/**
 * Two stacked panels: peg deviation (bps) with the 25/50 bps rule levels, and the stress-index
 * score as bars with its threshold. The x-axis covers the whole scenario so the player feels the
 * hours that are still to come; unrevealed hours are shaded.
 */
export function DevChart({ steps, upTo, trades = [] }: Props) {
  const n = steps.length;
  const shown = steps.slice(0, upTo + 1);
  const innerW = W - PAD.l - PAD.r;
  const x = (i: number) => PAD.l + (n <= 1 ? 0 : (i / (n - 1)) * innerW);

  // Deviation axis: always include ±60 bps, expand only with what has been revealed (no spoilers)
  const devs = shown.map((s) => s.devBps);
  const lo = Math.min(-60, ...devs) * 1.08;
  const hi = Math.max(20, ...devs) * 1.08;
  const yDev = (v: number) => PAD.t + ((hi - v) / (hi - lo)) * (H_DEV - PAD.t - PAD.b);

  const thr = steps[0]?.threshold ?? 1.6;
  const sMax = Math.max(thr * 2.5, ...shown.map((s) => s.score));
  const sTop = H_DEV + 6;
  const yScore = (v: number) => sTop + H_SCORE - (Math.max(0, Math.min(v, sMax)) / sMax) * H_SCORE;
  const barW = Math.max(1.5, innerW / Math.max(n, 1) - 1);

  const path = shown.map((s, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${yDev(s.devBps).toFixed(1)}`).join(" ");
  const ticks = niceTicks(lo, hi);
  const labelEvery = Math.max(1, Math.ceil(n / 6));

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H_DEV + H_SCORE + 30}`} role="img"
         aria-label="Peg deviation and stress index by hour">
      {upTo < n - 1 && (
        <rect className="future" x={x(upTo) + 2} y={PAD.t} width={x(n - 1) - x(upTo)} height={H_DEV + H_SCORE - PAD.t + 6} />
      )}

      {ticks.map((t) => (
        <g key={t}>
          <line className="axis" x1={PAD.l} x2={W - PAD.r} y1={yDev(t)} y2={yDev(t)} />
          <text x={PAD.l - 6} y={yDev(t) + 4} textAnchor="end">{t}</text>
        </g>
      ))}
      <text x={6} y={PAD.t + 10}>bps</text>
      <line className="zero" x1={PAD.l} x2={W - PAD.r} y1={yDev(0)} y2={yDev(0)} />
      {[-25, 25].filter((v) => v > lo && v < hi).map((v) => (
        <line key={v} className="band-25" x1={PAD.l} x2={W - PAD.r} y1={yDev(v)} y2={yDev(v)} />
      ))}
      {[-50, 50].filter((v) => v > lo && v < hi).map((v) => (
        <line key={v} className="band-50" x1={PAD.l} x2={W - PAD.r} y1={yDev(v)} y2={yDev(v)} />
      ))}

      <path className="dev-line" d={path} />

      {trades.map((t, i) => (
        <g key={i}>
          <line className="trade" x1={x(t.step)} x2={x(t.step)} y1={PAD.t} y2={H_DEV - PAD.b} />
          <text className="trade-label" x={x(t.step) + 4} y={PAD.t + 12 + (i % 3) * 13}>{t.action}</text>
        </g>
      ))}
      <line className="now" x1={x(upTo)} x2={x(upTo)} y1={PAD.t} y2={sTop + H_SCORE} />

      {/* stress index */}
      <text x={6} y={sTop + 12}>index</text>
      {shown.map((s, i) => (
        <rect key={i} className={`score-bar${s.score >= s.threshold ? " hot" : ""}`}
              x={x(i) - barW / 2} y={yScore(s.score)} width={barW} height={sTop + H_SCORE - yScore(s.score)} />
      ))}
      <line className="thr" x1={PAD.l} x2={W - PAD.r} y1={yScore(thr)} y2={yScore(thr)} />

      {steps.map((s, i) =>
        i % labelEvery === 0 ? (
          <text key={i} x={x(i)} y={sTop + H_SCORE + 18} textAnchor="middle">{fmtHour(s.hourEnd).replace(" UTC", "")}</text>
        ) : null,
      )}
    </svg>
  );
}

function niceTicks(lo: number, hi: number): number[] {
  const span = hi - lo;
  const step = [10, 25, 50, 100, 250, 500].find((s) => span / s <= 6) ?? 1000;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(v);
  return out;
}

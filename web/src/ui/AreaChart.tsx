import { useId, useState } from "react";
import { fmtHour } from "../format";

export interface AreaPoint {
  t: string;
  v: number;
}

/**
 * Smooth area chart with a hover crosshair and value tooltip. Reference lines at ±25 / ±50 bps
 * are drawn when they fall inside the visible range.
 */
export function AreaChart({ points, unit = "bps", height = 250 }: { points: AreaPoint[]; unit?: string; height?: number }) {
  const gid = useId();
  const [hover, setHover] = useState<number | null>(null);
  const W = 800, H = height, P = { l: 48, r: 16, t: 16, b: 30 };
  if (points.length < 2) return <div className="loading">Not enough data yet.</div>;

  const vs = points.map((p) => p.v);
  const lo = Math.min(...vs, -5), hi = Math.max(...vs, 5);
  const pad = (hi - lo) * 0.15;
  const y0 = lo - pad, y1 = hi + pad;
  const x = (i: number) => P.l + (i / (points.length - 1)) * (W - P.l - P.r);
  const y = (v: number) => P.t + ((y1 - v) / (y1 - y0)) * (H - P.t - P.b);

  const line = smooth(points.map((p, i) => [x(i), y(p.v)]));
  const area = `${line} L${x(points.length - 1)},${H - P.b} L${x(0)},${H - P.b} Z`;
  const step = [1, 2, 5, 10, 25, 50, 100, 250].find((s) => (y1 - y0) / s <= 5) ?? 500;
  const ticks: number[] = [];
  for (let v = Math.ceil(y0 / step) * step; v <= y1; v += step) ticks.push(v);
  const refs = [-50, -25, 25, 50].filter((r) => r > y0 && r < y1);
  const h = hover ?? points.length - 1;
  const every = Math.max(1, Math.ceil(points.length / 6));

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Deviation over time"
         onMouseLeave={() => setHover(null)}
         onMouseMove={(e) => {
           const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
           const px = ((e.clientX - r.left) / r.width) * W;
           setHover(Math.max(0, Math.min(points.length - 1, Math.round(((px - P.l) / (W - P.l - P.r)) * (points.length - 1)))));
         }}>
      <defs>
        <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#2dd4bf" stopOpacity="0" />
        </linearGradient>
      </defs>
      {ticks.map((t) => (
        <g key={t}>
          <line className="axis" x1={P.l} x2={W - P.r} y1={y(t)} y2={y(t)} strokeDasharray="3 5" />
          <text x={P.l - 8} y={y(t) + 4} textAnchor="end">{t}</text>
        </g>
      ))}
      {refs.map((r) => <line key={r} className={Math.abs(r) === 50 ? "band-50" : "band-25"} x1={P.l} x2={W - P.r} y1={y(r)} y2={y(r)} />)}
      <path d={area} fill={`url(#${gid})`} />
      <path d={line} fill="none" stroke="#2dd4bf" strokeWidth={2.4} />
      {points.map((p, i) => (i % every === 0 ? <text key={i} x={x(i)} y={H - 8} textAnchor="middle">{fmtHour(p.t).replace(" UTC", "")}</text> : null))}

      <line x1={x(h)} x2={x(h)} y1={P.t} y2={H - P.b} stroke="#8ba1c2" strokeOpacity={0.5} />
      <circle cx={x(h)} cy={y(points[h].v)} r={5} fill="#2dd4bf" stroke="#061224" strokeWidth={2} />
      <g transform={`translate(${Math.min(x(h) + 10, W - 190)}, ${Math.max(P.t, y(points[h].v) - 52)})`}>
        <rect width={178} height={44} rx={9} fill="#0b1d38" stroke="#1b365c" />
        <text x={12} y={17} style={{ fontSize: 10 }}>{fmtHour(points[h].t)}</text>
        <text x={12} y={35} style={{ fontSize: 15, fill: "#e8eef8", fontWeight: 700 }}>
          {points[h].v > 0 ? "+" : ""}{points[h].v.toFixed(1)} {unit}
        </text>
      </g>
    </svg>
  );
}

/** Catmull-Rom → cubic Bézier, for a smooth line through every point. */
function smooth(pts: number[][]): string {
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [p0, p1, p2, p3] = [pts[i - 1] ?? pts[i], pts[i], pts[i + 1], pts[i + 2] ?? pts[i + 1]];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C${c1[0].toFixed(1)},${c1[1].toFixed(1)} ${c2[0].toFixed(1)},${c2[1].toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

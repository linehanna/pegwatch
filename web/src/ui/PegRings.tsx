import type { Signal } from "../types";

export const STATUS_COLOR: Record<string, string> = {
  Depeg: "#f87171", OffPeg: "#fbbf24", EarlyWarning: "#a5b4fc", Normal: "#2dd4bf", NoData: "#64748b",
};

/**
 * Concentric 270° rings, one per stablecoin. A full ring = 50 bps from the peg (the depeg level),
 * so the further a coin drifts, the more of its ring fills.
 */
export function PegRings({ signals, size = 230 }: { signals: Signal[]; size?: number }) {
  const c = size / 2;
  const width = 13, gap = 9;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-label="Distance from the peg per stablecoin">
      {signals.slice(0, 5).map((s, i) => {
        const r = c - width / 2 - 4 - i * (width + gap);
        const frac = Math.min(1, Math.abs(s.currentDevBps ?? 0) / 50);
        return (
          <g key={s.assetId}>
            <path d={arc(c, c, r, 0.75)} stroke="rgba(139,161,194,0.15)" strokeWidth={width} fill="none" strokeLinecap="round" />
            {frac > 0.004 && (
              <path d={arc(c, c, r, 0.75 * frac)} stroke={STATUS_COLOR[s.status]} strokeWidth={width} fill="none" strokeLinecap="round">
                <title>{`${s.assetId.toUpperCase()}: ${s.currentDevBps?.toFixed(1)} bps`}</title>
              </path>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** Arc from the bottom-left, clockwise, for `turns` of a full circle (0.75 = 270°). */
function arc(cx: number, cy: number, r: number, turns: number) {
  const start = Math.PI * 0.75; // bottom-left
  const end = start + turns * 2 * Math.PI;
  const [x1, y1] = [cx + r * Math.cos(start), cy + r * Math.sin(start)];
  const [x2, y2] = [cx + r * Math.cos(end), cy + r * Math.sin(end)];
  return `M${x1.toFixed(2)},${y1.toFixed(2)} A${r},${r} 0 ${turns > 0.5 ? 1 : 0} 1 ${x2.toFixed(2)},${y2.toFixed(2)}`;
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { useCoinbaseTicker } from "../live/useCoinbaseTicker";
import type { Backend, MarketCoin, MarketSnapshot } from "../types";

/** Stablecoins that trade on Coinbase against USD: their price ticks live in the browser. */
const LIVE: Record<string, string> = { USDT: "USDT-USD", PYUSD: "PYUSD-USD", DAI: "DAI-USD" };
const LIVE_PRODUCTS = Object.values(LIVE);
const REFRESH_MS = 60_000;

type Sort = "cap" | "dev";

const compact = new Intl.NumberFormat("en-GB", { notation: "compact", maximumFractionDigits: 2, style: "currency", currency: "USD" });
const pct = (v: number | null) => (v === null ? "–" : `${v > 0 ? "+" : ""}${v.toFixed(2)}%`);
const devClass = (d: number | null) => {
  if (d === null) return "dev-none";
  const a = Math.abs(d);
  return a >= 50 ? "dev-depeg" : a >= 25 ? "dev-off" : a >= 10 ? "dev-watch" : "dev-ok";
};

export function MarketFeed({ backend, go }: { backend: Backend; go: (page: string, arg?: string) => void }) {
  const [snap, setSnap] = useState<MarketSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("cap");
  const { ticks, status } = useCoinbaseTicker(LIVE_PRODUCTS);

  const load = useCallback(async () => {
    try {
      setSnap((await api.market(backend)).data);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [backend]);

  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  // Overlay live Coinbase ticks on the (cached) CoinGecko snapshot
  const coins = useMemo(() => {
    const list = (snap?.coins ?? []).map((c) => {
      const t = LIVE[c.symbol] ? ticks[LIVE[c.symbol]] : undefined;
      return t && c.peg === "USD" ? { ...c, priceUsd: t.price, devBps: Math.round((t.price - 1) * 100_000) / 10, live: true } : { ...c, live: false };
    });
    return sort === "dev"
      ? [...list].sort((a, b) => Math.abs(b.devBps ?? -1) - Math.abs(a.devBps ?? -1))
      : list;
  }, [snap, ticks, sort]);

  const pegged = coins.filter((c) => c.devBps !== null);
  const offPeg = pegged.filter((c) => Math.abs(c.devBps!) >= 25);
  const worst = pegged.reduce<(typeof coins)[number] | null>((w, c) => (!w || Math.abs(c.devBps!) > Math.abs(w.devBps!) ? c : w), null);
  const totalCap = coins.reduce((s, c) => s + (c.marketCap ?? 0), 0);

  return (
    <>
      <div className="headline">
        <span className="muted">The largest stablecoins, measured by what matters for risk: distance from the peg.</span>
        <div className="row small muted">
          <span className={`live-dot ${status}`} />
          <span>Coinbase live ticks: {status}</span>
          {snap && <span className="num">· CoinGecko snapshot {new Date(snap.fetchedAt).toLocaleTimeString("en-GB")} (cached {snap.cacheSeconds / 60} min)</span>}
        </div>
      </div>

      {error && <div className="error">Could not load the market: {error}</div>}
      {!snap && !error && <div className="loading">Loading stablecoin market…</div>}

      {snap && (
        <>
          <div className="stat-row num" style={{ gridTemplateColumns: "repeat(4, 1fr)", marginTop: 0 }}>
            <div className="stat"><div className="label">Market cap (top {coins.length})</div><div className="value">{compact.format(totalCap)}</div></div>
            <div className="stat"><div className="label">Off peg (≥ 25 bps)</div><div className="value" style={{ color: offPeg.length ? "var(--warn)" : "var(--ok)" }}>{offPeg.length} of {pegged.length}</div></div>
            <div className="stat"><div className="label">Largest deviation</div><div className="value">{worst ? `${worst.symbol} ${fmtDev(worst.devBps)}` : "–"}</div></div>
            <div className="stat"><div className="label">EUR/USD (Riksbank)</div><div className="value">{snap.eurUsd?.toFixed(4) ?? "–"}<span className="small muted"> {snap.eurUsdDate ?? ""}</span></div></div>
          </div>

          <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
            <table className="market num">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Coin</th>
                  <th className="r">Price (USD)</th>
                  <th className="r sortable" onClick={() => setSort(sort === "dev" ? "cap" : "dev")} title="Sort by distance from the peg">
                    Peg deviation {sort === "dev" ? "▼" : "↕"}
                  </th>
                  <th className="r">1h</th>
                  <th className="r">24h</th>
                  <th className="r">7d</th>
                  <th className="r">24h volume</th>
                  <th className="r sortable" onClick={() => setSort("cap")}>Market cap {sort === "cap" ? "▼" : ""}</th>
                  <th className="r">Last 7 days</th>
                </tr>
              </thead>
              <tbody>
                {coins.map((c) => (
                  <tr key={c.id} className="clickable" onClick={() => go("coin", c.id)} title={`Deep dive: ${c.name}`}>
                    <td className="muted">{c.rank ?? "–"}</td>
                    <td>
                      <span className="coin-badge">{c.symbol.slice(0, 4)}</span>
                      <b>{c.name}</b> <span className="muted small">{c.symbol}</span>
                      {c.peg !== "other" && <span className="tag" style={{ marginLeft: 8 }}>{c.peg}</span>}
                    </td>
                    <td className="r"><LivePrice value={c.priceUsd} live={c.live} /></td>
                    <td className={`r ${devClass(c.devBps)}`}>{fmtDev(c.devBps)}</td>
                    <td className={`r ${chg(c.change1h)}`}>{pct(c.change1h)}</td>
                    <td className={`r ${chg(c.change24h)}`}>{pct(c.change24h)}</td>
                    <td className={`r ${chg(c.change7d)}`}>{pct(c.change7d)}</td>
                    <td className="r">{c.volume24h === null ? "–" : compact.format(c.volume24h)}</td>
                    <td className="r">{c.marketCap === null ? "–" : compact.format(c.marketCap)}</td>
                    <td className="r"><Sparkline coin={c} eurUsd={snap.eurUsd} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">
            <b>Click a coin</b> for its deep dive: backing, 180 days of peg history, MiCA register and outlook.{" "}
            Deviation = distance from the peg in basis points (1 bp = 0.01%). USD-pegged coins are measured against $1;
            EUR-pegged coins against €1 using the Riksbank EUR/USD from the <b>{backend}</b> gold layer (weekday fixings,
            so weekend readings use Friday's rate). Coins with another peg (e.g. gold) show no deviation.
            Prices: CoinGecko; live ticks for USDT, PYUSD and DAI: Coinbase. Not investment advice.
          </p>
        </>
      )}
    </>
  );
}

const fmtDev = (d: number | null) => (d === null ? "–" : `${d > 0 ? "+" : ""}${d.toFixed(1)} bps`);
const chg = (v: number | null) => (v === null || Math.abs(v) < 0.005 ? "" : v > 0 ? "up" : "down");

/** Flashes green/red for a moment when the price moves. */
function LivePrice({ value, live }: { value: number | null; live: boolean }) {
  const prev = useRef(value);
  const [dir, setDir] = useState("");
  useEffect(() => {
    if (prev.current !== null && value !== null && value !== prev.current) setDir(value > prev.current ? "flash-up" : "flash-down");
    prev.current = value;
    const t = setTimeout(() => setDir(""), 900);
    return () => clearTimeout(t);
  }, [value]);
  return (
    <span className={dir}>
      {value === null ? "–" : value >= 10 ? value.toLocaleString("en-GB", { maximumFractionDigits: 2 }) : value.toFixed(4)}
      {live && <span className="live-dot live" title="Live from Coinbase" style={{ marginLeft: 6 }} />}
    </span>
  );
}

/** 7-day price line; for pegged coins a dashed line marks the peg. */
function Sparkline({ coin, eurUsd }: { coin: MarketCoin; eurUsd: number | null }) {
  const pts = coin.sparkline7d;
  if (pts.length < 2) return <span className="muted">–</span>;
  const W = 120, H = 34;
  const peg = coin.peg === "USD" ? 1 : coin.peg === "EUR" && eurUsd ? eurUsd : null;
  const lo = Math.min(...pts, peg ?? Infinity), hi = Math.max(...pts, peg ?? -Infinity);
  const span = hi - lo || 1;
  const y = (v: number) => H - 2 - ((v - lo) / span) * (H - 4);
  const d = pts.map((v, i) => `${i ? "L" : "M"}${((i / (pts.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const down = pts[pts.length - 1] < pts[0];
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="spark" aria-hidden>
      {peg !== null && <line x1={0} x2={W} y1={y(peg)} y2={y(peg)} className="spark-peg" />}
      <path d={d} className={down ? "spark-down" : "spark-up"} />
    </svg>
  );
}

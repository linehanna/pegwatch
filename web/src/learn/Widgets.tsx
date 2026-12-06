import { useEffect, useState } from "react";
import { api } from "../api";
import { DevChart } from "../components/DevChart";
import { fmtBps } from "../format";
import type { Asset, Backend, CompareResult, MarketSnapshot, Scenario } from "../types";
import { recordCompare } from "./progress";
import type { Widget } from "./lessons";

export function LessonWidget({ widget, backend }: { widget: Widget; backend: Backend }) {
  switch (widget) {
    case "market-top": return <MarketTop backend={backend} />;
    case "peg-slider": return <PegSlider />;
    case "svb-chart": return <SvbChart backend={backend} />;
    case "index-features": return <IndexFeatures />;
    case "mica-assets": return <MicaAssets backend={backend} />;
    case "compare": return <Compare />;
    case "medallion": return <Medallion />;
  }
}

function useLoad<T>(load: () => Promise<{ data: T }>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    load().then((r) => setData(r.data)).catch((e: Error) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error };
}

function MarketTop({ backend }: { backend: Backend }) {
  const { data, error } = useLoad<MarketSnapshot>(() => api.market(backend), [backend]);
  if (error) return <div className="error">{error}</div>;
  if (!data) return <div className="loading">Loading live market…</div>;
  return (
    <table className="market num">
      <thead><tr><th>Coin</th><th>Peg</th><th className="r">Price (USD)</th><th className="r">Deviation</th></tr></thead>
      <tbody>
        {data.coins.filter((c) => c.devBps !== null).slice(0, 6).map((c) => (
          <tr key={c.id}>
            <td><b>{c.name}</b> <span className="muted small">{c.symbol}</span></td>
            <td><span className="tag">{c.peg}</span></td>
            <td className="r">{c.priceUsd?.toFixed(4)}</td>
            <td className={`r ${Math.abs(c.devBps!) >= 25 ? "dev-off" : "dev-ok"}`}>{fmtBps(c.devBps)} bps</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function PegSlider() {
  const [bps, setBps] = useState(-12);
  const a = Math.abs(bps);
  const status = a >= 50 ? ["Depeg", "HIGH alert: treat the coin as broken."] : a >= 25 ? ["Off peg", "MEDIUM alert: the coin is off its peg."] : ["Normal", "Within the normal range."];
  const tone = a >= 50 ? "s-Depeg" : a >= 25 ? "s-OffPeg" : "s-Normal";
  return (
    <div>
      <input className="slider" type="range" min={-80} max={80} step={1} value={bps} onChange={(e) => setBps(Number(e.target.value))} aria-label="Deviation in bps" />
      <div className="row num" style={{ justifyContent: "space-between", marginTop: 10 }}>
        <div><div className="small muted">Price</div><div className="big">{(1 + bps / 10000).toFixed(4)}</div></div>
        <div><div className="small muted">Deviation</div><div className="big">{fmtBps(bps, 0)}<small>bps</small></div></div>
        <div><div className="small muted">Rule says</div><span className={`pill ${tone}`}>{status[0]}</span></div>
      </div>
      <p className="small muted">{status[1]} On 10 million coins this deviation is worth {Math.abs(bps * 1000).toLocaleString("en-GB")} in the peg currency.</p>
    </div>
  );
}

function SvbChart({ backend }: { backend: Backend }) {
  const { data, error } = useLoad<Scenario>(() => api.scenario("svb-2023", backend), [backend]);
  if (error) return <div className="error">{error}</div>;
  if (!data) return <div className="loading">Loading SVB history from {backend}…</div>;
  return <DevChart steps={data.steps} upTo={data.steps.length - 1} />;
}

const FEATURES: [string, string][] = [
  ["Distance from the peg", "How far the hourly close is from 1.00"],
  ["Change over 1 hour", "Is it moving away from the peg right now?"],
  ["Change over 6 hours", "A slower slide away from the peg"],
  ["Largest distance in 24 h", "Has it been shaky recently?"],
  ["Price range in the hour", "High minus low: intra-hour stress"],
  ["Volatility over 24 h", "How jumpy hourly returns are"],
  ["Volume vs the last 7 days", "Are people suddenly rushing to trade it?"],
];

function IndexFeatures() {
  return (
    <table className="market">
      <thead><tr><th>Signal</th><th>Captures</th></tr></thead>
      <tbody>{FEATURES.map(([a, b]) => <tr key={a}><td><b>{a}</b></td><td className="muted" style={{ whiteSpace: "normal" }}>{b}</td></tr>)}</tbody>
    </table>
  );
}

function MicaAssets({ backend }: { backend: Backend }) {
  const { data, error } = useLoad<Asset[]>(() => api.assets(backend), [backend]);
  if (error) return <div className="error">{error}</div>;
  if (!data) return <div className="loading">Loading assets…</div>;
  return (
    <table className="market">
      <thead><tr><th>Asset</th><th>Type</th><th>Issuer</th><th>Issuer in ESMA register</th></tr></thead>
      <tbody>
        {data.map((a) => (
          <tr key={a.assetId}>
            <td><b>{a.symbol}</b> <span className="muted small">{a.name}</span></td>
            <td className="muted">{a.assetType}{a.pegCurrency ? ` · ${a.pegCurrency}` : ""}</td>
            <td>{a.issuer ?? "–"}</td>
            <td>{a.micaAuthorised === null ? <span className="muted">n/a</span> : a.micaAuthorised
              ? <span className="pill s-Normal">found</span> : <span className="pill s-Depeg">not found</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Compare() {
  const [res, setRes] = useState<CompareResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = () => {
    setLoading(true);
    api.compare()
      .then((r) => { setRes(r.data); recordCompare(); setError(null); })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  };
  return (
    <div>
      <button className="btn primary" onClick={run} disabled={loading}>{loading ? "Asking both…" : "Ask GCP and Databricks"}</button>
      {error && <div className="error" style={{ marginTop: 10 }}>{error}</div>}
      {res && (
        <div className="row num" style={{ marginTop: 14, gap: 24 }}>
          {res.runs.map((r) => (
            <div key={r.backend}><div className="small muted">{r.backend}</div><div className="big">{r.ms}<small>ms</small></div></div>
          ))}
          <div>
            <div className="small muted">Verdict</div>
            <span className={`pill ${res.identical ? "s-Normal" : "s-OffPeg"}`}>{res.identical ? "identical" : res.sameData ? "different answer" : "timing difference"}</span>
          </div>
        </div>
      )}
    </div>
  );
}

function Medallion() {
  return (
    <div className="medallion">
      <div className="layer bronze"><b>Bronze</b><span className="small muted">Raw JSON as fetched: Coinbase, CoinGecko, Riksbank, ESMA</span></div>
      <span className="arrow">→</span>
      <div className="layer silver"><b>Silver</b><span className="small muted">Parsed, typed, deduplicated</span></div>
      <span className="arrow">→</span>
      <div className="layer gold"><b>Gold</b><span className="small muted">Business tables from one shared contract</span></div>
    </div>
  );
}

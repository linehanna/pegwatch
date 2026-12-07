import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { fmtBps, fmtHour, statusLabel } from "../format";
import { recordCompare } from "../learn/progress";
import { AssistantPanel, DecisionHistory } from "./Assistant";
import { PendingApprovals } from "./FourEyes";
import type { Backend, CompareResult, Signal } from "../types";

const REFRESH_MS = 60_000;

export function LiveDesk({ backend }: { backend: Backend }) {
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [meta, setMeta] = useState<{ backend: string | null; ms: number | null; at: Date } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [explaining, setExplaining] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.signals(backend);
      setSignals(r.data);
      setMeta({ backend: r.backend, ms: r.queryMs, at: new Date() });
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [backend]);

  useEffect(() => {
    setSignals(null);
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  return (
    <>
      <div className="headline">
        <span className="muted">One status per stablecoin: the rule watches the level, the stress index the build-up.</span>
        <div className="row small muted">
          {meta && (
            <span className="num">
              {meta.backend} · {meta.ms} ms · updated {meta.at.toLocaleTimeString("en-GB")}
            </span>
          )}
          <button className="btn" onClick={load} disabled={loading}>{loading ? "Loading…" : "Refresh"}</button>
        </div>
      </div>

      {error && <div className="error">Could not load signals from {backend}: {error}</div>}
      {!signals && !error && <div className="loading">Loading signals from {backend}… (a cold Databricks warehouse can take up to a minute)</div>}

      {signals && (
        <div className="grid cards">
          {signals.map((s) => <SignalCard key={s.assetId} s={s} onExplain={() => setExplaining(s.assetId)} />)}
        </div>
      )}

      {explaining && <AssistantPanel key={`${explaining}-${backend}`} assetId={explaining} backend={backend} onClose={() => setExplaining(null)} />}

      <div className="signals-legend">
        <span><span className="pill s-Depeg">Depeg</span> confirmed ≥ 50 bps</span>
        <span><span className="pill s-OffPeg">Off peg</span> confirmed ≥ 25 bps</span>
        <span><span className="pill s-EarlyWarning">Early warning</span> stress index over threshold</span>
        <span><span className="pill s-Normal">Normal</span></span>
      </div>

      <PendingApprovals />
      <DecisionHistory />
      <ComparePanel />
    </>
  );
}

function SignalCard({ s, onExplain }: { s: Signal; onExplain: () => void }) {
  const ratio = s.depegScore !== null && s.threshold ? Math.max(0, s.depegScore) / (s.threshold * 2) : 0;
  return (
    <div className={`panel card b-${s.status}`}>
      <div className="card-top">
        <span className="asset">{s.assetId}</span>
        <span className={`pill s-${s.status}`}>{statusLabel[s.status]}</span>
      </div>
      <div className="big num">{fmtBps(s.currentDevBps)}<small>bps from peg</small></div>

      <div className="meter" title="Stress index vs its threshold (the marker)">
        <div className="meter-track">
          <div className={`meter-fill${s.indexWarning ? " hot" : ""}`} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
          <div className="meter-thr" style={{ left: "50%" }} />
        </div>
        <div className="meter-label num">
          <span>stress index {s.depegScore?.toFixed(2) ?? "–"}</span>
          <span>threshold {s.threshold?.toFixed(2) ?? "–"}</span>
        </div>
      </div>

      <p className="explain">{s.explanation}</p>
      <dl className="kv num">
        <dt>Rule (level)</dt><dd>{s.ruleDepeg ? `DEPEG alert · ${s.ruleSeverity}` : "quiet"}</dd>
        <dt>Index (build-up)</dt><dd>{s.indexWarning ? "warning" : "quiet"}</dd>
        <dt>Data up to</dt><dd>{fmtHour(s.predictionTs)}</dd>
      </dl>
      <button className="btn ai-btn" onClick={onExplain}>✦ Explain with AI</button>
    </div>
  );
}

function ComparePanel() {
  const [res, setRes] = useState<CompareResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const run = async () => {
    setLoading(true);
    try {
      setRes((await api.compare()).data);
      recordCompare();
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const assets = res ? [...new Set(res.runs.flatMap((r) => r.signals.map((s) => s.assetId)))].sort() : [];

  return (
    <div className="panel" style={{ marginTop: 24 }}>
      <div className="headline" style={{ marginBottom: 4 }}>
        <div>
          <h2>Platform comparison</h2>
          <span className="muted small">Ask BigQuery and Databricks the same question at the same time.</span>
        </div>
        <button className="btn primary" onClick={run} disabled={loading}>{loading ? "Comparing…" : "Compare GCP vs Databricks"}</button>
      </div>
      {error && <div className="error">{error}</div>}
      {res && (
        <>
          <p className={res.identical ? "verdict-ok" : "verdict-warn"}>
            {res.identical
              ? "Identical: same status, score and deviation on both platforms."
              : res.sameData
                ? "Different answers on the same data. Investigate."
                : "Not identical: the platforms have refreshed to different hours (timing, not a calculation error)."}
          </p>
          <table className="compare-table num">
            <thead>
              <tr>
                <th>Asset</th>
                {res.runs.map((r) => <th key={r.backend}>{r.backend} · {r.ms} ms</th>)}
              </tr>
            </thead>
            <tbody>
              {assets.map((a) => (
                <tr key={a}>
                  <td className="asset">{a}</td>
                  {res.runs.map((r) => {
                    const s = r.signals.find((x) => x.assetId === a);
                    return (
                      <td key={r.backend}>
                        {s ? <><span className={`pill s-${s.status}`}>{statusLabel[s.status]}</span> {fmtBps(s.currentDevBps)} bps · {s.depegScore?.toFixed(3)}</> : r.error ?? "–"}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {res.differences.map((d) => (
            <p key={d.assetId} className="small muted">{d.assetId}: {d.reason}: {d.detail}</p>
          ))}
        </>
      )}
    </div>
  );
}

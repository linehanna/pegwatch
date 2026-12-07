import { useEffect, useState } from "react";
import { api } from "../api";
import { fmtHour } from "../format";
import type { AiStats, OpsReport, OpsStatus, PlatformHealth } from "../types";

const STATUS_TEXT: Record<OpsStatus, string> = { ok: "Healthy", warn: "Needs a look", bad: "Down", none: "No data yet" };
const STATUS_CLASS: Record<OpsStatus, string> = { ok: "s-Normal", warn: "s-OffPeg", bad: "s-Depeg", none: "s-NoData" };

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);
const sec = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(1)} s`);

/**
 * Is PegWatch healthy? The AI assistant's behaviour over 7 days (computed in BigQuery from the audit log)
 * and, for each data platform, how fresh the data is and how long it takes to answer.
 */
export function Ops() {
  const [report, setReport] = useState<OpsReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api.ops()
        .then((r) => alive && (setReport(r.data), setError(null)))
        .catch((e: Error) => alive && setError(e.message));
    load();
    const t = setInterval(load, 60_000); // the server caches for a minute too
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  if (error) return <div className="error">{error}</div>;
  if (!report) return <div className="loading">Asking BigQuery and Databricks how they are doing…</div>;

  return (
    <div className="grid">
      <p className="muted" style={{ margin: 0 }}>
        Checked {fmtHour(report.generatedAt)} · refreshes every minute. Thresholds: fallback rate ≤ 20%, fact-check pass
        rate ≥ 90%, p95 answer time ≤ 15 s, no stale data.
      </p>

      <AiSection ai={report.ai} note={report.aiNote} />

      <section>
        <h2 className="section-title">Data platforms</h2>
        <div className="grid ops-platforms">{report.platforms.map((p) => <Platform key={p.backend} p={p} />)}</div>
      </section>
    </div>
  );
}

function AiSection({ ai, note }: { ai: AiStats | null; note: string | null }) {
  const fresh = ai ? ai.explanations - ai.cached : 0;
  return (
    <section>
      <h2 className="section-title">
        AI alert assistant · last 7 days{" "}
        <span className={`pill ${STATUS_CLASS[ai?.status ?? "none"]}`}>{STATUS_TEXT[ai?.status ?? "none"]}</span>
      </h2>
      {!ai || ai.status === "none" ? (
        <div className="panel muted">{note ?? "No assistant activity in the last 7 days."}</div>
      ) : (
        <>
          <div className="grid ops-kpis">
            <Kpi label="Explanations" value={String(ai.explanations)} foot={`${fresh} fresh · ${ai.cached} from cache`} />
            <Kpi label="Answer time" value={sec(ai.p50Ms)} foot={`median · p95 ${sec(ai.p95Ms)}`} footWarn={(ai.p95Ms ?? 0) > 15_000} />
            <Kpi label="Fallback rate" value={pct(ai.fallbackRate)} foot={`${ai.fallbacks} rule-based answers`} warn={(ai.fallbackRate ?? 0) > 0.2} />
            <Kpi label="Fact-check pass" value={pct(ai.factCheckPassRate)} foot={`${ai.flagged} of ${ai.checked} answers flagged`}
                 warn={ai.factCheckPassRate !== null && ai.factCheckPassRate < 0.9} />
            <Kpi label="Human approval" value={pct(ai.approvalRate)} foot={`${ai.approved} of ${ai.decisions} decisions approved`} />
          </div>

          <div className="panel" style={{ marginTop: 16 }}>
            <h3>Per day</h3>
            <table className="market num">
              <thead><tr><th>Day (UTC)</th><th>Explanations</th><th>Fallbacks</th><th>Flagged</th><th>Decisions</th></tr></thead>
              <tbody>
                {ai.days.map((d) => (
                  <tr key={d.day}>
                    <td>{d.day}</td><td>{d.explanations}</td>
                    <td className={d.fallbacks ? "warn-text" : ""}>{d.fallbacks}</td>
                    <td className={d.flagged ? "warn-text" : ""}>{d.flagged}</td>
                    <td>{d.decisions}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="small muted" style={{ marginBottom: 0 }}>
              Source: every <code>AUDIT</code> line the app writes is copied by a Cloud Logging sink into BigQuery
              (<code>pegwatch_ops</code>), and these figures are one SQL query over it. A low approval rate is a signal too:
              the officers disagree with the model.
            </p>
          </div>
        </>
      )}
    </section>
  );
}

function Platform({ p }: { p: PlatformHealth }) {
  return (
    <div className="panel">
      <div className="headline">
        <h2 style={{ margin: 0 }}>{p.backend === "gcp" ? "Google Cloud · BigQuery" : "Databricks · SQL warehouse"}</h2>
        <span className={`pill ${STATUS_CLASS[p.status]}`}>{STATUS_TEXT[p.status]}</span>
      </div>
      <div className="small muted num" style={{ margin: "4px 0 10px" }}>
        answered in {sec(p.queryMs)}{p.backend === "databricks" && p.queryMs > 5000 ? " (warehouse was probably starting up)" : ""}
      </div>
      {p.error ? (
        <div className="error">{p.error}</div>
      ) : (
        <table className="market num">
          <thead><tr><th>Data</th><th>Newest</th><th>Age</th><th /></tr></thead>
          <tbody>
            {p.freshness.map((f) => (
              <tr key={f.data}>
                <td>{f.data}</td>
                <td>{f.newest ? fmtHour(f.newest) : "–"}</td>
                <td>{f.ageMinutes === null ? "–" : f.ageMinutes < 120 ? `${f.ageMinutes} min` : `${Math.round(f.ageMinutes / 60)} h`}</td>
                <td>{f.isStale ? <span className="pill s-OffPeg">stale</span> : <span className="muted">✓</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Kpi({ label, value, foot, warn, footWarn }: { label: string; value: string; foot: string; warn?: boolean; footWarn?: boolean }) {
  return (
    <div className="panel kpi">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value num" style={{ color: warn ? "var(--warn)" : undefined }}>{value}</div>
      <div className={`kpi-foot${footWarn ? " warn-text" : ""}`}>{foot}</div>
    </div>
  );
}

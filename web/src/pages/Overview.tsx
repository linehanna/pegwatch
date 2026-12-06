import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { fmtBps, fmtHour, statusLabel } from "../format";
import { LESSONS } from "../learn/lessons";
import { levelOf, useProgress } from "../learn/progress";
import { AreaChart, type AreaPoint } from "../ui/AreaChart";
import { PegRings, STATUS_COLOR } from "../ui/PegRings";
import type { Alert, Backend, Signal } from "../types";

const ALERT_CHIP: Record<string, string> = { DEPEG: "red", VOLATILITY: "blue", PAYMENT_ANOMALY: "amber", MICA_BREACH: "red" };

export function Overview({ backend, go }: { backend: Backend; go: (page: string, arg?: string) => void }) {
  const [signals, setSignals] = useState<Signal[] | null>(null);
  const [ms, setMs] = useState<number | null>(null);
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [asset, setAsset] = useState<string | null>(null);
  const [series, setSeries] = useState<AreaPoint[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const progress = useProgress();
  const level = levelOf(progress.xp);

  useEffect(() => {
    setSignals(null);
    api.signals(backend)
      .then((r) => {
        setSignals(r.data);
        setMs(r.queryMs);
        // Default chart: the stablecoin furthest from its peg
        setAsset((a) => a ?? [...r.data].sort((x, y) => Math.abs(y.currentDevBps ?? 0) - Math.abs(x.currentDevBps ?? 0))[0]?.assetId ?? null);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
    api.alerts(backend, 72).then((r) => setAlerts(r.data)).catch(() => setAlerts([]));
  }, [backend]);

  useEffect(() => {
    if (!asset) return;
    setSeries(null);
    api.prices(backend, asset, 72).then((r) => setSeries(hourly(r.data))).catch(() => setSeries([]));
  }, [backend, asset]);

  const offPeg = signals?.filter((s) => s.status === "OffPeg" || s.status === "Depeg").length ?? 0;
  const worst = useMemo(
    () => signals?.reduce<Signal | null>((w, s) => (!w || Math.abs(s.currentDevBps ?? 0) > Math.abs(w.currentDevBps ?? 0) ? s : w), null) ?? null,
    [signals],
  );
  const nextLesson = LESSONS.find((l) => !progress.lessons[l.id]?.done);
  const lessonsDone = LESSONS.filter((l) => progress.lessons[l.id]?.done).length;

  return (
    <>
      {error && <div className="error" style={{ marginBottom: 18 }}>Could not load data from {backend}: {error}</div>}
      <div className="ov-grid">
        {/* Peg health */}
        <div className="panel hero span-5">
          <h3>Peg health · distance from the peg</h3>
          {!signals ? <div className="loading">Loading…</div> : (
            <div className="rings-wrap">
              <PegRings signals={signals} />
              <div className="ring-legend num">
                {signals.map((s) => (
                  <div key={s.assetId}>
                    <div className="big"><span className="swatch" style={{ background: STATUS_COLOR[s.status] }} />{fmtBps(s.currentDevBps)}<small>bps</small></div>
                    <div className="lbl">{s.assetId.toUpperCase()} · {statusLabel[s.status]}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
          <p className="small muted" style={{ marginBottom: 0 }}>A full ring = 50 bps, the depeg level.</p>
        </div>

        {/* KPIs */}
        <div className="span-7" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }}>
          <Kpi label="Stablecoins off peg" value={signals ? `${offPeg} / ${signals.length}` : "–"}
               tone={offPeg ? "warn" : "ok"} foot="Rule: confirmed deviation ≥ 25 bps" />
          <Kpi label="Largest deviation" value={worst ? `${fmtBps(worst.currentDevBps)} bps` : "–"}
               delta={worst?.assetId.toUpperCase()} foot={worst ? `Stress index ${worst.depegScore?.toFixed(2)} / ${worst.threshold?.toFixed(2)}` : ""} />
          <Kpi label={`${backend === "gcp" ? "BigQuery" : "Databricks"} response`} value={ms === null ? "–" : `${ms} ms`}
               foot="3 queries: predictions, risk, rule alerts" />
          <Kpi label="Your level" value={level.name} foot={level.next ? `${level.toNext} XP to ${level.next}` : "Top level reached"}
               delta={`${progress.xp} XP`} />
        </div>

        {/* Deviation chart */}
        <div className="panel span-8">
          <div className="headline" style={{ marginBottom: 6 }}>
            <div>
              <h3 style={{ marginBottom: 4 }}>Deviation from the peg · last 72 hours</h3>
              <span className="small muted">Hourly average, bps. Dashed lines: 25 bps (off peg) and 50 bps (depeg).</span>
            </div>
            <div className="asset-tabs">
              {signals?.map((s) => (
                <button key={s.assetId} className={asset === s.assetId ? "active" : ""} onClick={() => setAsset(s.assetId)}>{s.assetId.toUpperCase()}</button>
              ))}
            </div>
          </div>
          {series === null ? <div className="loading">Loading prices…</div> : <AreaChart points={series} height={330} />}
        </div>

        {/* Alerts */}
        <div className="panel span-4">
          <h3>Latest alerts</h3>
          {!alerts ? <div className="loading">Loading…</div> : alerts.length === 0 ? <p className="muted">No alerts in the last 72 hours.</p> : (
            alerts.slice(0, 5).map((a) => (
              <div className="feed-item" key={a.alertId}>
                <div className="feed-bar" style={{ background: a.severity === "HIGH" ? "var(--bad)" : "var(--warn)" }} />
                <div>
                  <span className={`chip ${ALERT_CHIP[a.alertType] ?? "blue"}`}>{a.alertType.replace("_", " ")}</span>
                  <span className="small muted" style={{ marginLeft: 8 }}>{a.severity}</span>
                  <div className="title" style={{ marginTop: 6 }}>
                    {a.assetId?.toUpperCase() ?? "Payment"}{a.metricValue !== null ? ` · ${a.metricValue.toFixed(1)}` : ""}
                    {a.alertType === "DEPEG" ? " bps" : ""}
                  </div>
                  <div className="small muted">{fmtHour(a.ts)}</div>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Learning */}
        <div className="panel cta span-8">
          <div className="headline" style={{ marginBottom: 0 }}>
            <div>
              <h3 style={{ color: "#bfe9ff" }}>Continue learning · {lessonsDone} of {LESSONS.length} lessons</h3>
              <h2>{nextLesson ? `Module ${nextLesson.module}: ${nextLesson.title}` : "All lessons done: try every scenario for an A"}</h2>
              <p style={{ margin: "6px 0 0", color: "#cfe0f5" }}>{nextLesson?.summary ?? "Replay SVB, Terra, FTX and the EURC weekend."}</p>
            </div>
            <button className="btn primary" onClick={() => (nextLesson ? go("lesson", nextLesson.id) : go("scenarios"))}>
              {nextLesson ? "Start lesson" : "Open scenarios"}
            </button>
          </div>
        </div>
        <div className="panel span-4" style={{ cursor: "pointer" }} onClick={() => go("scenarios")}>
          <h3>Mission</h3>
          <h2 style={{ fontSize: "1.05rem" }}>SVB weekend, March 2023</h2>
          <p className="muted small" style={{ margin: "6px 0 0" }}>
            Best grade: <b style={{ color: "var(--text)" }}>{progress.scenarios["svb-2023"]?.best ?? "not played"}</b>. Can you exit before the crash?
          </p>
        </div>
      </div>
    </>
  );
}

function Kpi({ label, value, foot, delta, tone }: { label: string; value: string; foot: string; delta?: string; tone?: "ok" | "warn" }) {
  return (
    <div className="panel kpi">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value num" style={{ color: tone === "warn" ? "var(--warn)" : undefined }}>
        {value}{delta && <span className="kpi-delta" style={{ color: "var(--accent)" }}>{delta}</span>}
      </div>
      <div className="kpi-foot">{foot}</div>
    </div>
  );
}

/** Minute/5-minute prices → hourly average deviation. */
function hourly(points: { tsMinute: string; pegDeviationBps: number | null }[]): AreaPoint[] {
  const buckets = new Map<string, number[]>();
  for (const p of points) {
    if (p.pegDeviationBps === null) continue;
    const h = p.tsMinute.slice(0, 13) + ":00:00Z";
    (buckets.get(h) ?? buckets.set(h, []).get(h)!).push(p.pegDeviationBps);
  }
  return [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([t, vs]) => ({ t, v: Math.round((vs.reduce((s, v) => s + v, 0) / vs.length) * 10) / 10 }));
}

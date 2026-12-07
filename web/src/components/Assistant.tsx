import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "../api";
import { fmtHour } from "../format";
import type { AssistantAnswer, Backend, DecisionLogged, Recommendation } from "../types";

/**
 * One request per asset + platform at a time. React's development mode runs effects twice; without this,
 * every click would call the model twice and burn the free-tier quota twice as fast.
 */
const inflight = new Map<string, Promise<{ data: AssistantAnswer }>>();
function explainOnce(assetId: string, backend: Backend) {
  const key = `${assetId}|${backend}`;
  let p = inflight.get(key);
  if (!p) {
    p = api.explain(assetId, backend);
    inflight.set(key, p);
    p.finally(() => setTimeout(() => inflight.delete(key), 2000)).catch(() => {});
  }
  return p;
}

const REC_LABEL: Record<Recommendation, string> = { monitor: "Monitor", hold: "Hold", reduce: "Reduce", exit: "Exit" };
const REC_CLASS: Record<Recommendation, string> = { monitor: "s-EarlyWarning", hold: "s-Normal", reduce: "s-OffPeg", exit: "s-Depeg" };

/**
 * The assistant explains and recommends; the risk officer decides. The decision goes to the server's
 * audit log (Cloud Logging); a copy is kept in this browser so the officer can see their own history.
 */
export function AssistantPanel({ assetId, backend, onClose }: { assetId: string; backend: Backend; onClose: () => void }) {
  const [answer, setAnswer] = useState<AssistantAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [override, setOverride] = useState<Recommendation | null>(null);
  const [logged, setLogged] = useState<DecisionLogged | null>(null);
  const [busy, setBusy] = useState(false);
  const [showFacts, setShowFacts] = useState(false);

  useEffect(() => {
    let alive = true;
    explainOnce(assetId, backend)
      .then((r) => alive && setAnswer(r.data))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [assetId, backend]);

  const decide = async (decision: "approved" | "rejected") => {
    if (!answer) return;
    setBusy(true);
    try {
      const rec = decision === "approved" ? answer.explanation.recommendation : override ?? answer.explanation.recommendation;
      const r = await api.decide(answer, decision, rec, note);
      setLogged(r.data);
      addHistory({ ...r.data, assetId, backend, generatedBy: answer.generatedBy, note, aiRecommendation: answer.explanation.recommendation });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const e = answer?.explanation;
  return (
    <div className="assistant panel">
      <div className="headline" style={{ marginBottom: 8 }}>
        <div>
          <h3 style={{ marginBottom: 2 }}>Alert assistant · {assetId.toUpperCase()}</h3>
          {answer && (
            <span className="small muted num">
              {answer.generatedBy === "gemini" ? `AI: ${answer.model}` : "Rule-based (AI unavailable)"} · {answer.ms} ms · data {backend}
            </span>
          )}
        </div>
        <button className="btn" onClick={onClose} aria-label="Close">✕</button>
      </div>

      {error && <div className="error">{error}</div>}
      {!answer && !error && <div className="loading">Gathering the facts and asking the model…</div>}

      {e && answer && (
        <>
          <p style={{ fontSize: "1.05rem", marginTop: 4 }}>{e.summary}</p>
          <ul className="assist-list">{e.whatHappened.map((w, i) => <li key={i}>{w}</li>)}</ul>
          <dl className="kv" style={{ marginTop: 8 }}>
            <dt>Likely cause</dt><dd style={{ textAlign: "left" }}>{e.likelyCause}</dd>
          </dl>

          <div className="assist-rec">
            <div>
              <div className="small muted">Recommendation</div>
              <span className={`pill ${REC_CLASS[e.recommendation]}`} style={{ fontSize: "0.95rem" }}>{REC_LABEL[e.recommendation]}</span>
              <span className="small muted" style={{ marginLeft: 10 }}>confidence: {e.confidence}</span>
            </div>
            <p style={{ margin: "8px 0 0" }}>{e.rationale}</p>
          </div>

          <FactCheck g={answer.grounding} />

          {e.caveats.length > 0 && (
            <ul className="assist-caveats small">{e.caveats.map((c, i) => <li key={i}>{c}</li>)}</ul>
          )}

          <button className="btn small" onClick={() => setShowFacts((v) => !v)} style={{ marginTop: 6 }}>
            {showFacts ? "Hide" : "Show"} the facts the assistant was given
          </button>
          {showFacts && <pre className="facts">{JSON.stringify(answer.facts, null, 2)}</pre>}

          {!logged ? (
            <div className="assist-decide">
              <h3 style={{ marginTop: 16 }}>Your decision</h3>
              <textarea className="note" maxLength={280} placeholder="Reason (optional, logged with your decision)"
                        value={note} onChange={(ev) => setNote(ev.target.value)} />
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn primary" disabled={busy} onClick={() => decide("approved")}>
                  Approve: {REC_LABEL[e.recommendation]}
                </button>
                <span className="muted small">or reject and choose</span>
                <select className="btn" value={override ?? ""} onChange={(ev) => setOverride((ev.target.value || null) as Recommendation | null)}>
                  <option value="">same action</option>
                  {(Object.keys(REC_LABEL) as Recommendation[]).filter((r) => r !== e.recommendation).map((r) => (
                    <option key={r} value={r}>{REC_LABEL[r]}</option>
                  ))}
                </select>
                <button className="btn danger" disabled={busy} onClick={() => decide("rejected")}>Reject</button>
              </div>
              <p className="small muted">Nothing is traded. Your decision is written to the audit log with a timestamp.</p>
            </div>
          ) : (
            <div className="callout tip" style={{ marginTop: 14 }}>
              <b className="k">Logged</b>
              {logged.decision === "approved" ? "Approved" : "Rejected"}: {REC_LABEL[logged.recommendation]} · decision {logged.decisionId} · {fmtHour(logged.loggedAt)}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Server-side fact-check: every figure the assistant wrote, looked up in the facts it was given. */
function FactCheck({ g }: { g: AssistantAnswer["grounding"] | undefined }) {
  if (!g || g.checked === 0) return null;
  if (g.notFound.length === 0)
    return (
      <div className="factcheck ok small" title="Each figure in the answer is a rounding of a number in the facts below">
        ✓ Fact-check: all {g.checked} figures found in the facts
      </div>
    );
  return (
    <div className="factcheck warn small" role="alert">
      ⚠ Fact-check: {g.notFound.length} of {g.checked} figures not found in the facts: <b className="num">{g.notFound.join(", ")}</b>.
      They may be invented or worked out by the model. Check them before deciding.
    </div>
  );
}

// ---------------------------------------------------------------------------
// This browser's copy of the decision history (the server log is the record of truth)
// ---------------------------------------------------------------------------

export interface HistoryItem extends DecisionLogged {
  assetId: string;
  backend: Backend;
  generatedBy: string;
  note: string;
  aiRecommendation: Recommendation;
}

const KEY = "pegwatch.decisions.v1";
const EVENT = "pegwatch-decisions";
let cache: HistoryItem[] | null = null;

function read(): HistoryItem[] {
  if (cache) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(KEY) ?? "[]") as HistoryItem[];
  } catch {
    cache = [];
  }
  return cache;
}

function addHistory(item: HistoryItem) {
  cache = [item, ...read()].slice(0, 50);
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* in-memory only */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function DecisionHistory() {
  const items = useSyncExternalStore(
    (cb) => {
      window.addEventListener(EVENT, cb);
      return () => window.removeEventListener(EVENT, cb);
    },
    read,
    read,
  );
  if (items.length === 0) return null;
  return (
    <div className="panel" style={{ marginTop: 24 }}>
      <h2>Your decisions</h2>
      <span className="muted small">This browser's copy. The audit log on the server is the record of truth.</span>
      <table className="compare-table num">
        <thead><tr><th>When</th><th>Asset</th><th>Assistant</th><th>Your decision</th><th>Note</th></tr></thead>
        <tbody>
          {items.map((h) => (
            <tr key={h.decisionId}>
              <td>{fmtHour(h.loggedAt)}</td>
              <td className="asset">{h.assetId}</td>
              <td>{REC_LABEL[h.aiRecommendation]} <span className="muted small">({h.generatedBy})</span></td>
              <td>{h.decision === "approved" ? "✓ approved" : "✕ rejected"} → <b>{REC_LABEL[h.recommendation]}</b></td>
              <td className="muted">{h.note || "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

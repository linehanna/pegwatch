import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "../api";
import { fmtHour } from "../format";
import type { Officer, PendingDecision, Recommendation } from "../types";

// ---------------------------------------------------------------------------
// Who is at the desk. A demo roster picked in the browser: NOT authentication.
// In a bank the officer comes from the identity provider; the four-eyes rules on the server are the same.
// ---------------------------------------------------------------------------

const KEY = "pegwatch.officer.v1";
const EVENT = "pegwatch-officer";
export const PENDING_EVENT = "pegwatch-pending";

let roster: Promise<Officer[]> | null = null;
export const loadRoster = () => (roster ??= api.officers().then((r) => r.data).catch(() => ((roster = null), [])));

function readOfficer(): string {
  try {
    return localStorage.getItem(KEY) ?? "anna.lind";
  } catch {
    return "anna.lind";
  }
}

export function setOfficer(id: string) {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* this tab only */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function useOfficer(): [string, Officer[]] {
  const id = useSyncExternalStore(
    (cb) => {
      window.addEventListener(EVENT, cb);
      return () => window.removeEventListener(EVENT, cb);
    },
    readOfficer,
    readOfficer,
  );
  const [list, setList] = useState<Officer[]>([]);
  useEffect(() => {
    loadRoster().then(setList);
  }, []);
  return [id, list];
}

export const officerName = (list: Officer[], id: string) => list.find((o) => o.id === id)?.name ?? id;

export function OfficerPicker() {
  const [id, list] = useOfficer();
  return (
    <label className="officer-picker small">
      <span className="muted">Acting as</span>
      <select className="btn" value={id} onChange={(e) => setOfficer(e.target.value)}>
        {list.map((o) => <option key={o.id} value={o.id}>{o.name} · {o.role}</option>)}
      </select>
      <span className="muted" title="A demo desk roster to show four-eyes approval; there is no sign-in.">(demo roster)</span>
    </label>
  );
}

/** The same rule the server enforces, so the button can explain itself before it is clicked. */
export function whyNot(p: PendingDecision, me: Officer | undefined): string | null {
  if (!me) return "Pick who you are first.";
  if (me.id === p.firstOfficer) return "You made the first decision. Switch to a different officer to give the second approval.";
  if (p.action === "exit" && !me.headOfRisk) return "An exit needs the head of market risk as second approver.";
  return null;
}

const ACTION_LABEL: Record<Recommendation, string> = { monitor: "Monitor", hold: "Hold", reduce: "Reduce", exit: "Exit" };

// ---------------------------------------------------------------------------
// Decisions waiting for a second officer
// ---------------------------------------------------------------------------

export function PendingApprovals() {
  const [items, setItems] = useState<PendingDecision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [id, list] = useOfficer();
  const me = list.find((o) => o.id === id);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api.pending()
        .then((r) => alive && (setItems(r.data), setError(null)))
        .catch((e: Error) => alive && setError(e.message));
    load();
    const t = setInterval(load, 15_000); // another officer may be deciding in another browser
    window.addEventListener(PENDING_EVENT, load);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener(PENDING_EVENT, load);
    };
  }, []);

  const resolve = async (p: PendingDecision, outcome: "confirmed" | "vetoed") => {
    setBusy(p.decisionId);
    try {
      const r = await api.second(p.decisionId, id, outcome, "");
      setDone(`${ACTION_LABEL[p.action]} ${p.assetId.toUpperCase()} ${r.data.outcome} by ${officerName(list, r.data.secondOfficer)} · ${fmtHour(r.data.loggedAt)}`);
      setItems((xs) => xs?.filter((x) => x.decisionId !== p.decisionId) ?? null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="panel" style={{ marginTop: 24 }}>
      <div className="headline" style={{ marginBottom: 6 }}>
        <h2 style={{ margin: 0 }}>Waiting for a second approval</h2>
        <OfficerPicker />
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>
        Four eyes: <b>reduce</b> needs a second, different officer; <b>exit</b> needs the head of market risk. Not confirmed
        within 24 hours = lapsed. Every step is in the audit log.
      </p>
      {error && <div className="error">{error}</div>}
      {done && <div className="callout tip"><b className="k">Logged</b>{done}</div>}
      {items && items.length === 0 && <div className="muted small">Nothing waiting.</div>}
      {items && items.length > 0 && (
        <table className="compare-table num">
          <thead><tr><th>Since</th><th>Asset</th><th>Action</th><th>First officer</th><th>Note</th><th>Needs</th><th /></tr></thead>
          <tbody>
            {items.map((p) => {
              const blocked = whyNot(p, me);
              return (
                <tr key={p.decisionId}>
                  <td>{fmtHour(p.createdAt)}</td>
                  <td className="asset">{p.assetId}</td>
                  <td><b>{ACTION_LABEL[p.action]}</b></td>
                  <td>{officerName(list, p.firstOfficer)}</td>
                  <td className="muted">{p.note || "–"}</td>
                  <td className="small">{p.requirement}</td>
                  <td>
                    <div className="row" title={blocked ?? ""}>
                      <button className="btn primary small" disabled={!!blocked || busy === p.decisionId} onClick={() => resolve(p, "confirmed")}>Confirm</button>
                      <button className="btn danger small" disabled={!!blocked || busy === p.decisionId} onClick={() => resolve(p, "vetoed")}>Veto</button>
                    </div>
                    {blocked && <div className="small muted" style={{ maxWidth: 260 }}>{blocked}</div>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

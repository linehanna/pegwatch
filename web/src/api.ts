import type { Alert, Asset, AssistantAnswer, DecisionLogged, Recommendation, Backend, CoinDeepDive, CompareResult, MarketSnapshot, Officer, OpsReport, PendingDecision, PricePoint, SecondApprovalLogged, Scenario, ScenarioInfo, Signal, Timed } from "./types";

async function get<T>(path: string, init?: RequestInit): Promise<Timed<T>> {
  const res = await fetch(path, { ...init, headers: { Accept: "application/json", ...(init?.body ? { "Content-Type": "application/json" } : {}) } });
  if (!res.ok) {
    // The API returns RFC 7807 problem details; show the detail if there is one
    let detail = res.status === 429 ? "Too many requests: please wait a minute and try again." : `${res.status} ${res.statusText}`;
    try {
      const problem = await res.json();
      if (problem?.detail) detail = problem.detail;
    } catch {
      /* not JSON */
    }
    throw new Error(detail);
  }
  const ms = res.headers.get("X-Query-Ms");
  return {
    data: (await res.json()) as T,
    backend: res.headers.get("X-PegWatch-Backend"),
    queryMs: ms === null ? null : Number(ms),
  };
}

export const api = {
  signals: (backend: Backend) => get<Signal[]>(`/api/signals?backend=${backend}`),
  compare: () => get<CompareResult>("/api/compare/signals"),
  assets: (backend: Backend) => get<Asset[]>(`/api/assets?backend=${backend}`),
  alerts: (backend: Backend, hours: number) => get<Alert[]>(`/api/alerts?hours=${hours}&backend=${backend}`),
  prices: (backend: Backend, assetId: string, hours: number) =>
    get<PricePoint[]>(`/api/prices/${encodeURIComponent(assetId)}?hours=${hours}&backend=${backend}`),
  explain: (assetId: string, backend: Backend) =>
    get<AssistantAnswer>(`/api/assistant/explain/${encodeURIComponent(assetId)}?backend=${backend}`, { method: "POST" }),
  decide: (a: AssistantAnswer, decision: "approved" | "rejected", recommendation: Recommendation, note: string, officer: string) =>
    get<DecisionLogged>("/api/assistant/decision", {
      method: "POST",
      body: JSON.stringify({ explanationId: a.id, assetId: a.assetId, backend: a.backend, recommendation, decision, note: note || null, officer }),
    }),
  officers: () => get<Officer[]>("/api/assistant/officers"),
  pending: () => get<PendingDecision[]>("/api/assistant/pending"),
  second: (decisionId: string, officer: string, outcome: "confirmed" | "vetoed", note: string) =>
    get<SecondApprovalLogged>(`/api/assistant/decision/${decisionId}/second`, {
      method: "POST",
      body: JSON.stringify({ officer, outcome, note: note || null }),
    }),
  ops: () => get<OpsReport>("/api/ops"),
  coin: (id: string, backend: Backend) => get<CoinDeepDive>(`/api/coins/${encodeURIComponent(id)}?backend=${backend}`),
  market: (backend: Backend) => get<MarketSnapshot>(`/api/market/stablecoins?backend=${backend}`),
  scenarios: () => get<ScenarioInfo[]>("/api/scenarios"),
  scenario: (id: string, backend: Backend) =>
    get<Scenario>(`/api/scenarios/${encodeURIComponent(id)}?backend=${backend}`),
};

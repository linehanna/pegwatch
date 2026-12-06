import type { Alert, Asset, Backend, CompareResult, MarketSnapshot, PricePoint, Scenario, ScenarioInfo, Signal, Timed } from "./types";

async function get<T>(path: string): Promise<Timed<T>> {
  const res = await fetch(path, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    // The API returns RFC 7807 problem details; show the detail if there is one
    let detail = `${res.status} ${res.statusText}`;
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
  market: (backend: Backend) => get<MarketSnapshot>(`/api/market/stablecoins?backend=${backend}`),
  scenarios: () => get<ScenarioInfo[]>("/api/scenarios"),
  scenario: (id: string, backend: Backend) =>
    get<Scenario>(`/api/scenarios/${encodeURIComponent(id)}?backend=${backend}`),
};

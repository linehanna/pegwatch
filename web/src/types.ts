// Mirrors the Decision API DTOs (api/PegWatch.Api/Domain). JSON is camelCase, enums are strings.

export type Backend = "gcp" | "databricks";

export type SignalStatus = "Depeg" | "OffPeg" | "EarlyWarning" | "Normal" | "NoData";

export interface Signal {
  assetId: string;
  status: SignalStatus;
  explanation: string;
  currentDevBps: number | null;
  ruleDepeg: boolean;
  ruleSeverity: string | null;
  indexWarning: boolean;
  depegScore: number | null;
  threshold: number | null;
  asOf: string | null;
  predictionTs: string | null;
  riskHour: string | null;
}

export interface CompareRun {
  backend: Backend;
  ms: number;
  signals: Signal[];
  error: string | null;
}

export interface CompareResult {
  identical: boolean;
  sameData: boolean;
  differences: { assetId: string; reason: "timing" | "result" | "missing"; detail: string }[];
  runs: CompareRun[];
}

export interface ScenarioInfo {
  id: string;
  title: string;
  assetId: string;
  pegCurrency: "USD" | "EUR";
  summary: string;
  briefing: string;
  start: string;
  end: string;
  source: "History" | "Live";
  caveat: string | null;
}

export interface ScenarioStep {
  hourEnd: string;
  devBps: number;
  score: number;
  threshold: number;
}

export interface Scenario {
  info: ScenarioInfo;
  steps: ScenarioStep[];
}

/** A response plus the backend that answered and how long the query took (X-PegWatch-Backend / X-Query-Ms). */
export interface Timed<T> {
  data: T;
  backend: string | null;
  queryMs: number | null;
}

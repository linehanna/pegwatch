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

export interface MarketCoin {
  rank: number | null;
  id: string;
  symbol: string;
  name: string;
  priceUsd: number | null;
  peg: "USD" | "EUR" | "other";
  devBps: number | null;
  change1h: number | null;
  change24h: number | null;
  change7d: number | null;
  volume24h: number | null;
  marketCap: number | null;
  sparkline7d: number[];
  lastUpdated: string | null;
}

export interface MarketSnapshot {
  fetchedAt: string;
  source: string;
  cacheSeconds: number;
  eurUsd: number | null;
  eurUsdDate: string | null;
  coins: MarketCoin[];
}

export interface Asset {
  assetId: string;
  symbol: string;
  name: string;
  assetType: string;
  pegCurrency: string | null;
  issuer: string | null;
  micaAuthorised: boolean | null;
}

export interface Alert {
  alertId: string;
  assetId: string | null;
  paymentId: string | null;
  ts: string;
  alertType: string;
  severity: string;
  metricValue: number | null;
  threshold: number | null;
}

export interface PricePoint {
  tsMinute: string;
  priceUsd: number;
  priceInPeg: number | null;
  pegDeviationBps: number | null;
  source: string;
}

export type Recommendation = "monitor" | "hold" | "reduce" | "exit";

export interface Explanation {
  summary: string;
  whatHappened: string[];
  likelyCause: string;
  recommendation: Recommendation;
  rationale: string;
  confidence: "low" | "medium" | "high";
  caveats: string[];
}

export interface AssistantAnswer {
  id: string;
  assetId: string;
  backend: Backend;
  generatedBy: "gemini" | "rules";
  model: string;
  ms: number;
  createdAt: string;
  explanation: Explanation;
  facts: Record<string, unknown>;
  /** Every figure in the answer, checked against the facts on the server */
  grounding: { checked: number; notFound: string[] };
}

export interface DecisionLogged {
  decisionId: string;
  loggedAt: string;
  decision: "approved" | "rejected";
  recommendation: Recommendation;
  officer: string;
  /** reduce/exit wait for a second officer (four eyes) */
  status: "final" | "pending_second_approval";
}

// --- Four eyes ---
export interface Officer { id: string; name: string; role: string; headOfRisk: boolean }

export interface PendingDecision {
  decisionId: string;
  explanationId: string;
  assetId: string;
  backend: Backend;
  action: Recommendation;
  firstOfficer: string;
  note: string;
  createdAt: string;
  lapsesAt: string;
  requirement: string;
}

export interface SecondApprovalLogged {
  decisionId: string;
  assetId: string;
  action: Recommendation;
  firstOfficer: string;
  secondOfficer: string;
  outcome: "confirmed" | "vetoed";
  loggedAt: string;
}

// --- Ops page (/api/ops) ---
export type OpsStatus = "ok" | "warn" | "bad" | "none";

export interface AiDay { day: string; explanations: number; fallbacks: number; flagged: number; decisions: number }

export interface AiStats {
  explanations: number;
  cached: number;
  fallbacks: number;
  checked: number;
  flagged: number;
  p50Ms: number | null;
  p95Ms: number | null;
  decisions: number;
  approved: number;
  lastEvent: string | null;
  days: AiDay[];
  fallbackRate: number | null;
  factCheckPassRate: number | null;
  approvalRate: number | null;
  status: OpsStatus;
}

export interface Freshness { data: string; newest: string | null; ageMinutes: number | null; isStale: boolean }

export interface PlatformHealth { backend: Backend; status: OpsStatus; queryMs: number; stale: number; freshness: Freshness[]; error: string | null }

export interface OpsReport { generatedAt: string; ai: AiStats | null; aiNote: string | null; platforms: PlatformHealth[] }

// --- Coin deep dive (/api/coins/{id}) ---
export interface PegDay { date: string; price: number; devBps: number }
export interface PegStats {
  days: number; daysBelow25: number; daysBelow50: number; worstDevBps: number; worstDate: string | null;
  medianDevBps: number; longestRunBelow25: number; currentRunBelow25: number;
}
export interface Probability { p: number; low: number; high: number; basis: number }
export interface CalibrationBin { range: string; n: number; meanPredicted: number; observed: number }
export interface Calibration {
  predictions: number; brier: number; baselineBrier: number; skill: number; bins: CalibrationBin[]; verdict: string;
  /** false = the coin never changed state in the backtest: nothing to test */
  outcomesVaried: boolean;
}
export interface PegOutlook {
  /** "peg": below the peg; "own_normal": below the coin's own 30-day median */
  measure: "peg" | "own_normal"; referenceBps: number;
  thresholdBps: number; breachToday: boolean; tomorrow: Probability; next7Days: number;
  afterBreachDay: Probability; afterNormalDay: Probability; windowDays: number; backtest: Calibration | null;
}
export interface CoinDeepDive {
  id: string; symbol: string; name: string; homepage: string | null; description: string | null;
  peg: "USD" | "EUR" | "other"; priceUsd: number | null; devBps: number | null;
  marketCap: number | null; volume24h: number | null; turnoverPct: number | null;
  backing: { type: string; risk: string; categories: string[] };
  mica: { inRegister: boolean | null; match: string | null; registerFetchedAt: string | null; method: string };
  trackedAssetId: string | null;
  history: PegDay[]; stats: PegStats; outlook: PegOutlook | null; outlookOwnNormal: PegOutlook | null;
  historySource: string; fetchedAt: string;
}

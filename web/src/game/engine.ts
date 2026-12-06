// PegWatch scenario game engine. Pure functions, no React: unit-tested in engine.test.ts.
//
// You are the risk officer of a fictional bank's stablecoin treasury (10 million coins).
// Every hour you see the market as it closes and decide: hold, reduce, exit or buy back.
// The bank's RISK LIMIT: the treasury may never be more than 1% (100 bps) under water.
// You are judged on two things, as a real risk desk would be:
//   1. Did you stay within the risk limit? (worst mark-to-market drawdown during the scenario)
//   2. What did your actions cost or save compared with doing nothing?

import type { ScenarioStep } from "../types";

export const START_UNITS = 10_000_000;
export const RISK_LIMIT_BPS = 100;
/** Normal trading cost (spread + fees) in bps. */
export const BASE_COST_BPS = 5;
/** Extra slippage per bp of deviation: liquidity thins out exactly when you want to leave. */
export const STRESS_SLIPPAGE = 0.1;
/** Hours shown as history before the first decision. */
export const WARMUP_HOURS = 12;

export type Action = "hold" | "reduce" | "exit" | "buyback";

export interface Trade {
  step: number;
  action: Exclude<Action, "hold">;
  units: number;
  price: number;
  costBps: number;
}

export interface GameState {
  step: number; // index of the hour that has just closed (the player sees steps 0..step)
  coins: number; // stablecoin units held
  cash: number; // fiat in the peg currency
  trades: Trade[];
  worstDrawdownBps: number; // worst mark-to-market loss seen so far, in bps of START_UNITS
  finished: boolean;
}

export const price = (s: ScenarioStep) => 1 + s.devBps / 10_000;

/** Cost of trading at this step, in bps: base spread plus stress slippage. */
export const tradeCostBps = (s: ScenarioStep) => BASE_COST_BPS + STRESS_SLIPPAGE * Math.abs(s.devBps);

export const value = (g: Pick<GameState, "coins" | "cash">, s: ScenarioStep) => g.cash + g.coins * price(s);

const drawdownBps = (g: Pick<GameState, "coins" | "cash">, s: ScenarioStep) =>
  Math.max(0, ((START_UNITS - value(g, s)) / START_UNITS) * 10_000);

export function newGame(steps: ScenarioStep[]): GameState {
  if (steps.length === 0) throw new Error("Scenario has no data");
  const step = Math.min(WARMUP_HOURS - 1, steps.length - 1);
  const g: GameState = { step, coins: START_UNITS, cash: 0, trades: [], worstDrawdownBps: 0, finished: false };
  // The warm-up hours are history: they count toward the drawdown (you held through them)
  for (let i = 0; i <= step; i++) g.worstDrawdownBps = Math.max(g.worstDrawdownBps, drawdownBps(g, steps[i]));
  return g;
}

export function canAct(g: GameState, action: Action): boolean {
  if (g.finished) return false;
  switch (action) {
    case "hold":
      return true;
    case "reduce":
    case "exit":
      return g.coins > 0;
    case "buyback":
      return g.cash > 0;
  }
}

/** Apply the player's decision at the current hour, then move to the next hour. */
export function act(g: GameState, steps: ScenarioStep[], action: Action): GameState {
  if (!canAct(g, action)) return g;
  const s = steps[g.step];
  const p = price(s);
  const cost = tradeCostBps(s) / 10_000;
  let { coins, cash } = g;
  const trades = [...g.trades];

  if (action === "reduce" || action === "exit") {
    const units = action === "exit" ? coins : coins / 2;
    coins -= units;
    cash += units * p * (1 - cost);
    trades.push({ step: g.step, action, units, price: p, costBps: tradeCostBps(s) });
  } else if (action === "buyback") {
    const units = (cash * (1 - cost)) / p;
    trades.push({ step: g.step, action, units, price: p, costBps: tradeCostBps(s) });
    coins += units;
    cash = 0;
  }

  return advance({ ...g, coins, cash, trades }, steps);
}

function advance(g: GameState, steps: ScenarioStep[]): GameState {
  if (g.step >= steps.length - 1) return { ...g, finished: true };
  const step = g.step + 1;
  const worst = Math.max(g.worstDrawdownBps, drawdownBps(g, steps[step]));
  return { ...g, step, worstDrawdownBps: worst, finished: step >= steps.length - 1 };
}

/** Hold until a signal fires (index warning or rule level) or the scenario ends. */
export function holdUntilSignal(g: GameState, steps: ScenarioStep[]): GameState {
  let next = act(g, steps, "hold");
  while (!next.finished && !signalsAt(steps[next.step]).any) next = act(next, steps, "hold");
  return next;
}

export function holdToEnd(g: GameState, steps: ScenarioStep[]): GameState {
  let next = g;
  while (!next.finished) next = act(next, steps, "hold");
  return next;
}

// ---------------------------------------------------------------------------
// Signals, mirroring the live API: the rule watches the LEVEL, the stress index the BUILD-UP.
// In replays the rule uses the hourly close (the live rule uses confirmed minute prices).
// ---------------------------------------------------------------------------

export type ReplayStatus = "Depeg" | "OffPeg" | "EarlyWarning" | "Normal";

export function signalsAt(s: ScenarioStep) {
  const abs = Math.abs(s.devBps);
  const index = s.score >= s.threshold;
  const rule = abs >= 25;
  const status: ReplayStatus = abs >= 50 ? "Depeg" : rule ? "OffPeg" : index ? "EarlyWarning" : "Normal";
  return { index, rule, depeg: abs >= 50, any: index || rule, status };
}

const firstStep = (steps: ScenarioStep[], pred: (s: ScenarioStep) => boolean) => {
  const i = steps.findIndex(pred);
  return i === -1 ? null : i;
};

export interface GameResult {
  finalValue: number;
  holdValue: number;
  /** Your result minus doing nothing, in bps of the treasury (+ = you did better). */
  vsHoldBps: number;
  worstDrawdownBps: number;
  holdWorstDrawdownBps: number;
  withinLimit: boolean;
  holdWithinLimit: boolean;
  grade: "A" | "B" | "C" | "D";
  verdict: string;
  firstIndexStep: number | null;
  firstRuleStep: number | null;
  firstDepegStep: number | null;
  firstActionStep: number | null;
}

export function result(g: GameState, steps: ScenarioStep[]): GameResult {
  const last = steps[steps.length - 1];
  const finalValue = value(g, last);
  const holdValue = START_UNITS * price(last);
  const vsHoldBps = ((finalValue - holdValue) / START_UNITS) * 10_000;
  const holdWorst = Math.max(...steps.map((s) => Math.max(0, -s.devBps)));
  const withinLimit = g.worstDrawdownBps <= RISK_LIMIT_BPS;
  const pnlBps = ((finalValue - START_UNITS) / START_UNITS) * 10_000;

  // A: within the limit at a small cost; B: within the limit; C: breached but ended flat; D: breached and lost
  const grade = withinLimit ? (pnlBps >= -25 ? "A" : "B") : pnlBps >= -25 ? "C" : "D";
  const speculated = !withinLimit && vsHoldBps > 25;
  const verdict = speculated
    ? `You beat doing nothing by ${vsHoldBps.toFixed(0)} bps, but only by holding far beyond the risk limit. That is a trading desk's bet, not risk management: the bank never agreed to that exposure.`
    : {
    A: "Within the risk limit at a small cost. That is what a risk desk is paid for.",
    B: "Within the risk limit, but your exits were expensive. Earlier, smaller moves cost less.",
    C: "You breached the risk limit. The peg came back, so it ended well, but the bank was exposed beyond its appetite.",
    D: "You breached the risk limit and took the loss. The signals were there; act on the build-up, not the crash.",
  }[grade];

  return {
    finalValue,
    holdValue,
    vsHoldBps,
    worstDrawdownBps: g.worstDrawdownBps,
    holdWorstDrawdownBps: holdWorst,
    withinLimit,
    holdWithinLimit: holdWorst <= RISK_LIMIT_BPS,
    grade,
    verdict,
    firstIndexStep: firstStep(steps, (s) => s.score >= s.threshold),
    firstRuleStep: firstStep(steps, (s) => Math.abs(s.devBps) >= 25),
    firstDepegStep: firstStep(steps, (s) => Math.abs(s.devBps) >= 50),
    firstActionStep: g.trades.length ? g.trades[0].step : null,
  };
}

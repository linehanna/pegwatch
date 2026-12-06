import { describe, expect, it } from "vitest";
import type { ScenarioStep } from "../types";
import { act, holdToEnd, holdUntilSignal, newGame, result, START_UNITS, WARMUP_HOURS } from "./engine";

const THR = 1.6;
const step = (devBps: number, score = 0): ScenarioStep => ({ hourEnd: "2023-03-11T00:00:00Z", devBps, score, threshold: THR });

// An SVB-shaped episode: calm warm-up, a build-up the index sees, a crash, then recovery to the peg
const calm = Array.from({ length: WARMUP_HOURS }, () => step(-2, 0.1));
const svb = [...calm, step(-13, 3.6), step(-17, 5.1), step(-300, 40), step(-1100, 60), step(-400, 30), step(-5, 1)];

describe("game engine", () => {
  it("starts after the warm-up with the full treasury in coins", () => {
    const g = newGame(svb);
    expect(g.step).toBe(WARMUP_HOURS - 1);
    expect(g.coins).toBe(START_UNITS);
    expect(g.worstDrawdownBps).toBeCloseTo(2);
  });

  it("holding through a crash that recovers breaches the limit but ends flat: grade C", () => {
    const g = holdToEnd(newGame(svb), svb);
    const r = result(g, svb);
    expect(r.worstDrawdownBps).toBeCloseTo(1100);
    expect(r.withinLimit).toBe(false);
    expect(r.vsHoldBps).toBeCloseTo(0);
    expect(r.grade).toBe("C");
  });

  it("exiting on the early warning stays within the limit and costs only spread + slippage: grade A", () => {
    let g = holdUntilSignal(newGame(svb), svb); // stops at the first index warning (-13 bps)
    expect(svb[g.step].devBps).toBe(-13);
    g = act(g, svb, "exit");
    const r = result(holdToEnd(g, svb), svb);
    // Sold at 1 - 13 bps, minus 5 + 1.3 bps cost; held cash afterwards, so value is flat from there
    expect(r.finalValue).toBeCloseTo(START_UNITS * (1 - 0.0013) * (1 - 0.00063), 0);
    expect(r.withinLimit).toBe(true);
    expect(r.grade).toBe("A");
    expect(r.firstActionStep).toBe(WARMUP_HOURS);
    expect(r.firstIndexStep).toBe(WARMUP_HOURS);
    expect(r.firstRuleStep).toBe(WARMUP_HOURS + 2);
  });

  it("panic-selling at the bottom locks in the loss: grade D", () => {
    let g = newGame(svb);
    while (svb[g.step].devBps > -1100) g = act(g, svb, "hold");
    g = act(g, svb, "exit");
    const r = result(holdToEnd(g, svb), svb);
    expect(r.withinLimit).toBe(false);
    expect(r.vsHoldBps).toBeLessThan(-1000);
    expect(r.grade).toBe("D");
  });

  it("buying the dip and selling the recovery can profit, but a breach is still called out", () => {
    let g = holdUntilSignal(newGame(svb), svb);
    g = act(g, svb, "exit"); // out at -13
    while (svb[g.step].devBps > -300) g = act(g, svb, "hold");
    g = act(g, svb, "buyback"); // back in at -300: more coins, then the fall to -1100 breaches the limit
    const r = result(holdToEnd(g, svb), svb);
    expect(r.vsHoldBps).toBeGreaterThan(25);
    expect(r.withinLimit).toBe(false);
    expect(r.verdict).toContain("not risk management");
  });

  it("reduce halves the position, buyback converts all cash back", () => {
    let g = act(newGame(svb), svb, "reduce");
    expect(g.coins).toBe(START_UNITS / 2);
    expect(g.cash).toBeGreaterThan(0);
    g = act(g, svb, "buyback");
    expect(g.cash).toBe(0);
    expect(g.coins).toBeGreaterThan(START_UNITS * 0.99);
    expect(g.trades.map((t) => t.action)).toEqual(["reduce", "buyback"]);
  });

  it("ignores actions that are not possible", () => {
    const g = newGame(svb);
    expect(act(g, svb, "buyback")).toBe(g); // no cash yet
  });
});

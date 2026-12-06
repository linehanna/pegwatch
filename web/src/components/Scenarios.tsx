import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { fmtBps, fmtHour, fmtMoney, fmtSignedMoney, statusLabel } from "../format";
import {
  act, canAct, holdToEnd, holdUntilSignal, newGame, price, result, RISK_LIMIT_BPS, signalsAt, START_UNITS,
  tradeCostBps, value, type Action, type GameState,
} from "../game/engine";
import { recordScenario } from "../learn/progress";
import type { Backend, Scenario, ScenarioInfo } from "../types";
import { DevChart } from "./DevChart";

export function Scenarios({ backend, initial }: { backend: Backend; initial?: string }) {
  const [list, setList] = useState<ScenarioInfo[] | null>(null);
  const [picked, setPicked] = useState<ScenarioInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.scenarios()
      .then((r) => {
        setList(r.data);
        if (initial) setPicked(r.data.find((s) => s.id === initial) ?? null);
      })
      .catch((e: Error) => setError(e.message));
  }, [initial]);

  if (picked) return <Game info={picked} backend={backend} onExit={() => setPicked(null)} totalScenarios={list?.length ?? 4} />;

  return (
    <>
      <p className="muted" style={{ marginTop: -8 }}>Replay real depegs hour by hour. You are the bank's stablecoin risk officer.</p>
      {error && <div className="error">{error}</div>}
      {!list && !error && <div className="loading">Loading scenarios…</div>}
      <div className="grid cards">
        {list?.map((s) => (
          <div key={s.id} className="panel scenario-card" onClick={() => setPicked(s)} role="button" tabIndex={0}
               onKeyDown={(e) => e.key === "Enter" && setPicked(s)}>
            <div style={{ marginBottom: 8 }}>
              <span className="tag">{s.assetId.toUpperCase()}</span>
              <span className="tag">{s.source === "Live" ? "PegWatch live data" : "Coinbase history"}</span>
            </div>
            <h2>{s.title}</h2>
            <p className="muted" style={{ margin: 0 }}>{s.summary}</p>
          </div>
        ))}
      </div>
    </>
  );
}

function Game({ info, backend, onExit, totalScenarios }: { info: ScenarioInfo; backend: Backend; onExit: () => void; totalScenarios: number }) {
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<string>("");

  useEffect(() => {
    api.scenario(info.id, backend)
      .then((r) => {
        setScenario(r.data);
        setMeta(`${r.backend} · ${r.queryMs} ms · ${r.data.steps.length} hours`);
        setGame(r.data.steps.length ? newGame(r.data.steps) : null);
      })
      .catch((e: Error) => setError(e.message));
  }, [info.id, backend]);

  const ccy = info.pegCurrency;
  const steps = scenario?.steps ?? [];

  if (error) return <><Back onExit={onExit} /><div className="error">{error}</div></>;
  if (!scenario || !game) {
    return (
      <>
        <Back onExit={onExit} />
        <div className="loading">{scenario ? "This scenario has no data on this platform yet." : `Loading ${info.title} from ${backend}…`}</div>
      </>
    );
  }

  if (!started) {
    return (
      <>
        <Back onExit={onExit} />
        <div className="panel briefing">
          <h3>Briefing</h3>
          <h2 style={{ fontSize: "1.4rem" }}>{info.title}</h2>
          <p>{info.briefing}</p>
          <p>
            <b>Your mandate:</b> the treasury of {fmtMoney(START_UNITS, ccy)} in {info.assetId.split("-")[0].toUpperCase()} may
            never be more than <b>{RISK_LIMIT_BPS} bps (1%)</b> under water. Selling costs <b>5 bps</b> plus slippage that grows with the deviation: liquidity disappears exactly when everyone wants out.
          </p>
          <p>
            Each turn, one hour closes. You see the deviation from the peg, the <b>rule</b> (deviation ≥ 25 / 50 bps) and the
            {" "}<b>stress index</b> (a build-up of stress while the coin is still near the peg). Then you decide.
          </p>
          {info.caveat && <p className="muted small">{info.caveat}</p>}
          <p className="muted small num">Data: {meta}</p>
          <button className="btn primary" onClick={() => setStarted(true)}>Start the clock</button>
        </div>
      </>
    );
  }

  if (game.finished) return <Result info={info} steps={steps} game={game} onExit={onExit} onRetry={() => setGame(newGame(steps))} totalScenarios={totalScenarios} />;

  return <Desk info={info} steps={steps} game={game} setGame={setGame} onExit={onExit} meta={meta} ccy={ccy} />;
}

function Desk({ info, steps, game, setGame, onExit, meta, ccy }: {
  info: ScenarioInfo; steps: Scenario["steps"]; game: GameState; setGame: (g: GameState) => void;
  onExit: () => void; meta: string; ccy: string;
}) {
  const now = steps[game.step];
  const sig = signalsAt(now);
  const val = value(game, now);
  const ddBps = Math.max(0, ((START_UNITS - val) / START_UNITS) * 10_000);
  const limitPct = Math.min(100, (game.worstDrawdownBps / RISK_LIMIT_BPS) * 100);
  const coinName = info.assetId.split("-")[0].toUpperCase();
  const play = (a: Action) => setGame(act(game, steps, a));

  return (
    <>
      <Back onExit={onExit} />
      <div className="game">
        <div className="panel">
          <div className="headline" style={{ marginBottom: 6 }}>
            <div>
              <div className="clock num">{fmtHour(now.hourEnd)}</div>
              <span className="muted small">{info.title} · hour {game.step + 1} of {steps.length}</span>
            </div>
            <span className={`pill s-${sig.status}`}>{statusLabel[sig.status]}</span>
          </div>
          <DevChart steps={steps} upTo={game.step} trades={game.trades} />
          <div className="stat-row num">
            <div className="stat"><div className="label">Deviation</div><div className="value">{fmtBps(now.devBps)} bps</div></div>
            <div className="stat"><div className="label">Rule (level)</div><div className="value">{sig.depeg ? "≥ 50" : sig.rule ? "≥ 25" : "quiet"}</div></div>
            <div className="stat"><div className="label">Stress index</div><div className="value" style={{ color: sig.index ? "var(--early)" : undefined }}>{now.score.toFixed(2)} <span className="small muted">/ {now.threshold.toFixed(2)}</span></div></div>
          </div>
          <p className="muted small num">Data: {meta}. Rule levels in replays use the hourly close; the live desk uses confirmed minute prices.</p>
        </div>

        <div className="grid">
          <div className="panel">
            <h3>Treasury</h3>
            <dl className="kv num" style={{ marginTop: 0 }}>
              <dt>{coinName}</dt><dd>{Math.round(game.coins).toLocaleString("en-GB")}</dd>
              <dt>Cash</dt><dd>{fmtMoney(game.cash, ccy)}</dd>
              <dt>Value now</dt><dd>{fmtMoney(val, ccy)}</dd>
              <dt>Under water now</dt><dd>{ddBps.toFixed(1)} bps</dd>
              <dt>Trading cost now</dt><dd>{tradeCostBps(now).toFixed(1)} bps</dd>
            </dl>
            <div className="small muted" style={{ marginTop: 12 }}>Worst so far vs limit ({game.worstDrawdownBps.toFixed(0)} / {RISK_LIMIT_BPS} bps)</div>
            <div className="limit-bar">
              <div className={`limit-fill${limitPct >= 100 ? " over" : limitPct >= 60 ? " near" : ""}`} style={{ width: `${limitPct}%` }} />
            </div>
          </div>

          <div className="panel">
            <h3>Your decision for the next hour</h3>
            <div className="actions">
              <button className="btn primary wide" onClick={() => play("hold")}>Hold · next hour</button>
              <button className="btn warn" disabled={!canAct(game, "reduce")} onClick={() => play("reduce")}>Reduce 50%</button>
              <button className="btn danger" disabled={!canAct(game, "exit")} onClick={() => play("exit")}>Exit all</button>
              <button className="btn wide" disabled={!canAct(game, "buyback")} onClick={() => play("buyback")}>Buy back at {price(now).toFixed(4)}</button>
              <button className="btn" onClick={() => setGame(holdUntilSignal(game, steps))}>Hold until a signal</button>
              <button className="btn" onClick={() => setGame(holdToEnd(game, steps))}>Hold to the end</button>
            </div>
          </div>

          {game.trades.length > 0 && (
            <div className="panel">
              <h3>Trade log</h3>
              <ul className="log num">
                {game.trades.map((t, i) => (
                  <li key={i}>{fmtHour(steps[t.step].hourEnd)}: <b>{t.action}</b> {Math.round(t.units).toLocaleString("en-GB")} at {t.price.toFixed(4)} ({t.costBps.toFixed(1)} bps cost)</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function Result({ info, steps, game, onExit, onRetry, totalScenarios }: {
  info: ScenarioInfo; steps: Scenario["steps"]; game: GameState; onExit: () => void; onRetry: () => void; totalScenarios: number;
}) {
  const r = useMemo(() => result(game, steps), [game, steps]);
  const [xp, setXp] = useState<number | null>(null);
  const recorded = useRef(false);
  useEffect(() => {
    if (recorded.current) return; // once per finished game (StrictMode runs effects twice in dev)
    recorded.current = true;
    const earlyMover = r.withinLimit && r.firstActionStep !== null && (r.firstRuleStep === null || r.firstActionStep < r.firstRuleStep);
    setXp(recordScenario(info.id, r.grade, { withinLimit: r.withinLimit, earlyMover, totalScenarios }));
  }, [r, info.id, totalScenarios]);
  const ccy = info.pegCurrency;
  const at = (i: number | null) => (i === null ? "never" : fmtHour(steps[i].hourEnd));
  const lead = r.firstIndexStep !== null && r.firstDepegStep !== null ? r.firstDepegStep - r.firstIndexStep : null;

  return (
    <>
      <Back onExit={onExit} />
      <div className="game">
        <div className="panel">
          <h3>Debrief · {info.title}</h3>
          <DevChart steps={steps} upTo={steps.length - 1} trades={game.trades} />
          <ul className="timeline num">
            <li><span>Stress index first warned</span><b>{at(r.firstIndexStep)}</b></li>
            <li><span>Rule first fired (≥ 25 bps)</span><b>{at(r.firstRuleStep)}</b></li>
            <li><span>Depeg (≥ 50 bps)</span><b>{at(r.firstDepegStep)}</b></li>
            <li><span>Your first action</span><b>{at(r.firstActionStep)}</b></li>
          </ul>
          {lead !== null && lead > 0 && (
            <p className="small muted">The index warned {lead} hour{lead === 1 ? "" : "s"} before the depeg level was reached.</p>
          )}
        </div>
        <div className="grid">
          <div className="panel">
            <div className="row" style={{ alignItems: "center", gap: 18 }}>
              <div className={`result-grade grade-${r.grade}`}>{r.grade}</div>
              <p style={{ margin: 0 }}>{r.verdict}</p>
            </div>
            {xp !== null && <p className="small" style={{ color: "var(--accent)" }}>{xp > 0 ? `+${xp} XP (new best)` : "No new XP: your best grade here is already as good."}</p>}
            <dl className="kv num">
              <dt>Risk limit ({RISK_LIMIT_BPS} bps)</dt><dd>{r.withinLimit ? "kept" : "breached"}</dd>
              <dt>Your worst drawdown</dt><dd>{r.worstDrawdownBps.toFixed(0)} bps</dd>
              <dt>If you had held</dt><dd>{r.holdWorstDrawdownBps.toFixed(0)} bps</dd>
              <dt>Final value</dt><dd>{fmtMoney(r.finalValue, ccy)}</dd>
              <dt>vs. doing nothing</dt><dd>{fmtSignedMoney(r.finalValue - r.holdValue, ccy)} ({r.vsHoldBps >= 0 ? "+" : ""}{r.vsHoldBps.toFixed(1)} bps)</dd>
            </dl>
            <div className="row" style={{ marginTop: 16 }}>
              <button className="btn primary" onClick={onRetry}>Play again</button>
              <button className="btn" onClick={onExit}>Other scenarios</button>
            </div>
          </div>
          {info.caveat && <div className="panel small muted">{info.caveat}</div>}
        </div>
      </div>
    </>
  );
}

const Back = ({ onExit }: { onExit: () => void }) => (
  <button className="btn" style={{ marginBottom: 14 }} onClick={onExit}>← Scenarios</button>
);

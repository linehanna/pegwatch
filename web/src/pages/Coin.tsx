import { useEffect, useState } from "react";
import { api } from "../api";
import { fmtBps, fmtHour } from "../format";
import { AreaChart } from "../ui/AreaChart";
import type { Backend, CoinDeepDive, PegOutlook, Probability } from "../types";

const compact = new Intl.NumberFormat("en-GB", { notation: "compact", maximumFractionDigits: 2, style: "currency", currency: "USD" });
/** An estimate is never certain: show >99 % / <1 % rather than a rounded 100 % / 0 %. */
const est = (p: number) => `${p >= 0.995 ? ">99" : p < 0.005 ? "<1" : Math.round(p * 100)}%`;
/** An observed share can be exactly 0 or 100 %. */
const share = (p: number) => `${Math.round(p * 100)}%`;
const range = (p: Probability) => `${share(p.low)}–${share(p.high)}, from ${p.basis} days`;

/**
 * Deep dive for one coin from the market feed: is something off, and why? Backing, 180 days of peg history,
 * the MiCA register, and an outlook that shows how well it would have worked in the past.
 */
export function CoinPage({ id, backend, go }: { id: string; backend: Backend; go: (page: string, arg?: string) => void }) {
  const [coin, setCoin] = useState<CoinDeepDive | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setCoin(null);
    api.coin(id, backend)
      .then((r) => alive && setCoin(r.data))
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [id, backend]);

  if (error) return <div className="error">{error}</div>;
  if (!coin) return <div className="loading">Fetching 180 days of history, the backing and the MiCA register…</div>;

  const s = coin.stats;
  return (
    <div className="grid">
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <button className="btn" onClick={() => go("feed")}>← Market feed</button>
        {coin.trackedAssetId && (
          <button className="btn primary" onClick={() => go("desk")}>
            Tracked hourly in PegWatch: open Live signals and Explain with AI →
          </button>
        )}
      </div>

      <div className="panel">
        <div className="headline">
          <div>
            <h2 style={{ margin: 0 }}>
              <span className="coin-badge">{coin.symbol.slice(0, 4)}</span>
              {coin.name} <span className="muted small">{coin.symbol}</span>
              {coin.peg !== "other" && <span className="tag" style={{ marginLeft: 8 }}>{coin.peg} peg</span>}
              <span className="tag" style={{ marginLeft: 8 }}>{coin.backing.type}</span>
            </h2>
            {coin.description && <p className="small muted" style={{ maxWidth: 900, marginBottom: 0 }}>{coin.description}</p>}
          </div>
          {coin.homepage && <a className="small link" href={coin.homepage} target="_blank" rel="noreferrer noopener">Issuer site ↗</a>}
        </div>
      </div>

      <div className="grid ops-kpis">
        <Tile label="Deviation now" value={fmtBps(coin.devBps)} warn={(coin.devBps ?? 0) <= -25}
              foot={coin.priceUsd === null ? "" : `$${coin.priceUsd.toFixed(4)}`} />
        <Tile label="Days ≥ 25 bps below" value={`${s.daysBelow25} / ${s.days}`} warn={s.daysBelow25 > s.days / 4}
              foot={`${s.daysBelow50} days ≥ 50 bps below`} />
        <Tile label="Worst day" value={fmtBps(s.worstDevBps)} foot={s.worstDate ?? "–"} warn={s.worstDevBps <= -50} />
        <Tile label="Longest run below" value={`${s.longestRunBelow25} days`}
              foot={s.currentRunBelow25 > 0 ? `now ${s.currentRunBelow25} days in a row` : "not below now"} />
        <Tile label="Turnover" value={coin.turnoverPct === null ? "–" : `${coin.turnoverPct.toFixed(2)}%`} warn={(coin.turnoverPct ?? 1) < 0.5}
              foot={`${coin.volume24h === null ? "–" : compact.format(coin.volume24h)} a day of ${coin.marketCap === null ? "–" : compact.format(coin.marketCap)}`} />
      </div>

      <div className="panel">
        <h3>Distance from the peg, last {s.days} days</h3>
        {coin.history.length > 1 ? (
          <AreaChart points={coin.history.map((d) => ({ t: `${d.date}T00:00:00Z`, v: d.devBps }))} />
        ) : (
          <div className="muted">{coin.peg === "other" ? "This coin is not pegged to USD or EUR, so there is no deviation to show." : "No history available."}</div>
        )}
        <p className="small muted" style={{ marginBottom: 0 }}>
          {coin.historySource}. Daily snapshots, so short intraday dips do not show here; the coins PegWatch tracks are
          also measured hourly with the confirmed-deviation rule.
        </p>
      </div>

      <div className="grid cards">
        <div className="panel">
          <h3>How it is backed</h3>
          <div style={{ fontSize: "1.1rem", fontWeight: 600 }}>{coin.backing.type}</div>
          <p>{coin.backing.risk}</p>
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            {coin.backing.categories.map((c) => <span key={c} className="tag">{c}</span>)}
          </div>
          <p className="small muted" style={{ marginBottom: 0 }}>From CoinGecko's categories, riskiest mechanism first. Liquidity: low turnover (under 0.5 % of the market cap a day) means one large sale can move the price.</p>
        </div>

        <div className="panel">
          <h3>EU: MiCA register</h3>
          {coin.mica.inRegister === null ? (
            <div className="muted">The register snapshot is not available on {backend} right now.</div>
          ) : coin.mica.inRegister ? (
            <>
              <div className="pill s-Normal">Found in the register</div>
              <pre className="small" style={{ whiteSpace: "pre-wrap", marginTop: 10 }}>{coin.mica.match}</pre>
            </>
          ) : (
            <>
              <div className="pill s-OffPeg">Not found</div>
              <p>Not in ESMA's register of e-money tokens authorised under MiCA. A bank in the EU should not treat it as an authorised e-money token.</p>
            </>
          )}
          <p className="small muted" style={{ marginBottom: 0 }}>
            {coin.mica.method}. Register fetched {coin.mica.registerFetchedAt ? fmtHour(coin.mica.registerFetchedAt) : "–"}. Not a legal opinion.
          </p>
        </div>
      </div>

      {(() => {
        if (!coin.outlook) {
          return coin.peg !== "other" && <div className="panel muted">Too little history for an outlook (needs more than 60 days).</div>;
        }
        // A coin that always trades at a discount: "below the peg" is old news, so lead with "below its own normal"
        const discount = s.days > 0 && s.daysBelow25 / s.days >= 0.8;
        const panels = [
          <OutlookPanel key="peg" o={coin.outlook} />,
          coin.outlookOwnNormal && <OutlookPanel key="own" o={coin.outlookOwnNormal} />,
        ];
        return (
          <>
            {discount && coin.outlookOwnNormal && (
              <div className="callout fact">
                <b className="k">Read this first</b>
                {coin.symbol} was 25+ bps below its peg on {s.daysBelow25} of {s.days} days: it trades at a lasting discount, so
                "below the peg" is always true and says little. The more useful question is whether it falls below its{" "}
                <b>own normal</b>, shown first.
              </div>
            )}
            {discount ? panels.reverse() : panels}
            <div className="callout warn">
              <b className="k">What this is</b>
              Counting, not a forecast of events: it cannot see news such as a reserve report, a hack or a delisting, and it
              assumes the next weeks behave like the last {coin.outlook.windowDays} days. We tried ML for depegs and it did not
              hold up with this few events (see the model notes), so PegWatch shows the counts, the uncertainty and the track
              record instead.
            </div>
          </>
        );
      })()}
    </div>
  );
}

function OutlookPanel({ o }: { o: PegOutlook }) {
  const bt = o.backtest;
  return (
    <div className="panel">
      <h3>
        {o.measure === "peg"
          ? `Outlook: ${Math.abs(o.thresholdBps)} bps or more below the peg`
          : `Outlook: ${Math.abs(o.thresholdBps)} bps or more below its own normal`}
      </h3>
      {o.measure === "own_normal" && (
        <p className="small muted" style={{ marginTop: 0 }}>
          Own normal = the median of the 30 days before, now <b className="num">{fmtBps(o.referenceBps)}</b>. A stress day here means
          at least {Math.abs(o.thresholdBps)} bps worse than that, so a steady discount does not count but a new drop does.
        </p>
      )}
      <div className="grid ops-kpis">
        <Tile label="Tomorrow" value={est(o.tomorrow.p)} foot={o.tomorrow.basis ? `95 % interval ${range(o.tomorrow)}` : "no comparable days yet"} warn={o.tomorrow.p >= 0.5} />
        <Tile label="At least one day in the next 7" value={est(o.next7Days)} foot="from the same day-to-day rates" warn={o.next7Days >= 0.5} />
        <Tile label="Today" value={o.breachToday ? "Below" : "Normal"} foot={`threshold ${o.thresholdBps} bps`} warn={o.breachToday} />
      </div>

      <p>
        Stress comes in runs, so the estimate depends on today. Over the last {o.windowDays} days,{" "}
        {o.afterBreachDay.basis > 0
          ? <>a day <b>below</b> the threshold was followed by another one in <b>{est(o.afterBreachDay.p)}</b> of cases ({range(o.afterBreachDay)})</>
          : <>there was <b>no day below</b> the threshold</>}
        {"; "}
        {o.afterNormalDay.basis > 0
          ? <>a <b>normal</b> day was followed by one below in <b>{est(o.afterNormalDay.p)}</b> ({range(o.afterNormalDay)}).</>
          : <>there was <b>no normal day</b>, so there is nothing to say about what follows one.</>}
      </p>

      {bt && !bt.outcomesVaried && (
        <>
          <h3>Would this have worked? Backtest on the same coin</h3>
          <p><b>{bt.verdict}</b></p>
        </>
      )}

      {bt && bt.outcomesVaried && (
        <>
          <h3>Would this have worked? Backtest on the same coin</h3>
          <p>
            Each of the last {bt.predictions} days was predicted from the {o.windowDays} days before it, then compared with
            what happened. Brier score <b className="num">{bt.brier.toFixed(3)}</b> against <b className="num">{bt.baselineBrier.toFixed(3)}</b> for
            a naive estimate that ignores today (lower is better; skill <b className="num">{bt.skill.toFixed(2)}</b>). <b>{bt.verdict}</b>
          </p>
          <table className="market num">
            <thead><tr><th>When we said</th><th>Days</th><th>Average estimate</th><th>It happened</th></tr></thead>
            <tbody>
              {bt.bins.map((b) => (
                <tr key={b.range}>
                  <td>{b.range}</td>
                  <td>{b.n}</td>
                  <td>{b.n ? est(b.meanPredicted) : "–"}</td>
                  <td>{b.n ? share(b.observed) : "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

    </div>
  );
}

function Tile({ label, value, foot, warn }: { label: string; value: string; foot: string; warn?: boolean }) {
  return (
    <div className="panel kpi">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value num" style={{ color: warn ? "var(--warn)" : undefined }}>{value}</div>
      <div className="kpi-foot">{foot}</div>
    </div>
  );
}

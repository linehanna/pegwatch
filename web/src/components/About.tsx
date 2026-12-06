export function About() {
  return (
    <div className="about">
      <h1>How PegWatch works</h1>
      <p>
        A stablecoin promises to be worth exactly one dollar or one euro. PegWatch watches how far it drifts from that
        <b> peg</b>, in basis points (1 bp = 0.01%), and warns a bank's treasury before a drift becomes a loss. The same
        pipeline, model and API run on <b>Google Cloud (BigQuery)</b> and on <b>Databricks</b>, so the two platforms can
        be compared on identical data.
      </p>

      <h2>Two signals, two jobs</h2>
      <table>
        <thead><tr><th>Signal</th><th>Watches</th><th>Strong at</th></tr></thead>
        <tbody>
          <tr><td><b>Rule</b>: confirmed deviation ≥ 25 bps (≥ 50 = depeg)</td><td>the <b>level</b></td><td>slow drifts, e.g. EURC's weekend discount</td></tr>
          <tr><td><b>Stress index</b>: average of 7 standardised stress features</td><td>the <b>build-up</b></td><td>fast crises, e.g. SVB: it warned 3 hours before DAI crossed 50 bps</td></tr>
        </tbody>
      </table>
      <p className="muted small">
        The index is calibrated on 2022 Coinbase history (99th percentile of calm hours). A fitted logistic regression
        was tried and rejected: with 16 positive hours it overfitted, and its result depended on optimiser defaults.
        See <code>shared/ml/depeg_model.md</code> in the repository.
      </p>

      <h2>The game</h2>
      <p>
        You manage 10 million coins with a risk limit of 1% (100 bps) under water. Exiting costs 5 bps plus slippage of
        0.1 × the deviation. A real risk desk is judged on <b>staying within its limit</b> first and on cost second, so
        holding through a crash that recovers still counts as a breach.
      </p>

      <h2>Architecture</h2>
      <p className="muted">
        Coinbase · CoinGecko · Riksbank · ESMA MiCA register → bronze (raw JSON) → silver → gold (shared schema contract)
        on both platforms → hourly risk rules + stress index → .NET 10 Decision API (<code>?backend=gcp|databricks</code>)
        → this React app. Everything runs on free tiers. Data and the bank are fictional apart from public market prices.
      </p>
    </div>
  );
}

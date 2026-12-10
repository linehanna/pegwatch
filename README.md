# PegWatch

[![CI](https://github.com/linehanna/pegwatch/actions/workflows/ci.yml/badge.svg)](https://github.com/linehanna/pegwatch/actions/workflows/ci.yml)

**Keeping watch over the peg.** A stablecoin risk desk built twice, on **Google Cloud** and on **Databricks**, with a
.NET Decision API that can ask either platform, an early-warning model, and a learning game on real depegs.

**[▶ Live demo](https://pegwatch-7n6w2aig6a-uc.a.run.app)** · [GCP vs Databricks: the comparison](docs/platform-comparison.md) · [Model notes](shared/ml/depeg_model.md)

<!-- TODO screenshots (docs/TODO.md): ![PegWatch overview](docs/img/overview.png) -->

> The bank, treasury, clients and payments are **fictional**. Market and FX data are public. Not investment advice.

## In 30 seconds

- A stablecoin promises to be worth exactly $1 or €1. PegWatch measures how far it drifts from that **peg** (in basis
  points) and warns a bank's treasury before a drift becomes a loss.
- The whole data pipeline (ingestion → bronze → silver → gold → risk rules → model) runs **on both platforms** from
  one shared schema contract, and the gold tables come out **identical**.
- A **.NET 10 Decision API** answers every question from BigQuery *or* Databricks (`?backend=gcp|databricks`) and can
  ask both at once to prove they agree.
- An **AI alert assistant** (Gemini, free tier) that explains an alert from PegWatch's own facts and recommends one of
  four actions; **a human approves or rejects**, and every decision is written to an audit log.
- A **React** front end: a live risk desk, a stablecoin market feed with live Coinbase ticks, a **scenario game**
  (replay SVB 2023, Terra 2022, FTX 2022 and a weekend PegWatch recorded itself) and short lessons with quizzes.
- Payment monitoring on synthetic cross-border payments: **45/45** MiCA breaches caught with no false hits, and
  anomaly alerts at **85%** precision and **90%** recall (after warm-up).
- Runs at **0 kr**: GCP free tier (Cloud Run scales to zero) and Databricks Free Edition.

## What I found

1. **The early warning works on a crisis it never saw.** Calibrated on 2022 only, the stress index flagged DAI at
   00:00 UTC on 11 March 2023, **3 hours before** it fell through 50 bps in the SVB collapse, with about 1.6 false alarms per coin per week.
2. **My first model learned the wrong direction of risk.** Every 2022 depeg was a fall *below* $1; in 2023 USDT traded
   *above* $1 (68 of 68 hours). Signed features made the model blind to that. The fix: direction-free features.
3. **The same algorithm gave different models on the two platforms.** BigQuery ML stopped after **2 iterations** by
   default (1% progress rule) and looked good by accident; scikit-learn trained to convergence and overfitted 16
   positive hours. A transparent, bank-style **stress index** beat both and gives identical results on both platforms.
4. **A "depeg" that was really a data problem.** On the weekend of 5–6 Dec 2026 EURC looked 40–50 bps off its peg.
   Measured a second way (its USD price against the Riksbank's official EUR/USD) it was **−0.9 bps**: the drift came
   from the data vendor's weekend EUR rate, and on Monday morning, with FX markets open again, EURC was back at −7 bps.
   Lesson: a euro coin's peg is only as good as the rate you divide by.
5. **Platform differences are mostly operational.** Identical results, but BigQuery answered the API in about **0.5 s**
   against Databricks' **0.9–1.8 s warm and about 10 s from a cold warehouse**; the Databricks scheduler once silently skipped
   24 hours; BigQuery ML caps training at 49 iterations per run. Full write-up: [GCP vs Databricks](docs/platform-comparison.md); raw notes in the [comparison log](docs/comparison-log.md).

## Tour

Open the **[live demo](https://pegwatch-7n6w2aig6a-uc.a.run.app)** (the first visit after a quiet period takes a few seconds to start):

- **Overview**: peg-health rings, KPIs, a 72-hour deviation chart and the latest alerts
- **Market feed**: ~30 stablecoins ranked by distance from the peg, with live Coinbase ticks
- **Scenarios**: hold, reduce or exit hour by hour; graded on the risk limit first and cost second
- **Learn**: six lessons with live widgets, quizzes, XP and badges

<!-- TODO screenshots (docs/TODO.md): add docs/img/overview.png, market-feed.png, scenario.png, learn.png and restore a table here -->

The data-platform switch (top right) changes which platform answers every query.

## Architecture

```mermaid
flowchart LR
  subgraph Sources
    CB[Coinbase] --- CG[CoinGecko] --- RB[Riksbank] --- ES[ESMA MiCA register] --- SY[Synthetic payments]
  end
  subgraph GCP[Google Cloud]
    CR[Cloud Run jobs + Scheduler] --> GCS[(Cloud Storage<br/>bronze)] --> BQ[(BigQuery<br/>silver + gold)]
    BQ --> SQ[Scheduled query:<br/>risk rules + stress index]
  end
  subgraph DBX[Databricks]
    JB[Jobs] --> VOL[(UC volume<br/>bronze)] --> LF[Lakeflow pipeline] --> DT[(Delta<br/>silver + gold)]
    DT --> NB[Job: risk rules +<br/>stress index, MLflow]
  end
  Sources --> CR
  Sources --> JB
  BQ --> API[.NET 10 Decision API<br/>?backend=gcp or databricks]
  DT --> API
  API --> WEB[React app]
  CB -. live ticks .-> WEB
```

| Layer | Google Cloud | Databricks |
|---|---|---|
| Ingestion | Cloud Run jobs + Cloud Scheduler (Python, shared code) | Databricks Jobs (same Python package) |
| Bronze | Cloud Storage, BigQuery external tables | Unity Catalog volume, Auto Loader |
| Silver / gold | BigQuery SQL, hourly scheduled query | Lakeflow declarative pipeline + SQL tasks |
| Model | BigQuery ML (logistic regression tried, then rejected) + stress index in SQL | scikit-learn + MLflow registry, stress index in SQL |
| Serving | Cloud Run (web + API in one container) | SQL Statement Execution API via a serverless SQL warehouse |
| Infrastructure | Terraform | Databricks Asset Bundle (`databricks.yml`) |

**One contract, two platforms.** `shared/schema/gold_contract.yaml` generates the DDL for both, and the risk rules
are specified once in `shared/schema/risk_rules.md`. The API's SQL is written once (`{gold}` placeholders, `@`
parameters, `QUALIFY`, `UNPIVOT`) and runs on both.

## The depeg model in one paragraph

Seven direction-free signals per hour (distance from the peg, its change over 1 h and 6 h, the largest distance in 24 h,
intra-hour range, 24 h volatility, volume against the last 7 days) are standardised against 2022 and averaged. The alarm
threshold is the 99th percentile of calm 2022 hours. Tested on 2023: **11 of 13** pre-depeg hours caught, calm-hour
AUC **0.995**, identical on both platforms. A simple **rule** (confirmed deviation ≥ 25 / 50 bps) watches the *level*,
and the index catches fast *build-ups*; the API combines them into one status. Honest caveat: 2023 was looked at while
choosing the design, so the clean test is forward, on live data. Full story: [`shared/ml/depeg_model.md`](shared/ml/depeg_model.md).

## Responsible AI: the alert assistant

"✦ Explain with AI" on each live signal sends **only facts PegWatch computed** (the signal, 24 hours of deviation and
stress index, alerts, MiCA status, the bank's risk limit and known data caveats such as the weekend EUR rate) to Gemini,
which must answer in a fixed JSON schema.

| Rule | How it is enforced |
|---|---|
| It recommends, a human decides | The API has no trading action; approve/reject is a separate call by the risk officer |
| Four eyes (segregation of duties) | *Reduce* needs a second, different officer; *exit* needs the head of market risk; unconfirmed after 24 h = lapsed. Enforced on the server (403 for your own decision), every step audit-logged. Pending approvals live in memory and are **replayed from the audit log in BigQuery** after a cold start. Officers are a demo roster, not sign-in: in a bank they would come from the identity provider |
| No invented numbers | Every figure in the answer is **fact-checked** against the facts in code (`Grounding.cs`): a figure that is not a rounding of a fact is shown to the officer in a warning and confidence drops to *low*. Costs and headroom are pre-computed, so the model never does arithmetic. Eval set incl. the real 7 Dec EURC answer: `GroundingTests.cs` |
| Only allowed actions | Recommendation must be `monitor`, `hold`, `reduce` or `exit`; anything else is rejected (tested) |
| Honest when it can't answer | Flash-Lite → retry → Flash, 10 s per attempt; then a clearly labelled rule-based explanation |
| Audit trail | Every explanation (model, recommendation, confidence, figures checked / not found, latency) and every decision → structured log line in Cloud Logging, linked by explanation id |
| No sensitive data to a free model | Only public market data and the fictional bank's policy are sent |
| Quota protection | Answers cached per asset and data hour; 5 explanations a minute per visitor |
| Monitored in production | **Ops page**: a Cloud Logging sink copies every AUDIT line into BigQuery (`pegwatch_ops`); one SQL query gives answer time (p50/p95), fallback rate, fact-check pass rate and human approval rate over 7 days, next to data freshness and query time of both platforms |

## Coin deep dive: is something off, and why?

Click any coin in the **Market feed** (top 30 stablecoins, not only the ones PegWatch tracks):

- **180 days of peg history**: days 25/50 bps below the peg, worst day, longest run below.
- **Backing type** (fiat-backed, crypto-collateralised, synthetic, algorithmic) with its failure mode, and **liquidity**
  (daily turnover as a share of market cap).
- **MiCA**: is the token in ESMA's register of authorised e-money tokens (text match, from the platform's silver layer)?
- **Outlook with a track record**: the chance of a day ≥ 25 bps below the peg tomorrow and within 7 days, from a
  two-state count (depegs come in runs) with a 95 % interval, plus a **walk-forward backtest** on the same coin: Brier
  score against a naive baseline and a calibration table. Two measures: below the **peg**, and below the coin's **own normal**
  (its 30-day median). The real USDF data showed why: it sat 25+ bps below $1 on 180 of 180 days, so "below the peg"
  is always true and untestable; "below its own normal" still catches a drop like 31 Oct 2026 (−88 bps). Not ML: [we tried, and with this few depegs it did not hold up](shared/ml/depeg_model.md).
  So the page shows the counts, the uncertainty and how well they would have worked.

## Engineering practices

- **CI on every push** (GitHub Actions): xUnit for the decision logic, Databricks parsing and peg detection; Vitest for the
  game engine; a check that the generated DDL still matches the gold contract; `terraform validate`.
- **CD for both platforms:** `gcloud builds submit` builds, pushes and deploys the app to Cloud Run; every Databricks job
  and the Lakeflow pipeline are a **Databricks Asset Bundle** that GitHub Actions validates on pull requests and deploys on
  push to `main`. The jobs that existed before were *bound* to the bundle, so nothing was duplicated or skipped.
- **Secrets** live only in Secret Manager / Databricks secret scopes / `dotnet user-secrets`, never in code or Terraform state.
- **Least privilege:** the public app's service account can only *read* silver and gold.
- **A public link that can't burn quotas:** 60 requests a minute per visitor, CoinGecko responses cached for 5 minutes, max 1 instance.
- **Data quality:** confirmed deviations (one bad print never alerts), freshness checks that fail the run on purpose and
  email me, and warm-up rules for rolling windows.
- **Platform comparison as a feature:** `/api/compare/signals` asks both platforms and classifies any difference as
  `timing`, `result` or `missing`.

## Repository

```
shared/                 Python source clients, synthetic data, gold contract, risk rules, model notes
platforms/gcp/          Terraform, ingestion image, BigQuery SQL, BigQuery ML, Cloud Run app
platforms/databricks/   bundle resources (jobs, pipeline), Lakeflow pipeline, SQL tasks, MLflow training, setup (secrets, volume)
databricks.yml          Databricks Asset Bundle: what GitHub Actions deploys
api/                    .NET 10 Decision API + xUnit tests
web/                    React 19 + TypeScript (Vite), no UI or chart libraries
docs/                   comparison log, setup checklist, screenshots
```

## Run it locally

```powershell
# API (needs: gcloud auth application-default login; Databricks warehouse id + token in user-secrets)
cd api\PegWatch.Api ; dotnet run          # http://localhost:5080/api
# Web
cd web ; npm install ; npm run dev        # http://localhost:5173
```

Setup per platform: [`platforms/gcp/infra/README.md`](platforms/gcp/infra/README.md),
[`platforms/gcp/app/README.md`](platforms/gcp/app/README.md), [`api/README.md`](api/README.md).

## Not built (yet)

- The live WebSocket collector on the free e2-micro VM: the VM exists, but prices are collected hourly; live ticks go straight to the browser.
- Accounts: learning progress is stored in the browser.
- A fixed EUR/USD reference with weekend flags in the pipeline (see finding 4).

Market data provided by [CoinGecko](https://www.coingecko.com) and Coinbase; FX from Sveriges Riksbank; MiCA registers from ESMA.

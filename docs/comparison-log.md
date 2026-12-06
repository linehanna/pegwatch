# Platform comparison log

Write a line every time you notice something about either platform. The final comparison is built from this log.

## Criteria

| # | Criterion | How it is measured |
|---|---|---|
| 1 | Cost | Actual spend (kr) + estimated cost at production scale |
| 2 | Development time | Hours per layer, logged honestly |
| 3 | Data freshness | Seconds/minutes from trade to gold table |
| 4 | ML workflow | Tracking, retraining, explainability |
| 5 | Governance | Lineage, access control, audit |
| 6 | CI/CD and IaC | Effort to deploy from GitHub |
| 7 | Free-tier limits | Limits hit, and workarounds |
| 8 | Fit for a bank on Google Cloud | Qualitative discussion |

## Time log

| Date | Platform | Layer | Hours | Notes |
|---|---|---|---|---|
| 2026-11-25 | GCP | Setup | ~3.5 | Signup, project, budget alert, APIs, Terraform install + apply (18 resources). Elapsed time incl. troubleshooting |
| 2026-11-25 | Databricks | Setup | ~0.5 | Free Edition signup, GitHub link, Git folder, connectivity test |
| 2026-11-26 | Both | Gold schema | ~0.5 | Contract + generated DDL applied on both platforms |
| 2026-11-26 | Shared | Clients + ingest jobs | ~1.5 | 4 source clients, smoke test, 3 jobs; all sources OK locally |
| 2026-11-26 | GCP | Bronze ingestion | ~1 | Docker image, Cloud Build, 3 Cloud Run jobs, 3 Cloud Scheduler jobs via Terraform |
| 2026-11-26 | Databricks | Bronze ingestion | ~0.3 | Secret scope, volume, 3 scheduled jobs via SDK notebook; same ingest.py as GCP |
| 2026-12-02 | GCP | Silver + gold (price) | ~1.5 | External tables, silver + gold SQL, EURC data-quality fix and backfill |
| 2026-12-02 | GCP | Scheduled transforms | ~0.5 | BigQuery scheduled query (silver + gold hourly at :20) via Terraform |
| 2026-12-02 | Databricks | Silver + gold (price) | ~1 | Lakeflow pipeline (Auto Loader bronze, MV silver), gold SQL port, hourly job; gap investigation + candle backfill |
| 2026-12-03 | Both | Risk metrics + alerts + freshness | ~1.5 | fct_risk_hourly, fct_alert, ops_freshness with failure emails on both platforms; three rule refinements |
| 2026-12-03 | Both | Synthetic payments + payment alerts | ~1.5 | Deterministic generator (50 clients, ~240 payments/weekday), silver + gold + PAYMENT_ANOMALY / MICA_BREACH on both platforms |

## Observations

| Date | Platform | Criterion | Observation |
|---|---|---|---|
| 2026-11-25 | GCP | 2 Dev time | API activation was slow (Compute Engine took several minutes; `--async` helped) |
| 2026-11-25 | GCP | 6 CI/CD and IaC | Terraform not preinstalled in Cloud Shell; installed manually in `~/bin` |
| 2026-11-25 | GCP | 6 CI/CD and IaC | Terraform needed IAM and Cloud Resource Manager APIs enabled first. Errors were clear and linked to the fix |
| 2026-11-25 | GCP | 6 CI/CD and IaC | Partial apply was safe: Terraform resumed where it stopped, nothing created twice |
| 2026-11-25 | GCP | 1 Cost | Budget alerts only notify; they do not stop spending. New option "spend cap enforcement" exists but covers limited services |
| 2026-11-25 | Databricks | 2 Dev time | Setup much faster than GCP: no infrastructure to provision, serverless notebook ready in ~1 s |
| 2026-11-25 | Databricks | 7 Free-tier limits | No "Verify identity" button shown, but outbound access to CoinGecko, Coinbase, Riksbank, ESMA and GCS all worked |
| 2026-11-25 | Databricks | 5 Governance | Free Edition does not commit notebook outputs to Git, only code (good for keeping data out of a public repo) |
| 2026-11-26 | Databricks | 2 Dev time | Two compute types (serverless notebook vs SQL warehouse) are easy to mix up: Python cell failed on SQL warehouse |
| 2026-11-26 | Databricks | 2 Dev time | Serverless session ends after inactivity; must reattach notebook to Serverless when returning |
| 2026-11-26 | GCP | 2 Dev time | Cloud Shell resets to the default project after a restart; select the project in the console first |
| 2026-11-26 | GCP | 6 CI/CD and IaC | Gold tables created with `bq query` from generated SQL in ~3 s |
| 2026-11-26 | Databricks | 6 CI/CD and IaC | Gold tables created by a notebook reading the same generated SQL from the Git folder in ~2 s |
| 2026-11-26 | Shared | 8 Fit for a bank | Tether is not in ESMA's EMT register; Circle (USDC, EURC) is. Real MiCA compliance signal for the game |
| 2026-11-26 | GCP | 6 CI/CD and IaC | Deploy needs 3 steps (registry, image build, jobs) because Cloud Run jobs need the image to exist first |
| 2026-11-26 | GCP | 6 CI/CD and IaC | Cloud Run pins the image at deploy: a new build needs `gcloud run jobs update` to take effect |
| 2026-11-26 | GCP | 2 Dev time | First run failed on a missing Python dependency; Cloud Logging showed the full traceback in seconds |
| 2026-11-26 | GCP | 2 Dev time | Image build ~37 s; job cold start 20-60 s; runs complete well within free tier |
| 2026-11-26 | GCP | 1 Cost | Uses exactly the 3 free Cloud Scheduler jobs per billing account; a 4th schedule would cost ~$0.10/month |
| 2026-11-26 | Both | 2 Dev time | Same `ingest.py` runs unchanged on both; only the sink differs (gs:// vs /Volumes/...) |
| 2026-11-26 | Databricks | 2 Dev time | No container or image build needed: notebook imports the shared code straight from the Git folder |
| 2026-11-26 | Databricks | 3 Data freshness | market_hourly run took 7.4 s end to end (serverless); GCP Cloud Run job needed 20-60 s cold start |
| 2026-11-26 | Databricks | 5 Governance | Secrets stored via SDK in a secret scope; key passed through a notebook parameter, never in code |
| 2026-11-26 | Databricks | 6 CI/CD and IaC | Jobs created from code (SDK in a notebook), not yet Asset Bundles; GCP uses Terraform |
| 2026-11-26 | Databricks | 2 Dev time | New notebook UI moved widgets to a side panel, easy to miss |
| 2026-12-02 | GCP | 5 Governance | Bronze as BigQuery external tables over GCS: no copy, no storage cost, JSON columns work with hive partitions |
| 2026-12-02 | GCP | 2 Dev time | Cloud Shell had intermittent `connection refused` to BigQuery; `terraform apply -parallelism=1` got through |
| 2026-12-02 | Shared | 8 Fit for a bank | DATA QUALITY: Coinbase EURC-USD stale at 1.108 for 7 days, looked like a +159 bps depeg. Caught by cross-checking CoinGecko. Switched EURC to CoinGecko EUR quotes (-7.8 bps avg after fix) |
| 2026-12-02 | Shared | 7 Free-tier limits | CoinGecko returns 5-minute points only for the last 24 h; older history is hourly |
| 2026-12-02 | GCP | 6 CI/CD and IaC | Scheduled query needed the Data Transfer service agent created by hand (`gcloud beta services identity create`) before Terraform could grant it a role |
| 2026-12-02 | GCP | 5 Governance | Scheduled query runs as the jobs service account; DTS agent needs `serviceAccountTokenCreator` on it. Error message named the exact fix |
| 2026-12-02 | GCP | 2 Dev time | Silver + gold full rebuild runs in ~20 s on ~30k price rows; GCP pipeline now fully automated (ingest :05, transform :20) |
| 2026-12-02 | GCP | 1 Cost | Scheduled queries don't use Cloud Scheduler slots, so the 3 free scheduler jobs stay enough |
| 2026-12-02 | Both | 8 Fit for a bank | Gold results match across platforms: USDT -10.8/-15/-5 bps identical; USDC and EURC within 0.5 bps (different last ingest time) |
| 2026-12-02 | Databricks | 3 Data freshness | RELIABILITY: scheduled ingestion did not run for 24 h (1 Dec 18:10 to 2 Dec 18:10 local). No failed or skipped runs listed, no notification. GCP ran every hour in the same period |
| 2026-12-02 | Databricks | 2 Dev time | Pipeline reads the asset list straight from shared/assets.py; BigQuery needs its own copy in SQL |
| 2026-12-02 | Databricks | 3 Data freshness | Bronze is incremental (Auto Loader reads only new files); BigQuery external tables re-read all files each hour |
| 2026-12-02 | Shared | 8 Fit for a bank | Need a freshness check that alerts when data stops arriving; the gap was only found by comparing platforms |
| 2026-12-03 | Both | 8 Fit for a bank | Alerts identical on both platforms (22 VOLATILITY, 0 DEPEG); every risk hour after the first day identical to the point |
| 2026-12-03 | Both | 8 Fit for a bank | Rule v1 flagged USDC at score 100 from tick-size noise; volatility now scores for volatile assets only |
| 2026-12-03 | Shared | 8 Fit for a bank | DATA QUALITY: single CoinGecko point at 09:55 UTC showed USDC -27.8 / EURC -40 bps, back to normal 5 min later; USDT (Coinbase) barely moved. Depeg now needs a confirmed (2-point) deviation |
| 2026-12-03 | Both | 8 Fit for a bank | Different start times (25 min) gave different 24h baselines in day 1 (2 borderline ETH hours). Added a warm-up rule |
| 2026-12-03 | Both | 3 Data freshness | Freshness check fails the run on purpose -> failure email (BigQuery DTS email_preferences, Databricks job on_failure) |
| 2026-12-03 | Shared | 2 Dev time | Generator is seeded per day, so both platforms generate identical payments; no data has to be copied between platforms |
| 2026-12-03 | GCP | 8 Fit for a bank | ALERT QUALITY (7 days, 1,429 payments): MICA_BREACH 45/45 caught, 0 false. PAYMENT_ANOMALY: night 19/19, large 16/25, 6 false alarms on 1,340 normal (0.45%). Precision 85% |
| 2026-12-03 | GCP | 8 Fit for a bank | 5 of 9 missed large payments were warm-up (client had < 5 earlier payments, 26-27 Nov). After warm-up: large 16/20 (80%), anomaly recall 35/39 (90%). 4 real misses = target for the ML model |

## Limits hit

| Date | Platform | Limit | Workaround |
|---|---|---|---|
| 2026-11-25 | Databricks | Restricted outbound internet (no LinkedIn verification offered) | None needed: all five data sources reachable |
| 2026-11-25 | GCP | 24/7 WebSocket on Cloud Run would exceed free compute | Use always-free e2-micro VM instead |
| 2026-11-25 | GCP | BigQuery streaming inserts are not free | Write files to Cloud Storage, batch-load into BigQuery |
| 2026-11-26 | Shared | CoinGecko Demo history limited to 365 days (2023 USDC depeg out of reach) | Use Coinbase candles for older history |
| 2026-11-26 | Shared | Riksbank keyless limit 5 calls/min | Client waits 13 s between calls; daily job needs only 2 calls |
| 2026-12-02 | Databricks | Free Edition scheduler silently skipped ~24 h of hourly runs (cause not confirmed; possibly fair-use limits) | Coinbase 48 h candle backfill job; freshness monitoring planned |

## 2026-12-05: Depeg model on GCP (BigQuery ML)

- History: Coinbase hourly candles 2022-2023 (DAI-USD, USDT-USD) via the `history_hourly` job; 3 real episodes.
- BigQuery ML logistic regression trained in about 1 minute on about 17k rows, entirely in SQL, at no cost.
- Pitfall: `auto_class_weights` gives inflated probabilities. At 0.5: 2,970 false alarms in 2023. Fixed by choosing
  the threshold on 2022 calm hours (99th pct = 0.741), giving 0.78 false alarms per coin-week and 8/13 onsets caught.
- Calm-hour AUC had to be computed by hand (Mann-Whitney with RANK); ML.EVALUATE only gives the overall AUC.
- SVB: the alarm fired 3 hours before DAI depegged. See shared/ml/depeg_model.md.
- Databricks run 1 (sklearn, no regularisation): calm AUC 0.32, huge weights (overfit on 16 positives). Same `l2_reg=0` setting,
  different result: BigQuery ML's default early stopping acts as hidden regularisation. Run 2 (L2): calm AUC 0.21.
- Root cause: signed features. 2022 depegs were all below peg, 2023 USDT depegs all ABOVE peg (68 of 68). v2 uses symmetric features.
- GCP v2: 13/13 onsets, 2.45 false alarms per coin-week, calm AUC 0.999, SVB alarm 3 h early.
- BigQuery ML: default v2 stopped after 2 iterations (min_rel_progress 1 %), silently, and that is why it "warned early".
  Max 49 iterations per run (needs warm_start); without L2 the converged batch-GD model diverged (weights about 300).
  scikit-learn (lbfgs) converges deterministically. Lesson: platform defaults decide the model; set them explicitly.
- v3: fixed-weight stress index on both platforms (no fitted weights), the fair comparison baseline.
- v3 stress index: **identical results on both platforms** (164 false alarms, 11/13 onsets, calm AUC 0.995, the same SVB scores).
  The only difference is the threshold, 1.601 vs 1.598: BigQuery APPROX_QUANTILES vs exact numpy quantile. Chosen as the live model.
- ML tooling: BigQuery ML = SQL only, fast, but hidden defaults; Databricks = MLflow run history + UC model registry
  (versions 1-4 kept the failed runs as evidence), which made the investigation traceable.

## 2026-12-05: Live depeg scoring on both platforms

- Contract change: `prob_depeg_60m` renamed to `depeg_score` (an index is not a probability); DDL regenerated for both.
- Parameters table identical on both platforms (exact percentile: BigQuery PERCENTILE_CONT = Spark percentile, threshold 1.5975).
- BigQuery quirk: in UNPIVOT, an alias of an unpivoted column (`abs_dev_bps AS calm_dev`) is silently dropped, giving "Unrecognized name".
- Live-vs-training gaps found on day 1: a partial first hour (volume ratio 200x, so USDT scored 33) and a single bad
  print as the hourly close (EURC/USDC). Fixed with a 24 h volume warm-up and a confirmed close.
- Terraform: the scheduled query embeds the SQL text, so every SQL change needs `terraform apply`. Easy to forget.
- First live episode: EURC weekend discount down to -42 bps. The rule and the index both flagged it from Sat 02:00 UTC. See depeg_model.md.
- Live scoring verified identical: GCP and Databricks both 692 rows; EURC 239 h / max 3.31 / 10 warnings, USDC 239 / 0.89 / 0, USDT 214 / 1.48 / 0.

## 2026-12-05: Decision API (.NET 10) over both platforms

- One API, `?backend=gcp|databricks`; the SQL is written once ({gold}/{silver} placeholders, @params, QUALIFY) and works on both.
  BigQuery via the official SDK + ADC; Databricks via the SQL Statement Execution REST API (no driver).
- Latency (local PC, `/api/signals` = 3 queries): **GCP about 1.4 s; Databricks about 1.7 s warm, 9.6 s from a cold warehouse.**
- Same decision on both (EURC OffPeg + rising index, USDC/USDT Normal), but `identical:false` because the schedules differ
  (GCP :20, Databricks :25 local) and the risk table includes the unfinished hour. The compare endpoint now classifies
  differences as `timing` / `result` / `missing`, so "different data version" is not reported as "different answer".
- Setup friction: Google ADC needs the Cloud-platform consent box ticked; Databricks needs a warehouse id + PAT (user-secrets).
- After restricting the decision view to complete hours: **`identical: true`** on all three stablecoins (same status, score and deviation).
  Warm latency: GCP 524-572 ms, Databricks 879-1,782 ms. Known edge: the rule alert can still come from the current hour, so in the
  :20-:25 window between the two schedules the platforms can briefly disagree; the compare endpoint reports that as `timing`.

## 2026-12-06: Deployed to Cloud Run

- One container (React build in wwwroot + .NET 10 API), alpine, non-root; min 0 / max 1 instance, CPU only during requests.
- Service account `pegwatch-app`: BigQuery dataViewer on silver + gold, jobUser; secrets (Databricks token, CoinGecko key)
  from Secret Manager; `invoker_iam_disabled` for a public link; 60 requests/min per visitor.
- Both backends answer from Cloud Run with identical signals (EURC OffPeg -46.4 bps, index 3.06).
- Bug found only in the cloud: the EUR/USD query compared a DATE column with a TIMESTAMP parameter (BigQuery rejects it), and
  the error was swallowed, so EURC fell into the USD branch (+780 bps). Fixed with CAST(@since AS DATE), EUR-named coins never
  measured against $1, the error now logged, and a regression test. Lesson: never swallow errors silently.

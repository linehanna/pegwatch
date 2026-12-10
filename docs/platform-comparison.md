# Google Cloud vs Databricks: what building PegWatch twice taught me

PegWatch's pipeline (ingestion → bronze → silver → gold → risk rules → depeg model → serving) was built **twice**,
on Google Cloud (BigQuery, Cloud Run, Terraform) and on Databricks Free Edition (Jobs, Lakeflow, Delta, MLflow),
from one shared gold contract. This is the final comparison, written from the running log in
[`comparison-log.md`](comparison-log.md) between 25 November and 6 December 2026. Every number below comes from that log.

**Short answer:** both produced **identical results** (prices, alerts, risk hours and model scores match), so the
choice is not about correctness. It is about **operations**: BigQuery was faster to query, more reliable on schedule
and easier to lock down; Databricks was faster to build on and much better for ML experiments.

## Scorecard

Scores 1–5 for *this* project (small data, free tiers, one developer). The evidence is in the sections below.

| # | Criterion | Google Cloud | Databricks | Deciding evidence |
|---|---|:-:|:-:|---|
| 1 | Cost | 5 | 4 | Both 0 kr; GCP scales to zero everywhere, Databricks Free Edition has fair-use limits |
| 2 | Development time | 3 | 5 | GCP setup ~3.5 h vs Databricks ~0.5 h; no images or IAM plumbing on Databricks |
| 3 | Data freshness & reliability | 5 | 3 | Databricks scheduler silently skipped 24 h; GCP ran every hour |
| 4 | ML workflow | 3 | 5 | MLflow kept every run; BigQuery ML hid defaults that changed the model |
| 5 | Governance & security | 5 | 4 | Dataset-level, read-only service account for the public app; secrets never in code on either |
| 6 | CI/CD and IaC | 4 | 3 | Everything on GCP is Terraform; Databricks jobs created by SDK notebooks |
| 7 | Free-tier limits | 4 | 3 | GCP limits are documented and visible; the Databricks gap had no explanation |
| 8 | Serving an application | 5 | 3 | API: GCP ~0.5 s; Databricks ~0.9–1.8 s warm, ~10 s cold |

## 1. Cost

- **Actual spend: 0 kr on both** (GCP free tier with a budget alert; Databricks Free Edition).
- GCP stays free by design choices, not by luck: exactly the **3 free Cloud Scheduler jobs**, transforms as a BigQuery
  **scheduled query** (uses no scheduler slot), bronze as **external tables** over Cloud Storage (no copy), files
  batch-loaded instead of streaming inserts (which are not free), and Cloud Run with **min 0 instances**.
- A budget alert on GCP **only notifies, it doesn't stop spending**, so the safeguards have to be architectural (max 1 instance, rate limiting, caching).
- At production scale the two price models differ: BigQuery charges per data scanned (partitioning and clustering
  matter), Databricks per compute time (warehouse size and auto-stop matter). This project's data (tens of thousands of
  rows per day) is too small to measure either meaningfully. **Not measured:** cost beyond the free tiers.

## 2. Development time

| Layer | GCP | Databricks |
|---|---|---|
| Setup | ~3.5 h | ~0.5 h |
| Bronze ingestion | ~1 h | ~0.3 h |
| Silver + gold | ~2 h | ~1 h |

- Databricks needed **no container image, registry or IAM plumbing**: notebooks import the shared Python straight from the Git folder, and a serverless notebook is ready in about a second.
- GCP's extra time went to platform plumbing: enabling APIs, installing Terraform in Cloud Shell, creating a service agent by hand, and granting the right role.
- The same `ingest.py` ran unchanged on both; only the sink differed (`gs://` vs `/Volumes/`).
- Databricks friction was smaller but real: two compute types that are easy to mix up (Python failed on a SQL warehouse), sessions that detach, and widgets that moved to a side panel.
- **Caveat:** hours were logged carefully for the pipeline (up to 3 Dec); the ML, API and front-end work was shared across both and is not split by platform.

## 3. Data freshness and reliability

- **Schedules:** GCP ingests at :05 and transforms at :20; Databricks ingests at :10 and transforms at :25, so gold is about 15–20 minutes behind the hour on both.
- **Speed:** a Databricks serverless ingestion run took **7.4 s** end to end; a GCP Cloud Run job had **20–60 s** of cold start (still well within the hour).
- **Incremental loads:** Databricks' Auto Loader reads only new files; BigQuery external tables re-read every file each hour (fine at this size, not at scale).
- **Reliability, the decisive finding:** between 1 Dec 18:10 and 2 Dec 18:10 the Databricks scheduler **did not run for 24 hours**, with no failed or skipped runs listed and no notification. GCP ran every hour in the same period. It was only found by comparing the platforms, which is why both now have a freshness check that **fails the run on purpose** and sends an email.

## 4. ML workflow

The most instructive part of the comparison. The same logistic regression with "no regularisation" gave **different models**:

- **BigQuery ML** silently stopped after **2 iterations** (default: stop at under 1% progress). The under-trained model happened to warn early on SVB, which looked like success. Trained to convergence (max **49 iterations per run**, then `warm_start`), it diverged.
- **scikit-learn on Databricks** trained to convergence and overfitted the 16 positive hours.
- Every run, including the failed ones, stayed in the **MLflow** history and the Unity Catalog model registry (versions 1–4), which made the investigation traceable. BigQuery ML has no run history; I had to compute the calm-hour AUC by hand in SQL.
- The final model is a transparent **stress index** in plain SQL, so it runs **identically on both** (same threshold 1.5975, same 11/13 onsets, calm AUC 0.995).

**Verdict:** BigQuery ML is excellent for a quick, in-place baseline in SQL. For anything you need to defend to a model validation team, Databricks + MLflow is the better tool. On both platforms: **set every hyperparameter explicitly**.

## 5. Governance and security

- **GCP:** the public app runs as its own service account with **read-only access to two datasets** (silver, gold) and permission to run queries, nothing else. Secrets come from Secret Manager at runtime. IAM errors named the exact missing role.
- **Databricks:** secrets in a secret scope, created via the SDK and never in code. Free Edition does not commit notebook outputs to Git, which keeps data out of a public repo.
- **Both:** secrets never appear in the repository or the Terraform state; the API uses `dotnet user-secrets` locally.
- **Not evaluated:** Unity Catalog lineage, Cloud Audit Logs and column-level security. A bank would need all three.

## 6. CI/CD and infrastructure as code

- **GCP:** every resource is Terraform (buckets, datasets, external tables, jobs, schedules, scheduled query, service accounts, secrets, the Cloud Run service). Partial applies resumed safely.
- GCP gotchas: Cloud Run pins the image, so a new build needs `gcloud run jobs update` or `gcloud run deploy`; the scheduled query **embeds the SQL text**, so every SQL change needs `terraform apply`; first deploys need a 3-step order (registry, image, service).
- **Databricks:** started with **SDK setup notebooks** run from a Git folder (quick, but imperative and pulled by hand). Now every job and the pipeline are a **Databricks Asset Bundle**, deployed by GitHub Actions; the existing jobs were bound to it with `databricks bundle deployment bind`. Terraform and bundles end up in the same place, declarative and reviewed in a pull request, but bundles also ship the code, which on GCP is a separate container build.

## 7. Free-tier limits hit

| Platform | Limit | Workaround |
|---|---|---|
| GCP | 24/7 WebSocket on Cloud Run would exceed free compute | e2-micro VM (always free); live ticks go to the browser for now |
| GCP | BigQuery streaming inserts are not free | Files to Cloud Storage, external tables |
| GCP | 3 free Cloud Scheduler jobs | Transforms as a scheduled query instead |
| Databricks | Scheduler skipped ~24 h (cause not confirmed; possibly fair use) | 48 h candle backfill job + freshness alerts |
| Shared | CoinGecko Demo: 365 days of history, 5-minute points only for 24 h | Coinbase hourly candles for 2022–2023 |

## 8. Serving an application (the Decision API)

- One .NET 10 API asks either platform with **the same SQL**; only the table prefix and parameter marker change.
- **Latency** for the decision view (3 queries): **GCP 524–572 ms; Databricks 879–1,782 ms warm, 9.6 s from a cold warehouse.**
- BigQuery uses the official client library and Application Default Credentials; Databricks uses the SQL Statement Execution REST API (no driver), which needs a warehouse id and a personal access token that **expires** (90 days here).
- With both refreshed to the same complete hour, the API's comparison endpoint reports **`identical: true`**. In the 5-minute window between the two schedules, it classifies differences as `timing` rather than as errors.

## Recommendation for a bank that already runs on Google Cloud

1. **Serve and govern on BigQuery.** It was the most reliable on schedule, the fastest to query, and the easiest to lock down per service account and dataset, all managed by Terraform.
2. **Use Databricks where it is strongest: ML development and Python-heavy data engineering**, with MLflow as the system of record for experiments.
3. **Keep one gold contract.** Generating both platforms' tables from one file is what made "identical results" provable and kept the two pipelines honest.
4. **Whatever the platform:** monitor freshness and fail loudly, never swallow errors, and set defaults explicitly. The three most serious problems in this project (the 24-hour gap, the hidden ML defaults and a swallowed query error) were all silent.

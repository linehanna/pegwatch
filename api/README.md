# PegWatch Decision API (.NET)

One read-only API over the gold layer of **either** platform. Every endpoint takes
`?backend=gcp|databricks` (default from `PegWatch:DefaultBackend`), and every response carries
`X-PegWatch-Backend` and `X-Query-Ms` headers, so the platform comparison includes latency.

```
api/
  PegWatch.Api/            ASP.NET Core minimal API (.NET 10)
    Data/                  IGoldStore + BigQuery (official SDK) and Databricks (SQL Statement REST API) stores
    Domain/                DTOs, GoldService (SQL written once), SignalLogic (rule + stress index -> status)
    PegWatch.Api.http      Ready-made requests (VS Code REST Client / Visual Studio)
  PegWatch.Api.Tests/      xUnit tests for SignalLogic and Databricks parsing
```

## Design

- **SQL is written once.** Queries use `{gold}`/`{silver}` placeholders, `@named` parameters and
  `QUALIFY`, which both BigQuery and Databricks SQL accept. Each store only swaps the table prefix
  (and `@` → `:` for Databricks). Times are computed in C# and passed as typed TIMESTAMP parameters,
  so no dialect-specific date functions are needed.
- **No drivers.** BigQuery uses the official `Google.Cloud.BigQuery.V2` client with Application
  Default Credentials. Databricks uses the REST SQL Statement Execution API (a cold serverless
  warehouse returns PENDING, so the store polls for up to 90 s).
- **Decision logic is a pure function** (`SignalLogic.Combine`), unit-tested and identical
  whichever backend supplied the data:

| Status | When |
|---|---|
| `Depeg` | rule DEPEG alert, severity HIGH (confirmed deviation >= 50 bps) |
| `OffPeg` | rule DEPEG alert, MEDIUM (>= 25 bps); the explanation says whether the index is also rising |
| `EarlyWarning` | no rule alert, but the stress index is over its threshold (fast build-up near the peg) |
| `Normal` / `NoData` | nothing flagged / no recent rows |

A rule alert counts as active for 2 hours. The rule watches the **level**; the stress index catches
fast **build-ups** (see `shared/ml/depeg_model.md`, the SVB and EURC-weekend cases).

## Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/signals` | Decision view, one row per stablecoin |
| GET | `/api/compare/signals` | Both backends in parallel: timings, `identical`, `differences` |
| GET | `/api/health` | Data freshness (`ops_freshness`) |
| GET | `/api/assets` | Assets with MiCA status |
| GET | `/api/prices/{assetId}?hours=24` | Minute prices (max 168 h) |
| GET | `/api/risk/latest` | Latest hourly risk row per asset |
| GET | `/api/alerts?hours=24&type=DEPEG` | Alerts (max 720 h) |
| GET | `/api/depeg/latest` | Latest stress-index score per stablecoin |
| GET | `/api/depeg/{assetId}?hours=48` | Score history |
| GET | `/api/market/stablecoins` | Top ~30 stablecoins from CoinGecko (cached 5 min, key server-side) with peg deviation; EUR peg via Riksbank FX from the gold layer |
| POST | `/api/assistant/explain/{assetId}` | AI alert assistant: facts → Gemini (JSON schema) → validated explanation + recommendation; rule-based fallback |
| POST | `/api/assistant/decision` | Human approve/reject → audit log (structured JSON in Cloud Logging) |
| GET | `/api/scenarios` | Game scenarios (SVB 2023, Terra 2022, FTX 2022, EURC weekend 2026) |
| GET | `/api/scenarios/{id}` | Hourly replay: deviation + stress score, same parameters as live scoring |

Errors are RFC 7807 problem details: 400 for bad input, 502 when a platform query fails.

## Run locally

Prerequisites: .NET 10 SDK, Google Cloud CLI.

```powershell
# 1. BigQuery: log in once with your Google account (Application Default Credentials)
gcloud auth application-default login
gcloud auth application-default set-quota-project pegwatch

# 2. Databricks: warehouse id + a personal access token, stored OUTSIDE the repo
cd api\PegWatch.Api
dotnet user-secrets set "Databricks:WarehouseId" "<warehouse id>"
dotnet user-secrets set "Databricks:Token" "<personal access token>"
dotnet user-secrets set "CoinGecko:ApiKey" "<CoinGecko demo key>"   # optional: keyless works, with lower limits
dotnet user-secrets set "Assistant:ApiKey" "<Gemini API key>"        # optional: without it the assistant is rule-based

# 3. Run and test
dotnet run                      # http://localhost:5080
cd ..\PegWatch.Api.Tests
dotnet test
```

Never put the token in `appsettings.json`. User secrets live in your Windows profile, not in the repo.

# PegWatch web (React)

The risk officer's front end for the Decision API (`api/`).

- **Live desk**: one card per stablecoin from `/api/signals`: status, deviation, stress index vs threshold,
  rule vs index. Switch the data platform (GCP BigQuery / Databricks) in the top right; the response time of
  each query is shown. "Compare GCP vs Databricks" asks both platforms at once.
- **Scenarios**: replay real depegs hour by hour (SVB 2023, Terra 2022, FTX 2022 and the EURC weekend that
  PegWatch recorded live). Hold, reduce, exit or buy back; you are graded on the bank's risk limit
  (max 100 bps under water) first and on cost second.
- **How it works**: the model and architecture in one page.

The game rules live in `src/game/engine.ts` as pure functions, tested in `engine.test.ts`.

## Run

```powershell
# terminal 1: the API (see api/README.md for logins)
cd api\PegWatch.Api
dotnet run

# terminal 2: the web app
cd web
npm install
npm run dev        # http://localhost:5173  (/api is proxied to http://localhost:5080)
npm test           # game engine tests
```

Stack: Vite + React 19 + TypeScript, no UI or chart libraries (charts are hand-written SVG).

# PegWatch web (React)

The risk officer's front end for the Decision API (`api/`).

- **Live desk**: one card per stablecoin from `/api/signals`: status, deviation, stress index vs threshold,
  rule vs index. Switch the data platform (GCP BigQuery / Databricks) in the top right; the response time of
  each query is shown. "Compare GCP vs Databricks" asks both platforms at once.
- **Market feed**: the top ~30 stablecoins like a market screener, but centred on the peg: deviation in bps
  (USD coins vs $1, EUR coins vs €1 via Riksbank FX), 1h/24h/7d, volume, market cap and a 7-day sparkline.
  CoinGecko data comes through the API (cached 5 min, key never in the browser); USDT, PYUSD and DAI tick
  live from Coinbase's public WebSocket.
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

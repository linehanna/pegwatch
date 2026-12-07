# PegWatch to-do

Application deadline: **SEB Tech Trainee Programme, 10 January 2027, 23:59 CET**.

## Next session (agreed order)
1. [ ] **GitHub Actions CI**: .NET tests, web build + Vitest on every push; badge in the README (< 1 h).
2. [ ] **CV + cover letter** for the SEB ad (bring the current CV as Word/PDF or text).
3. [ ] If time allows: **AI assistant for alerts**: explains an alert from the real data and proposes an action;
       the risk officer approves or rejects; every decision logged (human in the loop, never acts on its own).

## Before the application
- [ ] **README screenshots** → `docs/img/`: `overview.png`, `market-feed.png`, `scenario.png` (SVB game view or an A debrief),
      `learn.png`. Take them from the live demo (Win+Shift+S → Ctrl+S). Then restore the images in `README.md`
      (search for `TODO screenshots`).
- [x] **Final platform comparison** write-up (`docs/platform-comparison.md`) from `docs/comparison-log.md`.
- [ ] **Demo video**, 2–3 minutes: overview → market feed → SVB scenario → compare platforms.
- [ ] **CV** tailored to the ad (in English) + **cover letter**. Needs the current CV.

## Follow-ups
- [x] **Mon 7 Dec, after 09:00:** check EURC (back to -7.2 bps, Normal; documented) on the Live desk after FX markets reopen. If the -46 bps disappears, the weekend
      "depeg" was the vendor's EUR reference rate → update finding 4 in the README and `shared/ml/depeg_model.md`.
- [ ] Pipeline: one explicit EUR/USD reference with weekend flags for EUR coins (instead of CoinGecko's implicit rate).
- [ ] **Databricks token expires ~5 Mar 2027** (90 days): renew in Databricks → update `dotnet user-secrets` and
      `gcloud secrets versions add databricks-token`, otherwise the Databricks backend of the live demo fails.
- [ ] `.gitattributes` is in place; re-normalise line endings once (`git add --renormalize .`) if the LF/CRLF warnings return.

## Later / nice to have
- [ ] AI assistant that explains alerts (recommends only, never acts; logs every decision).
- [ ] Live WebSocket collector on the free e2-micro VM.
- [ ] ML anomaly model for the 4 missed large payments.

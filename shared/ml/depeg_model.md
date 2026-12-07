# Depeg early-warning model (v1)

Implemented identically in `platforms/gcp/sql/ml/` (BigQuery ML) and
`platforms/databricks/04_train_depeg.py` (scikit-learn + MLflow).

## Why historical data

PegWatch's live data (from 26 Nov 2026) contains no depegs, so the model is trained on
Coinbase HOURLY candles 2022-2023 (`coinbase/candles_hist`), which contain three real episodes:

| Episode | Coin | Lowest hourly low |
|---|---|---|
| May 2022, Terra/LUNA collapse | USDT | $0.941 |
| Nov 2022, FTX collapse | USDT | $0.971 |
| Mar 2023, SVB / USDC depeg | DAI | $0.858 |

## Split

- **Train: 2022** (Terra + FTX, USDT)
- **Test: 2023** (SVB, DAI): a different coin and a different kind of crisis, never seen in training.

## Label

`label = |deviation at the NEXT hourly close| >= 50 bps`

## Features (all from hourly candles, deviation = (close - 1) * 10000 bps)

| Feature | Definition |
|---|---|
| `dev_bps` | deviation at this hour's close |
| `abs_dev_bps` | absolute deviation |
| `dev_change_1h` | dev_bps minus 1 hour earlier |
| `dev_change_6h` | dev_bps minus 6 hours earlier |
| `abs_dev_change_1h` / `_6h` | abs_dev_bps minus 1 / 6 hours earlier (moving away from the peg) |
| `max_abs_dev_24h` | largest absolute deviation in the last 24 hourly closes |
| `range_bps` | (high - low) / close * 10000 within the hour: intra-hour stress |
| `vol_24h_bps` | std dev of hourly log returns over the last 24 hours, in bps |
| `volume_ratio` | this hour's volume / average volume of the previous 168 hours (7 days) |

Windows are row-based (one row per hour). Coinbase skips hours without trades; these pairs
trade every hour, so the effect is negligible.

## Model

Logistic regression with balanced class weights, features standardised, missing values
imputed with the training mean, no regularisation. Chosen because it is simple, explainable
(each feature has one coefficient) and identical on both platforms.

## Evaluation (on 2023)

- Precision, recall, ROC AUC at threshold 0.5
- **Onset recall**: recall only on hours where the coin is still < 50 bps off-peg now but >= 50 bps
  next hour. Without this, a model can look good by just saying "off-peg now -> off-peg next hour".
- Timeline of predicted probability around the SVB weekend (10-13 March 2023)

## Live use

The same features are computed hourly from `fct_price_minute` (close = last price in the hour,
high/low = max/min of the hour's prices, volume = sum). Caveats: USDC and EURC come from
CoinGecko 5-minute points without volume, so `volume_ratio` is missing (imputed) and
`range_bps` is coarser than for Coinbase candles. The model was trained on USD-pegged coins;
using it for EURC assumes depeg dynamics look similar in EUR.

## Threshold rule

`auto_class_weights` / balanced weights inflate probabilities, so 0.5 is not a real 50 %.
The alert threshold is the **99th percentile of the probability on calm (< 50 bps), normal 2022
hours**, i.e. at most 1 % false alarms on training data. Never tuned on 2023.

## Results: BigQuery ML (5 Dec 2026)

| Metric (2023 test set) | Threshold 0.5 | Threshold 0.741 (from 2022) |
|---|---|---|
| Onset hours caught | 13/13 | **8/13** |
| False alarms (calm hours) | 2,970 | **81** |
| False alarms per coin-week | 28.7 | **0.78** |

- Overall ROC AUC 0.998 (inflated by easy "already off-peg" hours); **calm-hour AUC 0.989**
- SVB: the alarm fired at **Sat 11 Mar 00:00 UTC, 3 hours before DAI crossed 50 bps** (03:00, -300 bps),
  and stayed on. One extra alarm on Fri 12:00 (volume spike on the day the SVB news broke).
- Lesson: at 0.5 the model looked perfect (recall 1.0) and was useless (precision 4 %).

## v2: direction-agnostic features (5 Dec 2026)

Model v1 used signed features (`dev_bps`, `dev_change_1h/6h`). In 2022 every depeg was USDT falling
BELOW $1, so the model can learn "only below-peg is dangerous". In 2023, USDT traded ABOVE peg
during SVB (flight to safety), and 11 of the 13 test onsets are that kind. Databricks run 2
(L2, C=1) did exactly this: weights abs_dev +2.8 and dev_bps -2.5 cancel for above-peg moves,
giving overall AUC 0.56 and calm AUC 0.21. Because the label is symmetric (|dev| >= 50), the model
now uses only symmetric features: `abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h,
max_abs_dev_24h, range_bps, vol_24h_bps, volume_ratio`. Signed columns stay in the table for analysis.
Both platforms are retrained with v2.

### Diagnosis confirmed
`positives_above_peg`: 2022 USDT 0 of 16, **2023 USDT 68 of 68**, DAI 1 of 58. Every training depeg was below
peg; every USDT test depeg was above peg.

## Results v2: BigQuery ML (5 Dec 2026)

| 2023 calm hours | v1 (signed), threshold 0.741 | **v2 (symmetric), threshold 0.693** |
|---|---|---|
| Onset hours caught | 8/13 | **13/13** |
| False alarms per coin-week | 0.78 | 2.45 |
| Calm-hour AUC | 0.989 | **0.999** |

- SVB: the alarm still fires at Sat 00:00 UTC, 3 h before DAI crossed 50 bps (the probability rose 0.86, 0.93, 0.90).
- Trade-off: all onsets are caught, at about 2.5 false alarms per coin-week instead of 0.8. A stricter percentile would trade some back.
- Caveat: small samples (2 training onsets, 13 test onsets). Some USDT onsets start from an already
  elevated premium, so they are easier than DAI's jump from 20 to 300 bps.
- Top weights (standardised): abs_dev 0.13, max_abs_dev_24h 0.09, range 0.09, vol_24h 0.08.

## Under-fitting experiment (5 Dec 2026): why GCP v2 "worked"

- The default BigQuery ML v2 model ran **2 iterations** (loss 0.695 -> 0.690, barely below ln 2 = 0.693): it stopped
  because relative progress was < 1 % (`min_rel_progress` = 0.01). Its weights are essentially one gradient step:
  all small and positive, i.e. close to "add up the standardised stress signals".
- Trained to convergence (`02b_train_converged.sql`, early_stop off, 49 iterations + warm_start; the limit is
  < 50 per run) without regularisation, the model **diverged**: loss oscillating 2.6 to 28, weights around 300,
  calm AUC 0.78, about 26 false alarms per coin-week. Same as Databricks run 1: the 16 positive hours are almost separable.
- Conclusion: the good GCP result came from accidental heavy regularisation (stopping after 1 step),
  not a better model. Fully fitted weights overfit; 16 positive hours / 2 onset hours cannot support them.

## v3: fixed-weight stress index (baseline)

Score = mean of the 7 symmetric features, each standardised with its 2022 mean/std. No fitted weights,
so it cannot overfit and is identical on both platforms. Threshold: same 99th-percentile rule on 2022.
Implemented in `platforms/gcp/sql/ml/05_stress_index.sql` and section 5 of `04_train_depeg.py`.

**Test-set honesty:** 2023 has now been looked at several times while the model design was being chosen,
so 2023 numbers are no longer a clean out-of-sample estimate. The true test is forward: live data
from Nov 2026 (false-alarm rate) and any future depeg.

### v3 results: BigQuery (5 Dec 2026)
Threshold 1.601 (2022 rule). 2023 calm hours: **11/13 onsets, 1.58 false alarms per coin-week, calm AUC 0.995**.
SVB: alarm from Fri 21:00 UTC (score 1.69), continuous from Sat 00:00 (3.64, 5.09, 4.49), 3 h before the crossing.

### v3 results: Databricks (5 Dec 2026), matching BigQuery
Threshold 1.598 (exact np.quantile) vs 1.601 (BigQuery APPROX_QUANTILES). Same 164 false alarms (1.58 per coin-week),
11/13 onsets, calm AUC 0.995, and an identical SVB score timeline to 2 decimals.

**Decision: v3 stress index is the live model on both platforms.** Logistic regression is kept in the repo as the
documented, rejected alternative (overfits 16 positive hours; result depends on optimiser defaults).

## Live scoring details (5 Dec 2026)

- **Confirmed close:** of the hour's last two price points, the one closer to the peg. First live run: a single
  CoinGecko bad print at 3 Dec 09:55 (the last 5-minute point of the hour) became the hourly close and made
  EURC/USDC warn. Same idea as the confirmed deviation in risk_rules.md.
- **Volume warm-up:** `volume_ratio` only after >= 24 earlier hours. First live run: USDT scored 33 because the
  first (partial) hour had tiny volume, so the next hour's ratio was huge. Training always had 7 days of history.

## First live episode: EURC weekend discount (5 Dec 2026)

EURC normally sits at -4 to -7 bps vs EUR on weekdays; the weekend of 28-29 Nov it was about -15. On Saturday 5 Dec
it slid from -6 (Fri afternoon) to -13 (midnight UTC), -24 (03:00), -30 to -35 (morning) and -42 bps (16:00).
Cause is open: a real weekend discount (thin liquidity, no redemptions) or a weekend artefact in CoinGecko's EUR
reference (FX markets closed). Both weekends show the same pattern.

| Signal | First hour (UTC) | Hours flagged (by 17:00) |
|---|---|---|
| Rule DEPEG (confirmed dev >= 25 bps) | Sat 02:00 | 15 |
| Stress index v3 (threshold 1.5975) | Sat 02:00 | 9 |

- **No lead time on a slow drift**: the 25 bps rule fired in the same hour, and more consistently.
- The index flickers on a plateau: when the deviation stops moving, the change and volatility features fall back
  and the score drops under the threshold while the coin is still -30 bps off. **The index measures stress
  dynamics, not level.**
- On SVB (a fast jump) it was the other way round: the index warned at 13 bps, 3 h before the rule could fire.
- **Design conclusion:** use both. The rule watches the level; the index catches fast build-ups early.
  The game should show them as two separate signals.
- Live caveat: the newest hour can have only a few CoinGecko points (delivery lag); each hourly rebuild corrects it.

### Update 6 Dec 2026: EURC crossed 50 bps
The slide continued: EURC's hourly average crossed **-50 bps on Sun 6 Dec 11:00 UTC** (low about -53). In the game replay
(`eurc-weekend-2026`) the index first warned at Sat 03:00 and the 25 bps rule at Sat 06:00, i.e. 32 h and 29 h ahead of
the 50 bps level. Honest reading: on a slow drift most of that lead comes from the drift itself, and the rule gives
nearly the same warning. **Test of the cause:** if EURC snaps back towards the peg when FX markets reopen on Monday,
the weekend EUR reference explanation is the likely one.

### Update 6 Dec 2026 evening: two measurements disagree, which points to the reference rate
At the same time on Sunday evening:
- **Pipeline** (CoinGecko's EUR quote for EURC): about **-46 bps** -> OffPeg, index 3.06.
- **Market feed** (CoinGecko's USD price for EURC, $1.0800, divided by Friday's **Riksbank** EUR/USD fixing 1.0801): **-0.9 bps**.

EURC/USD has not moved against Friday's official rate, so the weekend "depeg" is most likely CoinGecko's weekend
EUR/USD reference drifting away from the closed FX market, not EURC itself. Not yet conclusive (Riksbank is a Friday
fixing, and a real EURC move would also show here); the Monday re-open test still decides it.
**Design lesson:** a EUR stablecoin's peg is only as good as the EUR/USD you divide by. The live EURC signal should
use one explicit, documented reference rate (and flag weekends) instead of the data vendor's implicit one.

### Monday 7 Dec 2026: back to normal
EURC at 08:00 UTC: **-7.2 bps, stress index 1.17 (Normal)**, the usual weekday level. The index warnings stopped on Sunday
around 19:00 UTC and did not return once FX markets reopened (Sunday evening UTC). Together with the Sunday cross-check
against the Riksbank rate (-0.9 bps), this supports the conclusion that the weekend "depeg" came from the vendor's weekend EUR
reference, not from EURC. Not proof of mechanism, but two independent measurements agree. The rule and the index did what
they were built to do; the input was wrong. Next step: an explicit EUR/USD reference with weekend flags in the pipeline.

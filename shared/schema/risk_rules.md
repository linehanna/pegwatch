# Risk and alert rules (v1)

Implemented identically in `platforms/gcp/sql/30_risk_alerts.sql` and
`platforms/databricks/03_risk_alerts.sql`. Change both if you change a number here.

## fct_risk_hourly (one row per asset and hour, built from fct_price_minute)

| Column | Rule |
|---|---|
| `avg_peg_dev_bps` | Average peg deviation in the hour (stablecoins only) |
| `max_abs_peg_dev_bps` | Largest absolute peg deviation in the hour |
| `volatility_1h` | Sample std dev of log returns within the hour. Returns use `price_in_peg` for stablecoins, `price_usd` otherwise. Returns across a gap > 10 minutes are ignored |
| `volatility_24h` | Std dev of the same returns over the trailing 24 hours (rolling sums, exact) |
| `volume_usd_1h` | Sum of `volume_usd` (Coinbase assets only) |

### Risk score (0-100)

```
confirmed_dev = max over the hour of min(|dev_t|, |dev_t-1|)   (previous point <= 10 min earlier)
peg_points = 1.5 * confirmed_dev                  (stablecoins; 0 for volatile assets)
vol_ratio  = volatility_1h / volatility_24h
vol_points = clamp((vol_ratio - 1) * 50, 0, 100)  (VOLATILE assets only; normal hour = 0, 2x usual = 50, 3x = 100;
                                                   0 during warm-up: needs >= 1200 returns in the 24h window)
risk_score = round(min(100, max(peg_points, vol_points)))
```

| risk_score | risk_level |
|---|---|
| 0-29 | LOW |
| 30-59 | MEDIUM |
| 60-100 | HIGH |

So a stablecoin is MEDIUM at 20 bps off its peg and HIGH at 40 bps.

**Why volatility does not score for stablecoins** (decided 2026-12-03): a stablecoin's
price barely moves, so tick-size flicker (0.9999 <-> 0.9998) makes the 1h/24h volatility
ratio jump. In v0 this gave USDC risk score 100 in hours where it never left 6 bps of
its peg. For a stablecoin, the risk IS the peg deviation.

**Why a deviation must be confirmed** (decided 2026-12-03): on 3 Dec at 09:55 UTC,
CoinGecko showed USDC at -27.8 bps and EURC at -40 bps for ONE 5-minute point, then both
snapped back to normal (-10 / -14). USDT on Coinbase only moved from -17.6 to -20.8.
Most likely one bad print in CoinGecko's aggregate. A deviation now has to hold for two
consecutive points before it scores or alerts. The raw spike stays visible in
`max_abs_peg_dev_bps`.

**Why a warm-up period** (decided 2026-12-03): the platforms started collecting 25 minutes
apart. In the first 24 hours the volatility baseline is built on a partial window, so two
borderline ETH hours on 27 Nov scored 60-61 (HIGH) on GCP but just under on Databricks.
Every hour after the first day matched exactly. Volatility now only scores once the 24h
window holds >= 1200 returns (~20 hours of minute data).

## fct_alert

| alert_type | Fires when | severity | metric_value | threshold |
|---|---|---|---|---|
| DEPEG | Stablecoins: `confirmed_dev >= 25` in an hour | HIGH if >= 50, else MEDIUM | confirmed deviation (bps) | 25 |
| VOLATILITY | Volatile assets only: `vol_ratio >= 2` in an hour, the hour has >= 11 price points, and the 24h window has >= 1200 returns (warm-up) | HIGH if >= 3, else MEDIUM | vol_ratio (4 decimals) | 2 |

| PAYMENT_ANOMALY | `anomaly_score >= 3` | HIGH if >= 5, else MEDIUM | anomaly_score | 3 |
| MICA_BREACH | Stablecoin payment where the coin's issuer is not MiCA-authorised (dim_asset, from the real ESMA register) OR the provider is not authorised | HIGH | NULL | NULL |

For DEPEG and VOLATILITY, `ts` = start of the hour (UTC); for payment alerts, `ts` = payment time.
`alert_id = sha256("<alert_type>|<asset_id>|<ts as yyyy-MM-ddTHH:mm:ssZ>")` for market alerts and
`sha256("<alert_type>|<payment_id>")` for payment alerts, as lowercase hex, so the same alert has
the same id on both platforms.

## fct_payment (synthetic payments)

```
amount_sek    = amount converted with the Riksbank rate of the payment day (as-of, carried over weekends)
z             = (ln(amount_sek) - mean) / std_dev, over ALL EARLIER payments of the same client
                (needs >= 5 earlier payments, else 0; negative z counts as 0)
anomaly_score = round(z + (3 if sent 00:00-04:59 UTC else 0), 4)
```

The generator plants situations (`planted_label` in silver, not in gold) so alert quality
can be measured: large_amount and night_time should become PAYMENT_ANOMALY, usdt_route
and bad_provider should become MICA_BREACH.

## Freshness check (ops_freshness)

| Data | Stale when the newest data is older than |
|---|---|
| Coinbase candles | 2 hours |
| CoinGecko points | 2 hours |
| Riksbank FX | 4 days (weekends and holidays have no rates) |
| ESMA MiCA register | 8 days |

If anything is stale, the transform run FAILS on purpose (after gold is built),
which triggers a failure email on both platforms.

Known limit: this check runs inside each platform's own scheduler. If the scheduler
itself stops (as Databricks did on 1-2 Dec), the check does not run either. An
independent watchdog on the other platform would close that gap.

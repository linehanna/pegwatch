-- PegWatch risk metrics, alerts and freshness check (BigQuery).
-- Rules: shared/schema/risk_rules.md. Run after 20_gold.sql.

-- ---------------------------------------------------------------------------
-- Hourly risk inputs, computed once (temp table) and used by both risk and alerts
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE hourly_inputs AS
WITH points AS (
  SELECT
    p.asset_id, a.asset_type, p.ts_minute, p.peg_deviation_bps, p.volume_usd,
    LN(CAST(COALESCE(p.price_in_peg, p.price_usd) AS FLOAT64)
       / CAST(LAG(COALESCE(p.price_in_peg, p.price_usd)) OVER w AS FLOAT64)) AS log_ret,
    TIMESTAMP_DIFF(p.ts_minute, LAG(p.ts_minute) OVER w, MINUTE) AS gap_min,
    LAG(p.peg_deviation_bps) OVER w AS prev_dev
  FROM `pegwatch.pegwatch_gold.fct_price_minute` AS p
  JOIN `pegwatch.pegwatch_silver.asset_ref` AS a USING (asset_id)
  WINDOW w AS (PARTITION BY p.asset_id ORDER BY p.ts_minute)
),
hourly AS (
  SELECT
    asset_id, ANY_VALUE(asset_type) AS asset_type,
    TIMESTAMP_TRUNC(ts_minute, HOUR) AS ts_hour,
    COUNT(*) AS n_points,
    AVG(peg_deviation_bps) AS avg_peg_dev_bps,
    MAX(ABS(peg_deviation_bps)) AS max_abs_peg_dev_bps,
    -- Confirmed deviation: this point AND the previous one (<= 10 min earlier) are both off-peg.
    -- A single bad print (e.g. an aggregator glitch) never counts.
    MAX(IF(gap_min <= 10, LEAST(ABS(peg_deviation_bps), ABS(prev_dev)), NULL)) AS confirmed_dev_bps,
    STDDEV_SAMP(IF(gap_min <= 10, log_ret, NULL)) AS volatility_1h,
    COUNTIF(gap_min <= 10 AND log_ret IS NOT NULL) AS n_returns,
    SUM(IF(gap_min <= 10, log_ret, 0)) AS s1,
    SUM(IF(gap_min <= 10, log_ret * log_ret, 0)) AS s2,
    SUM(volume_usd) AS volume_usd_1h
  FROM points
  GROUP BY asset_id, ts_hour
),
rolling AS (
  SELECT
    *,
    SUM(n_returns) OVER w24 AS n24,
    SUM(s1) OVER w24 AS s1_24,
    SUM(s2) OVER w24 AS s2_24
  FROM hourly
  WINDOW w24 AS (PARTITION BY asset_id ORDER BY UNIX_SECONDS(ts_hour) RANGE BETWEEN 82800 PRECEDING AND CURRENT ROW)
),
vol AS (
  SELECT
    *,
    IF(n24 > 1, SQRT(GREATEST((s2_24 - s1_24 * s1_24 / n24) / (n24 - 1), 0)), NULL) AS volatility_24h
  FROM rolling
)
SELECT
  *,
  ROUND(SAFE_DIVIDE(volatility_1h, volatility_24h), 4) AS vol_ratio,
  COALESCE(1.5 * confirmed_dev_bps, 0) AS peg_points,
  -- Volatility only scores for volatile assets (stablecoin tick flicker makes the ratio noisy)
  -- Warm-up: the 24h baseline needs >= 1200 returns (~20 h of minute data) before it is trusted
  IF(asset_type = 'volatile' AND n_returns >= 10 AND n24 >= 1200,
     LEAST(100, GREATEST(0, (SAFE_DIVIDE(volatility_1h, volatility_24h) - 1) * 50)), 0) AS vol_points,
  FORMAT_TIMESTAMP('%Y-%m-%dT%H:%M:%SZ', ts_hour) AS ts_key
FROM vol;

-- ---------------------------------------------------------------------------
-- fct_risk_hourly
-- ---------------------------------------------------------------------------
DELETE FROM `pegwatch.pegwatch_gold.fct_risk_hourly` WHERE TRUE;
INSERT INTO `pegwatch.pegwatch_gold.fct_risk_hourly`
  (asset_id, ts_hour, avg_peg_dev_bps, max_abs_peg_dev_bps, volatility_1h, volatility_24h,
   volume_usd_1h, risk_score, risk_level, platform, computed_at)
SELECT
  asset_id, ts_hour, avg_peg_dev_bps, max_abs_peg_dev_bps, volatility_1h, volatility_24h, volume_usd_1h,
  CAST(ROUND(LEAST(100, GREATEST(peg_points, COALESCE(vol_points, 0)))) AS INT64),
  CASE
    WHEN ROUND(LEAST(100, GREATEST(peg_points, COALESCE(vol_points, 0)))) >= 60 THEN 'HIGH'
    WHEN ROUND(LEAST(100, GREATEST(peg_points, COALESCE(vol_points, 0)))) >= 30 THEN 'MEDIUM'
    ELSE 'LOW'
  END,
  'gcp', CURRENT_TIMESTAMP()
FROM hourly_inputs;

-- ---------------------------------------------------------------------------
-- fct_alert: DEPEG (stablecoins, confirmed deviation) and VOLATILITY (volatile assets)
-- Payment alerts come later, so only these two types are replaced.
-- ---------------------------------------------------------------------------
DELETE FROM `pegwatch.pegwatch_gold.fct_alert` WHERE alert_type IN ('DEPEG', 'VOLATILITY');
INSERT INTO `pegwatch.pegwatch_gold.fct_alert`
  (alert_id, asset_id, payment_id, ts, alert_type, severity, metric_value, threshold, platform, created_at)
SELECT TO_HEX(SHA256(CONCAT('DEPEG|', asset_id, '|', ts_key))), asset_id, CAST(NULL AS STRING), ts_hour, 'DEPEG',
       IF(confirmed_dev_bps >= 50, 'HIGH', 'MEDIUM'), confirmed_dev_bps, 25.0, 'gcp', CURRENT_TIMESTAMP()
FROM hourly_inputs
WHERE asset_type = 'stablecoin' AND confirmed_dev_bps >= 25
UNION ALL
SELECT TO_HEX(SHA256(CONCAT('VOLATILITY|', asset_id, '|', ts_key))), asset_id, CAST(NULL AS STRING), ts_hour, 'VOLATILITY',
       IF(vol_ratio >= 3, 'HIGH', 'MEDIUM'), vol_ratio, 2.0, 'gcp', CURRENT_TIMESTAMP()
FROM hourly_inputs
WHERE asset_type = 'volatile' AND vol_ratio >= 2 AND n_points >= 11 AND n24 >= 1200;

-- ---------------------------------------------------------------------------
-- Freshness: write the status, then FAIL the run if anything is stale
-- (a failed scheduled query sends an email to the transfer owner)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE TABLE `pegwatch.pegwatch_silver.ops_freshness` AS
WITH latest AS (
  SELECT 'coinbase_candles' AS data, MAX(ts_minute) AS newest, 120 AS max_age_minutes
  FROM `pegwatch.pegwatch_gold.fct_price_minute` WHERE source = 'coinbase'
  UNION ALL
  SELECT 'coingecko_points', MAX(ts_minute), 120
  FROM `pegwatch.pegwatch_gold.fct_price_minute` WHERE source = 'coingecko'
  UNION ALL
  SELECT 'riksbank_fx', TIMESTAMP(MAX(rate_date)), 4 * 24 * 60
  FROM `pegwatch.pegwatch_gold.fct_fx_daily`
  UNION ALL
  SELECT 'esma_mica', MAX(fetched_at), 8 * 24 * 60
  FROM `pegwatch.pegwatch_silver.mica_emt_latest`
)
SELECT
  data, newest, max_age_minutes,
  TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), newest, MINUTE) AS age_minutes,
  newest IS NULL OR TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), newest, MINUTE) > max_age_minutes AS is_stale,
  'gcp' AS platform,
  CURRENT_TIMESTAMP() AS checked_at
FROM latest;

SELECT IF(
  (SELECT COUNT(*) FROM `pegwatch.pegwatch_silver.ops_freshness` WHERE is_stale) > 0,
  ERROR((SELECT CONCAT('STALE DATA: ', STRING_AGG(CONCAT(data, ' age ', CAST(age_minutes AS STRING), ' min'), ', '))
         FROM `pegwatch.pegwatch_silver.ops_freshness` WHERE is_stale)),
  'all data fresh'
) AS freshness;

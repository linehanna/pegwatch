-- ---------------------------------------------------------------------------
-- fct_depeg_prediction: hourly early warning (stress index v3) for stablecoins.
-- Same features as shared/ml/depeg_model.md, built from fct_price_minute:
-- close = last price_in_peg in the hour, high/low = max/min, volume = sum of volume_usd.
-- Only complete hours. Parameters: pegwatch_silver.depeg_index_params (ml/06_index_params.sql).
-- Runs before 30_risk_alerts.sql, whose freshness check may stop the script on purpose.
-- ---------------------------------------------------------------------------
DELETE FROM `pegwatch.pegwatch_gold.fct_depeg_prediction` WHERE TRUE;
INSERT INTO `pegwatch.pegwatch_gold.fct_depeg_prediction`
  (asset_id, ts, depeg_score, predicted_depeg, threshold, model_name, model_version, platform, predicted_at)
WITH hourly AS (
  SELECT
    asset_id,
    TIMESTAMP_TRUNC(ts_minute, HOUR) AS ts_hour,
    ARRAY_AGG(CAST(price_in_peg AS FLOAT64) ORDER BY ts_minute DESC LIMIT 1)[OFFSET(0)] AS close,
    MAX(CAST(price_in_peg AS FLOAT64)) AS high,
    MIN(CAST(price_in_peg AS FLOAT64)) AS low,
    SUM(CAST(volume_usd AS FLOAT64)) AS volume
  FROM `pegwatch.pegwatch_gold.fct_price_minute`
  WHERE price_in_peg IS NOT NULL
    AND ts_minute < TIMESTAMP_TRUNC(CURRENT_TIMESTAMP(), HOUR)
  GROUP BY 1, 2
),
base AS (
  SELECT
    asset_id, ts_hour, volume,
    (close - 1) * 10000 AS dev_bps,
    ABS(close - 1) * 10000 AS abs_dev,
    (high - low) / close * 10000 AS range_bps,
    LN(close / LAG(close) OVER w) AS ret
  FROM hourly
  WINDOW w AS (PARTITION BY asset_id ORDER BY ts_hour)
),
features AS (
  SELECT
    asset_id, ts_hour,
    abs_dev AS abs_dev_bps,
    abs_dev - LAG(abs_dev, 1) OVER w AS abs_dev_change_1h,
    abs_dev - LAG(abs_dev, 6) OVER w AS abs_dev_change_6h,
    MAX(abs_dev) OVER w24 AS max_abs_dev_24h,
    range_bps,
    STDDEV_SAMP(ret) OVER w24 * 10000 AS vol_24h_bps,
    SAFE_DIVIDE(volume, AVG(volume) OVER w7d) AS volume_ratio
  FROM base
  WINDOW w AS (PARTITION BY asset_id ORDER BY ts_hour),
         w24 AS (PARTITION BY asset_id ORDER BY ts_hour ROWS BETWEEN 23 PRECEDING AND CURRENT ROW),
         w7d AS (PARTITION BY asset_id ORDER BY ts_hour ROWS BETWEEN 168 PRECEDING AND 1 PRECEDING)
),
scored AS (
  SELECT
    asset_id, ts_hour,
    SUM(SAFE_DIVIDE(value - mean, std)) / 7 AS score,   -- missing feature = 0
    ANY_VALUE(threshold) AS threshold,
    ANY_VALUE(model_name) AS model_name,
    ANY_VALUE(model_version) AS model_version
  FROM features UNPIVOT (value FOR feature IN (abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h, range_bps, vol_24h_bps, volume_ratio))
  JOIN `pegwatch.pegwatch_silver.depeg_index_params` USING (feature)
  GROUP BY asset_id, ts_hour
)
SELECT
  asset_id,
  TIMESTAMP_ADD(ts_hour, INTERVAL 1 HOUR) AS ts,
  ROUND(score, 6) AS depeg_score,
  score >= threshold AS predicted_depeg,
  ROUND(threshold, 6) AS threshold,
  model_name, model_version,
  'gcp' AS platform,
  CURRENT_TIMESTAMP() AS predicted_at
FROM scored;

-- Persist the v3 stress-index parameters (2022 mean/std per feature + threshold). Run ONCE.
-- Read every hour by 28_depeg_prediction.sql. Exact PERCENTILE_CONT (not APPROX_QUANTILES)
-- so the threshold is identical to Databricks (numpy/Spark percentile, linear interpolation).

CREATE OR REPLACE TABLE `pegwatch.pegwatch_silver.depeg_index_params` AS
WITH train AS (
  SELECT product, ts_hour, label, abs_dev_bps < 50 AS is_calm, abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h, range_bps, vol_24h_bps, volume_ratio
  FROM `pegwatch.pegwatch_silver.depeg_training`
  WHERE year = 2022
),
stats AS (
  SELECT feature, AVG(value) AS mean, STDDEV_SAMP(value) AS std
  FROM train UNPIVOT (value FOR feature IN (abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h, range_bps, vol_24h_bps, volume_ratio))
  GROUP BY feature
),
scored AS (
  SELECT product, ts_hour, ANY_VALUE(label) AS label, ANY_VALUE(is_calm) AS is_calm,
         SUM(SAFE_DIVIDE(value - mean, std)) / 7 AS score   -- missing feature = 0
  FROM train UNPIVOT (value FOR feature IN (abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h, range_bps, vol_24h_bps, volume_ratio))
  JOIN stats USING (feature)
  GROUP BY product, ts_hour
),
thr AS (
  SELECT DISTINCT PERCENTILE_CONT(score, 0.99) OVER () AS threshold
  FROM scored
  WHERE is_calm AND NOT label
)
SELECT 'stress_index' AS model_name, 'v3' AS model_version, feature, mean, std, threshold,
       CURRENT_TIMESTAMP() AS created_at
FROM stats CROSS JOIN thr;

SELECT feature, ROUND(mean, 4) AS mean, ROUND(std, 4) AS std, ROUND(threshold, 4) AS threshold
FROM `pegwatch.pegwatch_silver.depeg_index_params` ORDER BY feature;

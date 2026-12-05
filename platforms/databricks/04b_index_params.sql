-- Databricks notebook source
-- MAGIC %md
-- MAGIC # 04b Stress-index parameters (v3)
-- MAGIC Port of `platforms/gcp/sql/ml/06_index_params.sql`. Run ONCE after `04_train_depeg` (needs `depeg_training`).
-- MAGIC `percentile` is exact with linear interpolation, same as BigQuery `PERCENTILE_CONT`.

-- COMMAND ----------

CREATE OR REPLACE TABLE workspace.pegwatch_silver.depeg_index_params AS
WITH train AS (
  SELECT product, ts_hour, label, abs_dev_bps AS calm_dev, abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h, range_bps, vol_24h_bps, volume_ratio
  FROM workspace.pegwatch_silver.depeg_training
  WHERE year = 2022
),
stats AS (
  SELECT feature, avg(value) AS mean, stddev_samp(value) AS std
  FROM train UNPIVOT (value FOR feature IN (abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h, range_bps, vol_24h_bps, volume_ratio))
  GROUP BY feature
),
scored AS (
  SELECT product, ts_hour, any_value(label) AS label, any_value(calm_dev) AS calm_dev,
         sum(try_divide(value - mean, std)) / 7 AS score   -- missing feature = 0
  FROM train UNPIVOT (value FOR feature IN (abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h, range_bps, vol_24h_bps, volume_ratio))
  JOIN stats USING (feature)
  GROUP BY product, ts_hour
),
thr AS (
  SELECT percentile(score, 0.99) AS threshold
  FROM scored
  WHERE calm_dev < 50 AND NOT label
)
SELECT 'stress_index' AS model_name, 'v3' AS model_version, feature, mean, std, threshold,
       current_timestamp() AS created_at
FROM stats CROSS JOIN thr;

-- COMMAND ----------

SELECT feature, round(mean, 4) AS mean, round(std, 4) AS std, round(threshold, 4) AS threshold
FROM workspace.pegwatch_silver.depeg_index_params ORDER BY feature;

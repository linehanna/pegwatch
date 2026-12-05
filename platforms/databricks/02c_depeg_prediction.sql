-- Databricks notebook source
-- MAGIC %md
-- MAGIC # Depeg early warning (stress index v3), hourly
-- MAGIC Port of `platforms/gcp/sql/28_depeg_prediction.sql`. Definitions: `shared/ml/depeg_model.md`.
-- MAGIC Parameters: `workspace.pegwatch_silver.depeg_index_params` (from `04b_index_params`).

-- COMMAND ----------

SET TIME ZONE 'UTC';

-- COMMAND ----------

DELETE FROM workspace.pegwatch_gold.fct_depeg_prediction;

-- COMMAND ----------

INSERT INTO workspace.pegwatch_gold.fct_depeg_prediction
  (asset_id, ts, depeg_score, predicted_depeg, threshold, model_name, model_version, platform, predicted_at)
WITH hourly AS (
  SELECT
    asset_id,
    date_trunc('HOUR', ts_minute) AS ts_hour,
    slice(transform(sort_array(collect_list(struct(ts_minute, CAST(price_in_peg AS DOUBLE) AS price)), false),
                    x -> x.price), 1, 2) AS last2,
    max(CAST(price_in_peg AS DOUBLE)) AS high,
    min(CAST(price_in_peg AS DOUBLE)) AS low,
    sum(CAST(volume_usd AS DOUBLE)) AS volume
  FROM workspace.pegwatch_gold.fct_price_minute
  WHERE price_in_peg IS NOT NULL
    AND ts_minute < date_trunc('HOUR', current_timestamp())
  GROUP BY 1, 2
),
confirmed AS (
  -- Confirmed close: of the hour's last two points, take the one closer to the peg (ignores single bad prints)
  SELECT asset_id, ts_hour, high, low, volume,
    CASE WHEN size(last2) = 2 AND abs(last2[1] - 1) < abs(last2[0] - 1) THEN last2[1] ELSE last2[0] END AS close
  FROM hourly
),
base AS (
  SELECT
    asset_id, ts_hour, volume,
    abs(close - 1) * 10000 AS abs_dev,
    (high - low) / close * 10000 AS range_bps,
    ln(close / lag(close) OVER w) AS ret
  FROM confirmed
  WINDOW w AS (PARTITION BY asset_id ORDER BY ts_hour)
),
features AS (
  SELECT
    asset_id, ts_hour,
    abs_dev AS abs_dev_bps,
    abs_dev - lag(abs_dev, 1) OVER w AS abs_dev_change_1h,
    abs_dev - lag(abs_dev, 6) OVER w AS abs_dev_change_6h,
    max(abs_dev) OVER w24 AS max_abs_dev_24h,
    range_bps,
    stddev_samp(ret) OVER w24 * 10000 AS vol_24h_bps,
    -- Warm-up: the volume baseline needs >= 24 earlier hours
    CASE WHEN count(volume) OVER w7d >= 24 THEN try_divide(volume, avg(volume) OVER w7d) END AS volume_ratio
  FROM base
  WINDOW w AS (PARTITION BY asset_id ORDER BY ts_hour),
         w24 AS (PARTITION BY asset_id ORDER BY ts_hour ROWS BETWEEN 23 PRECEDING AND CURRENT ROW),
         w7d AS (PARTITION BY asset_id ORDER BY ts_hour ROWS BETWEEN 168 PRECEDING AND 1 PRECEDING)
),
scored AS (
  SELECT
    asset_id, ts_hour,
    sum(try_divide(value - mean, std)) / 7 AS score,   -- missing feature = 0
    any_value(threshold) AS threshold,
    any_value(model_name) AS model_name,
    any_value(model_version) AS model_version
  FROM features UNPIVOT (value FOR feature IN (abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h, range_bps, vol_24h_bps, volume_ratio))
  JOIN workspace.pegwatch_silver.depeg_index_params USING (feature)
  GROUP BY asset_id, ts_hour
)
SELECT
  asset_id,
  timestampadd(HOUR, 1, ts_hour) AS ts,
  round(score, 6) AS depeg_score,
  score >= threshold AS predicted_depeg,
  round(threshold, 6) AS threshold,
  model_name, model_version,
  'databricks' AS platform,
  current_timestamp() AS predicted_at
FROM scored;

-- COMMAND ----------

SELECT asset_id, count(*) AS hours, round(max(depeg_score), 2) AS max_score,
       count_if(predicted_depeg) AS warnings, max(ts) AS latest
FROM workspace.pegwatch_gold.fct_depeg_prediction GROUP BY asset_id ORDER BY asset_id;

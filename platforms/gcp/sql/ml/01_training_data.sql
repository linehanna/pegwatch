-- Depeg model training data from 2022-2023 hourly candles. Run ONCE (not hourly).
-- Persisted as a table, because bronze files are deleted after 90 days.
-- Definitions: shared/ml/depeg_model.md

CREATE OR REPLACE TABLE `pegwatch.pegwatch_silver.depeg_training` AS
WITH candles AS (
  SELECT
    JSON_VALUE(b.params, '$.product') AS product,
    TIMESTAMP_SECONDS(CAST(JSON_VALUE(x, '$[0]') AS INT64)) AS ts_hour,
    CAST(JSON_VALUE(x, '$[1]') AS FLOAT64) AS low,
    CAST(JSON_VALUE(x, '$[2]') AS FLOAT64) AS high,
    CAST(JSON_VALUE(x, '$[4]') AS FLOAT64) AS close,
    CAST(JSON_VALUE(x, '$[5]') AS FLOAT64) AS volume,
    b.fetched_at
  FROM `pegwatch.pegwatch_bronze.coinbase_candles_hist` AS b
  CROSS JOIN UNNEST(JSON_QUERY_ARRAY(b.payload)) AS x
  WHERE b.status_code = 200
  QUALIFY ROW_NUMBER() OVER (PARTITION BY product, ts_hour ORDER BY b.fetched_at DESC) = 1
),
base AS (
  SELECT
    product, ts_hour, volume,
    (close - 1) * 10000 AS dev_bps,
    ABS(close - 1) * 10000 AS abs_dev,
    (high - low) / close * 10000 AS range_bps,
    LN(close / LAG(close) OVER w) AS ret
  FROM candles
  WINDOW w AS (PARTITION BY product ORDER BY ts_hour)
),
features AS (
  SELECT
    product, ts_hour,
    dev_bps,
    ABS(dev_bps) AS abs_dev_bps,
    dev_bps - LAG(dev_bps, 1) OVER w AS dev_change_1h,
    dev_bps - LAG(dev_bps, 6) OVER w AS dev_change_6h,
    abs_dev - LAG(abs_dev, 1) OVER w AS abs_dev_change_1h,   -- symmetric: moving away from the peg
    abs_dev - LAG(abs_dev, 6) OVER w AS abs_dev_change_6h,
    MAX(ABS(dev_bps)) OVER w24 AS max_abs_dev_24h,
    range_bps,
    STDDEV_SAMP(ret) OVER w24 * 10000 AS vol_24h_bps,
    SAFE_DIVIDE(volume, AVG(volume) OVER w7d) AS volume_ratio,
    ABS(LEAD(dev_bps) OVER w) >= 50 AS label,
    EXTRACT(YEAR FROM ts_hour) AS year
  FROM base
  WINDOW w AS (PARTITION BY product ORDER BY ts_hour),
         w24 AS (PARTITION BY product ORDER BY ts_hour ROWS BETWEEN 23 PRECEDING AND CURRENT ROW),
         w7d AS (PARTITION BY product ORDER BY ts_hour ROWS BETWEEN 168 PRECEDING AND 1 PRECEDING)
)
SELECT *
FROM features
WHERE label IS NOT NULL AND dev_change_6h IS NOT NULL;

-- How many positive hours per split?
SELECT year, product, COUNT(*) AS hours, COUNTIF(label) AS depeg_next_hour,
       COUNTIF(label AND abs_dev_bps < 50) AS onset_hours,
       COUNTIF(label AND dev_bps > 0) AS positives_above_peg
FROM `pegwatch.pegwatch_silver.depeg_training`
GROUP BY 1, 2 ORDER BY 1, 2;

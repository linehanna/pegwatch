-- Databricks notebook source
-- MAGIC %md
-- MAGIC # Risk metrics, alerts and freshness check (Databricks)
-- MAGIC Port of `platforms/gcp/sql/30_risk_alerts.sql`. Rules: `shared/schema/risk_rules.md`.
-- MAGIC The last cell FAILS the run on purpose if data is stale, which triggers the job's failure email.

-- COMMAND ----------

-- Same time zone as BigQuery, so hours and alert ids match across platforms
SET TIME ZONE 'UTC';

-- COMMAND ----------

CREATE OR REPLACE TEMPORARY VIEW hourly_inputs AS
WITH points AS (
  SELECT
    p.asset_id, a.asset_type, p.ts_minute, p.peg_deviation_bps, p.volume_usd,
    ln(CAST(coalesce(p.price_in_peg, p.price_usd) AS DOUBLE)
       / CAST(lag(coalesce(p.price_in_peg, p.price_usd)) OVER w AS DOUBLE)) AS log_ret,
    timestampdiff(MINUTE, lag(p.ts_minute) OVER w, p.ts_minute) AS gap_min,
    lag(p.peg_deviation_bps) OVER w AS prev_dev
  FROM workspace.pegwatch_gold.fct_price_minute AS p
  JOIN workspace.pegwatch_silver.asset_ref AS a USING (asset_id)
  WINDOW w AS (PARTITION BY p.asset_id ORDER BY p.ts_minute)
),
hourly AS (
  SELECT
    asset_id, first(asset_type) AS asset_type,
    date_trunc('HOUR', ts_minute) AS ts_hour,
    count(*) AS n_points,
    avg(peg_deviation_bps) AS avg_peg_dev_bps,
    max(abs(peg_deviation_bps)) AS max_abs_peg_dev_bps,
    -- Confirmed deviation: this point AND the previous one (<= 10 min earlier) are both off-peg
    max(IF(gap_min <= 10, least(abs(peg_deviation_bps), abs(prev_dev)), NULL)) AS confirmed_dev_bps,
    stddev_samp(IF(gap_min <= 10, log_ret, NULL)) AS volatility_1h,
    count_if(gap_min <= 10 AND log_ret IS NOT NULL) AS n_returns,
    sum(IF(gap_min <= 10, log_ret, 0)) AS s1,
    sum(IF(gap_min <= 10, log_ret * log_ret, 0)) AS s2,
    sum(volume_usd) AS volume_usd_1h
  FROM points
  GROUP BY asset_id, date_trunc('HOUR', ts_minute)
),
rolling AS (
  SELECT
    *,
    sum(n_returns) OVER w24 AS n24,
    sum(s1) OVER w24 AS s1_24,
    sum(s2) OVER w24 AS s2_24
  FROM hourly
  WINDOW w24 AS (PARTITION BY asset_id ORDER BY unix_seconds(ts_hour) RANGE BETWEEN 82800 PRECEDING AND CURRENT ROW)
),
vol AS (
  SELECT
    *,
    IF(n24 > 1, sqrt(greatest((s2_24 - s1_24 * s1_24 / n24) / (n24 - 1), 0)), NULL) AS volatility_24h
  FROM rolling
)
SELECT
  *,
  round(try_divide(volatility_1h, volatility_24h), 4) AS vol_ratio,
  coalesce(1.5 * confirmed_dev_bps, 0) AS peg_points,
  -- Warm-up: the 24h baseline needs >= 1200 returns (~20 h of minute data) before it is trusted
  IF(asset_type = 'volatile' AND n_returns >= 10 AND n24 >= 1200,
     least(100, greatest(0, (try_divide(volatility_1h, volatility_24h) - 1) * 50)), 0) AS vol_points,
  date_format(ts_hour, "yyyy-MM-dd'T'HH:mm:ss'Z'") AS ts_key
FROM vol;

-- COMMAND ----------

DELETE FROM workspace.pegwatch_gold.fct_risk_hourly;

INSERT INTO workspace.pegwatch_gold.fct_risk_hourly
  (asset_id, ts_hour, avg_peg_dev_bps, max_abs_peg_dev_bps, volatility_1h, volatility_24h,
   volume_usd_1h, risk_score, risk_level, platform, computed_at)
SELECT
  asset_id, ts_hour, avg_peg_dev_bps, max_abs_peg_dev_bps, volatility_1h, volatility_24h,
  CAST(volume_usd_1h AS DECIMAL(38,9)),
  CAST(round(least(100, greatest(peg_points, coalesce(vol_points, 0)))) AS BIGINT),
  CASE
    WHEN round(least(100, greatest(peg_points, coalesce(vol_points, 0)))) >= 60 THEN 'HIGH'
    WHEN round(least(100, greatest(peg_points, coalesce(vol_points, 0)))) >= 30 THEN 'MEDIUM'
    ELSE 'LOW'
  END,
  'databricks', current_timestamp()
FROM hourly_inputs;

-- COMMAND ----------

DELETE FROM workspace.pegwatch_gold.fct_alert WHERE alert_type IN ('DEPEG', 'VOLATILITY');

INSERT INTO workspace.pegwatch_gold.fct_alert
  (alert_id, asset_id, payment_id, ts, alert_type, severity, metric_value, threshold, platform, created_at)
SELECT sha2(concat('DEPEG|', asset_id, '|', ts_key), 256), asset_id, CAST(NULL AS STRING), ts_hour, 'DEPEG',
       IF(confirmed_dev_bps >= 50, 'HIGH', 'MEDIUM'), confirmed_dev_bps, 25.0, 'databricks', current_timestamp()
FROM hourly_inputs
WHERE asset_type = 'stablecoin' AND confirmed_dev_bps >= 25
UNION ALL
SELECT sha2(concat('VOLATILITY|', asset_id, '|', ts_key), 256), asset_id, CAST(NULL AS STRING), ts_hour, 'VOLATILITY',
       IF(vol_ratio >= 3, 'HIGH', 'MEDIUM'), vol_ratio, 2.0, 'databricks', current_timestamp()
FROM hourly_inputs
WHERE asset_type = 'volatile' AND vol_ratio >= 2 AND n_points >= 11 AND n24 >= 1200;

-- COMMAND ----------

CREATE OR REPLACE TABLE workspace.pegwatch_silver.ops_freshness AS
WITH latest AS (
  SELECT 'coinbase_candles' AS data, max(ts_minute) AS newest, 120 AS max_age_minutes
  FROM workspace.pegwatch_gold.fct_price_minute WHERE source = 'coinbase'
  UNION ALL
  SELECT 'coingecko_points', max(ts_minute), 120
  FROM workspace.pegwatch_gold.fct_price_minute WHERE source = 'coingecko'
  UNION ALL
  SELECT 'riksbank_fx', CAST(max(rate_date) AS TIMESTAMP), 4 * 24 * 60
  FROM workspace.pegwatch_gold.fct_fx_daily
  UNION ALL
  SELECT 'esma_mica', max(fetched_at), 8 * 24 * 60
  FROM workspace.pegwatch_silver.mica_emt_latest
)
SELECT
  data, newest, max_age_minutes,
  timestampdiff(MINUTE, newest, current_timestamp()) AS age_minutes,
  newest IS NULL OR timestampdiff(MINUTE, newest, current_timestamp()) > max_age_minutes AS is_stale,
  'databricks' AS platform,
  current_timestamp() AS checked_at
FROM latest;

-- COMMAND ----------

SELECT * FROM workspace.pegwatch_silver.ops_freshness;

-- COMMAND ----------

-- Fails the run on purpose if anything is stale -> job failure email
SELECT CASE
  WHEN (SELECT count(*) FROM workspace.pegwatch_silver.ops_freshness WHERE is_stale) > 0
  THEN raise_error((SELECT concat('STALE DATA: ', array_join(collect_list(concat(data, ' age ', age_minutes, ' min')), ', '))
                    FROM workspace.pegwatch_silver.ops_freshness WHERE is_stale))
  ELSE 'all data fresh'
END AS freshness;

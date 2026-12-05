-- v3 baseline: fixed-weight STRESS INDEX (no fitted weights, so it cannot overfit 16 positive hours).
-- score = average of the 7 symmetric features, each standardised with its 2022 mean/std (missing -> 0).
-- Threshold and evaluation exactly as 04_threshold.sql. Definitions: shared/ml/depeg_model.md

CREATE TEMP TABLE stats AS
SELECT
  AVG(abs_dev_bps) AS m1, STDDEV(abs_dev_bps) AS s1,
  AVG(abs_dev_change_1h) AS m2, STDDEV(abs_dev_change_1h) AS s2,
  AVG(abs_dev_change_6h) AS m3, STDDEV(abs_dev_change_6h) AS s3,
  AVG(max_abs_dev_24h) AS m4, STDDEV(max_abs_dev_24h) AS s4,
  AVG(range_bps) AS m5, STDDEV(range_bps) AS s5,
  AVG(vol_24h_bps) AS m6, STDDEV(vol_24h_bps) AS s6,
  AVG(volume_ratio) AS m7, STDDEV(volume_ratio) AS s7
FROM `pegwatch.pegwatch_silver.depeg_training`
WHERE year = 2022;

CREATE TEMP TABLE scored AS
SELECT
  t.product, t.ts_hour, t.year, t.abs_dev_bps, t.label,
  ( COALESCE(SAFE_DIVIDE(t.abs_dev_bps - m1, s1), 0)
  + COALESCE(SAFE_DIVIDE(t.abs_dev_change_1h - m2, s2), 0)
  + COALESCE(SAFE_DIVIDE(t.abs_dev_change_6h - m3, s3), 0)
  + COALESCE(SAFE_DIVIDE(t.max_abs_dev_24h - m4, s4), 0)
  + COALESCE(SAFE_DIVIDE(t.range_bps - m5, s5), 0)
  + COALESCE(SAFE_DIVIDE(t.vol_24h_bps - m6, s6), 0)
  + COALESCE(SAFE_DIVIDE(t.volume_ratio - m7, s7), 0) ) / 7 AS score
FROM `pegwatch.pegwatch_silver.depeg_training` AS t
CROSS JOIN stats;

CREATE TEMP TABLE thr AS
SELECT APPROX_QUANTILES(score, 1000)[OFFSET(990)] AS threshold
FROM scored
WHERE year = 2022 AND abs_dev_bps < 50 AND NOT label;

SELECT
  ROUND(ANY_VALUE(threshold), 3) AS threshold,
  COUNTIF(abs_dev_bps < 50 AND label) AS onset_positives,
  COUNTIF(abs_dev_bps < 50 AND label AND score >= threshold) AS onset_caught,
  COUNTIF(abs_dev_bps < 50 AND NOT label AND score >= threshold) AS false_alarms,
  ROUND(COUNTIF(abs_dev_bps < 50 AND NOT label AND score >= threshold)
        / (COUNTIF(abs_dev_bps < 50) / 168), 2) AS false_alarms_per_coin_week
FROM scored CROSS JOIN thr
WHERE year = 2023;

WITH calm AS (
  SELECT label, RANK() OVER (ORDER BY score) AS r
  FROM scored WHERE year = 2023 AND abs_dev_bps < 50
)
SELECT ROUND((SUM(IF(label, r, 0)) - COUNTIF(label) * (COUNTIF(label) + 1) / 2)
             / (COUNTIF(label) * COUNTIF(NOT label)), 3) AS calm_hour_auc
FROM calm;

SELECT FORMAT_TIMESTAMP('%a %d %H:00', ts_hour) AS hour_utc, ROUND(abs_dev_bps) AS abs_dev_bps,
       label AS depeg_next_hour, ROUND(score, 2) AS score, score >= threshold AS alarm
FROM scored CROSS JOIN thr
WHERE product = 'DAI-USD' AND ts_hour BETWEEN '2023-03-10 12:00:00' AND '2023-03-11 04:00:00'
ORDER BY ts_hour;

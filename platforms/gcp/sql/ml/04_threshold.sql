-- Choose the alert threshold on 2022 (TRAINING) data only, then test it on 2023.
-- Why: auto_class_weights makes probabilities larger, so 0.5 is not a real 50 % and gives
-- far too many alarms. Tuning the threshold on 2023 would leak the test set.
-- "Calm hours" = hours where the coin is still < 50 bps off-peg (the hours where a warning matters).

CREATE TEMP TABLE scored AS
SELECT
  t.product, t.ts_hour, t.year, t.abs_dev_bps, t.label,
  (SELECT prob FROM UNNEST(p.predicted_label_probs) WHERE label) AS prob
FROM ML.PREDICT(MODEL `pegwatch.pegwatch_silver.depeg_lr`,
                (SELECT * FROM `pegwatch.pegwatch_silver.depeg_training`)) AS p
JOIN `pegwatch.pegwatch_silver.depeg_training` AS t USING (product, ts_hour);

-- Threshold = 99th percentile of the probability on calm, normal 2022 hours
-- (that is, at most 1 % false alarms on 2022 calm hours)
CREATE TEMP TABLE thr AS
SELECT APPROX_QUANTILES(prob, 1000)[OFFSET(990)] AS threshold
FROM scored
WHERE year = 2022 AND abs_dev_bps < 50 AND NOT label;

-- 2023 calm hours: the old 0.5 threshold vs the threshold chosen on 2022
SELECT
  ROUND(th, 3) AS threshold,
  COUNTIF(abs_dev_bps < 50) AS calm_hours,
  COUNTIF(abs_dev_bps < 50 AND label) AS onset_positives,
  COUNTIF(abs_dev_bps < 50 AND label AND prob >= th) AS onset_caught,
  COUNTIF(abs_dev_bps < 50 AND NOT label AND prob >= th) AS false_alarms,
  ROUND(COUNTIF(abs_dev_bps < 50 AND NOT label AND prob >= th)
        / (COUNTIF(abs_dev_bps < 50) / 168), 2) AS false_alarms_per_coin_week
FROM scored
CROSS JOIN thr
CROSS JOIN UNNEST([0.5, thr.threshold]) AS th
WHERE year = 2023
GROUP BY th
ORDER BY th;

-- Calm-hour ROC AUC (Mann-Whitney): can the model rank onset hours above normal hours?
-- This is the honest AUC; the overall 0.998 is mostly easy "already off-peg" hours.
WITH calm AS (
  SELECT label, RANK() OVER (ORDER BY prob) AS r
  FROM scored
  WHERE year = 2023 AND abs_dev_bps < 50
)
SELECT
  ROUND((SUM(IF(label, r, 0)) - COUNTIF(label) * (COUNTIF(label) + 1) / 2)
        / (COUNTIF(label) * COUNTIF(NOT label)), 3) AS calm_hour_auc
FROM calm;

-- SVB night with the new threshold: when would PegWatch have raised the alarm?
SELECT FORMAT_TIMESTAMP('%a %d %H:00', ts_hour) AS hour_utc, ROUND(abs_dev_bps) AS abs_dev_bps,
       label AS depeg_next_hour, ROUND(prob, 3) AS prob, prob >= threshold AS alarm
FROM scored CROSS JOIN thr
WHERE product = 'DAI-USD' AND ts_hour BETWEEN '2023-03-10 12:00:00' AND '2023-03-11 04:00:00'
ORDER BY ts_hour;

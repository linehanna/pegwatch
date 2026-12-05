-- Evaluate on 2023 (SVB / DAI), never seen in training. Definitions: shared/ml/depeg_model.md

CREATE TEMP TABLE scored AS
SELECT
  t.product, t.ts_hour, t.abs_dev_bps, t.label,
  (SELECT prob FROM UNNEST(p.predicted_label_probs) WHERE label) AS prob
FROM ML.PREDICT(
  MODEL `pegwatch.pegwatch_silver.depeg_lr`,
  (SELECT * FROM `pegwatch.pegwatch_silver.depeg_training` WHERE year = 2023)
) AS p
JOIN `pegwatch.pegwatch_silver.depeg_training` AS t USING (product, ts_hour);

-- Overall and onset metrics at threshold 0.5
SELECT
  COUNT(*) AS hours,
  COUNTIF(label) AS positives,
  COUNTIF(prob >= 0.5 AND label) AS true_pos,
  COUNTIF(prob >= 0.5 AND NOT label) AS false_pos,
  ROUND(SAFE_DIVIDE(COUNTIF(prob >= 0.5 AND label), COUNTIF(prob >= 0.5)), 3) AS precision,
  ROUND(SAFE_DIVIDE(COUNTIF(prob >= 0.5 AND label), COUNTIF(label)), 3) AS recall,
  COUNTIF(label AND abs_dev_bps < 50) AS onset_positives,
  COUNTIF(label AND abs_dev_bps < 50 AND prob >= 0.5) AS onset_caught
FROM scored;

-- ROC AUC from BigQuery ML
SELECT ROUND(roc_auc, 3) AS roc_auc
FROM ML.EVALUATE(MODEL `pegwatch.pegwatch_silver.depeg_lr`,
                 (SELECT * FROM `pegwatch.pegwatch_silver.depeg_training` WHERE year = 2023));

-- SVB weekend timeline for DAI
SELECT FORMAT_TIMESTAMP('%a %d %H:00', ts_hour) AS hour_utc, ROUND(abs_dev_bps) AS abs_dev_bps,
       label AS depeg_next_hour, ROUND(prob, 3) AS prob
FROM scored
WHERE product = 'DAI-USD' AND ts_hour BETWEEN '2023-03-10 12:00:00' AND '2023-03-12 06:00:00'
ORDER BY ts_hour;

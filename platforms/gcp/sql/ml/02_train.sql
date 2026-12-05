-- Train the depeg model on 2022 with BigQuery ML. Definitions: shared/ml/depeg_model.md
-- BigQuery ML standardises numeric features and imputes NULLs with the mean automatically.

CREATE OR REPLACE MODEL `pegwatch.pegwatch_silver.depeg_lr`
OPTIONS (
  model_type = 'LOGISTIC_REG',
  input_label_cols = ['label'],
  auto_class_weights = TRUE,
  data_split_method = 'NO_SPLIT',
  l2_reg = 0
) AS
-- v2: only direction-agnostic features. A depeg is |deviation| >= 50 bps in EITHER direction;
-- signed features let the model learn "only below-peg is dangerous" from 2022 (USDT fell),
-- which does not generalise to 2023 (USDT traded ABOVE peg during SVB).
SELECT abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h,
       range_bps, vol_24h_bps, volume_ratio, label
FROM `pegwatch.pegwatch_silver.depeg_training`
WHERE year = 2022;

-- Coefficients (standardised features: bigger = more influence)
SELECT processed_input AS feature, ROUND(weight, 3) AS weight
FROM ML.WEIGHTS(MODEL `pegwatch.pegwatch_silver.depeg_lr`, STRUCT(true AS standardize))
ORDER BY ABS(weight) DESC;

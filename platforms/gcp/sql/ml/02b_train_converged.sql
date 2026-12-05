-- EXPERIMENT: is BigQuery ML's early warning an effect of under-fitting?
-- Same as 02_train.sql, but forced to train to convergence (like scikit-learn).
-- Defaults: early_stop=TRUE, min_rel_progress=0.01, max_iterations=20 -> stops early, soft weights.
-- Separate model name, so depeg_lr (v2) is kept.
-- Evaluate: sed 's/depeg_lr`/depeg_lr_converged`/g' platforms/gcp/sql/ml/04_threshold.sql | bq query --use_legacy_sql=false

CREATE OR REPLACE MODEL `pegwatch.pegwatch_silver.depeg_lr_converged`
OPTIONS (
  model_type = 'LOGISTIC_REG',
  input_label_cols = ['label'],
  auto_class_weights = TRUE,
  data_split_method = 'NO_SPLIT',
  l2_reg = 0,
  optimize_strategy = 'BATCH_GRADIENT_DESCENT',
  early_stop = FALSE,
  max_iterations = 49   -- BigQuery ML limit per run is < 50
) AS
SELECT abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h,
       range_bps, vol_24h_bps, volume_ratio, label
FROM `pegwatch.pegwatch_silver.depeg_training`
WHERE year = 2022;

-- Second run continues from the first (warm_start): about 98 iterations in total
CREATE OR REPLACE MODEL `pegwatch.pegwatch_silver.depeg_lr_converged`
OPTIONS (
  model_type = 'LOGISTIC_REG',
  input_label_cols = ['label'],
  auto_class_weights = TRUE,
  data_split_method = 'NO_SPLIT',
  l2_reg = 0,
  optimize_strategy = 'BATCH_GRADIENT_DESCENT',
  early_stop = FALSE,
  max_iterations = 49,
  warm_start = TRUE
) AS
SELECT abs_dev_bps, abs_dev_change_1h, abs_dev_change_6h, max_abs_dev_24h,
       range_bps, vol_24h_bps, volume_ratio, label
FROM `pegwatch.pegwatch_silver.depeg_training`
WHERE year = 2022;

SELECT processed_input AS feature, ROUND(weight, 3) AS weight
FROM ML.WEIGHTS(MODEL `pegwatch.pegwatch_silver.depeg_lr_converged`, STRUCT(true AS standardize))
ORDER BY ABS(weight) DESC;

-- Loss per iteration: the converged model (last run) vs the default v2 model
SELECT 'converged' AS model, iteration, ROUND(loss, 4) AS loss FROM ML.TRAINING_INFO(MODEL `pegwatch.pegwatch_silver.depeg_lr_converged`) WHERE iteration >= 44
UNION ALL
SELECT 'default_v2', iteration, ROUND(loss, 4) FROM ML.TRAINING_INFO(MODEL `pegwatch.pegwatch_silver.depeg_lr`)
ORDER BY model, iteration;

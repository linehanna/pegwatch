-- Databricks notebook source
-- MAGIC %md
-- MAGIC # Payments gold (Databricks)
-- MAGIC Port of `platforms/gcp/sql/25_payments.sql`: dim_client, fct_payment, PAYMENT_ANOMALY and MICA_BREACH alerts.
-- MAGIC Rules: `shared/schema/risk_rules.md`. ALL PAYMENT DATA IS FICTIONAL.

-- COMMAND ----------

SET TIME ZONE 'UTC';

-- COMMAND ----------

INSERT OVERWRITE workspace.pegwatch_gold.dim_client
SELECT client_id, company_name, country, segment, is_synthetic, 'databricks'
FROM workspace.pegwatch_silver.clients;

-- COMMAND ----------

CREATE OR REPLACE TEMPORARY VIEW payments_scored AS
WITH fx_days AS (
  SELECT explode(sequence((SELECT min(to_date(ts)) FROM workspace.pegwatch_silver.payments), current_date(), INTERVAL 1 DAY)) AS day
),
fx_pivot AS (
  SELECT rate_date,
         CAST(max(CASE WHEN currency_pair = 'USDSEK' THEN rate END) AS DECIMAL(18,9)) AS usdsek,
         CAST(max(CASE WHEN currency_pair = 'EURSEK' THEN rate END) AS DECIMAL(18,9)) AS eursek
  FROM workspace.pegwatch_silver.fx_daily
  GROUP BY rate_date
),
fx_asof AS (
  SELECT d.day,
         coalesce(last_value(f.usdsek, true) OVER w, first_value(f.usdsek, true) OVER all_days) AS usdsek,
         coalesce(last_value(f.eursek, true) OVER w, first_value(f.eursek, true) OVER all_days) AS eursek
  FROM fx_days AS d
  LEFT JOIN fx_pivot AS f ON f.rate_date = d.day
  WINDOW w AS (ORDER BY d.day ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW),
         all_days AS (ORDER BY d.day ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
),
with_sek AS (
  SELECT
    p.*,
    CAST(round(CASE p.currency
                 WHEN 'SEK' THEN CAST(p.amount AS DECIMAL(20,2))
                 WHEN 'EUR' THEN CAST(p.amount AS DECIMAL(20,2)) * fx.eursek
                 WHEN 'USD' THEN CAST(p.amount AS DECIMAL(20,2)) * fx.usdsek
               END, 2) AS DECIMAL(38,9)) AS amount_sek
  FROM workspace.pegwatch_silver.payments AS p
  LEFT JOIN fx_asof AS fx ON fx.day = to_date(p.ts)
),
history AS (
  SELECT
    *,
    ln(CAST(amount_sek AS DOUBLE)) AS ln_amt,
    avg(ln(CAST(amount_sek AS DOUBLE))) OVER h AS hist_mean,
    stddev_samp(ln(CAST(amount_sek AS DOUBLE))) OVER h AS hist_sd,
    count(*) OVER h AS hist_n
  FROM with_sek
  WINDOW h AS (PARTITION BY client_id ORDER BY ts, payment_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
)
SELECT
  *,
  round(
    greatest(IF(hist_n >= 5 AND hist_sd > 0, (ln_amt - hist_mean) / hist_sd, 0), 0)
    + IF(hour(ts) < 5, 3, 0),
  4) AS anomaly_score
FROM history;

-- COMMAND ----------

INSERT OVERWRITE workspace.pegwatch_gold.fct_payment
SELECT payment_id, client_id, ts, amount, currency, amount_sek, rail, asset_id, provider,
       provider_mica_authorised, anomaly_score, is_synthetic, 'databricks'
FROM payments_scored;

-- COMMAND ----------

DELETE FROM workspace.pegwatch_gold.fct_alert WHERE alert_type IN ('PAYMENT_ANOMALY', 'MICA_BREACH');

INSERT INTO workspace.pegwatch_gold.fct_alert
  (alert_id, asset_id, payment_id, ts, alert_type, severity, metric_value, threshold, platform, created_at)
SELECT sha2(concat('PAYMENT_ANOMALY|', payment_id), 256), asset_id, payment_id, ts, 'PAYMENT_ANOMALY',
       IF(anomaly_score >= 5, 'HIGH', 'MEDIUM'), anomaly_score, 3.0, 'databricks', current_timestamp()
FROM payments_scored
WHERE anomaly_score >= 3
UNION ALL
SELECT sha2(concat('MICA_BREACH|', p.payment_id), 256), p.asset_id, p.payment_id, p.ts, 'MICA_BREACH',
       'HIGH', CAST(NULL AS DOUBLE), CAST(NULL AS DOUBLE), 'databricks', current_timestamp()
FROM payments_scored AS p
LEFT JOIN workspace.pegwatch_gold.dim_asset AS a USING (asset_id)
WHERE p.rail = 'STABLECOIN'
  AND (a.mica_authorised = FALSE OR p.provider_mica_authorised = FALSE);

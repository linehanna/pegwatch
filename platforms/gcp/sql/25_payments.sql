-- PegWatch payments gold (BigQuery): dim_client, fct_payment, PAYMENT_ANOMALY and MICA_BREACH alerts.
-- Rules: shared/schema/risk_rules.md. Run after 20_gold.sql (needs dim_asset) and before 30_risk_alerts.sql.

DELETE FROM `pegwatch.pegwatch_gold.dim_client` WHERE TRUE;
INSERT INTO `pegwatch.pegwatch_gold.dim_client` (client_id, company_name, country, segment, is_synthetic, platform)
SELECT client_id, company_name, country, segment, is_synthetic, 'gcp'
FROM `pegwatch.pegwatch_silver.clients`;

-- ---------------------------------------------------------------------------
-- Payments with SEK amount and anomaly score (temp table, used twice below)
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE payments_scored AS
WITH fx_days AS (
  SELECT d AS day
  FROM UNNEST(GENERATE_DATE_ARRAY(
    (SELECT MIN(DATE(ts)) FROM `pegwatch.pegwatch_silver.payments`), CURRENT_DATE())) AS d
),
fx_pivot AS (
  SELECT rate_date,
         MAX(IF(currency_pair = 'USDSEK', rate, NULL)) AS usdsek,
         MAX(IF(currency_pair = 'EURSEK', rate, NULL)) AS eursek
  FROM `pegwatch.pegwatch_silver.fx_daily`
  GROUP BY rate_date
),
fx_asof AS (
  SELECT d.day,
         COALESCE(LAST_VALUE(f.usdsek IGNORE NULLS) OVER w, FIRST_VALUE(f.usdsek IGNORE NULLS) OVER all_days) AS usdsek,
         COALESCE(LAST_VALUE(f.eursek IGNORE NULLS) OVER w, FIRST_VALUE(f.eursek IGNORE NULLS) OVER all_days) AS eursek
  FROM fx_days AS d
  LEFT JOIN fx_pivot AS f ON f.rate_date = d.day
  WINDOW w AS (ORDER BY d.day ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW),
         all_days AS (ORDER BY d.day ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
),
with_sek AS (
  SELECT
    p.*,
    ROUND(CASE p.currency
            WHEN 'SEK' THEN p.amount
            WHEN 'EUR' THEN p.amount * fx.eursek
            WHEN 'USD' THEN p.amount * fx.usdsek
          END, 2) AS amount_sek
  FROM `pegwatch.pegwatch_silver.payments` AS p
  LEFT JOIN fx_asof AS fx ON fx.day = DATE(p.ts)
),
history AS (
  SELECT
    *,
    LN(CAST(amount_sek AS FLOAT64)) AS ln_amt,
    AVG(LN(CAST(amount_sek AS FLOAT64))) OVER h AS hist_mean,
    STDDEV_SAMP(LN(CAST(amount_sek AS FLOAT64))) OVER h AS hist_sd,
    COUNT(*) OVER h AS hist_n
  FROM with_sek
  WINDOW h AS (PARTITION BY client_id ORDER BY ts, payment_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
)
SELECT
  *,
  ROUND(
    GREATEST(IF(hist_n >= 5 AND hist_sd > 0, (ln_amt - hist_mean) / hist_sd, 0), 0)
    + IF(EXTRACT(HOUR FROM ts) < 5, 3, 0),
  4) AS anomaly_score
FROM history;

DELETE FROM `pegwatch.pegwatch_gold.fct_payment` WHERE TRUE;
INSERT INTO `pegwatch.pegwatch_gold.fct_payment`
  (payment_id, client_id, ts, amount, currency, amount_sek, rail, asset_id, provider,
   provider_mica_authorised, anomaly_score, is_synthetic, platform)
SELECT payment_id, client_id, ts, amount, currency, amount_sek, rail, asset_id, provider,
       provider_mica_authorised, anomaly_score, is_synthetic, 'gcp'
FROM payments_scored;

-- ---------------------------------------------------------------------------
-- Payment alerts
-- ---------------------------------------------------------------------------
DELETE FROM `pegwatch.pegwatch_gold.fct_alert` WHERE alert_type IN ('PAYMENT_ANOMALY', 'MICA_BREACH');
INSERT INTO `pegwatch.pegwatch_gold.fct_alert`
  (alert_id, asset_id, payment_id, ts, alert_type, severity, metric_value, threshold, platform, created_at)
SELECT TO_HEX(SHA256(CONCAT('PAYMENT_ANOMALY|', payment_id))), asset_id, payment_id, ts, 'PAYMENT_ANOMALY',
       IF(anomaly_score >= 5, 'HIGH', 'MEDIUM'), anomaly_score, 3.0, 'gcp', CURRENT_TIMESTAMP()
FROM payments_scored
WHERE anomaly_score >= 3
UNION ALL
SELECT TO_HEX(SHA256(CONCAT('MICA_BREACH|', p.payment_id))), p.asset_id, p.payment_id, p.ts, 'MICA_BREACH',
       'HIGH', CAST(NULL AS FLOAT64), CAST(NULL AS FLOAT64), 'gcp', CURRENT_TIMESTAMP()
FROM payments_scored AS p
LEFT JOIN `pegwatch.pegwatch_gold.dim_asset` AS a USING (asset_id)
WHERE p.rail = 'STABLECOIN'
  AND (a.mica_authorised = FALSE OR p.provider_mica_authorised = FALSE);

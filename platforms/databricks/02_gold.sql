-- Databricks notebook source
-- MAGIC %md
-- MAGIC # Gold: prices, FX and assets (Databricks)
-- MAGIC Port of `platforms/gcp/sql/20_gold.sql`. Fills the contract tables in `workspace.pegwatch_gold`
-- MAGIC from the silver tables the pipeline builds. Full refresh with INSERT OVERWRITE (keeps the contract schema).
-- MAGIC
-- MAGIC Decimal note: prices are cast to DECIMAL(19,9) and FX rates to DECIMAL(18,9) before multiplying,
-- MAGIC so the product fits Spark's 38-digit limit without losing the 9 decimals the contract stores.

-- COMMAND ----------

-- Same time zone as BigQuery, so days and hours mean the same on both platforms
SET TIME ZONE 'UTC';

-- COMMAND ----------

INSERT OVERWRITE workspace.pegwatch_gold.fct_fx_daily
SELECT rate_date, currency_pair, rate, 'riksbank', 'databricks'
FROM workspace.pegwatch_silver.fx_daily;

-- COMMAND ----------

-- dim_asset, with MiCA status from the latest EMT register (v1: issuer name found in register)
INSERT OVERWRITE workspace.pegwatch_gold.dim_asset
SELECT
  a.asset_id, a.symbol, a.name, a.asset_type, a.peg_currency, a.issuer,
  CASE WHEN a.asset_type = 'stablecoin' THEN instr(lower(m.csv_text), lower(a.issuer)) > 0 END,
  CASE WHEN a.asset_type = 'stablecoin' THEN m.fetched_at END,
  'databricks', current_timestamp()
FROM workspace.pegwatch_silver.asset_ref AS a
LEFT JOIN workspace.pegwatch_silver.mica_emt_latest AS m ON TRUE;

-- COMMAND ----------

-- fct_price_minute (same rules as BigQuery: Coinbase close, CoinGecko for USDC/EURC, as-of FX, EUR peg direct)
INSERT OVERWRITE workspace.pegwatch_gold.fct_price_minute
WITH prices AS (
  SELECT asset_id, ts_minute,
         CAST(close AS DECIMAL(19,9)) AS price_usd, CAST(NULL AS DECIMAL(19,9)) AS price_eur,
         CAST(CAST(volume AS DECIMAL(19,9)) * CAST(close AS DECIMAL(19,9)) AS DECIMAL(38,9)) AS volume_usd,
         'coinbase' AS source, last_fetched_at AS ingested_at
  FROM workspace.pegwatch_silver.candles_1m
  UNION ALL
  SELECT p.asset_id, date_trunc('MINUTE', p.ts),
         CAST(p.price_usd AS DECIMAL(19,9)), CAST(p.price_eur AS DECIMAL(19,9)),
         CAST(NULL AS DECIMAL(38,9)), 'coingecko', p.fetched_at
  FROM workspace.pegwatch_silver.coingecko_points AS p
  JOIN workspace.pegwatch_silver.asset_ref AS a USING (asset_id)
  WHERE p.dataset = 'market_chart_range' AND a.coinbase_product IS NULL
),
prices_dedup AS (
  SELECT * FROM prices
  QUALIFY row_number() OVER (PARTITION BY asset_id, ts_minute ORDER BY ingested_at DESC) = 1
),
fx_days AS (
  SELECT explode(sequence((SELECT min(to_date(ts_minute)) FROM prices_dedup), current_date(), INTERVAL 1 DAY)) AS day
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
enriched AS (
  SELECT
    p.asset_id, p.ts_minute, p.volume_usd, p.source, p.ingested_at, a.peg_currency,
    CAST(coalesce(p.price_usd, p.price_eur * fx.eursek / fx.usdsek) AS DECIMAL(38,9)) AS price_usd,
    CAST(coalesce(p.price_usd * fx.usdsek, p.price_eur * fx.eursek) AS DECIMAL(38,9)) AS price_sek,
    CAST(CASE a.peg_currency
           WHEN 'USD' THEN p.price_usd
           WHEN 'EUR' THEN coalesce(p.price_eur, p.price_usd * fx.usdsek / fx.eursek)
         END AS DECIMAL(38,9)) AS price_in_peg
  FROM prices_dedup AS p
  JOIN workspace.pegwatch_silver.asset_ref AS a USING (asset_id)
  LEFT JOIN fx_asof AS fx ON fx.day = to_date(p.ts_minute)
)
SELECT asset_id, ts_minute, price_usd, price_sek, price_in_peg,
       CAST((price_in_peg - 1) * 10000 AS DOUBLE) AS peg_deviation_bps,
       volume_usd, source, 'databricks', ingested_at
FROM enriched;

-- COMMAND ----------

SELECT asset_id, count(*) AS points,
       round(avg(peg_deviation_bps), 1) AS avg_bps,
       round(min(peg_deviation_bps), 1) AS min_bps,
       round(max(peg_deviation_bps), 1) AS max_bps
FROM workspace.pegwatch_gold.fct_price_minute
GROUP BY asset_id ORDER BY asset_id

-- PegWatch silver layer (BigQuery)
-- Rebuilds every silver table from bronze. Idempotent: safe to run as often as you like.
-- Run:  bq query --use_legacy_sql=false < platforms/gcp/sql/10_silver.sql

-- ---------------------------------------------------------------------------
-- Reference: tracked assets (mirror of shared/pegwatch_shared/assets.py)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE TABLE `pegwatch.pegwatch_silver.asset_ref` AS
SELECT * FROM UNNEST([
  STRUCT('usdc' AS asset_id, 'USDC' AS symbol, 'USD Coin' AS name, 'stablecoin' AS asset_type,
         'USD' AS peg_currency, 'Circle' AS issuer, 'usd-coin' AS coingecko_id, CAST(NULL AS STRING) AS coinbase_product),
  ('usdt', 'USDT', 'Tether',    'stablecoin', 'USD', 'Tether', 'tether',    'USDT-USD'),
  ('eurc', 'EURC', 'Euro Coin', 'stablecoin', 'EUR', 'Circle', 'euro-coin', NULL),  -- Coinbase EURC-USD is illiquid
  ('btc',  'BTC',  'Bitcoin',   'volatile',   NULL,  NULL,     'bitcoin',   'BTC-USD'),
  ('eth',  'ETH',  'Ethereum',  'volatile',   NULL,  NULL,     'ethereum',  'ETH-USD')
]);

-- ---------------------------------------------------------------------------
-- Coinbase 1-minute candles, deduplicated.
-- Hourly runs fetch 65 minutes, so each minute arrives 1-2 times. Keep the
-- most recently fetched version (the earlier one may be an unfinished minute).
-- Coinbase candle format: [time, low, high, open, close, volume]
-- ---------------------------------------------------------------------------
CREATE OR REPLACE TABLE `pegwatch.pegwatch_silver.candles_1m`
PARTITION BY DATE(ts_minute)
CLUSTER BY asset_id
AS
WITH exploded AS (
  SELECT
    JSON_VALUE(b.params, '$.product') AS product_id,
    b.fetched_at,
    c
  FROM `pegwatch.pegwatch_bronze.coinbase_candles` AS b
  CROSS JOIN UNNEST(JSON_QUERY_ARRAY(b.payload)) AS c
  WHERE b.status_code = 200
),
parsed AS (
  SELECT
    product_id,
    TIMESTAMP_SECONDS(CAST(JSON_VALUE(c, '$[0]') AS INT64)) AS ts_minute,
    SAFE_CAST(JSON_VALUE(c, '$[3]') AS NUMERIC) AS open,
    SAFE_CAST(JSON_VALUE(c, '$[2]') AS NUMERIC) AS high,
    SAFE_CAST(JSON_VALUE(c, '$[1]') AS NUMERIC) AS low,
    SAFE_CAST(JSON_VALUE(c, '$[4]') AS NUMERIC) AS close,
    SAFE_CAST(JSON_VALUE(c, '$[5]') AS NUMERIC) AS volume,
    fetched_at
  FROM exploded
)
SELECT a.asset_id, p.product_id, p.ts_minute, p.open, p.high, p.low, p.close, p.volume,
       p.fetched_at AS last_fetched_at
FROM parsed AS p
JOIN `pegwatch.pegwatch_silver.asset_ref` AS a ON a.coinbase_product = p.product_id
WHERE p.close IS NOT NULL
QUALIFY ROW_NUMBER() OVER (PARTITION BY p.product_id, p.ts_minute ORDER BY p.fetched_at DESC) = 1;

-- ---------------------------------------------------------------------------
-- CoinGecko price points from both endpoints, deduplicated.
-- market_chart_range: payload.prices = [[ms, price], ...]  (5-minute points)
-- simple_price:       payload = {"<coin id>": {"usd": .., "eur": .., "last_updated_at": ..}}
-- ---------------------------------------------------------------------------
CREATE OR REPLACE TABLE `pegwatch.pegwatch_silver.coingecko_points`
PARTITION BY DATE(ts)
CLUSTER BY asset_id
AS
WITH chart AS (
  SELECT
    a.asset_id,
    TIMESTAMP_MILLIS(CAST(JSON_VALUE(pt, '$[0]') AS INT64)) AS ts,
    -- vs_currency tells which currency the chart was quoted in (usd or eur)
    IF(LOWER(JSON_VALUE(b.params, '$.vs_currency')) = 'eur', NULL, SAFE_CAST(JSON_VALUE(pt, '$[1]') AS NUMERIC)) AS price_usd,
    IF(LOWER(JSON_VALUE(b.params, '$.vs_currency')) = 'eur', SAFE_CAST(JSON_VALUE(pt, '$[1]') AS NUMERIC), NULL) AS price_eur,
    'market_chart_range' AS dataset,
    b.fetched_at
  FROM `pegwatch.pegwatch_bronze.coingecko_market_chart` AS b
  CROSS JOIN UNNEST(JSON_QUERY_ARRAY(b.payload, '$.prices')) AS pt
  JOIN `pegwatch.pegwatch_silver.asset_ref` AS a
    ON a.coingecko_id = REGEXP_EXTRACT(b.endpoint, r'/coins/([^/]+)/')
  WHERE b.status_code = 200
),
snapshot AS (
  SELECT
    a.asset_id,
    TIMESTAMP_SECONDS(CAST(JSON_VALUE(b.payload[a.coingecko_id], '$.last_updated_at') AS INT64)) AS ts,
    SAFE_CAST(JSON_VALUE(b.payload[a.coingecko_id], '$.usd') AS NUMERIC) AS price_usd,
    SAFE_CAST(JSON_VALUE(b.payload[a.coingecko_id], '$.eur') AS NUMERIC) AS price_eur,
    'simple_price' AS dataset,
    b.fetched_at
  FROM `pegwatch.pegwatch_bronze.coingecko_simple_price` AS b
  CROSS JOIN `pegwatch.pegwatch_silver.asset_ref` AS a
  WHERE b.status_code = 200
)
SELECT * FROM (SELECT * FROM chart UNION ALL SELECT * FROM snapshot)
WHERE ts IS NOT NULL AND COALESCE(price_usd, price_eur) IS NOT NULL
QUALIFY ROW_NUMBER() OVER (
  PARTITION BY asset_id, dataset, ts, price_usd IS NULL ORDER BY fetched_at DESC) = 1;

-- ---------------------------------------------------------------------------
-- Riksbank FX, one row per pair and banking day
-- payload = {"date": "2026-11-26", "value": 10.20729}
-- ---------------------------------------------------------------------------
CREATE OR REPLACE TABLE `pegwatch.pegwatch_silver.fx_daily` AS
SELECT
  JSON_VALUE(params, '$.pair') AS currency_pair,
  DATE(JSON_VALUE(payload, '$.date')) AS rate_date,
  SAFE_CAST(JSON_VALUE(payload, '$.value') AS NUMERIC) AS rate,
  fetched_at
FROM `pegwatch.pegwatch_bronze.riksbank_fx_latest`
WHERE status_code = 200 AND JSON_VALUE(payload, '$.value') IS NOT NULL
QUALIFY ROW_NUMBER() OVER (PARTITION BY currency_pair, rate_date ORDER BY fetched_at DESC) = 1;

-- ---------------------------------------------------------------------------
-- MiCA: latest EMT register snapshot (raw CSV text) for issuer checks
-- ---------------------------------------------------------------------------
CREATE OR REPLACE TABLE `pegwatch.pegwatch_silver.mica_emt_latest` AS
SELECT JSON_VALUE(payload) AS csv_text, endpoint, fetched_at
FROM `pegwatch.pegwatch_bronze.esma_mica_emt`
WHERE status_code = 200
QUALIFY ROW_NUMBER() OVER (ORDER BY fetched_at DESC) = 1;

-- ---------------------------------------------------------------------------
-- Synthetic clients (latest generator output) and payments (one row per payment_id)
-- ALL DATA IS FICTIONAL. planted_label = what the generator planted (for evaluation only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE TABLE `pegwatch.pegwatch_silver.clients` AS
WITH latest AS (
  SELECT payload, fetched_at
  FROM `pegwatch.pegwatch_bronze.synthetic_clients`
  WHERE status_code = 200
  QUALIFY ROW_NUMBER() OVER (ORDER BY fetched_at DESC) = 1
)
SELECT
  JSON_VALUE(c, '$.client_id') AS client_id,
  JSON_VALUE(c, '$.company_name') AS company_name,
  JSON_VALUE(c, '$.country') AS country,
  JSON_VALUE(c, '$.segment') AS segment,
  CAST(JSON_VALUE(c, '$.is_synthetic') AS BOOL) AS is_synthetic
FROM latest CROSS JOIN UNNEST(JSON_QUERY_ARRAY(latest.payload)) AS c;

CREATE OR REPLACE TABLE `pegwatch.pegwatch_silver.payments`
PARTITION BY DATE(ts)
CLUSTER BY client_id
AS
SELECT
  JSON_VALUE(p, '$.payment_id') AS payment_id,
  JSON_VALUE(p, '$.client_id') AS client_id,
  TIMESTAMP(JSON_VALUE(p, '$.ts')) AS ts,
  CAST(JSON_VALUE(p, '$.amount') AS NUMERIC) AS amount,
  JSON_VALUE(p, '$.currency') AS currency,
  JSON_VALUE(p, '$.rail') AS rail,
  JSON_VALUE(p, '$.asset_id') AS asset_id,
  JSON_VALUE(p, '$.provider') AS provider,
  CAST(JSON_VALUE(p, '$.provider_mica_authorised') AS BOOL) AS provider_mica_authorised,
  CAST(JSON_VALUE(p, '$.is_synthetic') AS BOOL) AS is_synthetic,
  JSON_VALUE(p, '$._label') AS planted_label,
  b.fetched_at
FROM `pegwatch.pegwatch_bronze.synthetic_payments` AS b
CROSS JOIN UNNEST(JSON_QUERY_ARRAY(b.payload)) AS p
WHERE b.status_code = 200
QUALIFY ROW_NUMBER() OVER (PARTITION BY payment_id ORDER BY b.fetched_at DESC) = 1;

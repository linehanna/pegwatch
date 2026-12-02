-- PegWatch gold layer (BigQuery): price, FX and asset tables.
-- Fills the tables defined in shared/schema/gold_contract.yaml. Run after 10_silver.sql.
-- Full refresh each run (DELETE + INSERT keeps the contract's partitioning and column types).

DECLARE run_ts TIMESTAMP DEFAULT CURRENT_TIMESTAMP();

-- ---------------------------------------------------------------------------
-- fct_fx_daily
-- ---------------------------------------------------------------------------
DELETE FROM `pegwatch.pegwatch_gold.fct_fx_daily` WHERE TRUE;
INSERT INTO `pegwatch.pegwatch_gold.fct_fx_daily` (rate_date, currency_pair, rate, source, platform)
SELECT rate_date, currency_pair, rate, 'riksbank', 'gcp'
FROM `pegwatch.pegwatch_silver.fx_daily`;

-- ---------------------------------------------------------------------------
-- dim_asset, with MiCA status from the latest EMT register
-- (v1 check: is the issuer's name in the register? Volatile assets: NULL)
-- ---------------------------------------------------------------------------
DELETE FROM `pegwatch.pegwatch_gold.dim_asset` WHERE TRUE;
INSERT INTO `pegwatch.pegwatch_gold.dim_asset`
  (asset_id, symbol, name, asset_type, peg_currency, issuer, mica_authorised, mica_checked_at, platform, updated_at)
SELECT
  a.asset_id, a.symbol, a.name, a.asset_type, a.peg_currency, a.issuer,
  IF(a.asset_type = 'stablecoin', STRPOS(LOWER(m.csv_text), LOWER(a.issuer)) > 0, NULL),
  IF(a.asset_type = 'stablecoin', m.fetched_at, NULL),
  'gcp', run_ts
FROM `pegwatch.pegwatch_silver.asset_ref` AS a
LEFT JOIN `pegwatch.pegwatch_silver.mica_emt_latest` AS m ON TRUE;

-- ---------------------------------------------------------------------------
-- fct_price_minute
-- Coinbase assets: candle close. Assets without a Coinbase pair (USDC): CoinGecko 5-minute points.
-- SEK: latest Riksbank rate on or before that day (weekends/holidays carry forward).
-- EUR-pegged coins (EURC) are quoted by CoinGecko directly in EUR, so price_in_peg needs
-- no FX rate. price_usd for them is derived with the daily Riksbank rates (display only).
-- ---------------------------------------------------------------------------
DELETE FROM `pegwatch.pegwatch_gold.fct_price_minute` WHERE TRUE;
INSERT INTO `pegwatch.pegwatch_gold.fct_price_minute`
  (asset_id, ts_minute, price_usd, price_sek, price_in_peg, peg_deviation_bps, volume_usd, source, platform, ingested_at)
WITH prices AS (
  SELECT asset_id, ts_minute, close AS price_usd, CAST(NULL AS NUMERIC) AS price_eur,
         ROUND(volume * close, 9) AS volume_usd, 'coinbase' AS source, last_fetched_at AS ingested_at
  FROM `pegwatch.pegwatch_silver.candles_1m`
  UNION ALL
  SELECT p.asset_id, TIMESTAMP_TRUNC(p.ts, MINUTE), p.price_usd, p.price_eur, NULL, 'coingecko', p.fetched_at
  FROM `pegwatch.pegwatch_silver.coingecko_points` AS p
  JOIN `pegwatch.pegwatch_silver.asset_ref` AS a USING (asset_id)
  WHERE p.dataset = 'market_chart_range' AND a.coinbase_product IS NULL
),
prices_dedup AS (
  SELECT * FROM prices
  WHERE TRUE
  QUALIFY ROW_NUMBER() OVER (PARTITION BY asset_id, ts_minute ORDER BY ingested_at DESC) = 1
),
fx_days AS (
  SELECT d AS day
  FROM UNNEST(GENERATE_DATE_ARRAY(
    (SELECT MIN(DATE(ts_minute)) FROM prices_dedup),
    CURRENT_DATE())) AS d
),
fx_pivot AS (
  SELECT rate_date,
         MAX(IF(currency_pair = 'USDSEK', rate, NULL)) AS usdsek,
         MAX(IF(currency_pair = 'EURSEK', rate, NULL)) AS eursek
  FROM `pegwatch.pegwatch_silver.fx_daily`
  GROUP BY rate_date
),
fx_asof AS (
  SELECT
    d.day,
    COALESCE(
      LAST_VALUE(f.usdsek IGNORE NULLS) OVER w,
      FIRST_VALUE(f.usdsek IGNORE NULLS) OVER all_days) AS usdsek,
    COALESCE(
      LAST_VALUE(f.eursek IGNORE NULLS) OVER w,
      FIRST_VALUE(f.eursek IGNORE NULLS) OVER all_days) AS eursek
  FROM fx_days AS d
  LEFT JOIN fx_pivot AS f ON f.rate_date = d.day
  WINDOW w AS (ORDER BY d.day ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW),
         all_days AS (ORDER BY d.day ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
),
enriched AS (
  SELECT
    p.* EXCEPT (price_usd, price_eur),
    a.peg_currency,
    COALESCE(p.price_usd, ROUND(p.price_eur * fx.eursek / fx.usdsek, 9)) AS price_usd,
    COALESCE(ROUND(p.price_usd * fx.usdsek, 9), ROUND(p.price_eur * fx.eursek, 9)) AS price_sek,
    CASE a.peg_currency
      WHEN 'USD' THEN p.price_usd
      WHEN 'EUR' THEN COALESCE(p.price_eur, ROUND(p.price_usd * fx.usdsek / fx.eursek, 9))
    END AS price_in_peg
  FROM prices_dedup AS p
  JOIN `pegwatch.pegwatch_silver.asset_ref` AS a USING (asset_id)
  LEFT JOIN fx_asof AS fx ON fx.day = DATE(p.ts_minute)
)
SELECT
  asset_id, ts_minute, price_usd, price_sek, price_in_peg,
  CAST((price_in_peg - 1) * 10000 AS FLOAT64) AS peg_deviation_bps,
  volume_usd, source, 'gcp', ingested_at
FROM enriched;

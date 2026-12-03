"""PegWatch on Databricks: bronze -> silver as a Lakeflow declarative pipeline.

Bronze: streaming tables fed by Auto Loader. Only NEW files in the volume are read each
        run (BigQuery's external tables re-read every file each hour).
Silver: materialized views with the same logic as platforms/gcp/sql/10_silver.sql.
Gold:   filled afterwards by ../02_gold.sql (same contract tables as BigQuery).

Pipeline configuration (set by 00_setup_transform):
  pegwatch.repo_root    path of the Git folder, to import shared/pegwatch_shared/assets.py
  pegwatch.bronze_root  /Volumes/workspace/pegwatch_bronze/raw
"""

import sys

import dlt
from pyspark.sql import Window
from pyspark.sql import functions as F
from pyspark.sql.types import IntegerType, StringType, StructField, StructType

BRONZE_ROOT = spark.conf.get("pegwatch.bronze_root", "/Volumes/workspace/pegwatch_bronze/raw")  # noqa: F821
REPO_ROOT = spark.conf.get("pegwatch.repo_root")  # noqa: F821
sys.path.insert(0, f"{REPO_ROOT}/shared")
from pegwatch_shared.assets import ASSETS  # noqa: E402  single source of truth for assets

DEC = "decimal(38,9)"

# The RawRecord envelope. payload and params stay raw JSON text here (like BigQuery's JSON type)
ENVELOPE = StructType([
    StructField("source", StringType()),
    StructField("dataset", StringType()),
    StructField("endpoint", StringType()),
    StructField("params", StringType()),
    StructField("status_code", IntegerType()),
    StructField("payload", StringType()),
    StructField("content_type", StringType()),
    StructField("fetched_at", StringType()),
    StructField("record_id", StringType()),
])

BRONZE_SOURCES = {
    "coinbase_candles": "coinbase/candles",
    "coingecko_simple_price": "coingecko/simple_price",
    "coingecko_market_chart": "coingecko/market_chart_range",
    "riksbank_fx_latest": "riksbank/fx_latest",
    "esma_mica_emt": "esma/mica_emt",
    "esma_mica_casp": "esma/mica_casp",
    "synthetic_clients": "synthetic/clients",
    "synthetic_payments": "synthetic/payments",
}


# ---------------------------------------------------------------------------
# Bronze: one streaming table per source, Auto Loader over the volume
# ---------------------------------------------------------------------------
def make_bronze(name: str, folder: str) -> None:
    @dlt.table(name=f"pegwatch_bronze.{name}", comment=f"Raw files from {BRONZE_ROOT}/{folder} (Auto Loader)")
    def _bronze():
        raw = (
            spark.readStream.format("cloudFiles")  # noqa: F821
            .option("cloudFiles.format", "text")   # one JSON envelope per file, on one line
            .load(f"{BRONZE_ROOT}/{folder}")
        )
        return (
            raw.select(F.from_json("value", ENVELOPE).alias("r"), F.col("_metadata.file_path").alias("file_path"))
            .select("r.*", "file_path")
            .withColumn("fetched_at", F.to_timestamp("fetched_at"))
        )


for _name, _folder in BRONZE_SOURCES.items():
    make_bronze(_name, _folder)


def bronze(name: str):
    return spark.read.table(f"pegwatch_bronze.{name}").where("status_code = 200")  # noqa: F821


def latest_per(df, keys, order_col="fetched_at"):
    w = Window.partitionBy(*keys).orderBy(F.col(order_col).desc())
    return df.withColumn("_rn", F.row_number().over(w)).where("_rn = 1").drop("_rn")


# ---------------------------------------------------------------------------
# Silver
# ---------------------------------------------------------------------------
@dlt.table(name="pegwatch_silver.asset_ref", comment="Tracked assets, read from shared/pegwatch_shared/assets.py")
def asset_ref():
    rows = [
        (a.asset_id, a.symbol, a.name, a.asset_type, a.peg_currency, a.issuer, a.coingecko_id, a.coinbase_product)
        for a in ASSETS
    ]
    return spark.createDataFrame(  # noqa: F821
        rows,
        "asset_id string, symbol string, name string, asset_type string, peg_currency string, "
        "issuer string, coingecko_id string, coinbase_product string",
    )


@dlt.table(
    name="pegwatch_silver.candles_1m",
    comment="Coinbase 1-minute candles, deduplicated (latest fetch wins). Candle: [time, low, high, open, close, volume]",
    cluster_by=["asset_id", "ts_minute"],
)
def candles_1m():
    c = bronze("coinbase_candles").select(
        F.get_json_object("params", "$.product").alias("product_id"),
        "fetched_at",
        F.explode(F.from_json("payload", "array<array<string>>")).alias("c"),
    )
    parsed = c.select(
        "product_id",
        F.timestamp_seconds(F.col("c")[0].cast("long")).alias("ts_minute"),
        F.col("c")[3].cast(DEC).alias("open"),
        F.col("c")[2].cast(DEC).alias("high"),
        F.col("c")[1].cast(DEC).alias("low"),
        F.col("c")[4].cast(DEC).alias("close"),
        F.col("c")[5].cast(DEC).alias("volume"),
        "fetched_at",
    ).where("close IS NOT NULL")
    refs = spark.read.table("pegwatch_silver.asset_ref").select("asset_id", F.col("coinbase_product").alias("product_id"))  # noqa: F821
    return (
        latest_per(parsed.join(refs, "product_id"), ["product_id", "ts_minute"])
        .withColumnRenamed("fetched_at", "last_fetched_at")
        .select("asset_id", "product_id", "ts_minute", "open", "high", "low", "close", "volume", "last_fetched_at")
    )


@dlt.table(
    name="pegwatch_silver.coingecko_points",
    comment="CoinGecko price points (5-minute chart + hourly snapshots), deduplicated",
    cluster_by=["asset_id", "ts"],
)
def coingecko_points():
    refs = spark.read.table("pegwatch_silver.asset_ref")  # noqa: F821

    chart_raw = bronze("coingecko_market_chart").select(
        F.regexp_extract("endpoint", r"/coins/([^/]+)/", 1).alias("coingecko_id"),
        F.lower(F.get_json_object("params", "$.vs_currency")).alias("vs"),
        "fetched_at",
        F.explode(F.from_json(F.get_json_object("payload", "$.prices"), "array<array<string>>")).alias("pt"),
    )
    chart = chart_raw.join(refs.select("asset_id", "coingecko_id"), "coingecko_id").select(
        "asset_id",
        F.timestamp_millis(F.col("pt")[0].cast("long")).alias("ts"),
        F.when(F.col("vs") == "eur", F.lit(None)).otherwise(F.col("pt")[1]).cast(DEC).alias("price_usd"),
        F.when(F.col("vs") == "eur", F.col("pt")[1]).cast(DEC).alias("price_eur"),
        F.lit("market_chart_range").alias("dataset"),
        "fetched_at",
    )

    snap_raw = bronze("coingecko_simple_price").select(
        "fetched_at",
        F.explode(F.from_json("payload", "map<string,struct<usd:string,eur:string,last_updated_at:string>>")).alias("coingecko_id", "v"),
    )
    snapshot = snap_raw.join(refs.select("asset_id", "coingecko_id"), "coingecko_id").select(
        "asset_id",
        F.timestamp_seconds(F.col("v.last_updated_at").cast("long")).alias("ts"),
        F.col("v.usd").cast(DEC).alias("price_usd"),
        F.col("v.eur").cast(DEC).alias("price_eur"),
        F.lit("simple_price").alias("dataset"),
        "fetched_at",
    )

    both = chart.unionByName(snapshot).where("ts IS NOT NULL AND coalesce(price_usd, price_eur) IS NOT NULL")
    return latest_per(both.withColumn("_is_eur", F.col("price_usd").isNull()), ["asset_id", "dataset", "ts", "_is_eur"]).drop("_is_eur")


@dlt.table(name="pegwatch_silver.fx_daily", comment="Riksbank FX, one row per pair and banking day")
def fx_daily():
    fx = bronze("riksbank_fx_latest").select(
        F.get_json_object("params", "$.pair").alias("currency_pair"),
        F.to_date(F.get_json_object("payload", "$.date")).alias("rate_date"),
        F.get_json_object("payload", "$.value").cast(DEC).alias("rate"),
        "fetched_at",
    ).where("rate IS NOT NULL")
    return latest_per(fx, ["currency_pair", "rate_date"])


@dlt.table(name="pegwatch_silver.mica_emt_latest", comment="Latest ESMA EMT register snapshot (raw CSV text)")
def mica_emt_latest():
    emt = bronze("esma_mica_emt").select(F.col("payload").alias("csv_text"), "endpoint", "fetched_at")
    return latest_per(emt.withColumn("_k", F.lit(1)), ["_k"]).drop("_k")


# ---------------------------------------------------------------------------
# Synthetic clients and payments. ALL DATA IS FICTIONAL.
# planted_label = what the generator planted (for evaluating alerts only)
# ---------------------------------------------------------------------------
CLIENTS_SCHEMA = (
    "array<struct<client_id:string,company_name:string,country:string,segment:string,"
    "typical_amount_eur:double,is_synthetic:boolean>>"
)
PAYMENTS_SCHEMA = (
    "array<struct<payment_id:string,client_id:string,ts:string,amount:string,currency:string,rail:string,"
    "asset_id:string,provider:string,provider_mica_authorised:boolean,is_synthetic:boolean,_label:string>>"
)


@dlt.table(name="pegwatch_silver.clients", comment="Synthetic clients (latest generator output). Fictional.")
def clients():
    latest = latest_per(bronze("synthetic_clients").withColumn("_k", F.lit(1)), ["_k"])
    return latest.select(F.explode(F.from_json("payload", CLIENTS_SCHEMA)).alias("c")).select(
        "c.client_id", "c.company_name", "c.country", "c.segment", "c.is_synthetic"
    )


@dlt.table(
    name="pegwatch_silver.payments",
    comment="Synthetic payments, one row per payment_id. Fictional.",
    cluster_by=["client_id", "ts"],
)
def payments():
    rows = bronze("synthetic_payments").select(
        "fetched_at", F.explode(F.from_json("payload", PAYMENTS_SCHEMA)).alias("p")
    )
    flat = rows.select(
        F.col("p.payment_id").alias("payment_id"),
        F.col("p.client_id").alias("client_id"),
        F.to_timestamp("p.ts").alias("ts"),
        F.col("p.amount").cast(DEC).alias("amount"),
        F.col("p.currency").alias("currency"),
        F.col("p.rail").alias("rail"),
        F.col("p.asset_id").alias("asset_id"),
        F.col("p.provider").alias("provider"),
        F.col("p.provider_mica_authorised").alias("provider_mica_authorised"),
        F.col("p.is_synthetic").alias("is_synthetic"),
        F.col("p._label").alias("planted_label"),
        "fetched_at",
    )
    return latest_per(flat, ["payment_id"])

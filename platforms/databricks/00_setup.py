# Databricks notebook source
# MAGIC %md
# MAGIC # PegWatch Databricks setup (run once, safe to re-run)
# MAGIC 1. Stores the CoinGecko key in the secret scope `pegwatch`
# MAGIC 2. Creates the bronze schema and volume
# MAGIC 3. (The ingestion jobs are deployed by the Asset Bundle: `databricks.yml`)
# MAGIC
# MAGIC **Paste the key in the widget at the top, run all, then clear the widget.**
# MAGIC Widget values are not saved to Git, but never type the key into a cell.

# COMMAND ----------

dbutils.widgets.text("coingecko_api_key", "", "CoinGecko key (empty = keep existing)")

# COMMAND ----------

from databricks.sdk import WorkspaceClient
from databricks.sdk.service import jobs

w = WorkspaceClient()
SCOPE = "pegwatch"

if SCOPE not in {s.name for s in w.secrets.list_scopes()}:
    w.secrets.create_scope(scope=SCOPE)
    print(f"Created secret scope '{SCOPE}'")

key = dbutils.widgets.get("coingecko_api_key").strip()
if key:
    w.secrets.put_secret(scope=SCOPE, key="coingecko-api-key", string_value=key)
    print("Stored coingecko-api-key. Now clear the widget at the top.")
else:
    print("No key entered, keeping the existing secret.")

print("Secrets in scope:", [s.key for s in w.secrets.list_secrets(scope=SCOPE)])

# COMMAND ----------

spark.sql("CREATE SCHEMA IF NOT EXISTS workspace.pegwatch_bronze")
spark.sql(
    "CREATE VOLUME IF NOT EXISTS workspace.pegwatch_bronze.raw "
    "COMMENT 'Raw bronze files, same layout as the GCS bucket'"
)
print("Volume ready: /Volumes/workspace/pegwatch_bronze/raw")

# COMMAND ----------

# MAGIC %md
# MAGIC The three ingestion jobs are no longer created here: they are defined in
# MAGIC `platforms/databricks/resources/ingest.yml` and deployed by the Databricks Asset Bundle from GitHub Actions.

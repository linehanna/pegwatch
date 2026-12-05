# Bronze layer in BigQuery: EXTERNAL tables that read the raw JSON files
# straight from the bucket. No copy, no BigQuery storage cost; queries only
# pay for bytes read (free up to 1 TB/month).
#
# Folder layout written by shared/pegwatch_shared/sinks.py:
#   gs://<bucket>/<source>/<dataset>/dt=YYYY-MM-DD/hour=HH/<file>.json
# dt and hour become partition columns, so filters on them skip files.

locals {
  bronze_sources = {
    coinbase_candles       = "coinbase/candles"
    coinbase_candles_hist  = "coinbase/candles_hist"
    coingecko_simple_price = "coingecko/simple_price"
    coingecko_market_chart = "coingecko/market_chart_range"
    riksbank_fx_latest     = "riksbank/fx_latest"
    esma_mica_emt          = "esma/mica_emt"
    esma_mica_casp         = "esma/mica_casp"
    synthetic_clients      = "synthetic/clients"
    synthetic_payments     = "synthetic/payments"
  }

  # The RawRecord envelope (shared/pegwatch_shared/http.py)
  bronze_schema = [
    { name = "source", type = "STRING" },
    { name = "dataset", type = "STRING" },
    { name = "endpoint", type = "STRING" },
    { name = "params", type = "JSON" },
    { name = "status_code", type = "INTEGER" },
    { name = "payload", type = "JSON", description = "Untouched source response" },
    { name = "content_type", type = "STRING" },
    { name = "fetched_at", type = "TIMESTAMP" },
    { name = "record_id", type = "STRING" },
  ]
}

resource "google_bigquery_table" "bronze" {
  for_each = local.bronze_sources

  dataset_id          = google_bigquery_dataset.layers["bronze"].dataset_id
  table_id            = each.key
  description         = "External table over gs://${google_storage_bucket.bronze.name}/${each.value}/"
  deletion_protection = false
  labels              = local.labels

  external_data_configuration {
    source_format         = "NEWLINE_DELIMITED_JSON"
    autodetect            = false
    ignore_unknown_values = true
    source_uris           = ["gs://${google_storage_bucket.bronze.name}/${each.value}/*"]
    schema                = jsonencode(local.bronze_schema)

    hive_partitioning_options {
      mode              = "CUSTOM"
      source_uri_prefix = "gs://${google_storage_bucket.bronze.name}/${each.value}/{dt:DATE}/{hour:INTEGER}"
    }
  }
}

# Lets the jobs service account read the bucket through external tables
resource "google_project_iam_member" "jobs_bq_read_session" {
  project = var.project_id
  role    = "roles/bigquery.readSessionUser"
  member  = "serviceAccount:${google_service_account.jobs.email}"
}

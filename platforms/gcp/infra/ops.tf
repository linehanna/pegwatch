# ---------------------------------------------------------------------------
# Ops: the assistant's audit log, queryable in BigQuery
#
# Cloud Logging keeps the AUDIT lines for 30 days and is awkward to aggregate. A log sink copies every
# AUDIT line from the Cloud Run service into a partitioned BigQuery table as it is written, so the
# Ops page (and anyone with SQL) can compute latency, fallback rate and fact-check pass rate.
# Volume is a few KB a day: well inside the BigQuery free tier.
# ---------------------------------------------------------------------------

resource "google_bigquery_dataset" "ops" {
  dataset_id                 = "pegwatch_ops"
  description                = "Operational data: AUDIT lines of the PegWatch app, exported from Cloud Logging"
  location                   = var.region
  delete_contents_on_destroy = true
  labels                     = local.labels

  # Audit history for a portfolio project: a year is plenty
  default_partition_expiration_ms = 365 * 24 * 60 * 60 * 1000
}

resource "google_logging_project_sink" "audit_to_bigquery" {
  name        = "pegwatch-audit-to-bigquery"
  destination = "bigquery.googleapis.com/projects/${var.project_id}/datasets/${google_bigquery_dataset.ops.dataset_id}"
  filter      = <<-EOT
    resource.type="cloud_run_revision"
    resource.labels.service_name="${google_cloud_run_v2_service.app.name}"
    jsonPayload.Message:"AUDIT "
  EOT

  # Its own service account, so it can write to this dataset only
  unique_writer_identity = true

  bigquery_options {
    use_partitioned_tables = true # one table, partitioned by day, instead of a table per day
  }
}

resource "google_bigquery_dataset_iam_member" "sink_writes_ops" {
  dataset_id = google_bigquery_dataset.ops.dataset_id
  role       = "roles/bigquery.dataEditor"
  member     = google_logging_project_sink.audit_to_bigquery.writer_identity
}

# The app reads the ops data for /api/ops; it cannot write it (only the sink can)
resource "google_bigquery_dataset_iam_member" "app_reads_ops" {
  dataset_id = google_bigquery_dataset.ops.dataset_id
  role       = "roles/bigquery.dataViewer"
  member     = "serviceAccount:${google_service_account.app.email}"
}

# Hourly silver + gold rebuild as a BigQuery scheduled query.
# Runs at :20, 15 minutes after the market_hourly ingestion job (:05).
# Free: scheduled queries don't use Cloud Scheduler, and the queries scan
# a few MB per run (1 TB/month is free).

data "google_project" "this" {
  project_id = var.project_id
}

# PREREQUISITE (once per project): the Data Transfer service agent only exists after
#   gcloud beta services identity create --service=bigquerydatatransfer.googleapis.com
# Without it, the IAM grant below fails with "Service account ... does not exist".
#
# The Data Transfer Service runs the query AS the jobs service account,
# which already has read on bronze and write on silver/gold.
resource "google_service_account_iam_member" "dts_can_use_jobs_sa" {
  service_account_id = google_service_account.jobs.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:service-${data.google_project.this.number}@gcp-sa-bigquerydatatransfer.iam.gserviceaccount.com"
}

resource "google_bigquery_data_transfer_config" "transform_hourly" {
  display_name         = "pegwatch-transform-hourly"
  location             = var.region
  data_source_id       = "scheduled_query"
  schedule             = "every 1 hours from 00:20 to 23:20" # UTC
  service_account_name = google_service_account.jobs.email

  params = {
    query = join("\n\n", [
      file("${path.module}/../sql/10_silver.sql"),
      file("${path.module}/../sql/20_gold.sql"),
      file("${path.module}/../sql/25_payments.sql"),
      file("${path.module}/../sql/28_depeg_prediction.sql"),
      file("${path.module}/../sql/30_risk_alerts.sql"),
    ])
  }

  # The freshness check fails the run on purpose when data is stale -> email to the owner
  email_preferences {
    enable_failure_email = true
  }

  depends_on = [google_service_account_iam_member.dts_can_use_jobs_sa]
}

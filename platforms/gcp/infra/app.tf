# PegWatch web app + Decision API on Cloud Run (public demo link).
# Deploy steps: platforms/gcp/app/README.md
#
# Free-tier notes: min 0 instances and CPU only while handling requests, so an idle demo costs nothing;
# max 1 instance caps the worst case. The image is ~120 MB (alpine), Artifact Registry keeps the latest 3.

variable "app_image" {
  description = "Container image for the web app + Decision API"
  type        = string
  default     = "us-central1-docker.pkg.dev/pegwatch/pegwatch/app:latest"
}

variable "databricks_host" {
  description = "Databricks workspace URL (not secret)"
  type        = string
  default     = "https://dbc-de8a0411-c7d6.cloud.databricks.com"
}

variable "databricks_warehouse_id" {
  description = "Databricks SQL warehouse id (not secret)"
  type        = string
  default     = "f72e2ceaab559eb6"
}

# ---------------------------------------------------------------------------
# Least privilege: the app may READ silver and gold and run queries, nothing else
# ---------------------------------------------------------------------------
resource "google_service_account" "app" {
  account_id   = "pegwatch-app"
  display_name = "PegWatch web app + Decision API (Cloud Run)"
}

resource "google_bigquery_dataset_iam_member" "app_reads" {
  for_each   = { for k, v in google_bigquery_dataset.layers : k => v if k != "bronze" }
  dataset_id = each.value.dataset_id
  role       = "roles/bigquery.dataViewer"
  member     = "serviceAccount:${google_service_account.app.email}"
}

resource "google_project_iam_member" "app_runs_queries" {
  project = var.project_id
  role    = "roles/bigquery.jobUser"
  member  = "serviceAccount:${google_service_account.app.email}"
}

# Databricks personal access token. Add the value with gcloud (README), never in code or Terraform.
resource "google_secret_manager_secret" "databricks_token" {
  secret_id = "databricks-token"
  labels    = local.labels

  replication {
    auto {}
  }
}

# Gemini API key (Google AI Studio, free tier) for the alert assistant. Value added with gcloud, never in code.
resource "google_secret_manager_secret" "gemini_api_key" {
  secret_id = "gemini-api-key"
  labels    = local.labels

  replication {
    auto {}
  }
}

resource "google_secret_manager_secret_iam_member" "app_reads_secrets" {
  for_each = {
    coingecko  = google_secret_manager_secret.api_keys["coingecko-api-key"].id
    databricks = google_secret_manager_secret.databricks_token.id
    gemini     = google_secret_manager_secret.gemini_api_key.id
  }
  secret_id = each.value
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.app.email}"
}

# ---------------------------------------------------------------------------
# The service
# ---------------------------------------------------------------------------
resource "google_cloud_run_v2_service" "app" {
  name                = "pegwatch"
  location            = var.region
  deletion_protection = false
  ingress             = "INGRESS_TRAFFIC_ALL"
  labels              = local.labels

  # Public demo: anyone with the link may call it, without an allUsers IAM binding
  # (works even where an organisation policy forbids allUsers).
  invoker_iam_disabled = true

  template {
    service_account                  = google_service_account.app.email
    max_instance_request_concurrency = 40
    timeout                          = "120s" # a cold Databricks warehouse can take ~60 s

    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }

    containers {
      image = var.app_image

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
        cpu_idle          = true # CPU only while handling requests (free tier)
        startup_cpu_boost = true
      }

      env {
        name  = "BigQuery__ProjectId"
        value = var.project_id
      }
      env {
        name  = "Databricks__Host"
        value = var.databricks_host
      }
      env {
        name  = "Databricks__WarehouseId"
        value = var.databricks_warehouse_id
      }
      env {
        name = "Databricks__Token"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.databricks_token.secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "Assistant__ApiKey"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.gemini_api_key.secret_id
            version = "latest"
          }
        }
      }
      env {
        name = "CoinGecko__ApiKey"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.api_keys["coingecko-api-key"].secret_id
            version = "latest"
          }
        }
      }

      startup_probe {
        tcp_socket {
          port = 8080
        }
        period_seconds    = 3
        failure_threshold = 10
      }
    }
  }

  # `gcloud run deploy` with a new image adds client metadata and changes the image: don't fight it
  lifecycle {
    ignore_changes = [client, client_version, template[0].containers[0].image]
  }

  depends_on = [
    google_secret_manager_secret_iam_member.app_reads_secrets,
    google_bigquery_dataset_iam_member.app_reads,
    google_project_iam_member.app_runs_queries,
  ]
}

output "app_url" {
  value = google_cloud_run_v2_service.app.uri
}

# ---------------------------------------------------------------------------
# Cloud Build deploys new revisions itself (step 3 in cloudbuild.yaml).
# The build account (created by hand before Terraform) may deploy THIS service only,
# and may run it as pegwatch-app; it gets no project-wide Cloud Run rights.
# ---------------------------------------------------------------------------
locals {
  build_sa = "serviceAccount:pegwatch-build@${var.project_id}.iam.gserviceaccount.com"
}

resource "google_cloud_run_v2_service_iam_member" "build_deploys_app" {
  project  = var.project_id
  location = google_cloud_run_v2_service.app.location
  name     = google_cloud_run_v2_service.app.name
  role     = "roles/run.developer"
  member   = local.build_sa
}

resource "google_service_account_iam_member" "build_acts_as_app" {
  service_account_id = google_service_account.app.name
  role               = "roles/iam.serviceAccountUser"
  member             = local.build_sa
}

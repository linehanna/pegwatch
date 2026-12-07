# PegWatch app on Cloud Run

One container: the React app (built into `wwwroot`) and the .NET Decision API (`/api`).
Infrastructure: `platforms/gcp/infra/app.tf`.

| Setting | Why |
|---|---|
| min 0 / max 1 instance, CPU only during requests | stays inside the Cloud Run free tier |
| service account `pegwatch-app`: BigQuery **read** on silver + gold, job user | least privilege: it can query, never write |
| Databricks token + CoinGecko key from Secret Manager | no secret in the image, repo or Terraform state |
| 60 requests/min per visitor (ASP.NET rate limiter) | a public link must not burn the quotas |
| `invoker_iam_disabled = true` | public demo link without an `allUsers` IAM binding |

## Deploy (Cloud Shell, repo root)

```bash
# 1. The Databricks token secret (resource first, then the value: the value never touches Terraform)
cd platforms/gcp/infra && terraform apply -target=google_secret_manager_secret.databricks_token && cd ../../..
printf '%s' '<databricks token>' | gcloud secrets versions add databricks-token --data-file=-

# 2. Build the image
gcloud builds submit . --config platforms/gcp/app/cloudbuild.yaml \
  --ignore-file=platforms/gcp/app/app.gcloudignore \
  --service-account=projects/pegwatch/serviceAccounts/pegwatch-build@pegwatch.iam.gserviceaccount.com

# 3. Service account, permissions and the Cloud Run service
cd platforms/gcp/infra && terraform apply
terraform output app_url
```

New version later: run step 2 again. The build also deploys a new Cloud Run revision
(the build account may deploy only this service: see `build_deploys_app` in `app.tf`).

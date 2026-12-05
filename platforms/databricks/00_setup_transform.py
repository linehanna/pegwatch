# Databricks notebook source
# MAGIC %md
# MAGIC # Setup: silver + gold transform (run once, safe to re-run)
# MAGIC 1. Creates the `pegwatch_silver` schema
# MAGIC 2. Creates or updates the Lakeflow pipeline `pegwatch-transform` (bronze -> silver)
# MAGIC 3. Creates or updates the job `pegwatch-transform-hourly`: pipeline, `02_gold`, `02b_payments`, `03_risk_alerts`, hourly at :25, email on failure

# COMMAND ----------

import os

from databricks.sdk import WorkspaceClient
from databricks.sdk.service import jobs, pipelines

w = WorkspaceClient()

here = os.getcwd()                                         # /Workspace/Users/<you>/pegwatch/platforms/databricks
repo_root = os.path.abspath(os.path.join(here, "..", ".."))
pipeline_file = os.path.join(here, "pipeline", "transform_pipeline.py")
gold_notebook = os.path.join(here, "02_gold").removeprefix("/Workspace")
payments_notebook = os.path.join(here, "02b_payments").removeprefix("/Workspace")
risk_notebook = os.path.join(here, "03_risk_alerts").removeprefix("/Workspace")
depeg_notebook = os.path.join(here, "02c_depeg_prediction").removeprefix("/Workspace")
my_email = w.current_user.me().user_name  # failure emails go here

spark.sql("CREATE SCHEMA IF NOT EXISTS workspace.pegwatch_silver")
print("repo root:", repo_root)

# COMMAND ----------

PIPELINE_NAME = "pegwatch-transform"
spec = dict(
    name=PIPELINE_NAME,
    catalog="workspace",
    schema="pegwatch_silver",
    serverless=True,
    continuous=False,
    development=False,
    libraries=[pipelines.PipelineLibrary(file=pipelines.FileLibrary(path=pipeline_file))],
    configuration={
        "pegwatch.repo_root": repo_root,
        "pegwatch.bronze_root": "/Volumes/workspace/pegwatch_bronze/raw",
    },
    tags={"project": "pegwatch"},
)

existing = [p for p in w.pipelines.list_pipelines() if p.name == PIPELINE_NAME]
if existing:
    pipeline_id = existing[0].pipeline_id
    w.pipelines.update(pipeline_id=pipeline_id, **spec)
    print(f"Updated pipeline {PIPELINE_NAME} ({pipeline_id})")
else:
    pipeline_id = w.pipelines.create(**spec).pipeline_id
    print(f"Created pipeline {PIPELINE_NAME} ({pipeline_id})")

# COMMAND ----------

JOB_NAME = "pegwatch-transform-hourly"
tasks = [
    jobs.Task(task_key="silver", pipeline_task=jobs.PipelineTask(pipeline_id=pipeline_id)),
    jobs.Task(
        task_key="gold",
        depends_on=[jobs.TaskDependency(task_key="silver")],
        notebook_task=jobs.NotebookTask(notebook_path=gold_notebook),
        timeout_seconds=900,
    ),
    jobs.Task(
        task_key="payments",
        depends_on=[jobs.TaskDependency(task_key="gold")],
        notebook_task=jobs.NotebookTask(notebook_path=payments_notebook),
        timeout_seconds=900,
    ),
    jobs.Task(
        task_key="depeg_prediction",
        depends_on=[jobs.TaskDependency(task_key="payments")],
        notebook_task=jobs.NotebookTask(notebook_path=depeg_notebook),
        timeout_seconds=900,
    ),
    jobs.Task(
        task_key="risk_alerts",
        depends_on=[jobs.TaskDependency(task_key="depeg_prediction")],
        notebook_task=jobs.NotebookTask(notebook_path=risk_notebook),
        timeout_seconds=900,
    ),
]
# The freshness check fails the risk_alerts task on purpose when data is stale -> email
notify = jobs.JobEmailNotifications(on_failure=[my_email])
schedule = jobs.CronSchedule(
    quartz_cron_expression="0 25 * * * ?",  # every hour at :25, after ingestion at :10
    timezone_id="Europe/Stockholm",
    pause_status=jobs.PauseStatus.UNPAUSED,
)

jobs_by_name = {j.settings.name: j.job_id for j in w.jobs.list() if j.settings and j.settings.name}
if JOB_NAME in jobs_by_name:
    job_id = jobs_by_name[JOB_NAME]
    w.jobs.reset(job_id=job_id, new_settings=jobs.JobSettings(
        name=JOB_NAME, tasks=tasks, schedule=schedule, max_concurrent_runs=1, tags={"project": "pegwatch"},
        email_notifications=notify))
    print(f"Updated job {JOB_NAME} ({job_id})")
else:
    job_id = w.jobs.create(name=JOB_NAME, tasks=tasks, schedule=schedule, max_concurrent_runs=1,
                           tags={"project": "pegwatch"}, email_notifications=notify).job_id
    print(f"Created job {JOB_NAME} ({job_id})")

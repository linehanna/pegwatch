# Databricks notebook source
# MAGIC %md
# MAGIC # Setup: silver schema (run once, safe to re-run)
# MAGIC 1. Creates the `pegwatch_silver` schema
# MAGIC 2. (The pipeline `pegwatch-transform` and job `pegwatch-transform-hourly` are deployed by the Asset Bundle)

# COMMAND ----------

# MAGIC %md
# MAGIC The Lakeflow pipeline and the hourly transform job are no longer created here: they are defined in
# MAGIC `platforms/databricks/resources/transform.yml` and deployed by the Databricks Asset Bundle from GitHub Actions.
# MAGIC This notebook only makes sure the silver schema exists.

# COMMAND ----------

spark.sql("CREATE SCHEMA IF NOT EXISTS workspace.pegwatch_silver")

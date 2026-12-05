# Databricks notebook source
# MAGIC %md
# MAGIC # 04 Depeg model: scikit-learn + MLflow
# MAGIC Same data, features, split and threshold rule as BigQuery ML (`platforms/gcp/sql/ml/`).
# MAGIC Definitions: `shared/ml/depeg_model.md`. Run once after the `history_hourly` ingest job.
# MAGIC Compute: **Serverless** (general compute), not the SQL warehouse.

# COMMAND ----------

import glob, json
import numpy as np
import pandas as pd
import mlflow
from mlflow.models import infer_signature
from sklearn.pipeline import Pipeline
from sklearn.impute import SimpleImputer
from sklearn.preprocessing import StandardScaler
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score

# v2: direction-agnostic features only (see shared/ml/depeg_model.md)
FEATURES = ["abs_dev_bps", "abs_dev_change_1h", "abs_dev_change_6h", "max_abs_dev_24h",
            "range_bps", "vol_24h_bps", "volume_ratio"]
BRONZE = "/Volumes/workspace/pegwatch_bronze/raw/coinbase/candles_hist"

# COMMAND ----------

# MAGIC %md ## 1. Read hourly candles from bronze (small: read directly from the volume)

# COMMAND ----------

rows = []
for path in glob.glob(f"{BRONZE}/**/*.json", recursive=True):
    with open(path) as f:
        rec = json.load(f)
    if rec.get("status_code") != 200:
        continue
    product = rec["params"]["product"]
    for t, low, high, _open, close, volume in rec["payload"]:  # Coinbase: time, low, high, open, close, volume
        rows.append((product, int(t), low, high, close, volume, rec["fetched_at"]))

candles = (pd.DataFrame(rows, columns=["product", "t", "low", "high", "close", "volume", "fetched_at"])
           .sort_values("fetched_at")
           .drop_duplicates(["product", "t"], keep="last"))
candles["ts_hour"] = pd.to_datetime(candles["t"], unit="s", utc=True)
print(len(candles), "hourly candles")

# COMMAND ----------

# MAGIC %md ## 2. Features (identical to 01_training_data.sql)

# COMMAND ----------

def build_features(g: pd.DataFrame) -> pd.DataFrame:
    g = g.sort_values("ts_hour").copy()
    g["dev_bps"] = (g["close"] - 1) * 10000
    g["abs_dev_bps"] = g["dev_bps"].abs()
    g["range_bps"] = (g["high"] - g["low"]) / g["close"] * 10000
    ret = np.log(g["close"] / g["close"].shift(1))
    g["dev_change_1h"] = g["dev_bps"] - g["dev_bps"].shift(1)
    g["dev_change_6h"] = g["dev_bps"] - g["dev_bps"].shift(6)
    g["abs_dev_change_1h"] = g["abs_dev_bps"] - g["abs_dev_bps"].shift(1)
    g["abs_dev_change_6h"] = g["abs_dev_bps"] - g["abs_dev_bps"].shift(6)
    g["max_abs_dev_24h"] = g["abs_dev_bps"].rolling(24, min_periods=1).max()
    g["vol_24h_bps"] = ret.rolling(24, min_periods=2).std() * 10000
    avg_7d = g["volume"].shift(1).rolling(168, min_periods=1).mean()
    g["volume_ratio"] = (g["volume"] / avg_7d).replace([np.inf, -np.inf], np.nan)
    nxt = g["dev_bps"].shift(-1)
    g["label"] = (nxt.abs() >= 50).astype(float).where(nxt.notna())
    g["year"] = g["ts_hour"].dt.year
    return g

data = (candles.groupby("product", group_keys=False)[candles.columns.tolist()].apply(build_features)
        .dropna(subset=["label", "dev_change_6h"]))
data["label"] = data["label"].astype(bool)
data = data[["product", "ts_hour", "dev_bps", "dev_change_1h", "dev_change_6h"] + FEATURES + ["label", "year"]].reset_index(drop=True)

# Persist (bronze is deleted after 90 days)
spark.createDataFrame(data).write.mode("overwrite").option("overwriteSchema", "true") \
     .saveAsTable("workspace.pegwatch_silver.depeg_training")

display(data.groupby(["year", "product"]).agg(
    hours=("label", "size"),
    depeg_next_hour=("label", "sum"),
    onset_hours=("label", lambda s: int((s & (data.loc[s.index, "abs_dev_bps"] < 50)).sum())),
    positives_above_peg=("label", lambda s: int((s & (data.loc[s.index, "dev_bps"] > 0)).sum())),
).reset_index())

# COMMAND ----------

# MAGIC %md ## 3. Train on 2022, choose the threshold on 2022, test on 2023 (logged to MLflow)

# COMMAND ----------

train, test = data[data.year == 2022], data[data.year == 2023]

model = Pipeline([
    ("impute", SimpleImputer(strategy="mean")),
    ("scale", StandardScaler()),
    # L2 (C=1.0): with only 16 positive hours in 2022, an unregularised fit "separates" them
    # with huge weights and ranks calm hours worse than random (calm AUC 0.32 in run 1).
    ("lr", LogisticRegression(class_weight="balanced", C=1.0, max_iter=5000)),
])

mlflow.set_registry_uri("databricks-uc")
with mlflow.start_run(run_name="depeg_lr") as run:
    model.fit(train[FEATURES], train["label"])

    p_train = model.predict_proba(train[FEATURES])[:, 1]
    calm_normal_2022 = (train["abs_dev_bps"] < 50) & ~train["label"]
    threshold = float(np.quantile(p_train[calm_normal_2022.values], 0.99))

    test = test.assign(prob=model.predict_proba(test[FEATURES])[:, 1])
    calm = test[test["abs_dev_bps"] < 50]

    results = []
    for th in [0.5, threshold]:
        fa = int(((calm.prob >= th) & ~calm.label).sum())
        results.append({
            "threshold": float(f"{th:.4g}"),
            "calm_hours": len(calm),
            "onset_positives": int(calm.label.sum()),
            "onset_caught": int(((calm.prob >= th) & calm.label).sum()),
            "false_alarms": fa,
            "false_alarms_per_coin_week": round(fa / (len(calm) / 168), 2),
        })
    results = pd.DataFrame(results)
    metrics = {
        "roc_auc": roc_auc_score(test.label, test.prob),
        "calm_hour_auc": roc_auc_score(calm.label, calm.prob),
        "threshold": threshold,
        "onset_caught": results.iloc[1].onset_caught,
        "false_alarms_per_coin_week": results.iloc[1].false_alarms_per_coin_week,
    }
    mlflow.log_params({"model": "LogisticRegression", "class_weight": "balanced", "penalty": "l2", "C": 1.0,
                       "train_year": 2022, "test_year": 2023, "features": ",".join(FEATURES)})
    mlflow.log_metrics({k: float(v) for k, v in metrics.items()})
    mlflow.sklearn.log_model(
        model, "model",
        signature=infer_signature(train[FEATURES], p_train),
        registered_model_name="workspace.pegwatch_silver.depeg_lr",
    )

display(results)
print({k: round(float(v), 3) for k, v in metrics.items()})

# COMMAND ----------

# MAGIC %md ## 4. Coefficients and the SVB night

# COMMAND ----------

coefs = pd.DataFrame({"feature": FEATURES, "weight": model.named_steps["lr"].coef_[0].round(3)})
display(coefs.reindex(coefs.weight.abs().sort_values(ascending=False).index))

svb = test[(test["product"] == "DAI-USD")
           & test.ts_hour.between(pd.Timestamp("2023-03-10 12:00", tz="UTC"), pd.Timestamp("2023-03-11 04:00", tz="UTC"))]
display(svb.assign(hour_utc=svb.ts_hour.dt.strftime("%a %d %H:00"), abs_dev_bps=svb.abs_dev_bps.round(),
                   prob=svb.prob.round(3), alarm=svb.prob >= threshold)
        [["hour_utc", "abs_dev_bps", "label", "prob", "alarm"]])

# COMMAND ----------

# MAGIC %md ## 5. v3 baseline: fixed-weight stress index (identical to `05_stress_index.sql`)
# MAGIC Average of the 7 features standardised with 2022 mean/std (missing -> 0). No fitted weights.

# COMMAND ----------

mu, sd = train[FEATURES].mean(), train[FEATURES].std()  # std = sample std, same as BigQuery STDDEV
def stress(df):
    return ((df[FEATURES] - mu) / sd).fillna(0).mean(axis=1)

s_train = stress(train)
idx_threshold = float(np.quantile(s_train[((train["abs_dev_bps"] < 50) & ~train["label"]).values], 0.99))
test = test.assign(score=stress(test))
calm = test[test["abs_dev_bps"] < 50]
fa = int(((calm.score >= idx_threshold) & ~calm.label).sum())
idx_metrics = {
    "threshold": idx_threshold,
    "onset_caught": int(((calm.score >= idx_threshold) & calm.label).sum()),
    "false_alarms": fa,
    "false_alarms_per_coin_week": fa / (len(calm) / 168),
    "calm_hour_auc": roc_auc_score(calm.label, calm.score),
}
with mlflow.start_run(run_name="stress_index_v3"):
    mlflow.log_params({"model": "fixed-weight stress index", "features": ",".join(FEATURES),
                       "standardised_on": 2022})
    mlflow.log_metrics({k: float(v) for k, v in idx_metrics.items()})
print({k: round(float(v), 3) for k, v in idx_metrics.items()})

svb = test[(test["product"] == "DAI-USD")
           & test.ts_hour.between(pd.Timestamp("2023-03-10 12:00", tz="UTC"), pd.Timestamp("2023-03-11 04:00", tz="UTC"))]
display(svb.assign(hour_utc=svb.ts_hour.dt.strftime("%a %d %H:00"), abs_dev_bps=svb.abs_dev_bps.round(),
                   score=svb.score.round(2), alarm=svb.score >= idx_threshold)
        [["hour_utc", "abs_dev_bps", "label", "score", "alarm"]])

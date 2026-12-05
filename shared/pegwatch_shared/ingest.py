"""Bronze ingestion jobs, shared by both platforms.

    python -m pegwatch_shared.ingest --job market_hourly --sink gs://pegwatch-bronze-9aa513
    python -m pegwatch_shared.ingest --job fx_daily      --sink /Volumes/workspace/pegwatch_bronze/raw
    python -m pegwatch_shared.ingest --job mica_weekly   --sink data/bronze

Jobs
- market_hourly: CoinGecko snapshot + short history for assets Coinbase lacks (USDC),
                 Coinbase 1-minute candles for the last 65 minutes (overlap is deduplicated in silver)
- fx_daily:      Riksbank USD/SEK and EUR/SEK
- mica_weekly:   ESMA interim MiCA register (all five CSVs)

Each source is fetched independently: if one fails, the others are still written,
and the job exits with code 1 so the scheduler marks the run as failed.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

from . import synthetic
from .assets import ASSETS
from .clients import CoinbaseClient, CoinGeckoClient, EsmaMicaClient, RiksbankClient
from .http import RawRecord
from .sinks import Sink, sink_from_uri

CANDLE_LOOKBACK = timedelta(minutes=65)


def log(event: str, **fields) -> None:
    """One JSON line per event: readable locally, structured in Cloud Logging and Databricks."""
    print(json.dumps({"event": event, "ts": datetime.now(timezone.utc).isoformat(), **fields}), flush=True)


class Run:
    def __init__(self, job: str, sink: Sink) -> None:
        self.job, self.sink = job, sink
        self.written = 0
        self.errors: list[str] = []

    def step(self, name: str, fn: Callable[[], list]) -> None:
        started = time.monotonic()
        try:
            records = fn()
            paths = [self.sink.write(r) for r in records]
            self.written += len(paths)
            log("step_ok", job=self.job, step=name, records=len(paths), seconds=round(time.monotonic() - started, 2))
        except Exception as exc:  # noqa: BLE001 - one source failing must not stop the others
            self.errors.append(f"{name}: {type(exc).__name__}: {exc}")
            log("step_failed", job=self.job, step=name, error=f"{type(exc).__name__}: {exc}")


def synthetic_records(day) -> list[RawRecord]:
    """Clients + one day of payments as bronze records (source = synthetic)."""
    common = {"generator_version": synthetic.GENERATOR_VERSION}
    return [
        RawRecord(source="synthetic", dataset="clients", endpoint="pegwatch_shared.synthetic",
                  params=common, status_code=200, payload=synthetic.clients_as_dicts()),
        RawRecord(source="synthetic", dataset="payments", endpoint="pegwatch_shared.synthetic",
                  params={**common, "date": day.isoformat()}, status_code=200,
                  payload=synthetic.generate_payments(day)),
    ]


def market_hourly(run: Run) -> None:
    now = datetime.now(timezone.utc).replace(second=0, microsecond=0)

    # Yesterday's synthetic payments, generated during the night runs (00-05 UTC).
    # Several runs write the same deterministic data; silver keeps one copy per payment_id.
    if now.hour < 6:
        yesterday = (now - timedelta(days=1)).date()
        run.step("synthetic_payments", lambda: synthetic_records(yesterday))

    cg = CoinGeckoClient()
    run.step("coingecko_simple_price", lambda: [cg.simple_price()])
    for asset in ASSETS:
        if asset.coinbase_product is None:  # USDC, EURC: no reliable Coinbase pair
            # Quote in the peg currency (EURC in EUR), so the peg check needs no FX rate
            vs = (asset.peg_currency or "USD").lower()
            run.step(
                f"coingecko_history_{asset.asset_id}",
                lambda a=asset, v=vs: [cg.market_chart_range(a.coingecko_id, now - timedelta(hours=2), now, vs_currency=v)],
            )

    cb = CoinbaseClient()
    for asset in ASSETS:
        if asset.coinbase_product:
            run.step(
                f"coinbase_candles_{asset.asset_id}",
                lambda a=asset: [cb.candles(a.coinbase_product, now - CANDLE_LOOKBACK, now, granularity=60)],
            )


def backfill_7d(run: Run) -> None:
    """One-off: 7 days of CoinGecko history for assets without a Coinbase pair.

    Asks day by day, but note: CoinGecko only returns 5-minute points for the most
    recent 24 hours; older days come back HOURLY whatever the window size
    (observed 2026-12-02: 168 points for 7 days). Overlap is removed in silver.
    """
    now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    cg = CoinGeckoClient()
    for asset in ASSETS:
        if asset.coinbase_product is None:
            vs = (asset.peg_currency or "USD").lower()
            for day in range(7, 0, -1):
                end = now - timedelta(days=day - 1)
                run.step(
                    f"coingecko_backfill_{asset.asset_id}_d{day}",
                    lambda a=asset, v=vs, e=end: [
                        cg.market_chart_range(a.coingecko_id, e - timedelta(days=1), e, vs_currency=v)
                    ],
                )


def backfill_candles_48h(run: Run) -> None:
    """One-off: refill the last 48 hours of Coinbase 1-minute candles (e.g. after missed runs).

    Coinbase keeps full candle history, so a gap can always be refilled. 48 h = ~10
    requests per pair. Overlap with existing data is removed in silver.
    """
    now = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    cb = CoinbaseClient()
    for asset in ASSETS:
        if asset.coinbase_product:
            run.step(
                f"coinbase_backfill_{asset.asset_id}",
                lambda a=asset: cb.candles_range(a.coinbase_product, now - timedelta(hours=48), now, granularity=60),
            )


def payments_backfill(run: Run) -> None:
    """One-off: synthetic payments for every day from START_DATE to yesterday."""
    yesterday = (datetime.now(timezone.utc) - timedelta(days=1)).date()
    for day in synthetic.days_between(synthetic.START_DATE, yesterday):
        run.step(f"synthetic_payments_{day.isoformat()}", lambda d=day: synthetic_records(d))


# Stablecoins with real depeg episodes in their Coinbase history, used to TRAIN the
# depeg model (our live data has no depegs). DAI fell to ~0.90 with USDC in the
# March 2023 SVB crisis; USDT wobbled in the May 2022 Terra/LUNA collapse.
HISTORY_PRODUCTS = ("DAI-USD", "USDT-USD")
HISTORY_START = datetime(2022, 1, 1, tzinfo=timezone.utc)
HISTORY_END = datetime(2024, 1, 1, tzinfo=timezone.utc)


def history_hourly(run: Run) -> None:
    """One-off: 2022-2023 HOURLY Coinbase candles for model training.

    Written as dataset 'candles_hist' so it never mixes with the live minute candles.
    2 years / 300 candles per request = ~59 requests per product.
    """
    cb = CoinbaseClient()

    def fetch(product: str) -> list:
        records = cb.candles_range(product, HISTORY_START, HISTORY_END, granularity=3600)
        for r in records:
            r.dataset = "candles_hist"
        return records

    for product in HISTORY_PRODUCTS:
        run.step(f"coinbase_history_{product.lower()}", lambda p=product: fetch(p))


def fx_daily(run: Run) -> None:
    rb = RiksbankClient()
    for pair in ("USDSEK", "EURSEK"):
        run.step(f"riksbank_{pair.lower()}", lambda p=pair: [rb.latest(p)])


def mica_weekly(run: Run) -> None:
    esma = EsmaMicaClient()
    run.step("esma_mica_register", esma.download_all)


JOBS: dict[str, Callable[[Run], None]] = {
    "market_hourly": market_hourly,
    "fx_daily": fx_daily,
    "mica_weekly": mica_weekly,
    "backfill_7d": backfill_7d,
    "backfill_candles_48h": backfill_candles_48h,
    "payments_backfill": payments_backfill,
    "history_hourly": history_hourly,
}


def load_dotenv_if_present(path: str = ".env") -> None:
    """Local runs only: read keys from .env. On GCP and Databricks keys come from secrets."""
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def main(argv: list[str] | None = None) -> int:
    load_dotenv_if_present()
    parser = argparse.ArgumentParser(description="PegWatch bronze ingestion")
    parser.add_argument("--job", required=True, choices=sorted(JOBS))
    parser.add_argument(
        "--sink",
        default=os.environ.get("PEGWATCH_BRONZE_URI", "data/bronze"),
        help="gs://bucket[/prefix] or a folder path (default: $PEGWATCH_BRONZE_URI or data/bronze)",
    )
    args = parser.parse_args(argv)

    sink = sink_from_uri(args.sink)
    run = Run(args.job, sink)
    log("job_started", job=args.job, sink=repr(sink))
    started = time.monotonic()
    JOBS[args.job](run)
    log(
        "job_finished",
        job=args.job,
        records=run.written,
        errors=len(run.errors),
        seconds=round(time.monotonic() - started, 2),
    )
    return 1 if run.errors else 0


if __name__ == "__main__":
    sys.exit(main())

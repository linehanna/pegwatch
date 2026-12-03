"""Synthetic corporate clients and cross-border payments. ALL DATA IS FICTIONAL.

Deterministic: the same date always produces exactly the same payments (seeded RNG),
so GCP and Databricks generate identical data and their outputs can be compared 1:1.

Each payment carries a hidden `_label` saying which situation was planted. It is NOT
part of the gold contract; it exists so we can measure how well the alerts catch
planted anomalies (precision / recall).

Situations planted:
- normal          ordinary payment
- large_amount    8-20x the client's typical size            -> should become PAYMENT_ANOMALY
- night_time      sent 00:00-04:59 UTC (01-05 Stockholm)     -> should become PAYMENT_ANOMALY
- usdt_route      stablecoin payment in USDT (not MiCA-authorised in the EU) -> MICA_BREACH
- bad_provider    stablecoin payment via a provider without MiCA authorisation -> MICA_BREACH
(usdt_route also happens "naturally" in a small share of USD stablecoin payments.)
"""

from __future__ import annotations

import math
import random
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone

GENERATOR_VERSION = "v1"
START_DATE = date(2026, 11, 26)  # first day PegWatch collected market data

CITIES = ["Göteborg", "Mölndal", "Malmö", "Uppsala", "Luleå", "Kungsbacka", "Borås", "Örebro",
          "Tampere", "Turku", "Bergen", "Aarhus", "Tallinn", "Riga", "Vilnius", "Hamburg"]
INDUSTRIES = ["Stål", "Logistik", "Trävaror", "Fisk", "Teknik", "Bygg", "Energi", "Mode",
              "Livsmedel", "Frakt", "Pappersbruk", "Maskin"]
COUNTRY_OF_CITY = {
    "Göteborg": "SE", "Mölndal": "SE", "Malmö": "SE", "Uppsala": "SE", "Luleå": "SE",
    "Kungsbacka": "SE", "Borås": "SE", "Örebro": "SE", "Tampere": "FI", "Turku": "FI",
    "Bergen": "NO", "Aarhus": "DK", "Tallinn": "EE", "Riga": "LV", "Vilnius": "LT", "Hamburg": "DE",
}
SUFFIX = {"SE": "AB", "FI": "Oy", "NO": "AS", "DK": "A/S", "EE": "OÜ", "LV": "SIA", "LT": "UAB", "DE": "GmbH"}

# segment: (share of clients, typical payment in EUR, payments per weekday (min, max))
SEGMENTS = {"SME": (0.50, 8_000, (1, 3)), "MID": (0.35, 60_000, (3, 8)), "LARGE": (0.15, 450_000, (8, 18))}

# Fictional crypto-asset service providers and their (fictional) MiCA authorisation
PROVIDERS = [
    ("Nordic Digital Custody", True, 40),
    ("Baltic Crypto Exchange", True, 30),
    ("EuroStable Pay", True, 25),
    ("Offshore Swap Ltd", False, 5),
]

CURRENCY_FROM_EUR = {"EUR": 1.0, "USD": 1.09, "SEK": 11.2}  # rough, only to size amounts


@dataclass(frozen=True)
class Client:
    client_id: str
    company_name: str
    country: str
    segment: str
    typical_amount_eur: float
    is_synthetic: bool = True


def generate_clients(n: int = 50) -> list[Client]:
    rng = random.Random(f"pegwatch-clients-{GENERATOR_VERSION}")
    clients, used = [], set()
    segments = list(SEGMENTS)
    weights = [SEGMENTS[s][0] for s in segments]
    while len(clients) < n:
        city, industry = rng.choice(CITIES), rng.choice(INDUSTRIES)
        if (city, industry) in used:
            continue
        used.add((city, industry))
        country = COUNTRY_OF_CITY[city]
        segment = rng.choices(segments, weights)[0]
        typical = SEGMENTS[segment][1] * math.exp(rng.gauss(0, 0.4))
        clients.append(Client(
            client_id=f"cli-{len(clients) + 1:03d}",
            company_name=f"{city} {industry} {SUFFIX[country]}",
            country=country,
            segment=segment,
            typical_amount_eur=round(typical, 2),
        ))
    return clients


def _pick_provider(rng: random.Random) -> tuple[str, bool]:
    name, authorised, _ = rng.choices(PROVIDERS, [p[2] for p in PROVIDERS])[0]
    return name, authorised


def generate_payments(day: date, clients: list[Client] | None = None) -> list[dict]:
    """All payments for one UTC day. Same day -> same output, on any machine."""
    clients = clients or generate_clients()
    rng = random.Random(f"pegwatch-payments-{GENERATOR_VERSION}-{day.isoformat()}")
    weekend = day.weekday() >= 5
    payments: list[dict] = []

    for client in clients:
        lo, hi = SEGMENTS[client.segment][2]
        count = rng.randint(lo, hi)
        if weekend:
            count = sum(rng.random() < 0.2 for _ in range(count))

        for _ in range(count):
            label = rng.choices(
                ["normal", "large_amount", "night_time", "usdt_route", "bad_provider"],
                [0.955, 0.015, 0.012, 0.010, 0.008],
            )[0]

            currency = rng.choices(["EUR", "USD", "SEK"], [0.55, 0.30, 0.15])[0]
            if label in ("usdt_route", "bad_provider"):
                currency = "USD" if label == "usdt_route" else rng.choice(["EUR", "USD"])

            # rail and stablecoin
            if label in ("usdt_route", "bad_provider"):
                rail = "STABLECOIN"
            elif currency == "EUR":
                rail = rng.choices(["SEPA", "STABLECOIN"], [0.80, 0.20])[0]
            elif currency == "USD":
                rail = rng.choices(["SWIFT", "STABLECOIN"], [0.75, 0.25])[0]
            else:
                rail = "SWIFT"

            asset_id = provider = provider_ok = None
            if rail == "STABLECOIN":
                if label == "usdt_route":
                    asset_id = "usdt"
                elif currency == "EUR":
                    asset_id = "eurc"
                else:
                    asset_id = rng.choices(["usdc", "usdt"], [0.92, 0.08])[0]
                    if asset_id == "usdt" and label == "normal":
                        label = "usdt_route"  # happened naturally; still a MiCA issue
                if label == "bad_provider":
                    provider, provider_ok = "Offshore Swap Ltd", False
                else:
                    provider, provider_ok = _pick_provider(rng)
                    while not provider_ok:  # unauthorised providers only via the planted case
                        provider, provider_ok = _pick_provider(rng)

            # amount
            amount_eur = client.typical_amount_eur * math.exp(rng.gauss(0, 0.6))
            if label == "large_amount":
                amount_eur *= rng.uniform(8, 20)
            amount = round(amount_eur * CURRENCY_FROM_EUR[currency], 2)

            # time: business hours 06-17 UTC (07-18 Stockholm), or night for the planted case
            hour = rng.randint(0, 4) if label == "night_time" else rng.randint(6, 16)
            ts = datetime(day.year, day.month, day.day, hour, rng.randint(0, 59), rng.randint(0, 59), tzinfo=timezone.utc)

            payments.append({
                "client_id": client.client_id,
                "ts": ts.isoformat(),
                "amount": f"{amount:.2f}",  # string: exact decimal on both platforms
                "currency": currency,
                "rail": rail,
                "asset_id": asset_id,
                "provider": provider,
                "provider_mica_authorised": provider_ok,
                "is_synthetic": True,
                "_label": label,
            })

    payments.sort(key=lambda p: (p["ts"], p["client_id"]))
    for i, p in enumerate(payments, start=1):
        p["payment_id"] = f"pay-{day.isoformat()}-{i:04d}"
    return payments


def clients_as_dicts() -> list[dict]:
    return [asdict(c) for c in generate_clients()]


def days_between(start: date, end: date) -> list[date]:
    return [start + timedelta(days=i) for i in range((end - start).days + 1)]

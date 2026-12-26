"""Regenerate static demo profiles; never calls the cloud."""
import csv
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from csv_profile import profile_csv, profile_json

PUBLIC = ROOT / "frontend" / "public"
rng = random.Random(17)
columns = ["station_id", "region", "power_kw", "daily_sessions", "price_kwh", "operational"]
rows = []
for index in range(1, 101):
    rows.append([f"DEMO-{index:03d}", rng.choice(["North", "East", "Central", "West"]),
                 rng.choice([50, 90, 120, 180, 240]), rng.randint(2, 50),
                 rng.choice([6.5, 7.2, 8.1, 9.0]), "true" if index % 13 else "false"])
# Deliberate missing data, a duplicate and a numeric outlier.
base = [row.copy() for row in rows]
for index in (3, 8, 21, 47, 78):
    base[index][3] = ""
for index in (9, 51, 72):
    base[index][4] = ""
base[91][3] = 450
base.append(base[4].copy())
improved = [row.copy() for row in rows]
reports = []
for name, records in [("sample-operations.csv", base), ("sample-operations-cleaned.csv", improved)]:
    path = PUBLIC / name
    with path.open("w", encoding="utf-8", newline="") as dest:
        writer = csv.writer(dest, lineterminator="\n")
        writer.writerow(columns)
        writer.writerows(records)
    reports.append({"upload_id": name, "filename": name, "status": "COMPLETED",
                    "profile": profile_csv(path.read_bytes())})
sample_json = [
    {"device_id": "DEMO-A", "region": "North", "latency_ms": 12, "healthy": True},
    {"device_id": "DEMO-B", "region": "East", "latency_ms": 16, "healthy": True},
    {"device_id": "DEMO-C", "region": "North", "latency_ms": None, "healthy": False},
    {"device_id": "DEMO-D", "region": "West", "latency_ms": 18, "healthy": True},
    {"device_id": "DEMO-E", "region": "East", "latency_ms": 15, "healthy": True},
    {"device_id": "DEMO-F", "region": "West", "latency_ms": 20, "healthy": True},
    {"device_id": "DEMO-G", "region": "North", "latency_ms": 400, "healthy": False},
    {"device_id": "DEMO-H", "latency_ms": 19, "healthy": True},
]
sample_json.append(sample_json[1].copy())
json_path = PUBLIC / "sample-latency.json"
json_path.write_text(json.dumps(sample_json, indent=2) + "\n", encoding="utf-8")
reports.append({"upload_id": json_path.name, "filename": json_path.name,
                "status": "COMPLETED", "profile": profile_json(json_path.read_bytes())})
(PUBLIC / "demo-reports.json").write_text(json.dumps(reports, indent=2, allow_nan=False) + "\n", encoding="utf-8")

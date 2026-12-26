"""Regenerate static demo profiles; never calls the cloud."""
import csv
import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from csv_profile import profile_csv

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
(PUBLIC / "demo-reports.json").write_text(json.dumps(reports, indent=2, allow_nan=False) + "\n", encoding="utf-8")

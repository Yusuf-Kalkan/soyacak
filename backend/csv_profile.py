"""Profile a small UTF-8 CSV upload and return a JSON-serializable summary."""

import csv
import io
import json
import sys
from decimal import Decimal, InvalidOperation, localcontext
from pathlib import Path


MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_COLUMNS = 100
MAX_HEADER_LENGTH = 128


class CSVProfileError(ValueError):
    """The uploaded file cannot be profiled as a supported CSV."""


def _parse_number(value):
    if len(value) > 64 or "_" in value:
        return None
    try:
        number = Decimal(value)
    except InvalidOperation:
        return None
    if number.is_finite() and -100 <= number.adjusted() <= 100:
        return number
    return None


class _ColumnProfile:
    def __init__(self, name):
        self.name = name
        self.missing = 0
        self.numeric_count = 0
        self.has_text = False
        self.minimum = None
        self.maximum = None
        self.total = Decimal(0)

    def add(self, raw_value):
        value = raw_value.strip()
        if not value:
            self.missing += 1
            return
        if self.has_text:
            return
        number = _parse_number(value)
        if number is None:
            self.has_text = True
            return
        self.numeric_count += 1
        self.minimum = number if self.minimum is None else min(self.minimum, number)
        self.maximum = number if self.maximum is None else max(self.maximum, number)
        self.total += number

    def summary(self):
        result = {"name": self.name, "missing": self.missing, "numeric": None}
        if not self.has_text and self.numeric_count:
            result["numeric"] = {
                "min": float(self.minimum),
                "max": float(self.maximum),
                "mean": float(self.total / self.numeric_count),
            }
        return result


def profile_csv(raw):
    """Accept CSV bytes and return row, column, missing-value and numeric counts."""
    if len(raw) > MAX_FILE_BYTES:
        raise CSVProfileError("File exceeds the 2 MiB upload limit.")
    try:
        content = raw.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise CSVProfileError("Save the file as UTF-8 CSV and try again.") from error
    if "\x00" in content:
        raise CSVProfileError("The file contains a null character.")

    reader = csv.reader(io.StringIO(content, newline=""), strict=True)
    try:
        headers = [value.strip() for value in next(reader, [])]
        if not 1 <= len(headers) <= MAX_COLUMNS:
            raise CSVProfileError("The CSV needs between 1 and 100 columns.")
        if any(not value or len(value) > MAX_HEADER_LENGTH for value in headers):
            raise CSVProfileError("Each column name needs 1 to 128 characters.")
        if len(set(headers)) != len(headers):
            raise CSVProfileError("Column names must be unique.")

        columns = [_ColumnProfile(name) for name in headers]
        row_count = 0
        with localcontext() as context:
            context.prec = 280
            for row in reader:
                if not row:
                    continue
                if len(row) != len(columns):
                    raise CSVProfileError(f"Unexpected number of fields at line {reader.line_num}.")
                row_count += 1
                for column, value in zip(columns, row):
                    column.add(value)
            summaries = [column.summary() for column in columns]
    except csv.Error as error:
        raise CSVProfileError(f"Invalid CSV at line {reader.line_num}.") from error

    return {
        "rows": row_count,
        "columns": len(columns),
        "missing": sum(column["missing"] for column in summaries),
        "column_profiles": summaries,
    }


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python backend/csv_profile.py <file.csv>")
    try:
        with Path(sys.argv[1]).open("rb") as source:
            result = profile_csv(source.read(MAX_FILE_BYTES + 1))
    except (OSError, CSVProfileError) as error:
        raise SystemExit(str(error)) from error
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()

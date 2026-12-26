"""Bounded, versioned data quality reports for UTF-8 CSV and flat JSON arrays."""
import csv
import io
import json
import math
import sys
from decimal import Decimal, InvalidOperation
from pathlib import Path

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_COLUMNS = 100
MAX_HEADER_LENGTH = 128
MAX_ROWS = 100_000
MAX_CELLS = 500_000


class CSVProfileError(ValueError):
    """A supplied dataset does not meet the supported format or size limits."""


def _parse_number(value):
    if len(value) > 64 or "_" in value:
        return None
    try:
        number = Decimal(value)
    except InvalidOperation:
        return None
    return number if number.is_finite() and -100 <= number.adjusted() <= 100 else None


def _decode(raw):
    if not raw or len(raw) > MAX_FILE_BYTES:
        raise CSVProfileError("Choose a non-empty file up to 2 MiB.")
    try:
        content = raw.decode("utf-8-sig")
    except UnicodeDecodeError as error:
        raise CSVProfileError("Save the file as UTF-8 and try again.") from error
    if "\x00" in content:
        raise CSVProfileError("The file contains a null character.")
    return content


def _headers(headers):
    if not 1 <= len(headers) <= MAX_COLUMNS:
        raise CSVProfileError("The dataset needs between 1 and 100 columns.")
    if any(not value.strip() or len(value) > MAX_HEADER_LENGTH or "\x00" in value for value in headers):
        raise CSVProfileError("Each column name needs 1 to 128 characters.")
    if len(set(headers)) != len(headers):
        raise CSVProfileError("Column names must be unique.")
    return headers


def _quantile(numbers, fraction):
    position = (len(numbers) - 1) * fraction
    lower = int(position)
    upper = min(lower + 1, len(numbers) - 1)
    return numbers[lower] + (numbers[upper] - numbers[lower]) * (position - lower)


def _numeric_stats(values):
    values.sort()
    minimum, maximum = values[0], values[-1]
    n = len(values)
    q1, median, q3 = (_quantile(values, f) for f in (0.25, 0.5, 0.75))
    iqr = q3 - q1
    lower, upper = q1 - 1.5 * iqr, q3 + 1.5 * iqr
    # Equal-width bins, with the maximum included in the last bin.
    if minimum == maximum:
        histogram = [{"lower": minimum, "upper": maximum, "count": n}]
    else:
        width = (maximum - minimum) / 8
        counts = [0] * 8
        for value in values:
            counts[min(7, max(0, int((value - minimum) / width)))] += 1
        histogram = [{"lower": minimum + width * i,
                      "upper": maximum if i == 7 else minimum + width * (i + 1),
                      "count": count} for i, count in enumerate(counts)]
    return {"min": minimum, "max": maximum, "mean": math.fsum(values) / n,
            "median": median, "q1": q1, "q3": q3,
            "outliers": sum(value < lower or value > upper for value in values),
            "histogram": histogram}


class _ColumnProfile:
    def __init__(self, name):
        self.name = name
        self.missing = 0
        self.distinct = set()
        self.types = set()
        self.numbers = []

    def add(self, value):
        if value == "":
            self.missing += 1
            return
        self.distinct.add(value)
        if value.lower() in ("true", "false"):
            self.types.add("boolean")
        else:
            number = _parse_number(value)
            self.types.add("numeric" if number is not None else "text")
            if number is not None:
                self.numbers.append(float(number))

    def summary(self):
        kind = next(iter(self.types)) if len(self.types) == 1 else ("mixed" if self.types else "empty")
        result = {"name": self.name, "missing": self.missing, "type": kind,
                  "distinct": len(self.distinct), "numeric": None}
        if kind == "numeric":
            result["numeric"] = _numeric_stats(self.numbers)
        return result


def _profile(headers, rows, source_format):
    columns = [_ColumnProfile(name) for name in _headers(headers)]
    seen = set()
    duplicate_rows = row_count = 0
    for row in rows:
        row_count += 1
        if row_count > MAX_ROWS or row_count * len(columns) > MAX_CELLS:
            raise CSVProfileError("The dataset exceeds 100,000 rows or 500,000 cells.")
        normalized = tuple(value.strip() for value in row)
        if normalized in seen:
            duplicate_rows += 1
        else:
            seen.add(normalized)
        for column, value in zip(columns, normalized):
            column.add(value)
    summaries = [column.summary() for column in columns]
    missing = sum(column["missing"] for column in summaries)
    return {"schema_version": 2, "format": source_format, "rows": row_count,
            "columns": len(columns), "missing": missing, "duplicate_rows": duplicate_rows,
            "column_profiles": summaries}


def profile_csv(raw):
    reader = csv.reader(io.StringIO(_decode(raw), newline=""), strict=True)
    try:
        headers = _headers([value.strip() for value in next(reader, [])])

        def rows():
            for row in reader:
                if not row:
                    continue
                if len(row) != len(headers):
                    raise CSVProfileError(f"Unexpected number of fields at line {reader.line_num}.")
                yield row

        return _profile(headers, rows(), "csv")
    except csv.Error as error:
        raise CSVProfileError(f"Invalid CSV at line {reader.line_num}.") from error


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise CSVProfileError("JSON object keys must be unique.")
        result[key] = value
    return result


def _reject_constant(value):
    raise CSVProfileError("JSON must contain finite values.")


def profile_json(raw):
    try:
        data = json.loads(_decode(raw), object_pairs_hook=_unique_object,
                          parse_float=Decimal, parse_constant=_reject_constant)
    except CSVProfileError:
        raise
    except (ValueError, InvalidOperation, RecursionError) as error:
        raise CSVProfileError("Provide a valid JSON array of flat objects.") from error
    if not isinstance(data, list) or not data or len(data) > MAX_ROWS:
        raise CSVProfileError("JSON must be a non-empty array of at most 100,000 flat objects.")
    headers = {}
    for record in data:
        if not isinstance(record, dict):
            raise CSVProfileError("JSON must be an array of flat objects.")
        for key, value in record.items():
            if isinstance(value, (dict, list)):
                raise CSVProfileError("Nested JSON objects and arrays are not supported.")
            if isinstance(value, str) and "\x00" in value:
                raise CSVProfileError("The file contains a null character.")
            headers[key] = None
            if len(headers) > MAX_COLUMNS or len(data) * len(headers) > MAX_CELLS:
                raise CSVProfileError("The dataset exceeds 100 columns or 500,000 cells.")

    def normalize(value):
        if value is None:
            return ""
        if type(value) is bool:
            return str(value).lower()
        return str(value)

    return _profile(list(headers), ([normalize(record.get(key)) for key in headers]
                                     for record in data), "json")


def profile_file(raw, extension):
    if extension == "csv":
        return profile_csv(raw)
    if extension == "json":
        return profile_json(raw)
    raise CSVProfileError("Unsupported dataset format.")


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python backend/csv_profile.py <file.csv|file.json>")
    path = Path(sys.argv[1])
    try:
        with path.open("rb") as source:
            result = profile_file(source.read(MAX_FILE_BYTES + 1), path.suffix.lower()[1:])
    except (OSError, CSVProfileError) as error:
        raise SystemExit(str(error)) from error
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()

export const fileLimit = 2 * 1024 * 1024;
export const issueLabels = {
  missing: "Missing values",
  invalid: "Type mismatches",
  outlier: "Numeric outliers",
  duplicate: "Duplicate rows",
};

const delimiters = [",", ";", "\t", "|"];
const decimalPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const paddedInteger = /^[+-]?0\d+$/;

function csvRecords(text, delimiter, limit) {
  const records = [];
  let row = [], value = "", state = "start", line = 1, rowLine = 1;

  function addField() {
    row.push(value);
    if (row.length > 100) throw new Error("Files can have up to 100 columns.");
    value = "";
    state = "start";
  }

  function addRow() {
    if (row.length || state !== "start") {
      addField();
      records.push({ values: row, line: rowLine });
    }
    row = [];
    rowLine = line + 1;
  }

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const newline = char === "\r" || char === "\n";
    if (char === "\r" && text[i + 1] === "\n") i++;
    if (state === "quoted") {
      if (char === '"' && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (char === '"') {
        state = "closed";
      } else {
        value += newline ? "\n" : char;
      }
    } else if (newline) {
      addRow();
      if (records.length >= limit) return records;
    } else if (char === delimiter) {
      addField();
    } else if (char === '"' && state === "start") {
      state = "quoted";
    } else if (state === "closed" || char === '"') {
      throw new Error(`Unexpected character in CSV on line ${line}.`);
    } else {
      value += char;
      state = "plain";
    }
    if (newline) line++;
  }
  if (state === "quoted") throw new Error(`Unclosed quote in CSV starting on line ${rowLine}.`);
  addRow();
  return records;
}

function detectDelimiter(text) {
  let best = ",", bestScore = 0;
  for (const delimiter of delimiters) {
    try {
      const records = csvRecords(text, delimiter, 9);
      const width = records[0]?.values.length ?? 0;
      if (width < 2) continue;
      const matches = records.slice(1).filter(row => row.values.length === width).length;
      const score = (matches + 1) / records.length * 1000 + width;
      if (score > bestScore) {
        best = delimiter;
        bestScore = score;
      }
    } catch {
      // A different separator can make a quoted field appear unquoted.
    }
  }
  return best;
}

export function parseDataset(text, format, separator = "auto") {
  if (text.length > fileLimit) throw new Error("Choose a file up to 2 MiB.");
  text = text.replace(/^\uFEFF/, "");
  if (!text.trim()) throw new Error("The file is empty.");
  let columns, rows, delimiter;
  if (format === "json") {
    let values;
    try {
      values = JSON.parse(text);
    } catch {
      throw new Error("This file contains invalid JSON.");
    }
    if (!Array.isArray(values) || !values.length) {
      throw new Error("JSON files need an array of flat objects.");
    }
    if (values.length > 100000) throw new Error("Files can have up to 100,000 rows.");
    const names = new Set();
    for (const record of values) {
      if (!record || typeof record !== "object" || Array.isArray(record) ||
          Object.values(record).some(value => value !== null &&
            (typeof value === "object" || (typeof value === "number" && !Number.isFinite(value))))) {
        throw new Error("Use flat JSON objects with strings, numbers, booleans, or null.");
      }
      for (const name of Object.keys(record)) names.add(name);
      if (names.size > 100) throw new Error("Files can have up to 100 columns.");
    }
    columns = [...names];
    validateBounds(columns, values.length);
    rows = values.map((record, index) => ({
      line: index + 1,
      values: columns.map(name => Object.hasOwn(record, name) ? record[name] : null),
    }));
  } else {
    if (separator !== "auto" && !delimiters.includes(separator)) throw new Error("Invalid CSV separator.");
    delimiter = separator === "auto" ? detectDelimiter(text) : separator;
    const records = csvRecords(text, delimiter, 100002);
    if (!records.length) throw new Error("The CSV file has no header.");
    columns = records[0].values.map(name => name.trim());
    rows = records.slice(1);
    validateBounds(columns, rows.length);
    const invalid = rows.find(row => row.values.length !== columns.length);
    if (invalid) {
      throw new Error(`Line ${invalid.line} has ${invalid.values.length} fields. Expected ${columns.length}. Check the delimiter or fix that line.`);
    }
  }
  return { columns, rows, delimiter, format };
}

function validateBounds(columns, rows) {
  if (!columns.length || columns.some(name => !name.trim()) || new Set(columns).size !== columns.length) {
    throw new Error("Column names must be non-empty and unique.");
  }
  if (rows > 100000 || columns.length * rows > 500000) {
    throw new Error("Files can have up to 100,000 rows and 500,000 cells.");
  }
}

function cellType(value, decimalComma) {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (/^(true|false)$/i.test(value)) return "boolean";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value) return "date";
  }
  if (decimalPattern.test(numberText(value, decimalComma)) && !paddedInteger.test(value) &&
      Number.isFinite(Number(numberText(value, decimalComma)))) return "number";
  return "text";
}

function numberText(value, decimalComma) {
  return decimalComma ? String(value).replace(",", ".") : String(value);
}

function quantile(values, position) {
  const index = (values.length - 1) * position;
  const left = Math.floor(index), fraction = index - left;
  return values[left] * (1 - fraction) + values[Math.ceil(index)] * fraction;
}

function summarizeNumbers(numbers) {
  const sorted = numbers.map(entry => entry.number).sort((a, b) => a - b);
  const min = sorted[0], max = sorted.at(-1);
  const scale = Math.max(1, Math.abs(min), Math.abs(max));
  const lower = min / scale, range = max / scale - lower;
  const count = range ? 8 : 1;
  const bins = Array.from({ length: count }, (_, index) => ({
    lower: index === 0 ? min : (lower + range * index / count) * scale,
    upper: index === count - 1 ? max : (lower + range * (index + 1) / count) * scale,
    rows: new Set(),
  }));
  let scaledTotal = 0;
  for (const entry of numbers) {
    const value = entry.number / scale;
    scaledTotal += value;
    const bin = range ? Math.min(count - 1, Math.max(0, Math.floor((value - lower) / range * count))) : 0;
    bins[bin].rows.add(entry.index);
  }
  return {
    min, max, mean: scaledTotal / numbers.length * scale,
    median: quantile(sorted, 0.5), q1: quantile(sorted, 0.25), q3: quantile(sorted, 0.75), bins,
  };
}

export function profileDataset(dataset, overrides = new Map(), decimalComma = false) {
  const seen = new Set(), duplicates = new Set();
  dataset.rows.forEach((row, index) => {
    const key = JSON.stringify(row.values.map(value => typeof value === "string" ? value.trim() : value));
    if (seen.has(key)) duplicates.add(index);
    else seen.add(key);
  });

  const fields = dataset.columns.map((name, columnIndex) => {
    const missing = new Set(), invalid = new Set(), outlier = new Set();
    const counts = new Map(), values = [], distinct = new Set();
    let padded = false;
    dataset.rows.forEach((row, index) => {
      const raw = row.values[columnIndex];
      const value = typeof raw === "string" ? raw.trim() : raw;
      if (value === "" || value === null) {
        missing.add(index);
        return;
      }
      const type = cellType(value, decimalComma);
      if (typeof value === "string" && paddedInteger.test(value)) padded = true;
      counts.set(type, (counts.get(type) ?? 0) + 1);
      values.push({ index, type, value });
      distinct.add(value);
    });

    const majority = [...counts].sort((a, b) => b[1] - a[1])[0];
    const inferred = padded || !majority || majority[1] / values.length < 0.8 ? "text" : majority[0];
    const type = overrides.get(name) ?? inferred;
    const numbers = [];
    for (const entry of values) {
      if (type === "text") continue;
      const number = Number(numberText(entry.value, decimalComma));
      const overriddenNumber = type === "number" && overrides.has(name) &&
        typeof entry.value === "string" && paddedInteger.test(entry.value) && Number.isFinite(number);
      if (entry.type !== type && !overriddenNumber) invalid.add(entry.index);
      else if (type === "number") numbers.push({ index: entry.index, number });
    }

    const numeric = numbers.length ? summarizeNumbers(numbers) : null;
    if (numeric) {
      const { q1, q3 } = numeric;
      if (numbers.length >= 4 && q3 > q1) {
        const margin = 1.5 * (q3 - q1);
        for (const entry of numbers) {
          if (entry.number < q1 - margin || entry.number > q3 + margin) outlier.add(entry.index);
        }
      }
    }
    return { name, type, inferred, distinct: distinct.size, missing, invalid, outlier, numeric };
  });

  const totals = { duplicate: duplicates.size, missing: 0, invalid: 0, outlier: 0 };
  for (const field of fields) {
    for (const key of ["missing", "invalid", "outlier"]) totals[key] += field[key].size;
  }
  return { fields, duplicates, totals, rowCount: dataset.rows.length };
}

export function compareProfiles(current, baseline) {
  const left = new Map(baseline.fields.map(field => [field.name, field]));
  const right = new Map(current.fields.map(field => [field.name, field]));
  const changes = [];
  for (const name of new Set([...left.keys(), ...right.keys()])) {
    const before = left.get(name), after = right.get(name);
    if (!before || !after) {
      changes.push({ name, status: before ? "Removed" : "Added" });
      continue;
    }
    const missing = after.missing.size - before.missing.size;
    const invalid = after.invalid.size - before.invalid.size;
    const outlier = after.outlier.size - before.outlier.size;
    const sameType = before.type === after.type;
    if (sameType && !missing && !invalid && !outlier) continue;
    changes.push({ name, status: sameType ? "Changed" : `${before.type} → ${after.type}`, missing, invalid, outlier });
  }
  return changes;
}

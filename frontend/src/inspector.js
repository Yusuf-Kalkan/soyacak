import "./styles.css";
import "./inspect.css";
import { compareProfiles, fileLimit, issueLabels, parseDataset, profileDataset } from "./inspect-data.js";

const byId = id => document.getElementById(id);
const pageSize = 25;
const format = new Intl.NumberFormat("en", { maximumSignificantDigits: 10 });
const state = { source: null, dataset: null, profile: null, comparison: null, overrides: new Map(), filter: null, page: 0, field: null };
let sourceRead = 0, comparisonRead = 0;

const sample = `order_id,customer_id,region,order_date,amount,status
0001,C101,North,2026-10-01,125.00,paid
0002,C102,West,2026-10-02,42.50,paid
0003,C103,South,2026-10-03,,pending
0004,C104,East,2026-10-04,error,paid
0005,C105,North,2026-10-05,81.50,paid
0006,C106,West,2026-10-06,64.00,refunded
0007,C107,East,2026-10-07,900.00,paid
0002,C102,West,2026-10-02,42.50,paid`;
const updatedSample = `order_id,customer_id,region,order_date,amount,status
0001,C101,North,2026-10-01,125.00,paid
0002,C102,West,2026-10-02,42.50,paid
0003,C103,South,2026-10-03,39.50,pending
0004,C104,East,2026-10-04,54.00,paid
0005,C105,North,2026-10-05,81.50,paid
0006,C106,West,2026-10-06,64.00,refunded
0007,C107,East,2026-10-07,90.00,paid`;

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function showError(id, message = "") {
  const node = byId(id);
  node.hidden = !message;
  node.textContent = message;
}

function metrics(id, entries) {
  byId(id).replaceChildren(...entries.map(([label, value]) => {
    const group = element("div");
    group.append(element("dt", label), element("dd", value));
    return group;
  }));
}

function updateFilter(type, field = null, bin = null) {
  state.filter = type ? { type, field, bin } : null;
  state.page = 0;
  if (field !== null) state.field = field;
  renderRows();
  renderFindings();
  renderField();
  if (type) byId("rows-heading").scrollIntoView({ block: "nearest" });
}

function renderFindings() {
  const list = byId("issue-list");
  list.replaceChildren();
  const findings = [];
  if (state.profile.duplicates.size) findings.push({ type: "duplicate", field: null, count: state.profile.duplicates.size });
  state.profile.fields.forEach((field, index) => {
    for (const type of ["missing", "invalid", "outlier"]) {
      if (field[type].size) findings.push({ type, field: index, count: field[type].size });
    }
  });
  for (const finding of findings) {
    const name = finding.field === null ? "" : ` · ${state.profile.fields[finding.field].name}`;
    const button = element("button", `${issueLabels[finding.type]}${name} (${finding.count})`);
    button.className = "issue-button";
    button.type = "button";
    const selected = state.filter?.type === finding.type && state.filter.field === finding.field;
    button.setAttribute("aria-pressed", String(selected));
    button.addEventListener("click", () => {
      updateFilter(selected ? null : finding.type, finding.field);
      if (selected) byId("rows-heading").focus();
      else byId("clear-filter").focus({ preventScroll: true });
    });
    list.append(button);
  }
  if (!findings.length) list.append(element("p", "No findings in these checks."));
}

function renderField() {
  const field = state.profile.fields[state.field];
  const panel = byId("column-panel");
  panel.hidden = !field;
  if (!field) return;
  const select = byId("detail-column");
  if (select.options.length !== state.profile.fields.length ||
      state.profile.fields.some((item, index) => select.options[index]?.text !== item.name)) {
    select.replaceChildren(...state.profile.fields.map((item, index) => new Option(item.name, index)));
  }
  select.value = String(state.field);
  byId("detail-type").value = state.overrides.get(field.name) ?? "auto";
  byId("detail-type").options[0].text = `Auto (${field.inferred})`;
  const entries = [["Distinct", field.distinct], ["Missing", field.missing.size],
    ["Type mismatches", field.invalid.size], ["Outliers", field.outlier.size]];
  if (field.numeric) entries.push(["Min", field.numeric.min], ["Mean", field.numeric.mean],
    ["Median", field.numeric.median], ["Max", field.numeric.max]);
  metrics("column-stats", entries.map(([name, value]) => [name, format.format(value)]));
  renderDistribution(field);
}

function renderDistribution(field) {
  const section = byId("column-distribution");
  section.hidden = !field.numeric;
  if (!field.numeric) return;
  const { bins, min, max } = field.numeric;
  const full = Math.max(1, ...bins.map(bin => bin.rows.size));
  const selected = state.filter?.type === "distribution" && state.filter.field === state.field ? state.filter.bin : null;
  const range = bin => `${format.format(bin.lower)}–${format.format(bin.upper)}`;
  const selectedBin = selected === null ? null : bins[selected];
  byId("bin-range").textContent = selectedBin ? range(selectedBin) : `${format.format(min)}–${format.format(max)}`;
  byId("column-bins").replaceChildren(...bins.map((bin, index) => {
    const button = element("button");
    const label = `${range(bin)} · ${bin.rows.size} rows`;
    button.type = "button";
    button.disabled = !bin.rows.size;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(selected === index));
    button.style.height = `${Math.max(3, 100 * bin.rows.size / full)}%`;
    button.addEventListener("click", () => {
      updateFilter(selected === index ? null : "distribution", state.field, index);
      byId("rows-heading").focus();
    });
    return button;
  }));
}

function matchingRows(profile, filter) {
  if (!filter) return null;
  if (filter.type === "duplicate") return profile.duplicates;
  const field = profile.fields[filter.field];
  if (filter.type === "distribution") return field?.numeric?.bins[filter.bin]?.rows ?? null;
  return field?.[filter.type] ?? null;
}

function renderRows() {
  const { dataset, profile, filter } = state;
  const table = byId("data-table");
  const header = element("tr");
  header.append(element("th", dataset.format === "json" ? "Record" : "Line"));
  profile.fields.forEach((field, index) => {
    const th = element("th");
    th.scope = "col";
    th.classList.toggle("selected-column", state.field === index);
    const button = element("button", field.name);
    button.type = "button";
    button.className = "field-link";
    button.setAttribute("aria-label", `Inspect column ${field.name}`);
    button.addEventListener("click", () => {
      state.field = index;
      renderField();
      for (const cell of header.cells) cell.classList.toggle("selected-column", cell === th);
      byId("detail-type").focus();
    });
    th.append(button);
    header.append(th);
  });
  table.tHead.replaceChildren(header);

  const matches = matchingRows(profile, filter);
  const filtered = matches ? [...matches].sort((a, b) => a - b) : null;
  const total = filtered?.length ?? dataset.rows.length;
  const start = state.page * pageSize;
  const stop = Math.min(start + pageSize, total);
  const body = document.createDocumentFragment();
  for (let offset = start; offset < stop; offset++) {
    const index = filtered?.[offset] ?? offset;
    const row = dataset.rows[index];
    const tr = element("tr");
    const line = element("th", row.line);
    line.scope = "row";
    tr.append(line);
    row.values.forEach((value, column) => {
      const empty = value === null || (typeof value === "string" && !value.trim());
      const td = element("td", empty ? "(empty)" : value);
      if (empty) td.classList.add("empty-cell");
      else td.title = String(value);
      if (filter?.field === column || filter?.type === "duplicate") td.classList.add("flagged-cell");
      tr.append(td);
    });
    body.append(tr);
  }
  if (!total) {
    const tr = element("tr"), td = element("td", "This file has no data rows.");
    td.colSpan = dataset.columns.length + 1;
    tr.append(td);
    body.append(tr);
  }
  table.tBodies[0].replaceChildren(body);
  const fieldName = filter?.field != null ? ` · ${profile.fields[filter.field].name}` : "";
  byId("row-status").textContent = filter ? (issueLabels[filter.type] ?? "Selected numeric range") + fieldName : "All rows";
  byId("page-status").textContent = total ? `${start + 1}–${stop} of ${format.format(total)}` : "0 rows";
  byId("clear-filter").hidden = !filter;
  byId("previous-page").disabled = state.page === 0;
  byId("next-page").disabled = stop === total;
}

function renderComparison() {
  const container = byId("comparison-result");
  const source = state.comparison;
  container.hidden = true;
  byId("clear-comparison").hidden = !source;
  byId("compare-status").textContent = source
    ? `${state.source.name} → ${source.name}`
    : "Add an updated file to see what changed.";
  showError("comparison-error");
  if (!source) return;
  try {
    const next = parseDataset(source.text, source.format);
    const profile = profileDataset(next, state.overrides, byId("decimal-mark").value === "comma");
    const before = state.profile;
    const keys = [["Rows", "rowCount"], ["Missing values", "missing"], ["Type mismatches", "invalid"], ["Duplicate rows", "duplicate"]];
    metrics("compare-summary", keys.map(([label, key]) => [
      label, `${format.format(before[key] ?? before.totals[key])} → ${format.format(profile[key] ?? profile.totals[key])}`,
    ]));
    const rows = compareProfiles(profile, before).map(change => {
      const tr = element("tr");
      const name = element("th", change.name);
      name.scope = "row";
      tr.append(name, element("td", change.status));
      for (const key of ["missing", "invalid", "outlier"]) {
        const delta = change[key];
        tr.append(element("td", delta === undefined ? "—" : `${delta > 0 ? "+" : ""}${format.format(delta)}`));
      }
      return tr;
    });
    if (!rows.length) {
      const row = element("tr"), cell = element("td", "No column changes in these checks.");
      cell.colSpan = 5;
      row.append(cell);
      rows.push(row);
    }
    byId("compare-table").tBodies[0].replaceChildren(...rows);
    container.hidden = false;
  } catch (error) {
    showError("comparison-error", error.message);
  }
}

function renderProfile() {
  state.profile = profileDataset(state.dataset, state.overrides, byId("decimal-mark").value === "comma");
  if (state.filter && !matchingRows(state.profile, state.filter)?.size) state.filter = null;
  state.page = 0;
  metrics("summary", [["Rows", state.profile.rowCount], ["Columns", state.profile.fields.length],
    ["Missing cells", state.profile.totals.missing], ["Duplicate rows", state.profile.totals.duplicate]]
    .map(([label, value]) => [label, format.format(value)]));
  renderRows();
  renderFindings();
  renderField();
  renderComparison();
}

function parseSource() {
  showError("inspect-error");
  const { source } = state;
  const options = byId("file-options");
  options.hidden = false;
  byId("filename").textContent = source.name;
  const delimiter = byId("separator");
  delimiter.disabled = source.format !== "csv";
  try {
    state.dataset = parseDataset(source.text, source.format, delimiter.value === "tab" ? "\t" : delimiter.value);
    const symbol = state.dataset.delimiter;
    delimiter.options[0].text = symbol ? `Auto (${{ ",": "comma", ";": "semicolon", "\t": "tab", "|": "pipe" }[symbol]})` : "Auto";
    state.filter = null;
    state.field = 0;
    renderProfile();
    byId("workspace-report").hidden = false;
  } catch (error) {
    byId("workspace-report").hidden = true;
    showError("inspect-error", error.message);
  }
}

function setSource(source, comparison = null) {
  state.source = source;
  state.comparison = comparison;
  state.overrides.clear();
  byId("separator").value = "auto";
  byId("decimal-mark").value = "dot";
  parseSource();
}

async function readFile(file) {
  if (!file.size || file.size > fileLimit) throw new Error("Choose a non-empty file up to 2 MiB.");
  const extension = file.name.split(".").at(-1).toLowerCase();
  if (extension !== "csv" && extension !== "json") throw new Error("Choose a CSV or flat JSON file.");
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error("Save the file as UTF-8 and try again.");
  }
  return { name: file.name, format: extension, text };
}

function loadSample() {
  sourceRead++;
  comparisonRead++;
  setSource({ name: "sample-orders.csv", format: "csv", text: sample },
    { name: "sample-orders-cleaned.csv", format: "csv", text: updatedSample });
}

async function inspectFile(file) {
  if (!file) return;
  const request = ++sourceRead;
  try {
    const source = await readFile(file);
    if (request === sourceRead) {
      comparisonRead++;
      setSource(source);
    }
  } catch (error) {
    if (request === sourceRead) showError("inspect-error", error.message);
  }
}

byId("choose-file").addEventListener("click", () => byId("inspect-file").click());
byId("choose-comparison").addEventListener("click", () => byId("comparison-file").click());
byId("load-sample").addEventListener("click", loadSample);
byId("inspect-file").addEventListener("change", event => {
  const input = event.target, file = input.files[0];
  input.value = "";
  inspectFile(file);
});
const dropZone = byId("inspect-drop-zone");
dropZone.addEventListener("dragover", event => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  dropZone.classList.add("is-dragging");
});
dropZone.addEventListener("dragleave", event => {
  if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove("is-dragging");
});
dropZone.addEventListener("drop", event => {
  const file = event.dataTransfer.files[0];
  if (!file) return;
  event.preventDefault();
  dropZone.classList.remove("is-dragging");
  inspectFile(file);
});
byId("comparison-file").addEventListener("change", async event => {
  const input = event.target, file = input.files[0], request = ++comparisonRead;
  input.value = "";
  if (!file) return;
  try {
    const source = await readFile(file);
    if (request === comparisonRead) {
      state.comparison = source;
      renderComparison();
    }
  } catch (error) {
    if (request === comparisonRead) showError("comparison-error", error.message);
  }
});
byId("clear-comparison").addEventListener("click", () => {
  comparisonRead++;
  state.comparison = null;
  renderComparison();
  byId("choose-comparison").focus();
});
byId("separator").addEventListener("change", parseSource);
byId("decimal-mark").addEventListener("change", () => {
  if (!byId("workspace-report").hidden) renderProfile();
});
byId("detail-column").addEventListener("change", event => {
  state.field = Number(event.target.value);
  renderField();
  renderRows();
});
byId("detail-type").addEventListener("change", event => {
  const name = state.profile.fields[state.field].name, type = event.target.value;
  if (type === "auto") state.overrides.delete(name);
  else state.overrides.set(name, type);
  renderProfile();
});
byId("clear-filter").addEventListener("click", () => {
  updateFilter(null);
  byId("rows-heading").focus();
});
byId("previous-page").addEventListener("click", () => { state.page--; renderRows(); });
byId("next-page").addEventListener("click", () => { state.page++; renderRows(); });
if (new URLSearchParams(location.search).get("sample") === "1") loadSample();

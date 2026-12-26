import { InteractionRequiredAuthError, PublicClientApplication } from "@azure/msal-browser";
import "./styles.css";

// No tenant-specific identifiers or endpoints are required for the portfolio demo.
const tenantId = import.meta.env.VITE_ENTRA_TENANT_ID || "";
const clientId = import.meta.env.VITE_ENTRA_CLIENT_ID || "";
const scope = import.meta.env.VITE_ENTRA_SCOPE || "";
const apiUrl = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
const cloudConfigured = Boolean(tenantId && clientId && scope && apiUrl);
const maxBytes = 2 * 1024 * 1024;
const format = new Intl.NumberFormat("en", { maximumSignificantDigits: 8 });
const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
const byId = (id) => document.getElementById(id);
const statusLabels = { PENDING: "Processing", COMPLETED: "Completed", FAILED: "Failed" };
const fmt = (value) => value == null ? "—" : format.format(value);
const pct = (value) => value == null ? "—" : `${value.toFixed(1)}%`;
const completeness = (p) => p.rows * p.columns ? 100 * (1 - p.missing / (p.rows * p.columns)) : null;
const msal = cloudConfigured ? new PublicClientApplication({
  auth: { clientId, authority: `https://login.microsoftonline.com/${tenantId}`,
    redirectUri: `${window.location.origin}/`, postLogoutRedirectUri: `${window.location.origin}/`,
    navigateToLoginRequestUrl: false },
  cache: { cacheLocation: "sessionStorage" },
}) : null;

let mode = "signed-out";
let activeUpload;
let activeItem;
let baseline;
let historyItems = [];
let demoItems = [];
let authReady = false;
let generation = 0;

function showNotice(message = "", error = false) {
  const notice = byId("notice");
  notice.textContent = message;
  notice.classList.toggle("error", error);
  notice.hidden = !message;
}

async function api(path, options = {}) {
  if (mode !== "private") throw new Error("Sign in to access private data.");
  const account = msal.getActiveAccount();
  if (!account) throw new Error("Please sign in again.");
  const { accessToken } = await msal.acquireTokenSilent({ account, scopes: [scope] });
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${accessToken}`);
  const response = await fetch(`${apiUrl}${path}`, { ...options, headers });
  let data;
  try { data = await response.json(); } catch { throw new Error(`Unexpected API response (${response.status}).`); }
  if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status}).`);
  return data;
}

function setMode(next) {
  mode = next;
  document.body.dataset.mode = next;
  byId("workflow-nav").hidden = next !== "signed-out";
  byId("workspace-description").textContent = next === "demo" ? "Explore three reproducible sample profiles." : "Upload datasets and inspect your private reports.";
  generation += 1;
  activeUpload = activeItem = baseline = undefined;
  historyItems = [];
  byId("sign-in-panel").hidden = next !== "signed-out";
  byId("workspace").hidden = next === "signed-out";
  byId("demo-banner").hidden = next !== "demo";
  byId("upload-card").hidden = next !== "private";
  byId("refresh").hidden = next === "demo";
  byId("sign-out").hidden = next !== "private";
  byId("history-title").textContent = next === "demo" ? "Sample datasets" : "Recent uploads";
  byId("history-hint").textContent = next === "demo" ? "Generated sample data only" : "Latest 50 uploads";
  byId("account-name").textContent = next === "private" ? msal.getActiveAccount()?.name || "Signed in" : "";
  byId("environment").textContent = next === "demo" ? "Synthetic demo" : cloudConfigured ? "AWS + Azure" : "Portfolio preview";
  byId("history-search").value = "";
  byId("column-search").value = "";
  byId("history").replaceChildren();
  byId("result-data").hidden = true;
  byId("result-status").hidden = true;
  byId("result-message").textContent = "Upload a dataset or select a file from your history.";
  showNotice();
}

function handleError(error) {
  if (error instanceof InteractionRequiredAuthError) {
    setMode("signed-out");
    showNotice("Please sign in again to continue.", true);
  } else {
    showNotice(error.message || "Unexpected error.", true);
  }
}

function renderHistory() {
  const history = byId("history");
  const needle = byId("history-search").value.trim().toLowerCase();
  const filtered = historyItems.filter(item => (item.filename || item.upload_id).toLowerCase().includes(needle));
  history.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = needle ? "No matching datasets." : "No uploads yet.";
    history.append(empty);
    return;
  }
  for (const item of filtered) {
    const entry = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.filename ?? item.upload_id;
    button.classList.toggle("active", activeUpload === item.upload_id);
    if (activeUpload === item.upload_id) button.setAttribute("aria-current", "true");
    const details = document.createElement("small");
    details.textContent = item.created_at
      ? `${statusLabels[item.status] || item.status} · ${dateFormat.format(new Date(item.created_at))}`
      : statusLabels[item.status];
    button.append(details);
    button.addEventListener("click", () => {
      showNotice();
      openUpload(item.upload_id).catch(handleError);
    });
    entry.append(button);
    history.append(entry);
  }
}

async function refreshHistory() {
  const current = generation;
  const items = mode === "demo" ? demoItems : (await api("/uploads")).uploads;
  if (generation !== current) return;
  historyItems = items;
  renderHistory();
}

function inspectColumn(name, scroll = true) {
  byId("column-search").value = name;
  const profile = activeItem?.profile;
  if (!profile) return;
  renderTable(profile);
  const select = byId("numeric-select");
  if ([...select.options].some(o => o.value === name)) {
    select.value = name;
    renderDistribution();
  }
  byId("column-search").focus({preventScroll:true});
  if (scroll) byId("column-evidence").scrollIntoView({block:"start"});
}

function renderFindings(profile) {
  const missing = profile.missing ?? 0;
  const duplicates = profile.duplicate_rows;
  const profiledNumeric = profile.column_profiles.filter(c => c.numeric?.outliers != null);
  const outliers = profiledNumeric.reduce((n,c) => n + c.numeric.outliers, 0);
  const flagged = profile.column_profiles.filter(c => c.missing > 0 || (c.numeric?.outliers ?? 0) > 0)
    .sort((a,b) => (b.missing + (b.numeric?.outliers ?? 0)) - (a.missing + (a.numeric?.outliers ?? 0)));
  const clean = missing === 0 && (duplicates ?? 0) === 0 && outliers === 0;
  byId("findings").dataset.clean = String(clean);
  byId("finding-title").textContent = clean ? "No issues in available checks" : flagged.length
    ? `${fmt(flagged.length)} field${flagged.length === 1 ? "" : "s"} flagged for review`
    : "Duplicate records flagged";
  const details = [`${fmt(missing)} missing cell${missing === 1 ? "" : "s"}`];
  if (duplicates != null) details.push(`${fmt(duplicates)} duplicate row${duplicates === 1 ? "" : "s"}`);
  if (profiledNumeric.length) details.push(`${fmt(outliers)} numeric outlier${outliers === 1 ? "" : "s"}`);
  byId("finding-description").textContent = details.join(" · ") + ". " + (flagged.length
    ? "Choose a flagged field to inspect its evidence." : "These checks do not establish correctness.");
  const actions = byId("finding-actions");
  actions.replaceChildren();
  for (const column of flagged.slice(0, 4)) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = column.name + " ↘";
    button.setAttribute("aria-label", "Inspect flagged field " + column.name);
    button.addEventListener("click", () => inspectColumn(column.name));
    actions.append(button);
  }
}

function renderTable(profile) {
  const stats = byId("stats");
  const needle = byId("column-search").value.trim().toLowerCase();
  stats.replaceChildren();
  for (const column of profile.column_profiles.filter(c => c.name.toLowerCase().includes(needle))) {
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    const link = document.createElement("button");
    link.className = "field-link";
    link.type = "button";
    link.textContent = column.name;
    link.setAttribute("aria-label", "Inspect field " + column.name);
    link.addEventListener("click", () => inspectColumn(column.name, false));
    name.append(link);
    row.append(name);
    const type = document.createElement("td");
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.dataset.type = column.type || (column.numeric ? "numeric" : "unknown");
    badge.textContent = badge.dataset.type;
    type.append(badge);
    row.append(type);
    for (const [index, number] of [column.missing, column.distinct, column.numeric?.min, column.numeric?.max, column.numeric?.mean, column.numeric?.median, column.numeric?.outliers].entries()) {
      const cell = document.createElement("td");
      cell.textContent = fmt(number);
      if ((index === 0 || index === 6) && number > 0) cell.dataset.issue = "true";
      row.append(cell);
    }
    stats.append(row);
  }
  if (!stats.children.length) {
    const row = document.createElement("tr"), cell = document.createElement("td");
    cell.colSpan = 9; cell.className = "empty-row"; cell.textContent = "No matching fields.";
    row.append(cell); stats.append(row);
  }
}

function renderMissing(profile) {
  const chart = byId("missing-chart");
  chart.replaceChildren();
  const columns = [...profile.column_profiles].sort((a,b) => b.missing - a.missing);
  for (const column of columns) {
    const percentage = profile.rows ? 100 * column.missing / profile.rows : 0;
    const item = document.createElement("button");
    item.className = "bar-item";
    item.type = "button";
    item.setAttribute("aria-label", `Inspect ${column.name}: ${column.missing} missing cells`);
    item.addEventListener("click", () => inspectColumn(column.name));
    const label = document.createElement("span");
    label.textContent = column.name;
    const track = document.createElement("div");
    track.className = "track";
    const bar = document.createElement("i");
    bar.style.width = `${percentage}%`;
    track.append(bar);
    const value = document.createElement("span");
    value.className = "bar-value";
    value.textContent = pct(percentage);
    item.append(label, track, value);
    chart.append(item);
  }
}

function renderDistribution() {
  const chart = byId("distribution-chart");
  const detail = byId("distribution-detail");
  chart.replaceChildren();
  detail.replaceChildren();
  const column = activeItem?.profile?.column_profiles.find(c => c.name === byId("numeric-select").value);
  const histogram = column?.numeric?.histogram || [];
  byId("distribution-empty").textContent = histogram.length ? "" : "No distribution available for this report.";
  chart.hidden = !histogram.length;
  if (!histogram.length) return;
  const max = Math.max(1, ...histogram.map(bin => bin.count));
  const description = histogram.map((bin, i) => `${fmt(bin.lower)} to ${fmt(bin.upper)}: ${bin.count}`).join("; ");
  chart.setAttribute("aria-label", `${column.name}: ${description}`);
  for (const bin of histogram) {
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.style.height = `${100 * bin.count / max}%`;
    bar.title = `${fmt(bin.lower)} – ${fmt(bin.upper)} · ${fmt(bin.count)} values`;
    chart.append(bar);
  }
  for (const value of [`Min ${fmt(column.numeric.min)}`, `Median ${fmt(column.numeric.median)}`, `Max ${fmt(column.numeric.max)}`]) {
    const span = document.createElement("span");
    span.textContent = value;
    detail.append(span);
  }
}

function renderComparison() {
  const panel = byId("compare-panel");
  const p = activeItem?.profile, b = baseline?.profile;
  panel.hidden = !p || !b;
  if (!p || !b) return;
  byId("baseline-name").textContent = baseline.filename || "Baseline";
  const same = baseline.upload_id === activeItem.upload_id;
  byId("compare-hint").textContent = same ? "Baseline saved. Select another dataset to compare." : "Current report minus baseline. Changes do not imply a causal relationship.";
  const comparison = byId("comparison");
  comparison.replaceChildren();
  if (same) return;
  const delta = (a,c, suffix="") => a == null || c == null ? "—" : `${a-c>0?"+":""}${suffix ? (a-c).toFixed(2) : fmt(a-c)}${suffix}`;
  for (const [key, value] of [
    ["Rows",delta(p.rows,b.rows)], ["Completeness",delta(completeness(p),completeness(b)," pp")],
    ["Duplicate rows",delta(p.duplicate_rows,b.duplicate_rows)],
  ]) {
    const card = document.createElement("div");
    card.textContent = key;
    const number = document.createElement("strong");
    number.textContent = value;
    card.append(number);
    comparison.append(card);
  }
  const names = new Map(p.column_profiles.map(c => [c.name,c]));
  const previous = new Map(b.column_profiles.map(c => [c.name,c]));
  const added = [...names.keys()].filter(name => !previous.has(name));
  const removed = [...previous.keys()].filter(name => !names.has(name));
  const changed = [...names.keys()].filter(name => previous.has(name) && names.get(name).type && previous.get(name).type && names.get(name).type !== previous.get(name).type);
  const schema = document.createElement("div");
  schema.className = "schema-diff";
  schema.textContent = `Schema: ${added.length} added, ${removed.length} removed, ${changed.length} type changes.`;
  for (const [label, values] of [["Added",added],["Removed",removed],["Type changed",changed]]) {
    if (!values.length) continue;
    const line = document.createElement("p");
    line.textContent = `${label}: ${values.join(", ")}`;
    schema.append(line);
  }
  comparison.append(schema);
}

function renderResult(item) {
  activeItem = item;
  const status = byId("result-status");
  status.hidden = false;
  status.textContent = statusLabels[item.status] || item.status;
  status.dataset.status = item.status;
  byId("result-message").textContent = item.error_message ? `${item.filename || "Dataset"} · ${item.error_message}` : item.filename || "Dataset";
  const profile = item.profile;
  byId("result-data").hidden = !profile;
  if (!profile) return;
  for (const key of ["rows","columns","missing"]) byId(key).textContent = fmt(profile[key]);
  byId("completeness").textContent = pct(completeness(profile));
  byId("duplicate-rows").textContent = fmt(profile.duplicate_rows);
  byId("report-version").textContent = `Report v${profile.schema_version ?? 1} · ${(profile.format || "csv").toUpperCase()}`;
  byId("column-search").value = "";
  renderTable(profile);
  renderMissing(profile);
  renderFindings(profile);
  const select = byId("numeric-select");
  select.replaceChildren();
  for (const column of profile.column_profiles.filter(c => c.numeric?.histogram?.length)) {
    const option = document.createElement("option");
    option.value = option.textContent = column.name;
    select.append(option);
  }
  select.disabled = !select.options.length;
  renderDistribution();
  renderComparison();
}

async function openUpload(id) {
  const current = generation;
  activeUpload = id;
  renderHistory();
  if (mode === "demo") {
    const item = demoItems.find(x => x.upload_id === id);
    if (item) renderResult(item);
    return;
  }
  // Clear prior report while loading so export cannot target the wrong dataset.
  activeItem = undefined;
  byId("result-data").hidden = true;
  byId("result-status").hidden = true;
  byId("result-message").textContent = "Loading report…";
  for (let attempt = 0; attempt < 30 && activeUpload === id && generation === current; attempt++) {
    const item = await api(`/uploads/${id}`);
    if (activeUpload !== id || generation !== current) return;
    renderResult(item);
    if (item.status !== "PENDING") {
      showNotice();
      await refreshHistory();
      return;
    }
    await new Promise(resolve => window.setTimeout(resolve, 2000));
  }
  if (activeUpload === id && generation === current) showNotice("Still processing. Select this upload again to check its result.");
}

function setupAnalytics() {
  const id = import.meta.env.VITE_GA_MEASUREMENT_ID || "";
  if (!/^G-[A-Z0-9]+$/.test(id ?? "")) return;
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { window.dataLayer.push(arguments); };
  window.gtag("js", new Date());
  window.gtag("config", id);
  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`;
  document.head.append(script);
}

async function submitUpload(event) {
  event.preventDefault();
  if (mode !== "private") return;
  const fileInput = byId("csv-file");
  const file = fileInput.files[0];
  if (!file || !/\.(csv|json)$/i.test(file.name) || file.size < 1 || file.size > maxBytes) {
    showNotice("Choose a non-empty .csv or .json file up to 2 MiB.", true);
    return;
  }
  const button = byId("upload-button");
  button.disabled = true;
  showNotice("Uploading file…");
  try {
    const upload = await api("/uploads", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, size: file.size }) });
    let put;
    try { put = await fetch(upload.url, { method: "PUT", headers: upload.headers, body: file }); }
    catch { throw new Error("The browser could not send the file to storage. Please retry the upload."); }
    if (!put.ok) throw new Error(`Storage rejected the upload (${put.status}).`);
    window.gtag?.("event", /\.csv$/i.test(file.name) ? "csv_uploaded" : "json_uploaded");
    fileInput.value = "";
    byId("file-label").textContent = "Choose or drop a file";
    showNotice("File uploaded. Waiting for the analysis…");
    await openUpload(upload.upload_id);
  } catch (error) { handleError(error); }
  finally { button.disabled = false; }
}

async function startDemo() {
  setMode("demo");
  const current = generation;
  try {
    const response = await fetch(import.meta.env.BASE_URL + "demo-reports.json");
    if (!response.ok) throw new Error("Sample data could not be loaded.");
    const items = await response.json();
    if (mode !== "demo" || current !== generation) return;
    demoItems = items;
    await refreshHistory();
    await openUpload(items[0].upload_id);
  } catch (error) { if (mode === "demo" && current === generation) handleError(error); }
}

function setupControls() {
  byId("demo-button").addEventListener("click", startDemo);
  byId("exit-demo").addEventListener("click", () => setMode("signed-out"));
  byId("sign-in").addEventListener("click", () => { if (authReady) msal.loginRedirect({ scopes: [scope] }).catch(handleError); });
  byId("sign-out").addEventListener("click", () => {
    setMode("signed-out");
    msal.logoutRedirect({ account: msal.getActiveAccount() }).catch(handleError);
  });
  byId("refresh").addEventListener("click", () => refreshHistory().catch(handleError));
  byId("upload-form").addEventListener("submit", submitUpload);
  byId("history-search").addEventListener("input", renderHistory);
  byId("column-search").addEventListener("input", () => { if (activeItem?.profile) renderTable(activeItem.profile); });
  byId("clear-column").addEventListener("click", () => {
    byId("column-search").value = "";
    if (activeItem?.profile) renderTable(activeItem.profile);
    byId("column-search").focus();
  });
  byId("numeric-select").addEventListener("change", renderDistribution);
  byId("pin-report").addEventListener("click", () => { if (activeItem?.profile) { baseline = activeItem; renderComparison(); } });
  byId("clear-baseline").addEventListener("click", () => { baseline = undefined; renderComparison(); });
  byId("download-report").addEventListener("click", () => {
    if (!activeItem?.profile) return;
    const payload = { filename: activeItem.filename, report: activeItem.profile };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)], {type:"application/json"}));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "soyacak-quality-report.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  const input = byId("csv-file"), drop = byId("drop-zone");
  const updateFile = () => { byId("file-label").textContent = input.files[0]?.name || "Choose or drop a file"; };
  input.addEventListener("change", updateFile);
  for (const name of ["dragenter","dragover"]) drop.addEventListener(name, e => { e.preventDefault(); drop.classList.add("dragover"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("dragover"));
  drop.addEventListener("drop", e => {
    e.preventDefault(); drop.classList.remove("dragover");
    if (e.dataTransfer.files.length !== 1) { showNotice("Drop one file at a time.",true); return; }
    input.files = e.dataTransfer.files;
    updateFile();
  });
}

async function start() {
  setupControls();
  if (!cloudConfigured) {
    byId("sign-in").hidden = true;
    byId("environment").textContent = "Portfolio preview";
    byId("sign-in-panel").querySelector(".privacy-note").textContent = "Credential-free portfolio preview. Only synthetic datasets; no cloud calls or analytics.";
    if (new URLSearchParams(window.location.search).get("demo") === "1") await startDemo();
    return;
  }
  setupAnalytics();
  await msal.initialize();
  const response = await msal.handleRedirectPromise();
  const account = response?.account ?? msal.getActiveAccount() ?? msal.getAllAccounts()[0];
  authReady = true;
  byId("sign-in").disabled = false;
  if (!response && new URLSearchParams(window.location.search).get("demo") === "1") { await startDemo(); return; }
  if (!account || mode === "demo") return;
  msal.setActiveAccount(account);
  setMode("private");
  await refreshHistory();
}
start().catch(handleError);


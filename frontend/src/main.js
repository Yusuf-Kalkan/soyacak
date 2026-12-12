import { InteractionRequiredAuthError, PublicClientApplication } from "@azure/msal-browser";
import "./styles.css";

const tenantId = "0139da49-1925-4bf8-959f-30ff0b79025d";
const clientId = "3e0d6bf8-a4cc-41f1-b4fe-b54db3b1b235";
const scope = "api://c26721d1-a28c-41e3-abd1-ff0dbb87c555/access_as_user";
const apiUrl = (import.meta.env.VITE_API_URL || "https://wr41434sl0.execute-api.eu-north-1.amazonaws.com").replace(/\/$/, "");
const maxBytes = 2 * 1024 * 1024;
const format = new Intl.NumberFormat("en", { maximumSignificantDigits: 8 });
const dateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
const byId = (id) => document.getElementById(id);
const statusLabels = { PENDING: "Processing", COMPLETED: "Completed", FAILED: "Failed" };
const msal = new PublicClientApplication({
  auth: {
    clientId,
    authority: `https://login.microsoftonline.com/${tenantId}`,
    redirectUri: `${window.location.origin}/`,
    postLogoutRedirectUri: `${window.location.origin}/`,
    navigateToLoginRequestUrl: false,
  },
  cache: { cacheLocation: "sessionStorage" },
});

let activeUpload;

function showNotice(message = "", error = false) {
  const notice = byId("notice");
  notice.textContent = message;
  notice.classList.toggle("error", error);
  notice.hidden = !message;
}

async function api(path, options = {}) {
  const account = msal.getActiveAccount();
  const { accessToken } = await msal.acquireTokenSilent({ account, scopes: [scope] });
  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${accessToken}`);
  const response = await fetch(`${apiUrl}${path}`, { ...options, headers });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || data.message || `Request failed (${response.status}).`);
  }
  return data;
}

function handleError(error) {
  if (error instanceof InteractionRequiredAuthError) {
    byId("sign-in-panel").hidden = false;
    byId("workspace").hidden = true;
    showNotice("Please sign in again to continue.", true);
    return;
  }
  showNotice(error.message, true);
}

async function refreshHistory() {
  const { uploads } = await api("/uploads");
  const history = byId("history");
  history.replaceChildren();
  if (!uploads.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No uploads yet.";
    history.append(empty);
    return;
  }
  for (const item of uploads) {
    const entry = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.filename ?? item.upload_id;
    const details = document.createElement("small");
    details.textContent = item.created_at
      ? `${statusLabels[item.status]} · ${dateFormat.format(new Date(item.created_at))}`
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

function renderResult(item) {
  const status = byId("result-status");
  status.hidden = false;
  status.textContent = statusLabels[item.status];
  const message = byId("result-message");
  message.textContent = item.error_message
    ? `${item.filename || "CSV"} · ${item.error_message}`
    : item.filename ?? "CSV";
  const profile = item.profile;
  byId("result-data").hidden = !profile;
  if (!profile) return;
  for (const key of ["rows", "columns", "missing"]) {
    byId(key).textContent = format.format(profile[key]);
  }
  const stats = byId("stats");
  stats.replaceChildren();
  for (const column of profile.column_profiles) {
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = column.name;
    row.append(name);
    for (const number of [column.missing, column.numeric?.min, column.numeric?.max, column.numeric?.mean]) {
      const cell = document.createElement("td");
      cell.textContent = number === undefined ? "—" : format.format(number);
      row.append(cell);
    }
    stats.append(row);
  }
}

async function openUpload(id) {
  activeUpload = id;
  for (let attempt = 0; attempt < 30 && activeUpload === id; attempt += 1) {
    const item = await api(`/uploads/${id}`);
    if (activeUpload !== id) return;
    renderResult(item);
    if (item.status !== "PENDING") {
      showNotice();
      await refreshHistory();
      return;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 2000));
  }
  if (activeUpload === id) showNotice("Still processing. Select this upload again to check its result.");
}

function setupAnalytics() {
  const id = import.meta.env.VITE_GA_MEASUREMENT_ID || (import.meta.env.PROD ? "G-Z33R5DCMCV" : "");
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
  const fileInput = byId("csv-file");
  const file = fileInput.files[0];
  if (!file || !/\.csv$/i.test(file.name) || file.size < 1 || file.size > maxBytes) {
    showNotice("Choose a non-empty .csv file up to 2 MiB.", true);
    return;
  }
  const button = byId("upload-button");
  button.disabled = true;
  showNotice("Uploading file…");
  try {
    const upload = await api("/uploads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: file.name, size: file.size }),
    });
    let put;
    try {
      put = await fetch(upload.url, { method: "PUT", headers: upload.headers, body: file });
    } catch (error) {
      throw new Error("The browser could not send the file to storage. Please retry the upload.", { cause: error });
    }
    if (!put.ok) throw new Error(`Storage rejected the upload (${put.status}).`);
    window.gtag?.("event", "csv_uploaded");
    fileInput.value = "";
    showNotice("File uploaded. Waiting for the analysis…");
    await openUpload(upload.upload_id);
  } catch (error) {
    handleError(error);
  } finally {
    button.disabled = false;
  }
}

async function start() {
  setupAnalytics();
  await msal.initialize();
  const response = await msal.handleRedirectPromise();
  const account = response?.account ?? msal.getActiveAccount() ?? msal.getAllAccounts()[0];
  byId("sign-in").disabled = false;
  byId("sign-in").addEventListener("click", () => msal.loginRedirect({ scopes: [scope] }).catch(handleError));
  byId("sign-out").addEventListener("click", () => msal.logoutRedirect({ account: msal.getActiveAccount() }).catch(handleError));
  byId("refresh").addEventListener("click", () => refreshHistory().catch(handleError));
  byId("upload-form").addEventListener("submit", submitUpload);
  if (!account) return;
  msal.setActiveAccount(account);
  byId("sign-in-panel").hidden = true;
  byId("sign-out").hidden = false;
  byId("account-name").textContent = account.name || account.username;
  byId("workspace").hidden = false;
  await refreshHistory();
}

start().catch(handleError);

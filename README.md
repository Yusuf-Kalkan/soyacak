# Multi-Cloud Data Quality Platform (AWS & Azure)

**Soyacak · Cloud Computing course project · Yusuf Kalkan**

A serverless data-quality workspace for ingesting small datasets, finding completeness and consistency problems, and comparing dataset versions. The original course submission connected an Azure-hosted frontend to AWS analysis services; this **v2 portfolio branch** extends that system with a richer, responsive quality dashboard and a reproducible synthetic demonstration.

> **[Open the live portfolio demo](https://dvweb29d41fe2adb1c6ec.z1.web.core.windows.net/portfolio/index.html?demo=1)** — public, credential-free synthetic preview served from the existing Azure static site under an isolated path. The authenticated root app and its AWS processing path are separate from this synthetic preview; release status is recorded in GitHub Actions. The demo uses precomputed reports; it does not simulate an actual cloud upload, authenticate users, or send analytics. The synthetic preview has its own isolated path and does not alter the authenticated root application. The hosted preview depends on the existing 30-day Azure free trial (expected credit window through approximately 11 Jan 2027; exact availability may vary). If the URL stops responding, the local demo instructions below remain usable. The live preview does not connect to the AWS backend.

## See it locally — no cloud account required

Use Node.js 24 to run the frontend:

```bash
git clone https://github.com/Yusuf-Kalkan/soyacak.git
cd soyacak/frontend
npm ci
npm run dev
```

Open **http://localhost:5173/inspect.html** to inspect your own UTF-8 CSV or flat JSON file, up to 2 MiB. Files are parsed and compared in the browser. Click a finding to show its rows, or select a column to inspect or override its type. CSV delimiter and decimal mark can be set explicitly.

Open **http://localhost:5173/inspect.html?sample=1** to try a fictional orders CSV and see what changed in a cleaned copy. Open **http://localhost:5173/?demo=1** to see the existing cloud-workspace demo, including its precomputed profiling reports and JSON export.

For a standalone offline preview, build with `npm run build`, run `python -m http.server 8080 --directory dist` from the frontend directory, then open **http://localhost:8080/inspect.html?sample=1**.

## Dashboard preview

All screenshots below are from the credential-free synthetic demo, captured in an isolated Chrome browser at 1440×1050 and 390×844 viewport sizes. The report is precomputed, not evidence of a live upload.

![Product overview and sample report](portfolio-evidence/desktop-landing.png)

![Desktop quality dashboard](portfolio-evidence/desktop-csv.png)

![Desktop baseline comparison](portfolio-evidence/desktop-comparison.png)

[Mobile overview](portfolio-evidence/mobile-landing.png) · [Desktop JSON sample](portfolio-evidence/desktop-json.png) · [Mobile CSV](portfolio-evidence/mobile-csv.png) · [Mobile comparison](portfolio-evidence/mobile-comparison.png) · [Mobile JSON](portfolio-evidence/mobile-json.png)

## Why this matters

A dataset can arrive successfully while still being unsuitable for analysis. The workspace makes quality visible before downstream reporting or modelling by surfacing missing values, duplicate rows, inferred column types, numeric distributions and outliers. A user can compare schema and quality changes after a cleaning step rather than inspecting raw records manually.

| Synthetic demonstration | Rows | Columns | Missing cells | Duplicate rows |
| --- | ---: | ---: | ---: | ---: |
| Original CSV | 101 | 6 | 8 | 1 |
| Cleaned CSV | 100 | 6 | 0 | 0 |
| Flat JSON sample | 9 | 4 | 2 | 1 |

These are deterministic fixture results, **not production observations or measured customer outcomes**. The demo illustrates the effect of removing deliberately injected defects. The underlying profiler can independently regenerate all three reports.

## Architecture

```mermaid
flowchart LR
    subgraph Azure
        SITE["Azure Blob Static Website"]
        ID["Microsoft Entra ID"]
    end
    subgraph AWS
        GW["API Gateway · JWT authorizer"]
        API["API Lambda"]
        S3["Private S3 uploads"]
        WORK["Analysis Lambda"]
        DB["DynamoDB status + reports"]
        SECRET["Secrets Manager"]
    end
    USER["Browser"] --> SITE
    USER <-->|"Sign-in / token"| ID
    USER -->|"Authenticated requests"| GW
    GW --> API
    API -->|"Derive owner ID"| SECRET
    API -->|"Create pending record / read history"| DB
    API -->|"Short-lived signed URL"| USER
    USER -->|"Direct upload"| S3
    S3 -->|"ObjectCreated"| WORK
    WORK -->|"Conditional result update"| DB
    GH["GitHub Actions · OIDC"] -. "Terraform plan / approved deploy" .-> AWS
    GH -. "Static build / approved deploy" .-> Azure
```

**Original deployment:** Azure Blob static site, Entra sign-in, AWS API Gateway, two Lambda functions, private S3, DynamoDB and Secrets Manager. The course version handled CSV upload/analysis, history and GA4 events. GitHub OIDC federated identities delivered the infrastructure and website. The original main-branch workflow's AWS and Azure apply completed successfully on 14 Dec 2026.

**v2 additions:** CSV and flat JSON profiling, duplicate/distinct counts, type inference, bounded numeric summaries (median, quartiles, histograms and 1.5-IQR outliers), completeness metrics, baseline comparison, searchable columns and versioned JSON report export. The new demo is independent of authentication and processing services; its public preview uses static Azure Blob hosting. Local mode never initializes sign-in or telemetry unless explicitly configured for a cloud build.

## Engineering choices

- **Serverless, not a persistent VM.** An upload notification invokes the worker; DynamoDB records processing state. The design avoids a dedicated always-on application server.
- **Direct-to-storage upload.** API authorization is separate from the data transfer: short-lived, owner-scoped S3 URLs constrain size, object key and content type.
- **Small bounded reports.** Inputs are capped at 2 MiB, 100 columns, 100,000 rows and 500,000 cells. Nested JSON is rejected. Reports retain summaries, not raw example rows or categorical values.
- **Replay safety.** The worker conditionally updates only existing pending records. Duplicate events do not recreate expired rows. Mock contracts test tenant isolation, owner scoping, malformed input and state transitions.
- **Infrastructure as code.** Separate Terraform stacks manage AWS/Azure project resources, state storage and OIDC roles. PR workflows plan; main workflows historically applied approved changes. No credentials are committed for this preview.

## Verification and evidence

| Check | Result |
| --- | --- |
| Python unit and mocked cloud-handler contracts | 20 tests, including release gate, CSV/JSON, fixture reproducibility, malformed input, bounded reports, tenant/owner scope and replay |
| Frontend | Vite production build passed ([portfolio CI](https://github.com/Yusuf-Kalkan/soyacak/actions/runs/51991147381)) |
| Local browser smoke | Chrome desktop and mobile: keyboard-accessible landing and findings-to-column navigation, CSV/JSON profiles, baseline comparison, JSON export, no horizontal page overflow, zero page errors and zero external app HTTP requests |
| Full v2 read-only plan | [PR #2](https://github.com/Yusuf-Kalkan/soyacak/pull/2): AWS 0 added, 3 in-place updates, 0 destroyed; Azure no infrastructure changes ([CI](https://github.com/Yusuf-Kalkan/soyacak/actions/runs/51988765468)) |
| CSV-only fallback plan | [PR #3](https://github.com/Yusuf-Kalkan/soyacak/pull/3): AWS 0 added, 2 existing Lambda updates, 0 destroyed; Azure no infrastructure changes ([CI](https://github.com/Yusuf-Kalkan/soyacak/actions/runs/51990131035)) |
| Original course deployment | [Historical main CI](https://github.com/Yusuf-Kalkan/soyacak/actions/runs/49182714000), AWS & Azure applies passed |
| Live static portfolio demo | Public Azure isolated path; Chrome desktop/mobile CSV/JSON, comparison and export passed; no external app requests or page errors |
| Live v2 authenticated end-to-end smoke | Check the authenticated root and deployment workflow separately; the synthetic preview is not a cloud smoke test |

```bash
# From the repository root. boto3 supplies mock contract test types only.
python -m pip install boto3
python -m unittest discover -s tests -v
python scripts/generate_demo.py
python backend/csv_profile.py frontend/public/sample-operations.csv
cd frontend && npm ci && npm run build
```

### Optional browser smoke

With a local Chrome/Chromium executable installed, run from `frontend` after the production build: `npm install --no-save --package-lock=false --ignore-scripts playwright-core`, then set `CHROMIUM_EXECUTABLE` to the browser executable (standard Windows Chrome is the default), and run `node portfolio-smoke.mjs`. It starts its own local test server, blocks external requests and captures synthetic screenshots.

## Repository map

- `backend/` — Python profiler, API and object-event worker.
- `frontend/` — Vite/JavaScript dashboard and static synthetic fixtures.
- `infra/aws/`, `infra/azure/` — cloud architecture as code.
- `infra/*-state/`, `infra/*-oidc/` — state backends and scoped CI identities.
- `tests/` — deterministic profiler and mocked service contracts.
- `scripts/generate_demo.py` — reproducible, offline fixture generator.

## Cloud release boundary

This branch intentionally defaults to the portfolio demo with no Microsoft identity, API endpoint or analytics configuration embedded. A future cloud release must set the non-secret build variables `VITE_ENTRA_TENANT_ID`, `VITE_ENTRA_CLIENT_ID`, `VITE_ENTRA_SCOPE`, and `VITE_API_URL` (optional `VITE_GA_MEASUREMENT_ID`). The GitHub publishing workflow uses repository variables for these values and refuses to publish an unintentionally demo-only build. Do not store AWS keys, OAuth tokens or private infrastructure state in source.

The main workflow rejects Terraform creations, deletions, replacements and managed resource updates outside the reviewed v2 AWS Lambda/notification allowlist (Azure must be no-change). For intentional future infrastructure maintenance, review the new plan and update the gate in a separate approved PR, rather than bypassing it.

Cloud deployment remains a separate, administrator-approved task: validate effective IAM/organization policy, review the Terraform plan, verify current budgets and subscription, then perform an authenticated smoke test with synthetic data. The original design uses signed URLs, tenant validation and scoped GitHub identities; it has not been independently certified for production security or load.

The course planning estimate was about USD 1/week for small classroom usage before credits; this was an estimate, not a guaranteed bill. The static local preview requires no paid cloud resources. The live portfolio preview uses seven static files on the existing free-trial Azure storage account, with no new infrastructure.




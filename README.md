# Soyacak

Soyacak profiles small CSV files. Upload a file to see its row count, column count, missing cells, and numeric summaries. Signed-in users can reopen their recent analyses.

**Course project · Cloud Computing**

**Author · Yusuf Kalkan**

[Open Soyacak on Azure](https://dvweb29d41fe2adb1c6ec.z1.web.core.windows.net/). Sign-in requires a Microsoft account in the project tenant.

## Architecture

```mermaid
flowchart TD
    AZ["Azure Blob static site"] --> UI["Browser"]
    UI <-->|"Sign in and obtain access token"| ENTRA["Microsoft Entra ID"]
    UI -->|"Bearer token and API calls"| GW["AWS API Gateway"]
    GW --> API["API Lambda"]
    API -->|"Read HMAC key"| SM["AWS Secrets Manager"]
    API -->|"Create upload record and query history"| DB["DynamoDB"]
    API -->|"Issue a short-lived upload URL"| UI
    UI -->|"Upload CSV"| S3["Private AWS S3 bucket"]
    S3 -->|"ObjectCreated event"| WORKER["Analysis Lambda"]
    WORKER -->|"Write CSV summary"| DB
    UI -->|"csv_uploaded"| GA["Google Analytics 4"]
```

| Component | Service and purpose |
| --- | --- |
| Web | Azure Blob static website serves the frontend from a public HTTPS address. |
| Sign-in | Microsoft Entra issues a tenant-specific access token. API Gateway validates its signature, issuer, API audience and scope. |
| API | An AWS Lambda returns upload URLs and retrieves records for the signed-in user. |
| Files | A private S3 bucket receives CSVs through short-lived, signed upload URLs. |
| Analysis | A separate Lambda starts on S3 object creation and profiles the uploaded CSV. |
| Results | DynamoDB stores processing status and column summaries. |
| Secrets | AWS Secrets Manager holds the HMAC key used to derive user partition identifiers. |
| Analytics | GA4 receives `csv_uploaded` when the browser successfully uploads a file. |
| Delivery | Terraform provisions the infrastructure. GitHub Actions plans PRs and deploys from `main` using OIDC. |

## Local frontend

Install Node.js 24 and run:

```sh
cd frontend
npm ci
npm run dev
```

Open `http://localhost:5173/` and sign in with an account in the configured tenant. The example CSV in the web interface uses fictional station records. Files must be UTF-8 CSVs up to 2 MiB.

## Infrastructure and deployment

- `infra/aws-state` creates the private, versioned S3 state bucket. `infra/aws` creates the API, private uploads bucket, table, functions and Secrets Manager resource.
- `infra/azure-state` creates the private Azure state container. `infra/azure` creates the static web host. The two bootstrap stacks use local state because they create their own backends.
- `infra/aws-oidc` and `infra/azure-oidc` create the separately scoped GitHub identities for PR plans and deployments. Run `scripts/Initialize-Ci.ps1` from a PowerShell session with AWS and Azure CLI access after the application stacks are deployed.
- Use the identifiers printed by the script as GitHub Actions repository variables. Add `GA_MEASUREMENT_ID` from the GA4 web stream. The same value can be set as `VITE_GA_MEASUREMENT_ID` for a manual frontend build.
- The website is built with `npm ci` and `npm run build`. Publish `frontend/dist` to the storage account’s `$web` container with Azure CLI and Entra authentication.

For this repository, the script's `-Publish` option publishes the web build, configures GitHub repository variables and pushes the initial source commit. The local GitHub CLI session needs standard repository access and permission to push workflow files. The cloud access used by GitHub Actions comes from the federated cloud identities.

The GitHub plan identities can inspect the deployed application and its state. The deploy identities can update the existing application and publish website files. Use the cloud administrator accounts for initial provisioning, IAM and RBAC changes, and teardown. Runs from fork PRs execute application checks without cloud access.

### Initial console configuration

- AWS and Azure cost budgets were created up front to track charges during development.
- The Entra API and SPA registrations were created in the console to configure the tenant and delegated `access_as_user` scope. The SPA redirect list includes the local and Azure site URLs.
- The GA4 property and web data stream are set up in Google Analytics. GitHub repository settings store the public names and identifiers used by Actions.

## Verify the deployed application

1. Sign in with Microsoft on the Azure site.
2. Download the example CSV from the upload panel and upload it. The result should show **5 rows, 4 columns, and 2 missing cells**. The mean for `sockets` should be **5**.
3. Refresh the page and reopen the upload from history to verify that DynamoDB retained the result.
4. In the GA4 property, open **Reports → Realtime → Event count by event name** and look for `csv_uploaded`.
5. In GitHub Actions, open a same-repository PR run to view the AWS and Azure Terraform plans. Open the resulting `main` run after merge to see the AWS apply and Azure publication.

## Costs and teardown

The planning estimate is **about USD 1 before credits for a week of classroom use**, assuming up to 100 CSV uploads of at most 2 MiB each, limited browser traffic, and one Secrets Manager secret. The main recurring charge is the secret. The other services bill for requests, storage, data transfer, or function execution. Both cloud accounts have a USD 5 budget alert. [AWS Secrets Manager pricing](https://aws.amazon.com/secrets-manager/pricing/) · [AWS API Gateway pricing](https://aws.amazon.com/api-gateway/pricing/) · [Azure Blob Storage pricing](https://azure.microsoft.com/pricing/details/storage/blobs/).

## Drive Link For Video
https://drive.google.com/file/d/1u5OAoPNDY0Ifc51zXB49hhUNU5QppnAU/view?usp=sharing

The actual AWS and Azure cost screenshots and the demo video link are added at submission.

After recording the demo, destroy the application stacks and GitHub OIDC stacks using the operator credentials. Preserve the Terraform state backends until the other stacks have been destroyed. Resources shared with other projects, such as an existing GitHub OIDC provider, must be left in their owning stack.

# Netlify deployment

This repository is configured for Netlify's Git-based continuous deployment.
The project root is the repository root; the site is built as static Astro
output, with Node.js Netlify Functions for the Guide and Fit endpoints.

> **Validation status:** This file describes repository configuration and
> conditional setup, not a verified live deployment. Migrations 001–004 are
> persisted in order with reviewed hashes matching current files; the reviewed
> 85-row vector corpus is loaded. Independent read-only QA verified schema/hash,
> row/vector equivalence, and exact retrieval. The SQL trigger is enabled and
> adaptation is disabled at baseline five with no active experiment. Developer-
> reported rollback-only SQL checks are not independent QA evidence. Do not deploy
> until a separately approved least-privilege runtime identity is established.
> Provider billing/delivery, scheduled-function deployment, and production
> behavior remain unverified. Do not repeat migrations or loading, enable
> provider calls, deploy, or change resources/network settings without the
> separate approval and safe-next-step instructions in
> [docs/INTERACTIONS_AND_AZURE_SQL.md](./docs/INTERACTIONS_AND_AZURE_SQL.md).

## Connect the repository

1. In Netlify, choose **Add new site → Import an existing project** and connect
   the GitHub repository `nico-figueroa/nicolas-figueroa.me`.
2. Select `main` as the production branch.
3. Use the build settings below. `netlify.toml` already defines these values,
   so Netlify should detect them automatically.

| Netlify setting | Value |
| --- | --- |
| Base directory | Leave blank (repository root) |
| Build command | `npm run build` |
| Publish directory | `dist` |
| Functions directory | `functions` |
| Package manager | npm (`package-lock.json`) |
| Node.js version | 22.x (the repository sets `NODE_VERSION = "22"`; package requires Node.js 22.12 or newer) |

No separate adapter, install command, or Python runtime is needed to deploy.
Netlify installs the npm dependencies from the lockfile. Python is used only
for the corpus-building scripts and tests, not for deployed Functions.

## Environment variables

Configure values in the environment where they are consumed:

- **Netlify server-side Functions:** secrets used by the existing Netlify
  backend. Never expose these through a `PUBLIC_` variable or include them in
  the browser bundle.
- **Azure Function App settings:** variables used by the separate backend in
  `azure-functions/`. This is the only environment allowed to receive the SQL
  runtime username and password for the frontend-to-Azure proxy.
- **Netlify browser-visible setting:** only
  `PUBLIC_AZURE_FUNCTION_BASE_URL` is intended to reach frontend code.
- **Local deployment metadata:** `AZURE_FUNCTION_APP_NAME` and
  `AZURE_FUNCTION_RESOURCE_GROUP` are convenience values for operator commands;
  they are not runtime application settings and are not required by the
  Function code.

Do not commit populated `.env` files. In Azure, set Function values under
**Function App → Settings → Environment variables / App settings**. In
Netlify, set backend secrets under **Site configuration → Environment
variables** and scope them to Functions rather than Builds unless the variable
is explicitly public. SQL credentials must never be sent to Netlify or the
frontend when the Azure Functions proxy is used.

### Azure Functions backend

| Variable | Required in | Description |
| --- | --- | --- |
| `AZURE_SQL_SERVER` | Azure Function App | Azure SQL hostname, for example `name.database.windows.net`. A local `tcp:name,1433` value is accepted and normalized. TLS encryption and certificate validation are mandatory. |
| `AZURE_SQL_DATABASE` | Azure Function App | Existing Azure SQL database containing the applied schema and Guide corpus. |
| `AZURE_SQL_RUNTIME_USER` | Azure Function App | Contained SQL username used by the Function App. Use the least-privilege runtime user (`portfolio_runtime` in the current setup), never the migration or `db_owner` identity. |
| `AZURE_SQL_RUNTIME_PASSWORD` | Azure Function App | Secret password for `AZURE_SQL_RUNTIME_USER`. Store it only as a secure Function App setting and in the ignored local `.env`; never use a `PUBLIC_` prefix. |
| `API_ALLOWED_ORIGIN` | Azure Function App | Comma-separated exact HTTPS origins, without paths, queries, or fragments. Each origin is matched exactly; use only the production/custom domain and any specific preview origin you intend to test, for example `https://www.example.com,https://deploy-preview-5--example.netlify.app`. Do not use a wildcard. |
| `PUBLIC_AZURE_FUNCTION_BASE_URL` | Netlify | Public HTTPS base URL of the deployed Function App, for example `https://example-functions.azurewebsites.net/`. This is safe for browser use and contains no secret. The frontend helper appends `/api/...` paths. |
| `AzureWebJobsStorage` | Azure Functions local host / Function App | Storage connection string used by the Functions host. Local development uses Azurite or the value documented in `azure-functions/local.settings.example.json`; Azure normally creates/manages this setting for a provisioned Function App. Do not expose it to Netlify or the browser. |
| `FUNCTIONS_WORKER_RUNTIME=node` | Azure Functions host | Selects the Node.js worker. It is set in the Azure Functions local settings example and is normally provisioned by Azure for a Node Function App. It is not a browser variable. |
| `AZURE_FUNCTION_APP_NAME` | Local/operator only | Existing Function App name used in Azure CLI deployment commands. Not read by application code and not needed as an Azure app setting. |
| `AZURE_FUNCTION_RESOURCE_GROUP` | Local/operator only | Resource group containing the existing Function App, used in Azure CLI commands. Not read by application code. |

The sample Azure Functions API needs only `CONNECT` on the database plus `SELECT`
on `dbo.GuideVectorContent`. Keep migration, schema, owner-session, and
adaptation privileges outside its SQL identity.

### Existing Netlify Functions

These variables apply to the existing Netlify Guide, Fit, interaction, retention,
and owner Functions. If a frontend flow is migrated completely to the Azure
Functions proxy, do not provide unused SQL credentials to Netlify.

| Variable | Description |
| --- | --- |
| `AZURE_SQL_SERVER`, `AZURE_SQL_DATABASE` | Azure SQL target for existing Netlify Functions that still execute SQL directly. |
| `AZURE_SQL_USER`, `AZURE_SQL_PASSWORD` | SQL username and secret for the existing Netlify-side path. Use a least-privilege contained user; never reuse the migration or broad administrative identity. These variables must not be browser-visible. |
| `AZURE_SQL_TRUST_SERVER_CERTIFICATE` | Optional safety override check only. The secure value is unset or `false`; setting `true` makes the application reject its SQL configuration. |
| `AZURE_SQL_ENCRYPT` | Optional safety override check only. The secure value is unset or `true`; setting `false` makes the application reject its SQL configuration. |
| `INTERACTION_ID_SECRET` | Signs short-lived Guide/Fit response identifiers. Server-only random value of at least 32 bytes; rotating it invalidates outstanding response identifiers. |
| `OWNER_USERNAME` | Single owner-dashboard username, maximum 128 characters. |
| `OWNER_PASSWORD_HASH` | Salted scrypt hash created by `scripts/owner_password_hash.py`; this is a hash, not the plaintext password. |
| `OWNER_EMAIL` | Email address that receives owner-dashboard one-time codes. |
| `OWNER_AUTH_SECRET` | Server-only random secret of at least 32 UTF-8 bytes used to protect owner OTP/session state; rotating it invalidates existing owner sessions and challenges. |
| `BREVO_API_KEY` | Brevo API key used only by server-side owner OTP delivery. Never expose it to the frontend. |
| `BREVO_SENDER_EMAIL` | Verified Brevo sender email. |
| `BREVO_SENDER_NAME` | Human-readable sender name, limited to 80 characters. |
| `OPENAI_API_KEY` | Secret API key used for Fit analysis and, when enabled, Guide embeddings and synthesis. |
| `OPENAI_CALLS_ENABLED=true` | Required operator opt-in for OpenAI requests. This flag alone is not sufficient. |
| `OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED=true` | Required second operator attestation that the account/project $50 monthly hard limit was configured. It does not inspect or enforce provider billing and is not an exact-spend guarantee. |
| `GUIDE_ADAPTATION_QUALITY_VERIFIED=true` | Operator attestation that the Guide retrieval-quality review required for adaptation was completed. It is required in addition to authenticated owner enablement. |
| `OPENAI_MODEL` | Optional synthesis/analysis model override. Omit to use the reviewed default; validate availability, behavior, and pricing before changing it. |
| `OPENAI_EMBEDDING_MODEL` | Optional embedding-model declaration. It must match the existing `text-embedding-3-small`, 1,536-dimensional corpus or embedding requests fail closed. |

The OpenAI API hard limit is provider-side and shared by Guide and Fit. The
account owner must configure and verify it; the two flags are attestations, not
a balance check, billing ledger, or guarantee, and enforcement can overshoot.
Brevo sender setup, delivery, and billing must be verified separately.

Never expose an API key, SQL credential, authentication secret, or password
hash through a variable whose name begins with `PUBLIC_`.

### Current Guide failure behavior

The Guide uses exact Azure SQL vector retrieval, not local JSON similarity
search. It can ask OpenAI to synthesize an answer from retrieved evidence.
Paragraph citations require exact contiguous quotes from source excerpts, but
the application does not semantically verify that a quote entails its
paragraph. Generation failure returns evidence-only excerpts; missing
configuration or retrieval failure returns Resume, Projects, and Experience
links. A successful local SQL connection does not prove Netlify-to-Azure SQL
reachability. If the required path cannot be validated without changing the
approved network/resource constraints, do not enable it.

## Deploy and verify

These are conditional setup instructions, not authorization or evidence that
the site is ready to deploy. Migrations and vector loading are already complete;
do not rerun them. Before any separately approved deployment, establish a
least-privilege runtime SQL identity that cannot bypass the Guide change trigger
or modify unrestricted records, then validate the approved network/provider
path. Save settings and trigger a deploy only after that approval. Subsequent
commits pushed to `main` deploy automatically; other branches can use Deploy
Previews.
The existing [`netlify.toml`](./netlify.toml) also configures response security
headers and the Node.js Functions directory.

The Content Security Policy allows same-origin Function requests and scripts.
Keep the closing quote in the `connect-src 'self';` directive intact; a
malformed directive blocks browser calls to the Guide and Fit endpoints.
Theme behavior is served from `/scripts/theme-toggle.js` so the static pages
do not need an inline-script exception.

After deployment, verify:

- The home page and content routes load.
- `/.netlify/functions/ai-guide` and
  `/.netlify/functions/check-nicos-fit` respond when submitted through their
  site forms.
- The production site's visitor-access settings allow public requests. Site or
  deploy protection can return `401 Unauthorized` for both pages and Functions
  before application code runs; keep production public for a public portfolio
  and apply access restrictions to previews only if desired.
- The Contact form appears under **Forms** in the Netlify site dashboard after
  a successful production deploy. If it does not, enable form detection in
  **Forms** and redeploy. Its form name is `contact`; configure email
  notifications under **Forms → Notifications** if desired.
- If Guide prerequisites are missing or retrieval fails, it should return
  Resume, Projects, and Experience resource links; it does not use a local
  retrieval fallback. If answer generation fails after successful retrieval,
  it should return evidence-only excerpts.
- Fit makes two sequential OpenAI requests under a shared 45-second model deadline.
  Ensure the deployed synchronous Function execution limit permits the full request,
  including input extraction (allow at least 60 seconds). A shorter hosting timeout
  can interrupt the request before the application can return its explicit error.
- Verify Fit excludes benefits/commentary, displays cited evidence and classifies
  human capabilities separately. Only technical/engineering gaps get study estimates.

## Local checks before deployment

```powershell
npm ci
npm run test:all
```

`npm run build` creates the `dist` directory that Netlify publishes.
`npm run dev` runs Astro locally; Netlify Forms submissions are processed only
by a deployed Netlify site.

`npm run test:fit-live` uses the root `.env` key to run a small synthetic
job-description evaluation against the live Fit model (two provider requests
per case). It may incur charges. The approved $50/month shared Guide+Fit
provider-side limit is account-managed, must be verified by the account owner,
and can be overshot; the app gates are attestations only. This is not a
substitute for mocked tests or live SQL/network verification.
Local changes to backend modules imported by `astro.config.mjs` require restarting
the development server; browser refresh alone does not reload those handlers.

The repository configures a daily `retention-cleanup` scheduled Function.
Each run can delete up to 100 parent rows per table and reports backlog or
failure through Function logs; backlog can remain across runs. Verify in the
Netlify dashboard that the schedule is deployed and running, and have the
owner check logs for failures, backlog, and missed runs. No live schedule
verification or deletion deadline is established.

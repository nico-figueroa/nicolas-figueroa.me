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
> reported rollback-only SQL checks are not independent QA evidence. Netlify
> SQL connectivity and runtime identity are unknown. The broad local SQL identity
> is `db_owner` and can bypass the trigger or alter all records. Do not deploy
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

The variables below are required only for the corresponding feature. Do not
configure any secret until its provider/database path and cost constraints
have been reviewed. Set secrets in Netlify's server-side Function environment,
never in source files, committed `.env` files, static output, or client-visible
variables.

| Variables | Purpose and status |
| --- | --- |
| `AZURE_SQL_SERVER`, `AZURE_SQL_DATABASE`, `AZURE_SQL_USER`, `AZURE_SQL_PASSWORD` | SQL-backed Guide retrieval, event/vote persistence, owner dashboard, and adaptation. TLS is enforced by application config. The schema and vector corpus are applied. Netlify egress and its configured identity are unknown; a separately approved least-privilege runtime identity is a deployment prerequisite. Do not use the broad local `db_owner` identity for the runtime. |
| `INTERACTION_ID_SECRET` | Signs short-lived response identifiers; server-only random value of at least 32 bytes. |
| `OWNER_USERNAME`, `OWNER_PASSWORD_HASH`, `OWNER_EMAIL`, `OWNER_AUTH_SECRET` | Owner account configuration; password hash is scrypt, not plaintext; auth secret is server-only and at least 32 bytes. |
| `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME` | Owner OTP delivery. Sender setup, delivery, and billing have not been verified. |
| `OPENAI_API_KEY` | Fit analysis and Guide question embeddings and optional answer synthesis. Guide returns resource links unless SQL, this key, and both call-gate attestations are configured. |
| `OPENAI_CALLS_ENABLED=true`, `OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED=true` | Both are required to enable OpenAI calls; they are unverified operator attestations, not a balance check, app billing ledger, provider enforcement, or exact spend guarantee. The approved $50/month limit is shared by Guide and Fit, must be managed and verified by the account owner at the provider, and can be overshot. |
| `GUIDE_ADAPTATION_QUALITY_VERIFIED=true` | Operator attestation required in addition to owner enablement for Guide experiments; does not validate SQL or quality by itself. |

Model override variables are not required. Review the current source and
provider/build secret scanner before using any override. Never expose an API
key as a public build variable.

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

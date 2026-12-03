# nicolas-figueroa.me

A static-first professional portfolio built with Astro and Tailwind CSS. It
helps visitors explore Nicolas Figueroa's experience, projects, resume, and
professional story. Optional interactive features include Check Nico's Fit and
The Guide; the static portfolio remains available when those services are
unconfigured.

## Current capabilities and status

- Portfolio pages, project and experience content, and audience-specific resume
  views are generated as static Astro output.
- Check Nico's Fit accepts bounded text, supported documents, or a public HTTPS
  job-description page. Its live analysis uses OpenAI and returns explicit
  errors rather than a rules-based score if the service is unavailable.
- The Guide retrieves exact vector matches from Azure SQL and can ask OpenAI to
  synthesize an answer from those excerpts. Generated paragraphs have exact
  quote citations, but quote matching is not semantic verification. If
  generation fails, it returns evidence-only excerpts; if retrieval or its
  prerequisites fail, it returns Resume, Projects, and Experience links. It
  does not use local RAG.
- Feedback is linked to a short-lived signed response identifier. The event
  endpoint accepts a strict allowlist of aggregate event shapes, without
  visitor IDs or URL query strings. The application does not persist visitor
  prompts, Fit submissions/uploads, or generated answers.
- A private owner dashboard implements username/password plus Brevo email OTP,
  aggregate reporting/export, and Guide adaptation controls. Five invalid
  password attempts trigger a shared 15-minute lockout. A dashboard vote
  warning and explicit owner approval gate are implemented. The adaptation
  candidate only changes the evidence limit from five to three; audit, revert,
  and disable controls are provided.
- Daily bounded retention cleanup is implemented and configured as a Netlify
  scheduled function in the repository. Each run deletes at most 100 parent
  rows per table; backlog is possible and cleanup deployment/runs are
  unverified. It requires the complete SQL schema.

The authorized migrations 001–004 are persisted in reviewed order; their
recorded hashes match the current migration files. The reviewed 85-row,
1,536-dimensional corpus is loaded in `GuideVectorContent`; independent
read-only QA verified row/artifact equivalence and exact retrieval, including
a source-row distance of zero. The SQL change trigger is enabled, while Guide
adaptation remains disabled at the five-item baseline with no active
experiment. Developer-reported rollback-only SQL tests covered triggers,
retention, feedback, and locking; independent QA verified read-only schema,
hash, row/vector, and retrieval facts only. No synthetic feedback, session, or
security rows were created; the throttle table has one initial row, and
read-only retention counts were zero.

Initial migration-001 application attempts encountered SQL errors 468
(collation) and 8124 (outer aggregate) and rolled back. The migration was
corrected before successful application. Applied migrations are immutable:
do not edit or reapply them. The standalone existing-schema checker in
migration 001 can falsely reject Azure-rewritten equivalent `IN`, `ISJSON`,
and `DATEADD` constraint definitions; its runner warning does not repair that
checker, and
the runner's history/object inventory does not prove constraint definitions.
Netlify SQL connectivity and its runtime identity are unknown. The broad local
SQL identity is `db_owner` and can bypass the trigger or modify all records;
deployment requires a separately approved, least-privilege runtime identity.
Provider billing, Brevo/email delivery, deployed cleanup, browser/VS Code
validation, and deployment of these changes remain unverified. This does not
establish whether the portfolio site is already deployed or claim readiness.

## Technology

- Astro 7 with Vite and Tailwind CSS 4; browser enhancements use vanilla
  JavaScript.
- Node.js 22.12 or newer for development, build, and Netlify Functions.
- Python 3.12 or newer for corpus preparation and Python tests.
- Netlify static hosting and Node.js Functions are configured in
  `netlify.toml`; deployment of these changes has not been validated.
- Microsoft SQL Server/Azure SQL access uses the `mssql` Node package.
- An isolated TypeScript Azure Functions v4 backend is available in
  `azure-functions/`. It exposes CORS-restricted, read-only sample endpoints so
  a browser never receives SQL credentials or connects directly to Azure SQL.
- OpenAI API and Brevo email are optional external providers. No provider
  account/billing behavior is verified here.

## Repository map

- `src/pages/`, `src/components/`, `src/layouts/`, and `src/styles/` — Astro
  routes, shared interface, and styling.
- `src/content/` — portfolio content and supporting data.
- `src/server/` — server-side retrieval, SQL, owner-auth, interaction, and
  adaptation modules.
- `functions/` — Netlify Function entry points, also wired into local Astro
  development by `astro.config.mjs`.
- `azure-functions/` — isolated Node.js 22 Azure Functions API, database
  helper, tests, local settings example, and deployment guide.
- `data/` and `scripts/` — corpus artifacts and Python preparation tools;
  `scripts/load-guide-vectors.mjs` also provides `--check` for offline artifact
  validation and a guarded `--load --confirm-empty-guide-table` CLI. The current
  corpus is already loaded; do not run the loader again.
- `migrations/` — four reviewed SQL migration scripts, applied to the existing database.
- `scripts/migration.mjs` — reviewed-hash, ordered SQL migration runner. The
  applied migration sequence must not be repeated; direct SQL execution
  bypasses its history and checks.
- `tests/` — Node.js and Python automated tests.
- `docs/` — maintained project requirements, design, decision, testing, and
  Azure SQL/interaction status documentation.

## Prerequisites and local development

Install Node.js 22.12+ and npm. Python 3.12+ and the Python requirements are
needed for the corpus pipeline and Python tests.

```powershell
npm install
npm run dev
```

Astro serves the site at `http://127.0.0.1:4321/`. A root `.env` is loaded by
the development command; keep it untracked and never put credentials in
browser-visible variables. Local Netlify Forms submissions are not processed.
The Guide, owner dashboard, and SQL-backed interactions are not usable locally
without their server-side configuration and a reachable, prepared SQL schema.

### Configuration

The variables below are names only; set secrets only in a trusted server-side
environment. Never send credentials in chat, commit them, or expose them to the
browser.

- Azure SQL: `AZURE_SQL_SERVER`, `AZURE_SQL_DATABASE`, `AZURE_SQL_USER`,
  `AZURE_SQL_PASSWORD`. TLS encryption is required; do not set
  `AZURE_SQL_TRUST_SERVER_CERTIFICATE=true` or `AZURE_SQL_ENCRYPT=false`.
- Azure Functions bridge: `AZURE_SQL_RUNTIME_USER`,
  `AZURE_SQL_RUNTIME_PASSWORD`, `API_ALLOWED_ORIGIN`,
  `PUBLIC_AZURE_FUNCTION_BASE_URL`, `AZURE_FUNCTION_APP_NAME`, and
  `AZURE_FUNCTION_RESOURCE_GROUP`. Only the `PUBLIC_` URL is safe to expose
  to the browser. Runtime database credentials remain Function App settings.
- Response-linked feedback: `INTERACTION_ID_SECRET` (server-only random key,
  at least 32 bytes).
- Owner dashboard: `OWNER_USERNAME`, `OWNER_PASSWORD_HASH` (salted scrypt
  representation, not a plaintext password), `OWNER_EMAIL`,
  `OWNER_AUTH_SECRET` (server-only key, at least 32 bytes), `BREVO_API_KEY`,
  `BREVO_SENDER_EMAIL`, and `BREVO_SENDER_NAME`.
- OpenAI: `OPENAI_API_KEY` is used by Fit and, when Azure SQL retrieval and the
  gates are enabled, to embed Guide questions and synthesize Guide answers.
  OpenAI calls are disabled by default and require
  `OPENAI_CALLS_ENABLED=true` and
  `OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED=true`. These are unverified
  operator attestations, not an app billing ledger or a hard guarantee. The
  user-approved $50/month shared Guide+Fit provider-side limit must be managed
  and verified by the account owner; the provider may overshoot it.
- Optional non-secret model overrides are defined in source; avoid setting
  overrides without reviewing the current code and deployment secret scanner.
- Guide adaptation additionally requires
  `GUIDE_ADAPTATION_QUALITY_VERIFIED=true`, an owner action, and a working
  validated SQL schema. This flag attests to operator review; it does not prove
  that SQL or provider behavior was validated.

See [DEPLOY.md](./DEPLOY.md) and
[Interactions and Azure SQL status](./docs/INTERACTIONS_AND_AZURE_SQL.md) for
configuration limits, current migration state, and safe next steps. Migrations
and vector loading are already complete; do not repeat them. Do not create Azure
resources/firewall rules or deploy/activate services without separate approval
and the prerequisites documented there, including a least-privilege runtime SQL
identity.

For the Azure Functions bridge, follow
[azure-functions/README.md](./azure-functions/README.md). The backend is a
separate deployment unit and is not activated by the Netlify build.

## Build and tests

```powershell
npm run build
npm test
npm run test:all
```

`npm run test:all` runs the Astro build, Node tests with coverage, and Python
tests with coverage. Python test tools are listed in `requirements.txt`:

```powershell
python -m pip install -r requirements.txt
```

`npm run test:fit-live` makes real OpenAI requests and may incur provider
charges. Only run it after the provider-side shared $50/month limit and
overshoot exposure have been reviewed. The latest full recorded
`npm run test:all` run, before a wording-only change, passed 221 Node and 22
Python tests; the focused wording tests then passed 34 tests. These results do
not validate live SQL, provider, browser, or deployment behavior.

## Build and deployment

`npm run build` creates the static site in `dist/`; `netlify.toml` configures
Netlify to publish that directory and package Functions from `functions/`.
The repository includes Git-based Netlify deployment instructions in
[DEPLOY.md](./DEPLOY.md), but deployment of these changes and scheduled-function
execution have not been verified. Do not treat repository configuration as evidence that
database/provider integration is operational.

## Documentation

- [Requirements](./docs/PRODUCT_REQUIREMENTS.md)
- [Implemented technical design](./docs/ARCHITECTURE.md)
- [Design decisions](./docs/DECISIONS.md)
- [Testing strategy and current evidence](./docs/TESTING.md)
- [Interactions, SQL staging, and validation steps](./docs/INTERACTIONS_AND_AZURE_SQL.md)

The remaining files in `docs/` include historical specifications and planning
material; where these differ from current behavior, the maintained status
documents linked above take precedence.

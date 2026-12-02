# Implemented technical design

This document describes repository implementation, not a desired future
architecture. The ordered SQL migrations and Guide corpus are applied to the
existing database and have read-only verification evidence; the independent
QA scope and remaining runtime gaps are stated below. Deployment of these
changes has not been validated; the status of any existing portfolio deployment
is not established here. See
[Interactions and Azure SQL status](./INTERACTIONS_AND_AZURE_SQL.md) for
activation limitations.

## System architecture

The site is built with Astro's static-first rendering. Astro pages/components
produce static output; Tailwind CSS is integrated through Vite. Browser
JavaScript handles UI interactions and calls same-origin Netlify Functions.
`astro.config.mjs` provides local development middleware for those same
handlers. Netlify configuration publishes `dist/` and exposes the `functions/`
directory. This repository configuration does not prove that a live deploy
exists or is correctly configured.

The backend is organized as:

- `functions/`: HTTP handlers for Guide, Fit, feedback, aggregate events,
  owner authentication, dashboard, export, and adaptation controls.
- `src/server/`: shared request controls and server-side modules for SQL,
  Guide retrieval, signed response claims, interactions, owner sessions, and
  adaptation policy.
- `migrations/`: reviewed SQL Server/Azure SQL schema changes, applied to the existing database.
- `data/` and `scripts/`: curated source/corpus artifacts and Python corpus
  preparation. `scripts/load-guide-vectors.mjs` exports validation/load
  functions and provides an offline `--check` CLI and guarded
  `--load --confirm-empty-guide-table` CLI. The reviewed corpus is loaded; the
  [SQL staging plan](./INTERACTIONS_AND_AZURE_SQL.md) requires preflight,
  recovery planning, and separate authorization. `scripts/migration.mjs`
  reviews SQL hashes, ordered history, and object inventory before each
  individually approved migration; direct SQL execution bypasses those checks.

The main technologies are Astro 7, Tailwind CSS 4, Node.js 22+, Python 3.12+,
Netlify Functions, Microsoft SQL Server via `mssql`, OpenAI API, and Brevo
email. External calls depend on server configuration and provider policy.

## Major component responsibilities

### Static portfolio and Fit

Portfolio routes use content under `src/content/`. The Check Nico's Fit
function accepts bounded text, supported files, or a public HTTPS page and
uses OpenAI for classification and assessment. Its request path and source
registry are separate from Guide retrieval. If AI is unavailable, Fit returns
an explicit error rather than a rules-based assessment. `npm run test:fit-live`
uses live provider requests and can incur charges.

### Guide retrieval

1. The Guide handler validates/bounds a question and applies an in-memory
   request limit.
2. If SQL configuration, `OPENAI_API_KEY`, and both OpenAI call gates are
   present, it requests a `text-embedding-3-small` vector from OpenAI.
3. It queries `dbo.GuideVectorContent` in Azure SQL with
   `VECTOR_DISTANCE('cosine', ...)`, returning ranked source excerpts.
4. It optionally asks OpenAI to synthesize an answer from those excerpts. The
   application requires exact contiguous quote text from the source excerpt
   for each citation but does not check semantic entailment. If synthesis
   fails, the response is evidence-only. If prerequisites or retrieval fail,
   it returns links to Resume, Projects, and Experience. It does not use local
   RAG at runtime.

The checked-in Guide corpus consists of 85 real 1,536-dimensional vectors,
loaded into `dbo.GuideVectorContent`. Independent read-only QA verified row
and vector equivalence and exact retrieval, including a source-row distance of
zero.
Retrieval is an exact query over those rows; it does not pad to 100 rows or use
an ANN index. `migrations/003_guide_vectors.sql` prepares the SQL vector table.
Azure SQL is the sole mutable runtime Guide corpus; checked-in artifacts are
inputs for review/loading, not a local runtime fallback.
The read-only Node SQL preflight confirmed compatibility 170 and vector
cast/distance support. Migrations 001–004 are persisted in reviewed order, and
the recorded hashes match current migration files. The SQL corpus-change
trigger is enabled; adaptation is disabled at the five-item baseline, with no
active experiment. No synthetic feedback, session, or security records were
created; the throttle table contains one initial row, and read-only retention
counts were zero. Developer-reported rollback-only tests exercised trigger,
retention, feedback, and locking behavior; independent QA verified only
read-only schema/hash, rows/vector equivalence, and retrieval. Netlify
connectivity and runtime SQL identity are unknown, and the query plan remains
unverified.

The broad local SQL identity is `db_owner` and can bypass the trigger or modify
all records. Establish a separately approved least-privilege runtime identity
before deployment; do not infer one is configured. Initial migration-001
application attempts encountered SQL errors 468 (collation) and 8124 (outer
aggregate) and rolled back. The migration was corrected before successful
application; applied migration files and history are immutable. Migration
001's standalone existing-schema checker can falsely reject Azure-rewritten
equivalent `IN`, `ISJSON`, and `DATEADD` constraint definitions. The supported
runner rejects reapplying 001; direct standalone reapplication is unsupported. Runner history
and object inventory do not prove constraint definitions, and the runner
warning does not fix the standalone checker.

OpenAI calls are disabled by default and require
`OPENAI_CALLS_ENABLED=true` and
`OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED=true`. These are unverified
operator attestations. The approved $50/month provider-side limit is shared by
Guide and Fit, must be managed and verified by the account owner, and can be
overshot. The application has no billing ledger or exact spend guarantee.

### Interactions and owner dashboard

The event handler accepts only exact `{metric,module,pageKey}` shapes from a
code allowlist and increments daily aggregates. It excludes visitor IDs and
query strings. Feedback accepts signed, module-bound response claims with a
30-minute expiry. The SQL store uses a transaction and unique key to enforce
at most one vote per module/response. A response-linked vote is pseudonymous,
not anonymous.

Owner authentication uses a configured username and scrypt password hash,
Brevo email OTP, hashed challenge/session records, and a secure
HttpOnly/SameSite cookie. The owner UI can view aggregate metrics and behavior
change history, export aggregate data, and invoke Guide enable/revert/disable
controls. Candidate promotion requires explicit owner approval, and the UI
warns that public votes may be manipulated. Five invalid passwords trigger a
shared 15-minute lockout. Individual visitor activity is not displayed. SQL
persistence and provider behavior are implemented in code but not live-validated.

### Guide adaptation

The only Guide candidate changes the retrieval evidence limit from five to
three; it does not alter source facts or model weights. An owner must enable
the feature and `GUIDE_ADAPTATION_QUALITY_VERIFIED=true` must be set. A
candidate is explicitly presented for owner approval after the gates pass.
The system assigns response-level baseline/candidate arms within a fixed
28-day window and tracks aggregate responses and linked votes. Promotion is
gated by sample size, vote coverage/balance, effect, conservative interval
checks in both halves, source provenance, the quality attestation, and a
promotion cooldown. Owner-visible audit records and revert/disable controls
exist.

Normal changes to the SQL corpus increment the generation, reset policy to the
baseline, disable adaptation, and require source/retrieval review before a
fresh 28-day experiment. Runtime SHA-256 content hashes and revisions detect
inconsistency against expected values; they are not signatures or proofs of
authenticity. A trusted SQL writer able to change evidence and matching hashes
can defeat this check. Restrict write permissions and protect the change
trigger; privileged SQL can alter/truncate tables or disable the trigger
unless permissions prevent it.

The gates are application policy, not proof of unbiased or tamper-resistant
feedback. Public votes can manipulate promotion despite the gates (security
review SEC-05). Adaptation is currently disabled with no active experiment;
activation requires a verified runtime SQL path and the owner/quality gates.

## Data flow and persistence

- Portfolio content is versioned in the repository and rendered into static
  pages.
- Guide source corpus and vector artifacts are checked in; live Guide retrieval
  expects equivalent provenance-validated rows in Azure SQL.
- The applied SQL schema supports event counts, vote records, experiment
  counts, auth challenges/sessions, owner security events, and behavior-change
  records. Netlify connectivity and runtime identity are unverified, so this
  does not establish that deployed interactions are being persisted.
- The database does not store raw Guide questions, Fit submissions, or
  generated responses in the interaction schema. Response-linked votes and
  experiment assignment metadata can be linked to one another and are
  pseudonymous.
- `netlify.toml` configures daily `retention-cleanup`. Each invocation
  requests up to 100 parent rows per table and reports backlog/failure. The
  schedule is not confirmed deployed or run; backlog and missed runs are
  possible. Owner log review is required. No deletion deadline is guaranteed.

The SQL pool is lazy, TLS-enforced, bounded (maximum four connections), and
uses bounded connection/request timeouts in `src/server/sql.mjs`. It retries
one Azure SQL paused-database error (`40613`); retry does not remove deadlock
risk. This is code behavior only: runtime least privilege, actual Netlify
connectivity, and server-side execution characteristics remain unproven. The
reported seven-day point-in-time recovery window was not exercised; restore
would require approval for a separate new resource.

## Trust boundaries and error handling

- Browser input is untrusted; handlers validate method, shape, size, and
  allowed values. Owner actions additionally require same-origin checks and a
  validated owner session.
- API keys, owner credentials, and SQL credentials must remain server-side.
- SQL and provider dependencies fail closed. Guide retrieval failure returns
  resource links; Guide synthesis failure returns retrieved evidence only;
  feedback/event failures return unavailable and do not claim data was saved.
- Response-identifier signatures are canonical base64url values, and the
  SHA-256 HMAC is compared with `crypto.timingSafeEqual`. This implements the
  SEC-08 mitigation; public-vote manipulation (SEC-05), owner throttle
  validation (SEC-06), and provider-side $50/month limit verification (SEC-07)
  remain unresolved or unverified.
- Rate limits are process-memory based for ordinary endpoints and can differ
  across serverless instances. Owner password throttling is designed as a
  shared SQL record; until SQL is available, this cannot be relied upon in a
  live deployment.
- OpenAI's two required environment flags are operator attestations only.
  The application cannot verify account configuration, maintain a billing
  ledger, or guarantee exact spend; the provider-side $50/month shared limit
  can be overshot and remains unverified.

## Configuration and deployment

Configuration variable names, activation preconditions, and safe manual SQL
validation steps are documented in
[Interactions and Azure SQL status](./INTERACTIONS_AND_AZURE_SQL.md) and
[DEPLOY.md](../DEPLOY.md). `netlify.toml` specifies static build output and the
Functions directory. Deployment, provider operation,
scheduled cleanup, and Netlify egress are unverified; no readiness claim is
made.

## Architecture decisions

See [DECISIONS.md](./DECISIONS.md), especially the current Guide retrieval,
cost-gate, and bounded-adaptation entries. Some older specifications describe
the former local-JSON Guide design; they are historical/planning material, not
the current implementation reference.

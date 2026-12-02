# Interactions, owner dashboard, and Azure SQL status

## Status summary (2026-12-01)

The application code and automated tests implement aggregate events,
response-linked votes, owner authentication/dashboard/export, Azure SQL Guide
retrieval and optional answer synthesis, bounded Guide adaptation, and a
scheduled retention handler. Read-only preflight confirmed enforced TLS,
vector cast/distance support, and compatibility level 170. Migrations 001–004
are persisted in reviewed order; their recorded hashes match current files.
The reviewed 85-row, 1,536-dimensional corpus is loaded in
`dbo.GuideVectorContent`. Independent read-only QA verified schema/hash,
row/vector equivalence, and exact retrieval, including source distance zero.
The change trigger is enabled; adaptation is disabled at the five-item
baseline with no active experiment. No synthetic feedback, session, or
security rows were created; there is one initial throttle row, and read-only
retention counts were zero.

Initial migration-001 application attempts encountered SQL errors 468
(collation) and 8124 (outer aggregate) and rolled back. The migration was
corrected before successful application. Applied migration files and history
are immutable. The standalone existing-schema checker in migration 001 can
falsely reject Azure-rewritten equivalent `IN`, `ISJSON`, and `DATEADD`
constraint definitions. The supported ordered runner rejects reapplying 001; direct
standalone reapplication is unsupported. Runner history and object inventory
do not prove constraint definitions, and the review CLI warning does not fix
the checker.

Developer-reported rollback-only SQL tests covered triggers, retention,
feedback, and locking. Independent QA performed read-only verification only;
Security confirmed read-only metadata. Netlify SQL connectivity and runtime
identity remain unknown. The broad local SQL identity is `db_owner` and can
bypass the trigger or modify all records. Establish a separately approved
least-privilege runtime identity before any deployment; do not assume one is
configured. Provider billing/delivery, scheduled-function deployment, and
deployment of these changes are unverified. Seven-day point-in-time restore (PITR)
retention was reported but restore was not exercised; it would require
separate approval for a new resource.

These checks do not constitute deployment approval, end-to-end operational
validation, or proof of production readiness. The status of any existing
portfolio deployment is not established by these checks.

## Event and feedback behavior

`functions/interaction-event.mjs` accepts only the exact
`{metric,module,pageKey}` shape and a source allowlist. Allowed event categories
are page views, AI-request counts, and labeled resume-download-link clicks.
`src/server/interactions-store.mjs` stores counts by UTC date, metric, module,
and page key. Events do not contain visitor identifiers or URL query strings.
If SQL persistence is unavailable, the endpoint responds unavailable; it does
not claim the event was recorded.

Feedback accepts `up`/`down` for Guide or Fit and a signed, module-bound
response identifier. The claims expire after 30 minutes. SQL writes the vote,
the feedback aggregate, and (for Guide experiments) variant linkage
transactionally; a unique module/response key rejects a second vote. The
response identifier is pseudonymous linkage, not anonymity. These database
guarantees are coded and tested with mocks. Developer-reported rollback-only
SQL checks exercised feedback behavior, but independent QA did not perform
write tests; no synthetic feedback rows were present in the read-only
observation.

The public votes are not authenticated. A dashboard warning explains this and
the candidate requires an explicit owner approval before promotion. Security
review SEC-05 identifies that public votes could still manipulate promotion
despite statistical gates and owner review. The gates should not be interpreted
as protection against coordinated or adversarial voting.

## Owner access and dashboard

The private owner page is `src/pages/owner.astro`; Function entry points
include `owner-auth`, `owner-dashboard`, `owner-export`, and `owner-control`.
The implemented flow uses:

- Configured owner username and salted scrypt password hash.
- Brevo email OTP, five-minute challenge expiry, one-time challenge use, and
  send/verification limits (at most five sends per rolling hour and 20 per
  rolling day; resend has a one-minute wait).
- Hashed OTP challenge/session storage and an HttpOnly, Secure,
  SameSite=Strict cookie. Session limits are 15 minutes idle and eight hours
  absolute.
- Dashboard aggregate metrics, feedback totals, adaptation state/change
  history, and a JSON aggregate export; it does not display individual
  visitor activity.
- Same-origin and owner-session checks on protected actions.

Owner auth uses a shared SQL throttle: five invalid password attempts
globally lock the owner account for 15 minutes (security review SEC-06). This
user-accepted lockout also creates a denial-of-service risk against the single
owner account. One initial throttle row exists. Developer-reported rollback-
only checks covered locking; independent QA did not write-test it. Brevo
delivery, Netlify SQL connectivity, and deployed session behavior remain
unverified. The dashboard is not operationally validated.

## Guide retrieval

The Guide runtime is in `functions/ai-guide.mjs` and
`src/server/guide-sql.mjs`:

1. Validate and bound a question.
2. If Azure SQL configuration, the API key, and both OpenAI attestations are
   available, obtain one `text-embedding-3-small` question embedding from
   OpenAI. OpenAI calls are disabled by default and require
   `OPENAI_CALLS_ENABLED=true` and
   `OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED=true`.
3. Use exact cosine-distance vector retrieval from
   `dbo.GuideVectorContent`.
4. Ask OpenAI to synthesize an answer from the retrieved excerpts. The
   application requires exact contiguous supporting quote text and a valid
   source ID for citations, but does not semantically verify that the quote
   supports the paragraph. On synthesis failure, return evidence-only excerpts.
5. On missing configuration, embedding/retrieval error, or unavailable
   evidence, fail closed to Resume, Projects, and Experience resource links.

There is no local RAG fallback. The corpus contains 85 real vectors of
dimension 1,536. The query uses an exact scan; there is no padding and no
ANN/indexed vector search. Independent read-only QA verified loaded rows
against reviewed artifacts and exact retrieval, including a source-row
distance of zero. Runtime SQL permissions, Netlify network path, and query
plan have not been validated.

OpenAI's shared $50/month Guide+Fit provider-side limit is approved, but the
account owner must manage and verify it. The provider may overshoot the limit.
The application has no billing ledger or exact spend guarantee. Both required
environment flags are unverified operator attestations, not provider checks.

## Bounded Guide adaptation

The implemented candidate changes only the evidence limit from five items
(baseline) to three (candidate). It does not alter source facts or model
weights. An owner must explicitly enable adaptation, and
`GUIDE_ADAPTATION_QUALITY_VERIFIED=true` must be set. That variable is an
operator attestation that a retrieval-quality review occurred; it does not
itself validate data, SQL, or provider behavior.

The application implements randomized response-level baseline/candidate
assignment for a fixed 28-day experiment. Promotion requires, in both arms:

- At least 600 responses and 200 votes overall.
- At least 300 responses and 100 votes in each half.
- Vote coverage at least 10%, with no more than a five percentage-point arm
  coverage difference.
- At least a 10 percentage-point candidate improvement and a conservative
  99.5% interval separation check overall and in both halves.
- Valid source provenance, the quality attestation, and no promotion within
  the preceding 28 days.

The exact constants and evaluation are in
`src/server/adaptation-policy.mjs`. The dashboard exposes status and behavior
change records; owner-only controls can enable, disable, and revert Guide
changes. The schema stores aggregate response counts and response-linked vote
variant metadata, not raw visitor prompts. The policy is disabled; the
complete deployed owner and adaptation workflows remain unvalidated.

The request compares a SQL generation/policy stamp after retrieval and again
after synthesis. The final comparison is only the response's last SQL
observation, not an atomic barrier with HTTP delivery: a corpus or policy
change can commit after that check and before the visitor receives the answer.

Residual risks include public vote manipulation (SEC-05). Owner password
throttling and its live database/session behavior remain subject to SEC-06
validation, and the provider-side $50/month limit remains unverified under
SEC-07. The signature-comparison finding SEC-08 is resolved in current code:
response signatures use canonical base64url validation and
`crypto.timingSafeEqual` for the MAC comparison. The security report marks
SEC-01/02/03 resolved.

## Applied schema and operations

Apply only after the required preflight and separate explicit authorization.
The files are:

1. `migrations/001_interactions_and_owner_auth.sql` — interactions,
   aggregates, feedback, owner challenge/session/security records, and initial
   retention procedure.
2. `migrations/002_owner_password_throttle.sql` — shared owner password
   throttling state.
3. `migrations/003_guide_vectors.sql` — `VECTOR(1536)` Guide content table.
4. `migrations/004_guide_adaptation.sql` — Guide policy, response totals,
   variant linkage, updated audit kinds, and retention procedure.

The migration runner recorded reviewed hashes for 001–004; those hashes match
the current files and the sequence is persisted. Do not edit or retry any
applied migration against this database. Initial application attempts for
migration 001 encountered SQL 468 (collation) and 8124 (outer aggregate) and
rolled back. The migration was corrected before successful application. The
unchanged standalone existing-schema checker in 001 falsely rejects
Azure-rewritten equivalent `IN`, `ISJSON`, and `DATEADD` check definitions.
The migration 001 review CLI warns that its history and object inventory do
not prove constraint
definitions; it does not fix the standalone checker. The supported runner
rejects reapplying 001, and direct standalone reapplication is unsupported.
Do not treat migration history, inventory, or the prior failure as evidence
of actual constraint definitions.

`netlify.toml` configures the `retention-cleanup` Function to run daily.
`functions/retention-cleanup.mjs` invokes `dbo.PrunePortfolioRecords` with a
batch size of 100. The procedure deletes at most 100 parent rows per table per
run (up to 800 across its eight tables); it reports whether overdue rows
remain. Backlog is possible and a timeout can leave partial/unknown results.
The configured schedule has not been confirmed deployed or run. The owner
must check Function logs for failures, backlog, and missed runs; no deletion
deadline is guaranteed.

When run against a fully applied schema, the configured cleanup periods are
90 days for response-linked votes and experiment linkage, 12 months for
aggregates and behavior-change audit records, 30 days for owner security
events, five minutes for OTP challenge validity (expired challenge cleanup
also includes older records), and 15-minute idle/eight-hour absolute owner
session limits with cleanup. These are operational settings, not verified
legal minima or guarantees; no global legal compliance is asserted. The
complete ordered migration set is applied. The enabled corpus-change trigger
is not protection from a privileged SQL identity: `db_owner` can bypass it or
modify all records. The broad local identity is `db_owner`; Netlify's
configured identity is unknown. Establish a separately approved
least-privilege runtime identity before deployment and ensure it cannot bypass
the trigger or perform unrestricted writes.

Migration runner: `scripts/migration.mjs` reviews each SQL file by SHA-256,
checks the exact ordered history prefix and expected object inventory, and
executes one hash-confirmed migration at a time. It does not execute on import.
Direct SQL execution bypasses the runner's history, locking, hash, and inventory
checks. The preflight reported seven-day PITR retention, but restore was not
exercised and would require separate approval for a new resource. No tested
backup/restore or partial-stage recovery process is established here.

## Configuration names (never put values in documentation or chat)

Configure required values only in an authorized server-side environment:

- SQL: `AZURE_SQL_SERVER`, `AZURE_SQL_DATABASE`, `AZURE_SQL_USER`,
  `AZURE_SQL_PASSWORD`. TLS encryption is required;
  `AZURE_SQL_TRUST_SERVER_CERTIFICATE` must not be `true` and
  `AZURE_SQL_ENCRYPT` must not be `false`.
- Interaction tokens: `INTERACTION_ID_SECRET` (server-only random value of at
  least 32 bytes).
- Owner/OTP: `OWNER_USERNAME`, `OWNER_PASSWORD_HASH` (salted scrypt form),
  `OWNER_EMAIL`, `OWNER_AUTH_SECRET` (server-only random value of at least 32
  bytes), `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`.
- OpenAI: `OPENAI_API_KEY`,
  `OPENAI_CALLS_ENABLED=true`, and
  `OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED=true` are needed for Guide
  embeddings/synthesis and Fit. Calls are off by default. The two flags are
  operator attestations only; the user-approved $50/month limit is shared by
  Guide and Fit, must be managed and verified at the provider, and can be
  overshot. There is no app billing ledger or exact spend guarantee.
  Provider-side configuration remains unverified (SEC-07).
- Adaptation: `GUIDE_ADAPTATION_QUALITY_VERIFIED=true`, only after the
  independent quality review and owner decision. It does not replace SQL
  validation.

Brevo/OpenAI account configuration and billing controls are unverified.
Provider limits are not an exact spend guarantee. The account owner must verify
the shared $50/month limit and understand possible overshoot using provider
controls before enabling calls.

`scripts/owner_password_hash.py` is present, but its reviewed secure use and
the owner bootstrap procedure must be confirmed before enabling owner access.
Do not enter a plaintext password in configuration.

## Safe next steps (no migration or load is pending)

The approved migrations and reviewed corpus load are complete. No database
query, migration, load, provider operation, deployment, or activation is
authorized or required by this documentation update. Do not rerun the loader,
edit/reapply migrations 001–004, run migration 001 standalone, or directly
execute SQL. Do not create a resource, change a firewall/network rule, or
expose credentials. `node scripts/load-guide-vectors.mjs --check` is an
offline artifact check only and is optional; it does not connect to SQL or
replace the completed load.

For any proposed future database change, first obtain separate approval and
agree on recovery, permissions, and scope. The current runner only knows
migrations 001–004, all already applied. For a local file-hash review without
connecting to SQL, use `node scripts/migration.mjs --review 001` (or replace
`001` with `002`, `003`, or `004`). For 001, the CLI also prints the known
warning; this is not a schema/constraint audit. Do not use `--apply` for any
already-applied migration. Any new migration or repair
requires an independently reviewed change to the migration workflow, a fresh
read-only preflight, approved recovery plan, and explicit DDL authorization.
Never bypass the reviewed runner with direct SQL.

Before any service deployment, separately establish and verify a Netlify
runtime SQL identity with least privilege. The broad local identity is
`db_owner`, which can bypass the corpus-change trigger and modify all records;
it must not be used as evidence of, or a substitute for, the runtime identity.
Netlify SQL connectivity is unknown. Verify provider-side OpenAI billing
controls (the shared $50/month limit is not verified and can be overshot),
Brevo delivery, and scheduled cleanup deployment through authorized channels.
Provider flags are attestations only. Do not enable provider calls, adaptation,
or production deployment until required approvals and validation are complete.
Do not represent seven-day PITR as tested recovery: restore was not exercised
and requires separate approval for a new resource.

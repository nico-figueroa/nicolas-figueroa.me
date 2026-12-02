# Architecture Decision Record

## ADR-001

Selected Astro instead of Next.js.

Reason:

Lower complexity.

Better alignment with current experience.

Static-first architecture.

---

## ADR-002

Selected Netlify instead of Vercel.

Reason:

Existing account.

Adequate functionality.

Reduced platform sprawl.

---

## ADR-003

Selected Python for backend logic.

Status: Superseded for live Netlify Functions by ADR-005. Python remains the corpus and embedding-pipeline language.

Reason:

Primary language.

Supports AI workflows.

Higher productivity.

---

## ADR-004

Selected JSON embeddings instead of vector database for V1.

Reason:

Small corpus size.

Zero infrastructure.

Lower cost.

---

# ADR-005

## Use Node.js for live Netlify Functions

### Status

Accepted

### Context

The architecture originally specified Python Netlify Functions. [Netlify's Functions documentation](https://docs.netlify.com/build/functions/configuration/) and [Functions platform overview](https://www.netlify.com/platform/functions/) document the supported Node.js runtime and do not provide Python function entry points. Attempting to deploy Python handlers on Netlify would leave the AI and fit endpoints unavailable.

### Decision

Use plain JavaScript in Node.js Netlify Functions for live AI Guide and fit-analysis requests. Keep Python for corpus construction, chunking, embedding generation, and associated tests. Do not introduce a second hosting platform or a frontend framework.

### Consequences

- The AI and fit endpoints use the runtime Netlify actually supports.
- Python remains in the content/embedding pipeline, not in deployed function execution.
- This is a documented exception to the original Python-backend requirement, approved by the project owner.
- The static portfolio remains usable without OpenAI credentials. The current
  Guide returns resource links when SQL/embedding prerequisites are unavailable;
  the former local evidence fallback is no longer used.

## Status of earlier ADRs

ADR-004 records the former V1 local-JSON retrieval choice. That choice was
superseded by the current Guide implementation described below: exact vector
retrieval from Azure SQL, with portfolio resource links on failure. The
historical record is retained, but is not current architecture guidance.

## ADR-006 — Use exact Azure SQL vector retrieval for the Guide

### Status

Implemented and applied to the existing database; read-only QA verified
migration hashes, rows/vector equivalence, and exact retrieval. Deployment of
these changes and Netlify runtime validation remain unverified; this does not
establish whether the portfolio site is already deployed.

### Decision

The Guide embeds a question with `text-embedding-3-small`, then queries
`dbo.GuideVectorContent` using an exact cosine-distance query. It returns
retrieved evidence and can use OpenAI to synthesize an answer. Each citation
must include an exact contiguous quote found in the cited excerpt. This is
text matching, not semantic verification that the quote supports the claim.
Synthesis failure returns evidence-only excerpts. When required configuration,
embedding, or retrieval is unavailable, the Guide returns resource links and
does not fall back to local RAG.

### Context and rationale

The approved issue scope requires Azure SQL retrieval instead of local RAG.
The checked-in, provenance-validated corpus has 85 real vectors. The
implementation deliberately does not pad the corpus or claim an ANN index;
the exact retrieval path is used for the current corpus size. The original
historical rationale beyond those constraints is not available.

### Consequences and unresolved constraints

- Migrations 001–004 are persisted in reviewed order and recorded hashes match
  current migration files. The reviewed 85-row corpus is loaded; read-only QA
  confirmed row/vector equivalence and an exact source match with distance
  zero. The change trigger is enabled and adaptation remains disabled at
  baseline five with no active experiment.
- Initial migration-001 application attempts encountered SQL errors 468
  (collation) and 8124 (outer aggregate) and rolled back. The migration was
  corrected before successful application. Applied files/history are
  immutable. Migration 001's standalone existing-schema checker can falsely
  reject Azure-rewritten equivalent `IN`, `ISJSON`, and `DATEADD` definitions.
  The supported runner rejects reapplying 001; direct standalone reapplication
  is unsupported, and
  runner history/object inventory do not prove constraint definitions. Its
  warning does not fix the checker.
- Developer-reported rollback-only checks covered triggers, retention,
  feedback, and locking; independent QA verified only read-only schema/hash,
  row/vector equivalence, and retrieval. No synthetic feedback, session, or
  security rows were created; one initial throttle row exists, and read-only
  retention counts were zero.
- Netlify connectivity and runtime identity are unknown. The broad local SQL
  identity is `db_owner` and can bypass the trigger or modify all records;
  require a separately approved least-privilege runtime identity before
  deployment. Query plan remains unverified. The reported seven-day PITR
  retention was not tested; restore would require approval for a separate
  resource.
- This path uses OpenAI embeddings and optional answer synthesis as well as
  Azure SQL. Calls are disabled by default; both gate variables are operator
  attestations, not a balance check or spending guarantee.
- Missing configuration or retrieval failure returns resource links;
  synthesis failure returns retrieved excerpts only. No local retrieval
  fallback is available.

## ADR-007 — Keep interaction records aggregate and response-linked

### Status

Implemented in code and schema. Developer-reported rollback-only SQL tests
exercised feedback behavior; independent QA did not run write tests. No
synthetic feedback records were present in read-only state.

### Decision

Usage events are an exact allowlist of aggregate metric/module/page keys.
Feedback votes use a short-lived signed response identifier and are stored
against the response UUID, without persisting visitor IDs or URL query strings
in the event record. Prompts, Fit submissions/uploads, and generated answers
are not persisted by the application. SQL transactions and uniqueness checks
implement single-vote behavior.

### Rationale

This matches the approved request for aggregate-only events and
response-linked votes. No earlier design-history rationale is available.

### Consequences

Votes are pseudonymous, not anonymous. Public votes are a possible source of
promotion manipulation (security review SEC-05); statistical promotion gates
do not establish vote authenticity. The dashboard warns about public vote
manipulation and the owner must explicitly approve a candidate. Response
signature encoding is canonical and the SHA-256 MAC uses a constant-time
comparison, resolving SEC-08.

## ADR-008 — Bound Guide adaptation to a reviewable retrieval setting

### Status

Implemented in code; inactive pending activation prerequisites.

### Decision

The Guide's sole adaptation candidate changes the evidence limit from five to
three excerpts. Candidate assignment is response-level and 50/50 during a
fixed 28-day window. Promotion requires the implemented sample, coverage,
effect, interval, provenance, quality-attestation, and cooldown gates. The
owner can enable, inspect logged changes, approve a candidate, revert, and
disable. Normal corpus changes reset adaptation to baseline, increment a
generation stamp, and require review and a fresh 28-day experiment.

### Rationale

The approved requirement asks for bounded automatic adaptation and visible
owner controls. Restricting the candidate to evidence count avoids changing
verified facts or model weights. The exact historical selection rationale is
not otherwise available.

### Consequences and tradeoffs

- The owner must explicitly enable the feature, and
  `GUIDE_ADAPTATION_QUALITY_VERIFIED=true` must be configured.
- The flag is an operator attestation, not an external validation result.
- Public voting can manipulate promotion (SEC-05).
- The final generation/policy read is a last observation before returning the
  HTTP response, not an atomic barrier; state can change between that read and
  delivery.
- Content hashes and revisions detect inconsistency, not authenticity. A
  trusted SQL writer can alter both evidence and matching hash; trigger bypass
  must be prevented by SQL permissions.
- The schema is applied and the trigger is enabled, but the policy is still
  disabled at baseline five with no active experiment. Netlify connectivity,
  runtime permissions, and deployed behavior remain unverified.

## ADR-009 — Gate OpenAI calls with operator attestations, not a spend guarantee

### Status

Implemented in code; provider controls unverified.

### Decision

OpenAI paths remain disabled unless
`OPENAI_CALLS_ENABLED=true`,
`OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED=true`, and a server-side API
key are configured. Both flags are operator assertions; the application does
not inspect provider configuration or maintain a billing ledger. A
process-local circuit breaker is additional defense only.

### Context and tradeoffs

The approved shared $50/month provider-side limit covers Guide and Fit and is
managed/verified by the account owner, not the application. The provider may
overshoot it. Provider-side settings remain unverified (SEC-07); do not
interpret this ADR or either flag as an exact spending guarantee.

## ADR-010 — Run bounded retention as a daily scheduled Function

### Status

Implemented/configured in repository and the complete schema is applied.
Developer-reported rollback-only SQL tests exercised retention; independent
read-only retention counts were zero. Deployed schedule and execution remain
unverified.

### Decision

`netlify.toml` configures the `retention-cleanup` Function to run daily. Each
execution requests a maximum of 100 parent rows per table and emits success,
backlog, or failure information for log review.

### Rationale and limits

This is the approved in-code bounded retention approach. Original reasoning
beyond bounded daily cleanup is not available. Backlog, missed invocations,
and partial outcomes are possible; an owner must check logs. No deadline or
legal retention minimum is guaranteed. Although the complete schema is
applied, the schedule is not verified deployed; do not rely on cleanup until
the least-privilege runtime identity, deployment, and schedule have been
independently validated.
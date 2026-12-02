# Testing strategy and verification status

This document separates automated tests in the repository from tests that
would require live services or manual validation. Tests passing with mocks do
not demonstrate live provider, database, browser, or deployment behavior.

## Automated tests that exist

### Node.js

The package uses Node's built-in `node:test` runner. The suite includes tests
for portfolio navigation/content, backend handlers, Fit response handling,
Guide SQL/retrieval, signed interactions, aggregate-event allowlists, SQL
configuration/pool behavior, owner auth/store/dashboard/export/control, and
Guide adaptation policy/store. Relevant files include `tests/ai-guide.test.mjs`,
`tests/guide-sql.test.mjs`, `tests/interactions*.test.mjs`,
`tests/owner-*.test.mjs`, `tests/sql.test.mjs`, and
`tests/adaptation-policy.test.mjs`.

The interaction tests include malformed and noncanonical signature rejection
and altered-signature rejection. They verify the canonical-signature parsing
and constant-time MAC comparison implementation without live services.

The provider, SQL, and handler tests use fakes/mocks where applicable. They
exercise application behavior, not real Azure SQL transaction semantics,
provider delivery/billing, network ACLs, or database compatibility.

### Python and generated output

`python -m pytest` runs Python pipeline tests and `tests/test_accessibility.py`,
which inspects generated output. Python dependencies are listed in
`requirements.txt`. Coverage is enabled by the `test:all` command; no
repository-wide minimum coverage threshold is established in the current
package configuration.

## Supported commands

From the repository root:

```powershell
npm test
npm run build
npm run test:node-coverage
npm run test:python
npm run test:all
```

`npm run test:all` runs `npm run build`, Node tests with built-in coverage,
and Python pytest with coverage reports (`coverage.xml` and `htmlcov/`).
Install Python test/pipeline dependencies with:

```powershell
python -m pip install -r requirements.txt
```

`npm run test:fit-live` performs real OpenAI evaluation requests; it is not a
mock-only test and may incur charges. The approved $50/month shared Guide+Fit
provider-side limit must be managed and verified by the account owner and can
be overshot. App gates are attestations only; verify the account limit before
running live requests.

## Current QA evidence

The recorded full `npm run test:all` run, before the final wording-only
change, passed with 221 Node tests and 22 Python tests; no warnings were
observed. The focused tests after that wording change passed 34 tests. These
results are reported evidence, not a fresh run for this documentation edit.

A read-only Node SQL preflight confirmed enforced TLS, vector cast/distance
support, and compatibility level 170. Migrations 001–004 are persisted in
reviewed order and their recorded hashes match current files. Independent
read-only QA verified schema/hash, equivalence of the 85 loaded 1,536-dimensional
rows to reviewed artifacts, and exact SQL retrieval including a source-row
distance of zero. The SQL change trigger is enabled; adaptation is disabled at
baseline five with no active experiment. No synthetic feedback, session, or
security rows were created; the throttle table has one initial row, and
read-only retention counts were zero.

Developer-reported rollback-only live SQL checks covered triggers, retention,
feedback, and locking; they are not independent QA results. Security confirmed
read-only metadata. Netlify SQL connectivity and runtime identity, provider
billing, Brevo delivery, deployed retention scheduling, and production behavior
remain unverified. The broad local SQL identity is `db_owner` and can bypass the
trigger or modify all records; a separately approved least-privilege runtime
identity is required before deployment. Seven-day PITR was reported but not
exercised; restore would require approval for a separate new resource. Browser
and VS Code/LSP diagnostics remain unverified. No readiness claim is made.

## Required before service activation

After separate authorization, use the staged plan in
[Interactions and Azure SQL status](./INTERACTIONS_AND_AZURE_SQL.md). Validation
must include read-only inspection first, confirmation of the already-applied
migration hashes and schema state (do not reapply migrations), exact
vector-query and provenance checks, SQL transaction/constraints behavior,
owner OTP/session/throttle and five-failure lockout flows, explicit owner
approval/audit/revert/disable, corpus-change reset and fresh experiment,
provider limit settings, scheduled retention execution/backlog/log review, and
an approved deployment/network check. Tests must use synthetic or public
project data, not private visitor submissions. The runtime depends on SQL
permissions that prevent trusted but overly privileged writers from altering
evidence and matching hashes or bypassing the corpus-change trigger.

The migration scripts and vector loader are not evidence by themselves; the
current applied state is independently read-only verified as above.
Initial migration-001 application attempts encountered SQL errors 468
(collation) and 8124 (outer aggregate) and rolled back; the migration was
corrected before success.
Do not edit or rerun applied migrations 001–004, and do not rerun the loader.
Migration 001's standalone existing-schema checker can falsely reject Azure-
rewritten equivalent `IN`, `ISJSON`, and `DATEADD` constraints. The supported
ordered runner rejects reapplying 001; direct standalone reapplication is
unsupported. Its history and object inventory do not prove constraint
definitions, and the review CLI warning does not fix the checker. Future
database work requires separate approval, a reviewed migration, and a recovery
decision. The reported seven-day PITR window is not a tested recovery process;
restore would require approval for a separate resource.

## Recommended but not demonstrated

- Browser end-to-end coverage for visitor feedback, owner login, dashboard,
  export, and adaptation controls.
- Live integration tests against an explicitly authorized test schema and
  provider test configuration, including resource-link failure behavior.
- A controlled check of the final SQL-stamp-to-HTTP delivery gap and corpus
  writer/trigger permissions. Runtime hashes are consistency checks, not
  authenticity proofs; direct writers can alter source and hash together.
- Accessibility and performance audits beyond the generated-output test.
- Security regression testing for public-vote manipulation, the accepted
  owner lockout DoS exposure, SQL deadlock/retry behavior, and scheduled cleanup
  failures/backlog.

These are recommendations, not tests that currently exist or pass.

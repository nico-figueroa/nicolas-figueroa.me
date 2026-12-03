# Product requirements and implementation traceability

This document records the current product scope and implementation traceability.
The original issue scope has since been updated to use Netlify Database and
Identity exclusively.

## Project context

The project is Nicolas Figueroa's professional portfolio at
`nicolas-figueroa.me`. Its existing product vision is to help visitors explore
his professional experience, projects, and story. The static portfolio,
audience-specific resume views, Check Nico's Fit, and Guide are described in
the current [README](../README.md).

## Functional requirements

| ID | Approved requirement | Current implementation and traceability |
| --- | --- | --- |
| FR-01 | Record feedback against a specific Guide/Fit response and support aggregate-only usage events. | Signed, expiring response claims and response-linked votes are implemented in `src/server/interactions.mjs`, `functions/interaction-feedback.mjs`, and `src/server/interactions-store.mjs`. Events are strictly allowlisted and store only daily aggregates (`src/server/interactions.mjs`, `functions/interaction-event.mjs`). Developer-reported rollback-only SQL tests exercised feedback behavior; independent QA confirmed read-only schema/hash and record-state evidence only. No synthetic feedback rows were present in the read-only observation. Vote linkage is pseudonymous, not anonymous. |
| FR-02 | Provide an owner dashboard protected by Netlify Identity. | The browser uses `@netlify/identity` and owner Functions call `getUser()` plus the `owner` role check. Identity owns passwords, invitations, sessions, and logout; no custom owner auth state is stored in Postgres. |
| FR-03 | Replace Guide local RAG with Netlify Database retrieval; synthesize an optional answer with exact quote citations; use evidence-only output if generation fails and resource links if retrieval fails. | `functions/ai-guide.mjs`, `src/server/guide-sql.mjs`, and `src/server/guide-synthesis.mjs` implement exact Netlify Postgres vector retrieval and optional OpenAI synthesis. Quote matching is exact text inclusion, not semantic verification. No local retrieval fallback is used. |
| FR-04 | Support bounded Guide adaptation with owner visibility, explicit candidate approval, audit history, revert, and disable. Corpus changes must reset/review the active policy and begin a fresh 28-day experiment. | Response-level baseline/candidate experiment, aggregate counts, approval gate, audit/history, and owner controls are implemented. The candidate changes only evidence count from five to three. SQL trigger changes reset the generation/policy and adaptation state; runtime consistency hashes are not authenticity proofs. The schema is applied and the trigger enabled; adaptation remains disabled at baseline five with no active experiment, pending owner enablement/approval, quality attestation, and a validated runtime SQL path. |
| FR-05 | Use only Netlify's database and native migration lifecycle. | `netlify/database/migrations/` contains the ordered schema and corpus seed migrations. Netlify applies them to preview and production database branches. |
| FR-06 | Keep OpenAI calls disabled by default; only enable them after the account owner has verified the approved provider-side limit. | Code requires `OPENAI_CALLS_ENABLED=true` and `OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED=true`. These values are operator attestations, not a billing ledger or exact spend guarantee. |
| FR-07 | Do not persist visitor prompts, Fit submissions/uploads, or generated answers; usage is aggregate and votes are pseudonymously linked to individual responses. | Interaction schema stores aggregate counts, response-linked votes and adaptation linkage, not visitor-written content or generated answers. Vote identifiers are signed, short-lived, and response-linked, so are pseudonymous rather than anonymous. Fit holds extracted job text and its report in a temporary `fit_job` row only while the background analysis runs: the text is cleared when the worker starts, the row is deleted when the report is delivered, and abandoned rows expire after 15 minutes. Guide and Fit results are listed for the current browser session in `sessionStorage` only. |
| FR-08 | Require a Netlify Identity owner role and expose the public-vote warning plus explicit owner approval for adaptation promotion. | Server-side role checks and approval/warning flows are implemented. Role changes take effect on the user's next login or token refresh. |
| FR-09 | Configure daily bounded retention cleanup in code; retain records only to configured periods without representing durations as legal minima or guaranteed deletion deadlines. | Netlify configuration schedules a daily Function; each invocation deletes at most 100 parent rows per table and can report backlog. Developer-reported rollback-only tests exercised cleanup; independent read-only retention counts were zero. Deployment, execution, and log review are unverified. |

### Functional acceptance criteria supported by the request

- Events contain only allowlisted aggregate dimensions; the endpoint does not
  accept visitor IDs or URL query strings.
- Votes are associated with a valid, signed, short-lived response identifier;
  one vote per module/response is enforced in the SQL implementation.
- Owner pages/actions require a Netlify Identity user with the `owner` role.
- Guide retrieval uses Netlify Database, not local RAG; when unavailable, the user is
  offered the portfolio resource links.
- Guide answer generation is optional; generation failure returns evidence
  only, and quote citation checks do not semantically prove support.
- Guide adaptation only changes a bounded evidence-selection setting, records
  changes, requires explicit owner approval, and exposes owner disable/revert
  controls. Normal corpus changes reset adaptation and require review and a
  fresh 28-day experiment.
- Visitors can submit votes tied to the relevant response but the application
  does not persist prompts, Fit submissions/uploads, or generated answers.
  Fit job text and reports are held only temporarily server-side until
  delivery (at most 15 minutes); the per-session result lists live in the
  visitor's browser `sessionStorage` and end with the browser session.
- Netlify owns the database branch and migration lifecycle.
- OpenAI calls are disabled by default and require both operator gates; the
  account-owner-managed $50/month shared provider limit can be overshot.
- Daily bounded cleanup is configured in the repository but does not guarantee
  deployment, completed runs, or deletion deadlines.

These are scope-level criteria, not evidence that an operational deployment
has passed them. Further details and exact state distinctions are in
the [implemented architecture](./ARCHITECTURE.md).

## Nonfunctional requirements and constraints from the approved scope

- **Privacy-minimizing events:** usage events must be aggregate-only. The
  response-linked vote requirement is separate; those records are
  pseudonymous, not anonymous.
- **Guide failure behavior:** use resource links when Netlify Database retrieval is
  unavailable; do not silently restore local RAG.
- **Cost:** the approved $50/month limit is shared across Guide and Fit and
  managed/verified by the account owner on the provider side. The app has no
  billing ledger, the required flags are unverified attestations, and provider
  overshoot is possible.
- **Infrastructure:** use the database and Identity services supplied by the
  existing Netlify project.

No global legal-compliance requirement or conclusion is made here. Retention
periods are configured operational settings, not verified legal minima or
guaranteed deletion deadlines.

The code also contains server-side secret handling, request validation, and
Netlify Identity role checks. Their implementation is described
in the technical design; the approved request did not establish these as
additional feature requirements, and this document does not claim their live
operation.

## Constraints

- Use only the existing Netlify project for database, Identity, Functions, and
  static hosting.
- Add future schema changes as new migration files; never edit an applied one.
- OpenAI calls remain disabled until both required operator attestations are
  enabled after the owner has independently managed and verified the shared
  provider-side monthly limit; overshoot is possible.
- Keep secrets out of source control, static assets, client requests, and chat.
- The current Guide corpus contains 85 real vectors. Do not pad it with
  synthetic vectors or claim an ANN/vector index is used.

## Assumptions and unresolved approvals

- Netlify Database migrations and the Identity owner role must be verified on a
  Deploy Preview because local development cannot execute Identity.
- The account owner must verify provider limits and Netlify project settings
  through the provider dashboards.
- The concrete optional improvements and their acceptance criteria remain
  unspecified.

## Out of scope

- Adding a separate cloud database or authentication provider.
- Claiming zero provider charges without independently verified provider-side
  hard stops.
- Global legal/regulatory compliance claims.
- Guide adaptation of facts, model weights, or unbounded behavior.
- Treating unvalidated service code as production deployment or successful
  live integration.

## Optional improvements (proposals, not approved requirements)

These are maintainability/security follow-ups suggested by observed gaps. They
are not implemented requirements and must be prioritized separately:

- Review defenses against coordinated public-vote manipulation before enabling
  automatic promotion; any mitigation must preserve the no-new-service and
  existing-database constraints.
- Provide a reviewed, auditable invocation path for the vector loader and
  migration workflow, or document the approved operator tooling once selected.
- Add authorized integration/browser tests for failure paths, owner controls,
  SQL transaction behavior, and end-to-end response feedback.
- Establish and monitor an approved retention-pruning process before relying
  on documented retention windows.

## Requirements gaps

- The original request does not define detailed OTP UX, dashboard metrics
  taxonomy, aggregate event periods, or an optional-improvements backlog.
  Existing code/schema behavior is documented as implementation, not promoted
  into retroactive approved requirements.
- Netlify SQL connectivity, runtime least privilege, provider billing, Brevo
  delivery, and production acceptance criteria need owner/QA confirmation
  before activation. Developer-reported rollback-only tests are not
  independent QA validation.

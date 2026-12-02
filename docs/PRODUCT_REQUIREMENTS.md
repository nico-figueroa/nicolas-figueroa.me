# Product requirements and implementation traceability

This document records the approved scope supplied for repository issues #2/#3
and distinguishes requirements from implementation status. The pre-existing
portfolio vision below is retained as product context; it is not evidence that
every proposed feature or external integration is operational.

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
| FR-02 | Provide an owner dashboard protected by username/password and Brevo email one-time passcode (OTP). | Login, scrypt password verification, OTP send/resend/verify, session, dashboard, and export handlers exist in `functions/owner-*.mjs` and `src/server/owner-*.mjs`. Operational use depends on Brevo configuration and SQL; neither is live-validated. |
| FR-03 | Replace Guide local RAG with Azure SQL retrieval; synthesize an optional answer with exact quote citations; use evidence-only output if generation fails and resource links if retrieval fails. | `functions/ai-guide.mjs`, `src/server/guide-sql.mjs`, and `src/server/guide-synthesis.mjs` implement exact Azure SQL vector retrieval and optional OpenAI synthesis. Quote matching is exact text inclusion, not semantic verification. Synthesis failure returns evidence-only excerpts; retrieval/configuration failure returns Resume, Projects, and Experience links. No local retrieval fallback is used. SQL runtime access remains unverified. |
| FR-04 | Support bounded Guide adaptation with owner visibility, explicit candidate approval, audit history, revert, and disable. Corpus changes must reset/review the active policy and begin a fresh 28-day experiment. | Response-level baseline/candidate experiment, aggregate counts, approval gate, audit/history, and owner controls are implemented. The candidate changes only evidence count from five to three. SQL trigger changes reset the generation/policy and adaptation state; runtime consistency hashes are not authenticity proofs. The schema is applied and the trigger enabled; adaptation remains disabled at baseline five with no active experiment, pending owner enablement/approval, quality attestation, and a validated runtime SQL path. |
| FR-05 | Use only the existing Azure database; do not create Azure resources or change firewall/network rules. | Migrations 001–004 were applied in order to the existing database; reviewed hashes match current files. No resource or firewall changes were made. Do not edit or reapply these migrations. |
| FR-06 | Keep OpenAI calls disabled by default; only enable them when the account owner has managed and verified the approved $50/month shared Guide+Fit provider-side limit. | Code requires `OPENAI_CALLS_ENABLED=true` and `OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED=true`. These values are unverified operator attestations, not a balance check, billing ledger, provider enforcement, or exact spend guarantee. The provider can overshoot the limit. Brevo/provider settings are unverified. |
| FR-07 | Do not persist visitor prompts, Fit submissions/uploads, or generated answers; usage is aggregate and votes are pseudonymously linked to individual responses. | Interaction schema stores aggregate counts, response-linked votes and adaptation linkage, not visitor-written content or generated answers. Vote identifiers are signed, short-lived, and response-linked, so are pseudonymous rather than anonymous. |
| FR-08 | Use owner username/password plus Brevo OTP; accept the five-failure, 15-minute lockout; expose the public-vote warning and require explicit owner approval for adaptation promotion. | Auth and approval/warning flows are implemented in code. The lockout is user-accepted but can deny the owner access; SQL/auth behavior is not live-validated. |
| FR-09 | Configure daily bounded retention cleanup in code; retain records only to configured periods without representing durations as legal minima or guaranteed deletion deadlines. | Netlify configuration schedules a daily Function; each invocation deletes at most 100 parent rows per table and can report backlog. Developer-reported rollback-only tests exercised cleanup; independent read-only retention counts were zero. Deployment, execution, and log review are unverified. |

### Functional acceptance criteria supported by the request

- Events contain only allowlisted aggregate dimensions; the endpoint does not
  accept visitor IDs or URL query strings.
- Votes are associated with a valid, signed, short-lived response identifier;
  one vote per module/response is enforced in the SQL implementation.
- Owner pages/actions require the configured owner authentication flow.
- Guide retrieval uses Azure SQL, not local RAG; when unavailable, the user is
  offered the portfolio resource links.
- Guide answer generation is optional; generation failure returns evidence
  only, and quote citation checks do not semantically prove support.
- Guide adaptation only changes a bounded evidence-selection setting, records
  changes, requires explicit owner approval, and exposes owner disable/revert
  controls. Normal corpus changes reset adaptation and require review and a
  fresh 28-day experiment.
- Visitors can submit votes tied to the relevant response but the application
  does not persist prompts, Fit submissions/uploads, or generated answers.
- Existing-database-only and no-new-network/resource-change constraints remain
  in force.
- OpenAI calls are disabled by default and require both operator gates; the
  account-owner-managed $50/month shared provider limit can be overshot.
- Daily bounded cleanup is configured in the repository but does not guarantee
  deployment, completed runs, or deletion deadlines.

These are scope-level criteria, not evidence that an operational deployment
has passed them. Further details and exact state distinctions are in
[Interactions and Azure SQL status](./INTERACTIONS_AND_AZURE_SQL.md).

## Nonfunctional requirements and constraints from the approved scope

- **Privacy-minimizing events:** usage events must be aggregate-only. The
  response-linked vote requirement is separate; those records are
  pseudonymous, not anonymous.
- **Guide failure behavior:** use resource links when Azure SQL retrieval is
  unavailable; do not silently restore local RAG.
- **Cost:** the approved $50/month limit is shared across Guide and Fit and
  managed/verified by the account owner on the provider side. The app has no
  billing ledger, the required flags are unverified attestations, and provider
  overshoot is possible.
- **Infrastructure:** use only the existing Azure database; no new resources
  or firewall changes.

No global legal-compliance requirement or conclusion is made here. Retention
periods are configured operational settings, not verified legal minima or
guaranteed deletion deadlines.

The code also contains server-side secret handling, request validation, owner
session controls, and SQL TLS requirements. Their implementation is described
in the technical design; the approved request did not establish these as
additional feature requirements, and this document does not claim their live
operation.

## Constraints

- No new Azure resources, firewall rules, public exposure, or private network
  changes are authorized by the approved request.
- Use only the existing Azure SQL database. The separately approved schema
  application is complete; do not reapply it. Any future database change
  requires separate approval and a recovery plan.
- OpenAI calls remain disabled until both required operator attestations are
  enabled after the owner has independently managed and verified the shared
  provider-side monthly limit; overshoot is possible.
- Keep secrets out of source control, static assets, client requests, and chat.
- The current Guide corpus contains 85 real vectors. Do not pad it with
  synthetic vectors or claim an ANN/vector index is used.

## Assumptions and unresolved approvals

- Database DDL and vector loading were separately authorized and performed on
  the existing database. The reported seven-day PITR window has not been
  exercised; restore would require separate approval for a new resource.
  Production enablement still requires separate approval.
- Netlify's runtime SQL identity is unknown. The broad local identity is
  `db_owner` and can bypass the corpus-change trigger or modify all records.
  Establish a separately approved least-privilege runtime identity before
  deployment; do not claim one is configured.
- The person responsible for Azure SQL and provider accounts can verify
  permissions, account billing limits, provider configuration, and network
  reachability through approved secure channels.
- The concrete optional improvements and their acceptance criteria remain
  unspecified.

## Out of scope

- Creating Azure infrastructure or changing network/firewall configuration.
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

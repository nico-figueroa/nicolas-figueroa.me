# Implemented technical design

## System architecture

The portfolio is static-first:

```text
Browser
  -> Astro static site
  -> same-origin Netlify Functions
       -> Netlify Database (Postgres)
       -> OpenAI (explicitly gated)
       -> Netlify Identity (owner session and roles)
```

Astro and Tailwind produce the public site. `astro.config.mjs` wires the same
Function handlers into local Astro development, while deployed requests are
served by Netlify Functions from `functions/`.

## Backend responsibilities

- `functions/ai-guide.mjs`: validates and rate-limits Guide requests, embeds the
  question, retrieves exact Postgres corpus evidence, and optionally asks
  OpenAI to synthesize a cited answer.
- `functions/check-nicos-fit.mjs`: validates Fit inputs, queues a temporary
  `fit_job` row and returns `202 {jobId}`, and answers `GET ?job=` polls
  (deleting the row when the report is delivered). Without database
  configuration it runs the gated two-stage OpenAI analysis synchronously.
- `functions/fit-assessment-background.mjs`: Netlify background Function
  (15-minute limit) that claims a queued job, clears its text, runs the
  analysis, and stores the report or error. The browser triggers it because
  Deploy Previews are protected by team login.
- `functions/interaction-event.mjs`: persists allowlisted aggregate events.
- `functions/interaction-feedback.mjs`: persists one signed, response-linked
  vote per module/response.
- `functions/owner-*.mjs`: serve dashboard, export, and adaptation controls to
  Netlify Identity users with the `owner` role.
- `functions/retention-cleanup.mjs`: runs one bounded database cleanup function
  on the configured daily schedule.

## Database

`src/server/sql.mjs` lazily obtains the branch-aware `@netlify/database` client.
All interpolated runtime values are bound by tagged SQL or positional
parameters in pool transactions. Transactions use `SERIALIZABLE` isolation
for aggregate upserts, one-vote enforcement, and adaptation state transitions.

Netlify automatically applies migrations from:

```text
netlify/database/migrations/
  20261203010000_create_portfolio_storage.sql
  20261203011000_seed_guide_vectors.sql
  20261203020000_create_fit_jobs.sql
```

The schema stores:

- daily aggregate event counts;
- response-linked feedback votes;
- Guide corpus rows and 1,536-dimensional JSON embeddings;
- Guide experiment counters and policy state;
- owner-visible behavior-change audit records;
- temporary Fit jobs (`fit_job`) that exist only until the report is
  delivered or 15 minutes pass.

Apart from those temporary Fit jobs, it does not store Guide questions, Fit
submissions, generated answers, visitor identifiers, owner passwords, MFA
challenges, or Identity sessions. Guide and Fit result lists for revisiting
answers are kept in the visitor's browser `sessionStorage`
(`src/scripts/session-history.mjs`) and are never sent to the server.

## Guide retrieval

The checked-in corpus contains 85 reviewed vectors. Runtime retrieval:

1. validates the OpenAI embedding;
2. validates all corpus metadata from Netlify Database;
3. computes exact cosine distance in Postgres;
4. returns only the configured top evidence rows;
5. verifies the corpus/policy stamp before and after retrieval/provider work.

The current corpus is small enough that exact ranking requires no approximate
index. Corpus changes fire a Postgres trigger that increments the generation,
returns adaptation to the five-item baseline, and records the policy reset.

## Owner authentication

The browser imports `@netlify/identity` for email/password login, invitation
acceptance, callback handling, and logout. The owner dashboard has no custom
password, OTP, cookie, or session store.

Every owner Function calls `getUser()` and checks for the `owner` role. The
server distinguishes:

- 401: no Netlify Identity user;
- 403: signed in, but missing the owner role;
- 503: Identity or database operation unavailable.

Owner control endpoints additionally enforce same-origin requests, body
allowlists, rate limits, and policy-version checks.

## Interaction privacy

Usage events accept only registered `{ metric, module, pageKey }` shapes.
Feedback uses a short-lived HMAC-signed interaction ID bound to Guide or Fit;
the database stores its response UUID and selected experiment metadata, not the
prompt or generated answer. These records are pseudonymous rather than
anonymous.

## Adaptation

Guide adaptation changes only the retrieval evidence limit from five to three.
A 28-day baseline/candidate experiment records aggregate response and vote
counts. Promotion requires complete sample, coverage, effect, quality, and
version checks plus explicit owner approval. Revert and disable controls add
auditable behavior-change rows.

## Retention

The Postgres `prune_portfolio_records(100)` function bounds each delete batch
and reports both the parent row total and remaining backlog. Netlify schedules
one invocation per day. Feedback variants cascade when parent feedback is
deleted.

## Failure behavior

- Guide retrieval failure returns Resume, Projects, and Experience links.
- Guide synthesis failure returns retrieved evidence only.
- Interaction write failure never claims persistence.
- Owner functions hide provider/database details.
- OpenAI calls remain gated by explicit environment flags.

See [DEPLOY.md](../DEPLOY.md) for operator setup and
[TESTING.md](./TESTING.md) for validation coverage.

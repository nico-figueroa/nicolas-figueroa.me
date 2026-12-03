# nicolas-figueroa.me

A static-first professional portfolio built with Astro, Tailwind CSS, and
Netlify. Interactive features use same-origin Netlify Functions and fail closed
when their services are unavailable.

## Current capabilities

- Static portfolio, project, experience, and audience-specific resume pages.
- Check Nico's Fit backed by OpenAI when explicitly enabled.
- The Guide backed by exact cosine retrieval from Netlify Database and optional
  OpenAI synthesis with exact-quote citations.
- Aggregate-only page/AI usage events and pseudonymous, signed response
  feedback stored in Netlify Postgres.
- A private owner dashboard authenticated by Netlify Identity. Access requires
  the `owner` role.
- Bounded Guide adaptation controls, audit history, export, and daily bounded
  retention cleanup.

## Technology

- Astro 7, Vite, Tailwind CSS 4, and vanilla browser JavaScript.
- Node.js 22.12+ for builds and Netlify Functions.
- `@netlify/database` for branch-aware Postgres access.
- Netlify-managed SQL migrations under `netlify/database/migrations/`.
- `@netlify/identity` for owner login, invitations, sessions, and role checks.
- OpenAI for optional Guide embeddings/synthesis and Fit analysis.
- Python 3.12+ only for corpus preparation and tests.

## Repository map

- `src/pages/`, `src/components/`, `src/layouts/`, `src/styles/`: Astro site.
- `src/server/`: database, retrieval, interaction, and adaptation modules.
- `src/scripts/`: browser behavior.
- `functions/`: Netlify Function entry points.
- `netlify/database/migrations/`: ordered, automatically applied Postgres
  schema and reviewed corpus seed migrations.
- `data/`: reviewed corpus, metadata, and 1,536-dimensional embeddings.
- `scripts/`: corpus and retention utilities.
- `tests/`: automated Node and Python tests.
- `docs/`: maintained requirements and architecture references.

## Local development

```powershell
npm ci
npm run dev
```

For database-backed local development, use Netlify's CLI 26 or newer:

```powershell
npx netlify@^26 dev
```

Netlify Database is available under that CLI-managed environment. Netlify
Identity does not execute under local development, so test owner sign-in on a
Deploy Preview or production deploy.

## Server-side configuration

Set secrets in **Netlify Project configuration → Environment variables**.
Never put secrets in a `PUBLIC_` variable, commit them, or send them in chat.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NETLIFY_DB_URL` | Netlify injects it automatically | Netlify Database connection URL. Do not create or copy this manually in normal Netlify deploys. |
| `INTERACTION_ID_SECRET` | Yes for feedback | Random server-only key of at least 32 bytes that signs short-lived response IDs. |
| `OPENAI_API_KEY` | For Guide/Fit AI | OpenAI API key. |
| `OPENAI_CALLS_ENABLED=true` | For OpenAI calls | First required operator opt-in. |
| `OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED=true` | For OpenAI calls | Attestation that the provider-side limit was separately configured and verified. |
| `GUIDE_ADAPTATION_QUALITY_VERIFIED=true` | For Guide adaptation | Attestation that retrieval quality was reviewed. |
| `OWNER_IDENTITY_EMAIL` | Recovery fallback only | Exact existing owner email. Use temporarily if a recovered Identity session has not yet received the `owner` role. |

`OPENAI_MODEL` and `OPENAI_EMBEDDING_MODEL` are optional overrides. The embedding
model must remain `text-embedding-3-small` with 1,536 dimensions because that
matches the reviewed corpus.

## Owner Identity setup

1. Open the project's **Identity** settings in the Netlify dashboard.
2. Set registration to **Invite only**.
3. Invite the owner's email address.
4. Use the invitation link to choose a password, or sign in at `/owner/`.

The `identity` event Function grants the `owner` role at invite signup and login.
Existing accounts receive it on their next login or token refresh. Identity
email templates, SMTP, and external providers are configured in Netlify's
dashboard, not through repository environment variables.

## Database migrations and corpus

Netlify automatically applies `netlify/database/migrations/` on Deploy Previews
and production deploys. Do not modify, rename, or delete an applied migration.
The initial schema and reviewed 85-row Guide corpus are committed as ordered
migrations.

To validate the checked-in corpus without contacting a database:

```powershell
node scripts/load-guide-vectors.mjs --check
```

## Build and tests

```powershell
npm run build
npm test
npm run test:python
npm run test:all
```

`npm run test:fit-live` makes real OpenAI requests and may incur charges.

## Deployment

`npm run build` writes static output to `dist/`; `netlify.toml` publishes that
directory and packages Functions from `functions/`. See [DEPLOY.md](./DEPLOY.md)
for the minimal Netlify setup and post-deploy checks.

## Documentation

- [Deployment](./DEPLOY.md)
- [Implemented architecture](./docs/ARCHITECTURE.md)
- [Requirements](./docs/PRODUCT_REQUIREMENTS.md)
- [Decisions](./docs/DECISIONS.md)
- [Testing](./docs/TESTING.md)

Older specification files are historical planning material. Where they differ,
the maintained files above describe the current implementation.

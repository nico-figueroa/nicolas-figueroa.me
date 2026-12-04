# Netlify deployment

The repository is a single Netlify project. No Azure service is required.

## Build configuration

`netlify.toml` already sets:

| Setting | Value |
| --- | --- |
| Build command | `npm run build` |
| Publish directory | `dist` |
| Functions directory | `functions` |
| Node version | 22 |
| Scheduled cleanup | Daily |

Connect `nico-figueroa/nicolas-figueroa.me` to the Netlify project and deploy the
production branch normally. Netlify installs dependencies from
`package-lock.json`.

## Database

The project database is already created. Verify that:

1. `@netlify/database` remains in `package.json`.
2. The project has an enabled database under **Data & Storage → Database**.
3. Deploy Preview creation is allowed so Netlify can create isolated database
   branches.

`NETLIFY_DB_URL` is injected by Netlify automatically. Do not copy a production
connection string into repository files or ordinary browser-visible variables.
The migrations in `netlify/database/migrations/` are applied automatically
before a deploy publishes. Once applied, never edit or rename them.

## Identity

Configure Identity entirely in **Project configuration → Identity**:

1. Keep registration set to **Invite only**.
2. Set the required `OWNER_IDENTITY_EMAIL` environment variable to the exact
   owner email used in Identity.
3. Invite that email address.
4. Ensure confirmation/invite links point to the production site. Links
   requested from a Deploy Preview return to that preview; the shared
   `identity-callback.js` forwards any Identity token hash to `/owner/` on
   whichever origin receives it.
5. If Identity reports `Email not confirmed`, confirm the account through its
   confirmation email or the Identity dashboard before sign-in.

Owner authorization is enforced server-side: a signed-in Identity account is
an owner when its email matches `OWNER_IDENTITY_EMAIL`, or when it carries the
`owner` role (optionally assigned in the Identity dashboard; role changes take
effect on the next login or token refresh). Do not add an Identity event
Function (`identity.mjs`, `identity-signup`, etc.): Netlify calls it on the
deploy's own URL, protected Deploy Previews answer 401, and Identity then
fails invite/recovery verification with `Database error updating user`. The
code never stores owner passwords, MFA state, or session tokens in application
Postgres.

## Environment variables

Set these only where needed:

| Variable | Scope | Notes |
| --- | --- | --- |
| `INTERACTION_ID_SECRET` | Functions | Required to sign response feedback IDs; random value of at least 32 bytes. |
| `OPENAI_API_KEY` | Functions | Required only for Guide/Fit AI requests. |
| `OPENAI_CALLS_ENABLED` | Functions | Set to `true` only after enabling provider calls. |
| `OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED` | Functions | Set to `true` only after separately verifying the account-side limit. |
| `GUIDE_ADAPTATION_QUALITY_VERIFIED` | Functions | Set to `true` after reviewing retrieval quality for the deployed corpus. |
| `OWNER_IDENTITY_EMAIL` | Functions | Required exact owner email; the server authorizes the signed-in Identity account with this email. |
| `OPENAI_MODEL` | Functions | Optional Fit model override. Defaults to `gpt-6-luna`, OpenAI's recommended replacement for the deprecated GPT-4.1 mini. |

Do not set the former Azure, Brevo, owner password, or owner session variables.
Rotate or revoke any obsolete credentials that were previously stored locally
or in retired services.

## Deploy and verify

After the first deploy:

1. Confirm both native database migrations succeeded in the deploy log.
2. Submit an aggregate event and feedback through the public UI, then verify
   the owner dashboard sees the aggregate data.
3. Open the Identity invitation and complete `/owner/` sign-in.
4. Confirm a signed-out user receives 401, a signed-in member without the
   `owner` role receives 403, and the invited owner can load/export the dashboard.
5. Verify Guide retrieval uses the deployed Netlify corpus when OpenAI is
   enabled.
6. Verify the daily `retention-cleanup` schedule is present and function logs
   report success or backlog.

Identity login cannot be validated with `netlify dev`; use a Deploy Preview or
production deploy for that check.

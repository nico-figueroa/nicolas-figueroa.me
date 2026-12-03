# Testing strategy

Automated tests validate repository behavior without claiming that Netlify,
Identity, or OpenAI are live.

## Automated coverage

The Node `node:test` suite covers:

- Astro routes, content, responsive markup, and CSP behavior;
- Guide retrieval, provenance, ranking, synthesis, and failure responses;
- Fit validation and bounded provider behavior;
- Netlify Postgres aggregate writes, feedback uniqueness, adaptation state, and
  transaction retry/rollback behavior;
- Netlify Identity role requirements for owner dashboard, export, and controls;
- native migration layout, reviewed vector seed generation, and retention;
- signed response identifiers and client adaptation controls.

Database and Identity calls are replaced with focused fakes in unit tests. The
tests prove request/transaction behavior but not a deployed database branch,
Netlify Identity configuration, email delivery, or provider billing.

Python tests validate the corpus-generation pipeline and accessibility-related
generated output.

## Commands

```powershell
npm ci
npm test
npm run build
npm run test:python
npm run test:all
```

`npm run test:all` runs the Astro build, Node tests with coverage, and Python
tests with coverage. `npm run test:fit-live` performs real OpenAI requests and
can incur charges.

## Required deploy verification

After deployment, verify:

1. both Netlify Database migrations complete on a Deploy Preview;
2. aggregate events and feedback persist and appear in the owner dashboard;
3. owner invitation and password login complete on a deploy;
4. signed-out users receive 401 and non-owner Identity users receive 403;
5. Guide retrieval returns only reviewed corpus evidence;
6. scheduled retention logs report success or backlog;
7. no obsolete Azure, Brevo, owner password, or custom session variables are
   configured.

Netlify Identity is not available under `netlify dev`; perform those checks on
a Deploy Preview or production deploy. Database previews can contain production
data, so do not share preview links publicly.

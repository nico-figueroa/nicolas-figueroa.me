# Netlify Functions

The live endpoints are plain JavaScript Netlify Functions:

- `/.netlify/functions/ai-guide`
- `/.netlify/functions/check-nicos-fit`
- `/.netlify/functions/interaction-event`
- `/.netlify/functions/interaction-feedback`
- `/.netlify/functions/owner-dashboard`
- `/.netlify/functions/owner-control`
- `/.netlify/functions/owner-export`
- scheduled `retention-cleanup`

Python remains responsible for corpus construction, chunking, and embedding
generation. The live handlers use Netlify's Node.js runtime. Database access
uses `@netlify/database`; owner endpoints use `@netlify/identity` server-side
`getUser()` checks and require the `owner` role.

The rate limiter is process-local and best-effort because Netlify Functions scale across independent instances. It stores only a short-lived hash of the platform-provided client IP in memory, never logs it, and does not provide a globally coordinated quota.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("owner UI uses Netlify Identity for password sign-in and invitation acceptance", async () => {
  const [page, script] = await Promise.all([
    readFile(new URL("../src/pages/owner.astro", import.meta.url), "utf8"),
    readFile(new URL("../src/scripts/owner-dashboard.mjs", import.meta.url), "utf8"),
  ]);
  assert.match(page, /data-owner-login/);
  assert.match(page, /name="email"/);
  assert.match(page, /data-owner-invite/);
  assert.match(page, /Choose a password/);
  assert.doesNotMatch(page, /owner-verify|one-time-code|owner-auth/);
  assert.match(script, /handleAuthCallback/);
  assert.match(script, /acceptInvite/);
  assert.match(script, /identityLogout/);
  assert.doesNotMatch(script, /owner-auth|OWNER_AUTH_SECRET|Brevo|challengeId/);
});

test("owner controls remain hidden until the authenticated dashboard is confirmed", async () => {
  const script = await readFile(new URL("../src/scripts/owner-dashboard.mjs", import.meta.url), "utf8");
  assert.match(script, /!dashboardConfirmed \|\| authBusy \|\| signingOut \|\| controlBusy/);
  assert.match(script, /response\.status === 403/);
  assert.match(script, /owner role/);
});

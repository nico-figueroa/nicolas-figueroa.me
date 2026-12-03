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
  assert.match(page, /data-owner-recovery/);
  assert.match(page, /Email a password reset link/);
  assert.doesNotMatch(page, /owner-verify|one-time-code|owner-auth/);
  assert.match(script, /handleAuthCallback/);
  assert.match(script, /acceptInvite/);
  assert.match(script, /requestPasswordRecovery/);
  assert.match(script, /updateUser/);
  assert.match(script, /identityLogout/);
  assert.match(script, /email is not confirmed/i);
  assert.match(script, /fresh invitation link/i);
  assert.doesNotMatch(script, /owner-auth|OWNER_AUTH_SECRET|Brevo|challengeId/);
});

test("owner controls remain hidden until the authenticated dashboard is confirmed", async () => {
  const script = await readFile(new URL("../src/scripts/owner-dashboard.mjs", import.meta.url), "utf8");
  assert.match(script, /!dashboardConfirmed \|\| authBusy \|\| signingOut \|\| controlBusy/);
  assert.match(script, /response\.status === 403/);
  assert.match(script, /owner role/);
});

test("Identity recovery and invite hashes route from the landing page to owner setup", async () => {
  const callback = await readFile(
    new URL("../public/scripts/identity-callback.js", import.meta.url),
    "utf8",
  );
  assert.match(callback, /recovery_token/);
  assert.match(callback, /invite_token/);
  assert.match(callback, /`\/owner\/\$\{window\.location\.hash\}`/);
});

test("no blocking Identity event function can fail invite or recovery verification", async () => {
  // Netlify calls Identity event hooks on the deploy's own URL; protected
  // previews answer 401 and Identity then rejects /verify with a 500.
  for (const name of ["identity", "identity-signup", "identity-validate", "identity-login"]) {
    for (const extension of [".mjs", ".mts", ".js", ".ts"]) {
      await assert.rejects(
        readFile(new URL(`../functions/${name}${extension}`, import.meta.url)),
        { code: "ENOENT" },
      );
    }
  }
});

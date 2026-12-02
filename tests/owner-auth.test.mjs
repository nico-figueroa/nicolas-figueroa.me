import assert from "node:assert/strict";
import {
  createHmac,
  randomBytes,
  scryptSync,
} from "node:crypto";
import { test } from "node:test";
import {
  handleOwnerAuth,
  ownerAuthConfigurationAvailable,
  ownerSessionCookie,
  ownerSessionFromRequest,
  requireOwnerSession,
} from "../src/server/owner-auth.mjs";

const password = "synthetic-owner-test-password";
const salt = Buffer.from("1234567890abcdef");
const passwordHash = `scrypt$${salt.toString("base64url")}$${scryptSync(
  password,
  salt,
  32,
  { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
).toString("base64url")}`;
const environment = {
  OWNER_USERNAME: "test-owner",
  OWNER_PASSWORD_HASH: passwordHash,
  OWNER_EMAIL: "owner@example.test",
  OWNER_AUTH_SECRET: "synthetic-owner-auth-secret-32-bytes",
  BREVO_API_KEY: "synthetic-brevo-test-key",
  BREVO_SENDER_EMAIL: "verified@example.test",
  BREVO_SENDER_NAME: "Portfolio",
};

function request(payload, origin = "https://portfolio.test") {
  return new Request("https://portfolio.test/.netlify/functions/owner-auth", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
    },
    body: JSON.stringify(payload),
  });
}

test("owner authentication is disabled when required server configuration is missing", async () => {
  assert.equal(ownerAuthConfigurationAvailable({}), false);
  const response = await handleOwnerAuth(request({ action: "login" }), { ip: "owner-no-config" }, {
    env: {},
    store: {},
    fetchImpl: async () => {
      assert.fail("Unconfigured owner auth must not call Brevo.");
    },
  });
  assert.equal(response.status, 503);
});

test("owner login sends a hashed five-minute challenge without returning or storing the code", async () => {
  let challenge;
  let message;
  const store = {
    async checkPassword(verify) { return verify(); },
    async createChallenge(value) {
      challenge = value;
      return true;
    },
  };
  const response = await handleOwnerAuth(
    request({ action: "login", username: "test-owner", password }),
    { ip: "owner-login-success" },
    {
      env: environment,
      store,
      fetchImpl: async (url, options) => {
        assert.equal(url, "https://api.brevo.com/v3/smtp/email");
        assert.equal(options.headers["api-key"], environment.BREVO_API_KEY);
        message = JSON.parse(options.body);
        return new Response(null, { status: 201 });
      },
    },
  );
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.challengeId, challenge.challengeId);
  assert.equal(payload.codeSent, true);
  assert.deepEqual(Object.keys(challenge).sort(), ["challengeHash", "challengeId", "now"]);
  assert.equal(challenge.challengeHash.length, 32);
  const code = message.textContent.match(/\b\d{6}\b/)?.[0];
  assert.match(code, /^\d{6}$/);
  const expectedHash = createHmac("sha256", environment.OWNER_AUTH_SECRET)
    .update(`${challenge.challengeId}:${code}`)
    .digest();
  assert.deepEqual(challenge.challengeHash, expectedHash);
  assert.doesNotMatch(JSON.stringify(payload), new RegExp(code));
  assert.doesNotMatch(JSON.stringify(payload), /owner@example\.test|synthetic-owner-test-password/);
});

test("owner login rejects invalid credentials without sending an OTP", async () => {
  let sent = false;
  const response = await handleOwnerAuth(
    request({ action: "login", username: "not-owner", password }),
    { ip: "owner-login-invalid" },
    {
      env: environment,
      store: { async checkPassword(verify) { return verify(); }, async recordSecurityEvent() {} },
      fetchImpl: async () => { sent = true; return Response.json({}); },
    },
  );
  assert.equal(response.status, 401);
  assert.equal(sent, false);
  assert.deepEqual(await response.json(), { error: "Sign-in failed." });
});

test("owner login fails closed when the shared password limiter is unavailable", async () => {
  const response = await handleOwnerAuth(
    request({ action: "login", username: "test-owner", password }),
    { ip: "owner-no-shared-limiter" },
    { env: environment, store: {}, fetchImpl: async () => assert.fail("No OTP may be sent") },
  );
  assert.equal(response.status, 503);
});

test("owner auth rejects cross-origin requests and extra request fields", async () => {
  const crossOrigin = await handleOwnerAuth(
    request({ action: "login", username: "test-owner", password }, "https://attacker.test"),
    { ip: "owner-cross-origin" },
    { env: environment, store: {} },
  );
  assert.equal(crossOrigin.status, 403);

  const extra = await handleOwnerAuth(
    request({ action: "logout", question: "not accepted" }),
    { ip: "owner-extra-field" },
    { env: environment, store: {} },
  );
  assert.equal(extra.status, 400);
});

test("MFA verification creates only a hashed session and sets a secure HttpOnly cookie", async () => {
  let record;
  const challengeId = "9c2c2e31-5ee4-4f3c-a010-fb60755bc321";
  const response = await handleOwnerAuth(
    request({ action: "verify", challengeId, code: "123456" }),
    { ip: "owner-verify" },
    {
      env: environment,
      store: {
        async verifyChallengeAndCreateSession(value) {
          record = value;
          return { accepted: true, attemptsRemaining: 5 };
        },
      },
    },
  );
  const cookie = response.headers.get("set-cookie");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { authenticated: true });
  assert.match(cookie, /^__Host-portfolio-owner=[A-Za-z0-9_-]{43};/);
  assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);
  assert.equal(record.tokenHash.length, 32);
  assert.deepEqual(
    record.challengeHash,
    createHmac("sha256", environment.OWNER_AUTH_SECRET)
      .update(`${challengeId}:123456`)
      .digest(),
  );
  assert.ok(!cookie.includes(record.tokenHash.toString("base64url")));
});

test("OTP verification failures do not set a session cookie", async () => {
  const response = await handleOwnerAuth(
    request({
      action: "verify",
      challengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
      code: "123456",
    }),
    { ip: "owner-verify-invalid" },
    {
      env: environment,
      store: {
        async verifyChallengeAndCreateSession() {
          return { accepted: false, attemptsRemaining: 4 };
        },
        async recordSecurityEvent() {},
      },
    },
  );
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("set-cookie"), null);
});

test("session cookie is revocable and request token is hashed before lookup", () => {
  const rawToken = randomBytes(32).toString("base64url");
  const requestWithCookie = new Request("https://portfolio.test/owner", {
    headers: { cookie: `other=value; __Host-portfolio-owner=${rawToken}` },
  });
  assert.equal(ownerSessionFromRequest(requestWithCookie, environment).length, 32);
  assert.notEqual(
    ownerSessionFromRequest(requestWithCookie, environment).toString("hex"),
    rawToken,
  );
  assert.match(ownerSessionCookie("", 0), /Max-Age=0; HttpOnly; Secure; SameSite=Strict/);
  assert.equal(
    ownerSessionFromRequest(new Request("https://portfolio.test/owner"), environment),
    null,
  );
});

test("logout clears a browser session but reports unconfirmed revocation if the secret is missing", async () => {
  const rawToken = randomBytes(32).toString("base64url");
  let revoked;
  const logoutRequest = new Request("https://portfolio.test/.netlify/functions/owner-auth", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://portfolio.test",
      cookie: `__Host-portfolio-owner=${rawToken}`,
    },
    body: JSON.stringify({ action: "logout" }),
  });
  const response = await handleOwnerAuth(logoutRequest, { ip: "owner-logout" }, {
    env: {},
    logger: { warn() {} },
    store: {
      async revokeSession(tokenHash) {
        revoked = tokenHash;
      },
    },
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).revocation, "unconfirmed");
  assert.equal(revoked, undefined);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
});

test("logout store rejection clears the cookie, warns safely, and leaves a copied cookie valid", async () => {
  const token = randomBytes(32).toString("base64url");
  const logout = request({ action: "logout" });
  logout.headers.set("cookie", `__Host-portfolio-owner=${token}`);
  const digest = ownerSessionFromRequest(logout, environment);
  const warnings = [];
  let auditCalls = 0;
  const response = await handleOwnerAuth(logout, { ip: "owner-logout-store-rejection" }, {
    env: environment,
    store: {
      async revokeSession(hash) {
        assert.deepEqual(hash, digest);
        throw new Error(`sensitive SQL details ${token}`);
      },
      async recordSecurityEvent() { auditCalls += 1; },
    },
    logger: { warn(...args) { warnings.push(args); } },
  });
  assert.equal(response.status, 503);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
  const payload = await response.json();
  assert.equal(payload.authenticated, false);
  assert.equal(payload.revocation, "unconfirmed");
  assert.match(payload.error, /copied session cookie may still work/);
  assert.equal(auditCalls, 0);
  assert.deepEqual(warnings, [["owner_logout_revocation_unconfirmed", { reason: "revocation_store_failure" }]]);
  assert.ok(!JSON.stringify({ payload, warnings }).includes(token));
  // The rejection did not invalidate the store's existing session.
  assert.deepEqual(await requireOwnerSession(logout, {
    async validateSession(hash) { return hash.equals(digest); },
  }, environment), digest);
});

test("logout without a cookie succeeds without a secret or store and does not log revocation", async () => {
  const response = await handleOwnerAuth(request({ action: "logout" }), { ip: "owner-logout-no-cookie" }, {
    env: {},
    store: {
      async revokeSession() { assert.fail("No session presented"); },
      async recordSecurityEvent() { assert.fail("No revocation occurred"); },
    },
    logger: { warn() { assert.fail("No operational failure"); } },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { authenticated: false });
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
});

test("logout with a cookie but no revoke method or malformed cookie is unconfirmed", async () => {
  for (const [index, token] of [randomBytes(32).toString("base64url"), "malformed"].entries()) {
    const logout = request({ action: "logout" });
    logout.headers.set("cookie", `__Host-portfolio-owner=${token}`);
    const response = await handleOwnerAuth(logout, { ip: `owner-logout-unavailable-${index}` }, {
      env: environment, store: {}, logger: { warn() {} },
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).revocation, "unconfirmed");
    assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
  }
});

test("successful logout audits revocation; audit failure warns without undoing revocation", async () => {
  for (const auditFails of [false, true]) {
    const logout = request({ action: "logout" });
    logout.headers.set("cookie", `__Host-portfolio-owner=${randomBytes(32).toString("base64url")}`);
    const calls = [];
    const warnings = [];
    const response = await handleOwnerAuth(logout, { ip: `owner-logout-audit-${auditFails}` }, {
      env: environment,
      store: {
        async revokeSession() { calls.push("revoke"); return true; },
        async recordSecurityEvent(code) {
          calls.push(code);
          if (auditFails) throw new Error("sensitive audit details");
        },
      },
      logger: { warn(...args) { warnings.push(args); } },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { authenticated: false });
    assert.deepEqual(calls, ["revoke", "owner_session_revoked"]);
    assert.deepEqual(warnings, auditFails ? [["owner_logout_audit_unavailable"]] : []);
    assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
  }
});

test("zero-row and unknown mocked revocation results clear cookies without claiming success or auditing", async () => {
  for (const [index, result] of [false, undefined, null, 0, 1, "true", {}, { rowsAffected: [1] }].entries()) {
    const logout = request({ action: "logout" });
    logout.headers.set("cookie", `__Host-portfolio-owner=${randomBytes(32).toString("base64url")}`);
    const warnings = [];
    const response = await handleOwnerAuth(logout, { ip: `logout-unconfirmed-result-${index}` }, {
      env: environment,
      store: {
        async revokeSession() { return result; },
        async recordSecurityEvent() { assert.fail("Unconfirmed revocation must not be audited"); },
      },
      logger: { warn(...args) { warnings.push(args); } },
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).revocation, "unconfirmed");
    assert.match(response.headers.get("set-cookie"), /Max-Age=0; HttpOnly; Secure; SameSite=Strict/);
    assert.deepEqual(warnings, [["owner_logout_revocation_unconfirmed", { reason: "revocation_not_confirmed" }]]);
  }
});

test("throttled recognized logout clears only its local cookie and performs no database work", async () => {
  const context = { ip: "logout-rate-limit" };
  const options = {
    env: environment,
    store: {
      async revokeSession() { assert.fail("Throttled logout must not access the database"); },
      async recordSecurityEvent() { assert.fail("No confirmed revocation"); },
      async checkPassword() { assert.fail("Throttled login must not access the database"); },
    },
  };
  for (let index = 0; index < 12; index += 1) {
    assert.equal((await handleOwnerAuth(request({ action: "logout" }), context, options)).status, 200);
  }
  const logout = request({ action: "logout" });
  logout.headers.set("cookie", `__Host-portfolio-owner=${randomBytes(32).toString("base64url")}`);
  const response = await handleOwnerAuth(logout, context, options);
  assert.equal(response.status, 429);
  assert.equal((await response.json()).revocation, "unconfirmed");
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
  assert.ok(Number(response.headers.get("retry-after")) > 0);
  const noCookie = await handleOwnerAuth(request({ action: "logout" }), context, options);
  assert.equal(noCookie.status, 200);
  assert.deepEqual(await noCookie.json(), { authenticated: false });
  assert.match(noCookie.headers.get("set-cookie"), /Max-Age=0/);
  for (const payload of [
    { action: "login", username: "test-owner", password },
    { action: "logout", extra: true },
    { action: "logout", extra: "x".repeat(1_024) },
  ]) {
    const rejected = await handleOwnerAuth(request(payload), context, options);
    assert.equal(rejected.status, 429);
    assert.equal(rejected.headers.get("set-cookie"), null);
  }
  const crossOrigin = await handleOwnerAuth(request({ action: "logout" }, "https://attacker.test"), context, options);
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.headers.get("set-cookie"), null);
  const get = await handleOwnerAuth(new Request(logout.url, { headers: { origin: "https://portfolio.test" } }), context, options);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("set-cookie"), null);
});

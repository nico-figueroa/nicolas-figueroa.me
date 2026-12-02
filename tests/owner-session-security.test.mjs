import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, scryptSync } from "node:crypto";
import { test } from "node:test";
import {
  handleOwnerAuth,
  ownerSessionFromRequest,
  ownerSessionTokenHash,
  requireOwnerSession,
} from "../src/server/owner-auth.mjs";
import { handleOwnerDashboard } from "../functions/owner-dashboard.mjs";
import { handleOwnerControl } from "../functions/owner-control.mjs";
import { handleOwnerExport } from "../functions/owner-export.mjs";

const secret = "synthetic-session-security-secret-32-bytes";
const environment = { OWNER_AUTH_SECRET: secret };
const rotatedEnvironment = { OWNER_AUTH_SECRET: "rotated-session-security-secret-32-bytes" };
const password = "synthetic-owner-password";
const salt = Buffer.from("1234567890abcdef");
const authEnvironment = {
  ...environment,
  OWNER_USERNAME: "owner",
  OWNER_PASSWORD_HASH: `scrypt$${salt.toString("base64url")}$${scryptSync(
    password, salt, 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
  ).toString("base64url")}`,
  OWNER_EMAIL: "owner@example.test",
  BREVO_API_KEY: "synthetic-brevo-key",
  BREVO_SENDER_EMAIL: "sender@example.test",
  BREVO_SENDER_NAME: "Test",
};

function request(route, token, payload) {
  return new Request(`https://portfolio.test/.netlify/functions/owner-${route}`, {
    method: route === "dashboard" ? "GET" : "POST",
    headers: {
      origin: "https://portfolio.test",
      "content-type": "application/json",
      ...(token ? { cookie: `__Host-portfolio-owner=${token}` } : {}),
    },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
}

// Local model of the SQL session lookup contract. The writer can insert/update
// any stored digest, but is not given the application's authentication key.
function sessionStore() {
  const rows = new Set();
  const securityEvents = [];
  let challenge;
  return {
    securityEvents,
    writeSessionRow(hash) { rows.add(hash.toString("hex")); },
    async validateSession(hash) { return rows.has(hash.toString("hex")); },
    async revokeSession(hash) { return rows.delete(hash.toString("hex")); },
    async checkPassword(verify) { return verify(); },
    async createChallenge(value) { challenge = value; return true; },
    async verifyChallengeAndCreateSession(value) {
      if (challenge?.challengeId !== value.challengeId
        || !challenge.challengeHash.equals(value.challengeHash)) return { accepted: false };
      challenge = null;
      rows.add(value.tokenHash.toString("hex"));
      return { accepted: true };
    },
    async getDashboardData() { return { aggregates: [], feedback: [], behaviorChanges: [] }; },
    async getData() { return { aggregates: [], feedback: [], behaviorChanges: [] }; },
    async disableAdaptation() { return true; },
    async recordSecurityEvent(code) { securityEvents.push(code); },
  };
}

async function protectedResponses(token, store, env, id) {
  return [
    await handleOwnerDashboard(request("dashboard", token), store, env),
    await handleOwnerControl(request("control", token, { action: "disable", module: "fit" }),
      { ip: `session-security-${id}` }, store, env),
    await handleOwnerExport(request("export", token), store, env),
  ];
}

async function signIn(store, env, id) {
  let code;
  const login = await handleOwnerAuth(
    request("auth", null, { action: "login", username: "owner", password }),
    { ip: `session-login-${id}` },
    {
      store,
      env,
      fetchImpl: async (_url, options) => {
        code = JSON.parse(options.body).textContent.match(/\b\d{6}\b/)[0];
        return new Response(null, { status: 201 });
      },
    },
  );
  assert.equal(login.status, 200);
  const { challengeId } = await login.json();
  const verified = await handleOwnerAuth(
    request("auth", null, { action: "verify", challengeId, code }),
    { ip: `session-verify-${id}` },
    { store, env, fetchImpl: async () => assert.fail("Verification must not send email") },
  );
  assert.equal(verified.status, 200);
  assert.deepEqual(await verified.json(), { authenticated: true });
  const cookie = verified.headers.get("set-cookie");
  assert.match(cookie, /; Path=\/; Max-Age=28800; HttpOnly; Secure; SameSite=Strict$/);
  return cookie.split(";")[0].split("=")[1];
}

test("session lookup is a fixed-length, domain-separated HMAC of the cookie bytes", () => {
  const token = randomBytes(32).toString("base64url");
  const hash = ownerSessionTokenHash(token, environment);
  assert.equal(token.length, 43);
  assert.equal(hash.length, 32);
  assert.deepEqual(hash, createHmac("sha256", secret)
    .update("owner-session:v1\0", "utf8").update(Buffer.from(token, "base64url")).digest());
  assert.notDeepEqual(hash, createHash("sha256").update(token, "base64url").digest());
  assert.notDeepEqual(hash, createHmac("sha256", secret).update(token, "base64url").digest());
  assert.deepEqual(ownerSessionFromRequest(request("dashboard", token), environment), hash);
  for (const invalid of [null, "", token.slice(1), `${token}x`, "!".repeat(43)]) {
    assert.equal(ownerSessionTokenHash(invalid, environment), null);
  }
  assert.equal(ownerSessionTokenHash(token, { OWNER_AUTH_SECRET: "é".repeat(16) }).length, 32);
});

test("a credential-only SQL writer cannot authenticate by inserting unkeyed or attacker-keyed rows", async () => {
  const store = sessionStore();
  const token = randomBytes(32).toString("base64url");
  store.writeSessionRow(createHash("sha256").update(token, "base64url").digest());
  store.writeSessionRow(createHmac("sha256", "attacker-chosen-key")
    .update("owner-session:v1\0").update(token, "base64url").digest());
  for (const response of await protectedResponses(token, store, environment, "forgery")) {
    assert.equal(response.status, 401);
  }
  assert.equal(await requireOwnerSession(request("dashboard", token), store, environment), null);
});

test("missing or short secrets fail closed without session lookup, issuance, or revocation", async () => {
  const token = randomBytes(32).toString("base64url");
  let calls = 0;
  const unavailable = async () => {
    calls += 1;
    assert.fail("No auth store operation without a valid key");
  };
  const store = {
    validateSession: unavailable,
    verifyChallengeAndCreateSession: unavailable,
    checkPassword: unavailable,
    resendChallenge: unavailable,
    revokeSession: unavailable,
  };
  for (const [index, env] of [
    {}, { OWNER_AUTH_SECRET: "" }, { OWNER_AUTH_SECRET: "x".repeat(31) },
    { OWNER_AUTH_SECRET: "é".repeat(15) }, { OWNER_AUTH_SECRET: 123 },
  ].entries()) {
    assert.equal(ownerSessionTokenHash(token, env), null);
    assert.equal(await requireOwnerSession(request("dashboard", token), store, env), null);
    for (const response of await protectedResponses(token, store, env, `missing-${index}`)) {
      assert.equal(response.status, 401);
    }
    for (const action of [
      { action: "login", username: "owner", password },
      { action: "resend", challengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321" },
      { action: "verify", challengeId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321", code: "123456" },
    ]) {
      const response = await handleOwnerAuth(request("auth", token, action),
        { ip: `missing-auth-${index}-${action.action}` }, {
          store, env: { ...authEnvironment, OWNER_AUTH_SECRET: undefined, ...env },
          fetchImpl: unavailable,
        });
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("set-cookie"), null);
    }
    const logout = await handleOwnerAuth(request("auth", token, { action: "logout" }),
      { ip: `missing-logout-${index}` }, { store, env, logger: { warn() {} } });
    assert.equal(logout.status, 503);
    assert.equal((await logout.json()).revocation, "unconfirmed");
    assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
  }
  assert.equal(calls, 0);
});

test("MFA-issued sessions work across routes and logout; injected keys override process env and rotation invalidates", async () => {
  const previous = process.env.OWNER_AUTH_SECRET;
  try {
    process.env.OWNER_AUTH_SECRET = rotatedEnvironment.OWNER_AUTH_SECRET;
    const store = sessionStore();
    const token = await signIn(store, authEnvironment, "original");
    assert.equal(await store.validateSession(ownerSessionTokenHash(token, environment)), true);
    for (const response of await protectedResponses(token, store, environment, "valid")) {
      assert.equal(response.status, 200);
    }
    assert.deepEqual(await requireOwnerSession(request("dashboard", token), store, environment),
      ownerSessionTokenHash(token, environment));
    for (const response of await protectedResponses(token, store, rotatedEnvironment, "wrong-key")) {
      assert.equal(response.status, 401);
    }
    // Omitted env uses process.env consistently in the route handlers and helper.
    for (const response of await protectedResponses(token, store, undefined, "default-wrong-key")) {
      assert.equal(response.status, 401);
    }
    assert.equal(await requireOwnerSession(request("dashboard", token), store), null);
    process.env.OWNER_AUTH_SECRET = secret;
    for (const response of await protectedResponses(token, store, undefined, "default-correct-key")) {
      assert.equal(response.status, 200);
    }
    assert.deepEqual(await requireOwnerSession(request("dashboard", token), store),
      ownerSessionTokenHash(token, environment));

    const rotatedToken = await signIn(store, { ...authEnvironment, ...rotatedEnvironment }, "rotated");
    for (const response of await protectedResponses(rotatedToken, store, rotatedEnvironment, "rotated-valid")) {
      assert.equal(response.status, 200);
    }
    for (const response of await protectedResponses(rotatedToken, store, environment, "old-key")) {
      assert.equal(response.status, 401);
    }
    // Logging out with another key cannot revoke the old-key session row.
    const warnings = [];
    const wrongKeyLogout = await handleOwnerAuth(request("auth", token, { action: "logout" }),
      { ip: "session-logout-wrong-key" }, {
        store, env: rotatedEnvironment, logger: { warn(...args) { warnings.push(args); } },
      });
    assert.equal(wrongKeyLogout.status, 503);
    assert.equal((await wrongKeyLogout.json()).revocation, "unconfirmed");
    assert.match(wrongKeyLogout.headers.get("set-cookie"), /Max-Age=0/);
    assert.deepEqual(warnings, [["owner_logout_revocation_unconfirmed", { reason: "revocation_not_confirmed" }]]);
    assert.deepEqual(store.securityEvents.filter((code) => code === "owner_session_revoked"), []);
    assert.equal(await store.validateSession(ownerSessionTokenHash(token, environment)), true);
    const logout = await handleOwnerAuth(request("auth", token, { action: "logout" }),
      { ip: "session-logout-correct-key" }, { store, env: environment });
    assert.equal(logout.status, 200);
    assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
    assert.deepEqual(store.securityEvents.filter((code) => code === "owner_session_revoked"), ["owner_session_revoked"]);
    for (const response of await protectedResponses(token, store, environment, "revoked")) {
      assert.equal(response.status, 401);
    }
  } finally {
    if (previous === undefined) delete process.env.OWNER_AUTH_SECRET;
    else process.env.OWNER_AUTH_SECRET = previous;
  }
});

test("concurrent and repeated logout never audit a zero-row already-revoked result", async () => {
  const store = sessionStore();
  const token = randomBytes(32).toString("base64url");
  store.writeSessionRow(ownerSessionTokenHash(token, environment));
  const responses = await Promise.all([0, 1].map((index) =>
    handleOwnerAuth(request("auth", token, { action: "logout" }),
      { ip: `session-logout-race-${index}` }, { store, env: environment, logger: { warn() {} } })));
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 503]);
  for (const response of responses) assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
  assert.deepEqual(store.securityEvents, ["owner_session_revoked"]);
  assert.equal(await requireOwnerSession(request("dashboard", token), store, environment), null);
  const repeated = await handleOwnerAuth(request("auth", token, { action: "logout" }),
    { ip: "session-logout-already-revoked" }, { store, env: environment, logger: { warn() {} } });
  assert.equal(repeated.status, 503);
  assert.equal((await repeated.json()).revocation, "unconfirmed");
  assert.deepEqual(store.securityEvents, ["owner_session_revoked"]);
});

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { handleOwnerControl as controlHandler } from "../functions/owner-control.mjs";

const environment = { OWNER_AUTH_SECRET: "synthetic-owner-route-secret-32-bytes" };
const handleOwnerControl = (request, context, store) => controlHandler(request, context, store, environment);

function controlRequest(payload, { origin = "https://portfolio.test", session = true } = {}) {
  const headers = {
    "content-type": "application/json",
    origin,
  };
  if (session) {
    headers.cookie = `__Host-portfolio-owner=${randomBytes(32).toString("base64url")}`;
  }
  return new Request("https://portfolio.test/.netlify/functions/owner-control", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
}

function store(overrides = {}) {
  return {
    async validateSession() { return true; },
    async disableAdaptation() { return true; },
    async enableAdaptation() { return true; },
    async revertLatestPromotion() { return true; },
    async recordSecurityEvent() {},
    ...overrides,
  };
}

test("owner control requires same-origin authenticated requests", async () => {
  const crossOrigin = await handleOwnerControl(
    controlRequest({ action: "disable", module: "fit" }, { origin: "https://attacker.test" }),
    { ip: "owner-control-cross-origin" },
    store(),
  );
  assert.equal(crossOrigin.status, 403);

  const unauthenticated = await handleOwnerControl(
    controlRequest({ action: "disable", module: "fit" }, { session: false }),
    { ip: "owner-control-no-session" },
    store(),
  );
  assert.equal(unauthenticated.status, 401);
});

test("owner control validates actions and modules before invoking a store", async () => {
  let called = false;
  const response = await handleOwnerControl(
    controlRequest({ action: "promote", module: "guide", prompt: "not accepted" }),
    { ip: "owner-control-invalid" },
    store({ async disableAdaptation() { called = true; } }),
  );
  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test("owner can disable adaptation and record the control event without request text", async () => {
  let module;
  let event;
  const response = await handleOwnerControl(
    controlRequest({ action: "disable", module: "fit" }),
    { ip: "owner-control-disable" },
    store({
      async disableAdaptation(value) { module = value; return true; },
      async recordSecurityEvent(value) { event = value; },
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    updated: true,
    action: "disable",
    module: "fit",
  });
  assert.equal(module, "fit");
  assert.equal(event, "behavior_change");
});

test("owner revert returns conflict if there is no recorded promotion", async () => {
  const response = await handleOwnerControl(
    controlRequest({ action: "revert", module: "guide" }),
    { ip: "owner-control-no-promotion" },
    store({ async revertLatestPromotion() { return false; } }),
  );
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: "There is no active promotion to revert.",
  });
});

test("owner control retains the enable and disable conflict messages", async () => {
  for (const [action, message] of [
    ["enable", "Adaptation cannot be enabled. Check its quality gate and current state."],
    ["disable", "Adaptation is already disabled."],
  ]) {
    const response = await handleOwnerControl(
      controlRequest({ action, module: "guide", ...(action === "enable" ? { corpusGeneration: "0", qualityReviewed: true } : {}) }),
      { ip: `owner-control-conflict-${action}` },
      store({
        async enableAdaptation() { return false; },
        async disableAdaptation() { return false; },
      }),
    );
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: message });
  }
});

test("only an authenticated same-origin owner can enable Guide adaptation", async () => {
  let enabled = false;
  const fake = store({ async enableAdaptation(module) { enabled = module === "guide"; return true; } });
  const denied = await handleOwnerControl(
    controlRequest({ action: "enable", module: "guide", corpusGeneration: "0", qualityReviewed: true }, { origin: "https://attacker.test" }),
    { ip: "enable-cross-origin" }, fake,
  );
  assert.equal(denied.status, 403);
  assert.equal(enabled, false);
  const accepted = await handleOwnerControl(
    controlRequest({ action: "enable", module: "guide", corpusGeneration: "0", qualityReviewed: true }), { ip: "enable-valid" }, fake,
  );
  assert.equal(accepted.status, 200);
  assert.equal(enabled, true);
  const invalid = await handleOwnerControl(
    controlRequest({ action: "enable", module: "fit" }), { ip: "enable-fit" }, fake,
  );
  assert.equal(invalid.status, 400);
});

test("approval requires a same-origin owner and exact experiment version", async () => {
  const payload = { action: "approve", module: "guide",
    experimentId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321", policyVersion: 3 };
  let called = 0;
  const fake = store({ async approveGuideCandidate(id, version) {
    called += 1;
    assert.equal(id, payload.experimentId);
    assert.equal(version, payload.policyVersion);
    return true;
  } });
  assert.equal((await handleOwnerControl(controlRequest(payload, { origin: "https://attacker.test" }),
    { ip: "approval-origin" }, fake)).status, 403);
  assert.equal((await handleOwnerControl(controlRequest(payload, { session: false }),
    { ip: "approval-session" }, fake)).status, 401);
  assert.equal((await handleOwnerControl(controlRequest({ ...payload, policyVersion: 0 }),
    { ip: "approval-invalid" }, fake)).status, 400);
  assert.equal(called, 0);
  assert.equal((await handleOwnerControl(controlRequest(payload),
    { ip: "approval-valid" }, fake)).status, 200);
  assert.equal(called, 1);
});

test("enabling requires an explicit quality attestation bound to a corpus generation", async () => {
  let generation;
  const fake = store({ async enableAdaptation(_module, value) { generation = value; return true; } });
  for (const payload of [
    { action: "enable", module: "guide" },
    { action: "enable", module: "guide", corpusGeneration: "1", qualityReviewed: false },
    { action: "enable", module: "guide", corpusGeneration: 1, qualityReviewed: true },
  ]) {
    assert.equal((await handleOwnerControl(controlRequest(payload), { ip: `invalid-${JSON.stringify(payload)}` }, fake)).status, 400);
  }
  assert.equal((await handleOwnerControl(controlRequest({
    action: "enable", module: "guide", corpusGeneration: "2", qualityReviewed: true,
  }), { ip: "review-bound" }, fake)).status, 200);
  assert.equal(generation, "2");
});

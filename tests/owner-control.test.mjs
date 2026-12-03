import assert from "node:assert/strict";
import { test } from "node:test";
import { handleOwnerControl } from "../functions/owner-control.mjs";

function request(payload, { origin = "https://portfolio.test" } = {}) {
  return new Request("https://portfolio.test/.netlify/functions/owner-control", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(payload),
  });
}

function options(overrides = {}) {
  return {
    resolveUser: async () => ({ roles: ["owner"] }),
    store: {
      async disableAdaptation() { return true; },
      async enableAdaptation() { return true; },
      async revertLatestPromotion() { return true; },
      async approveGuideCandidate() { return true; },
      ...overrides,
    },
  };
}

test("owner control requires Netlify Identity and same origin", async () => {
  const payload = { action: "disable", module: "fit" };
  assert.equal((await handleOwnerControl(
    request(payload, { origin: "https://attacker.test" }),
    { ip: "cross-origin" },
    options(),
  )).status, 403);
  assert.equal((await handleOwnerControl(request(payload), { ip: "signed-out" }, {
    ...options(),
    resolveUser: async () => null,
  })).status, 401);
  assert.equal((await handleOwnerControl(request(payload), { ip: "member" }, {
    ...options(),
    resolveUser: async () => ({ roles: ["member"] }),
  })).status, 403);
});

test("owner control validates exact actions before invoking the store", async () => {
  let called = false;
  const response = await handleOwnerControl(
    request({ action: "promote", module: "guide", prompt: "not accepted" }),
    { ip: "invalid-control" },
    options({ async disableAdaptation() { called = true; } }),
  );
  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test("owner control persists supported changes and conflicts", async () => {
  const disable = await handleOwnerControl(
    request({ action: "disable", module: "fit" }),
    { ip: "disable" },
    options(),
  );
  assert.equal(disable.status, 200);
  assert.deepEqual(await disable.json(), { updated: true, action: "disable", module: "fit" });

  const conflict = await handleOwnerControl(
    request({ action: "revert", module: "guide" }),
    { ip: "revert-conflict" },
    options({ async revertLatestPromotion() { return false; } }),
  );
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), {
    error: "There is no active promotion to revert.",
  });
});

test("Guide enable and approval stay bound to reviewed state", async () => {
  let generation;
  let candidate;
  const valid = options({
    async enableAdaptation(module, value) { generation = value; return module === "guide"; },
    async approveGuideCandidate(id, version) { candidate = { id, version }; return true; },
  });
  assert.equal((await handleOwnerControl(
    request({ action: "enable", module: "guide", corpusGeneration: "2", qualityReviewed: true }),
    { ip: "enable" },
    valid,
  )).status, 200);
  assert.equal(generation, "2");
  const approval = {
    action: "approve",
    module: "guide",
    experimentId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
    policyVersion: 3,
  };
  assert.equal((await handleOwnerControl(request(approval), { ip: "approve" }, valid)).status, 200);
  assert.deepEqual(candidate, { id: approval.experimentId, version: 3 });
  assert.equal((await handleOwnerControl(request({ ...approval, policyVersion: 0 }),
    { ip: "invalid-approval" }, valid)).status, 400);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { handleOwnerDashboard } from "../functions/owner-dashboard.mjs";

function request(method = "GET") {
  return new Request("https://portfolio.test/.netlify/functions/owner-dashboard", { method });
}

test("owner dashboard requires an authenticated Netlify Identity owner", async () => {
  assert.equal((await handleOwnerDashboard(request(), {
    resolveUser: async () => null,
  })).status, 401);
  assert.equal((await handleOwnerDashboard(request(), {
    resolveUser: async () => ({ roles: ["member"] }),
  })).status, 403);
  assert.equal((await handleOwnerDashboard(request("POST"), {})).status, 405);
});

test("owner dashboard returns aggregates only for an owner", async () => {
  const expected = {
    aggregates: [{ Metric: "resume_download_link_click", Total: 3 }],
    feedback: [{ Module: "guide", Vote: "up", Total: 2 }],
    behaviorChanges: [],
    adaptationStatus: [{ Module: "guide", AdaptationStatus: "disabled" }],
  };
  const response = await handleOwnerDashboard(request(), {
    resolveUser: async () => ({ id: "owner", roles: ["owner"] }),
    getDashboardData: async () => expected,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { authenticated: true, ...expected });
});

test("owner dashboard hides database errors", async () => {
  const response = await handleOwnerDashboard(request(), {
    resolveUser: async () => ({ roles: ["owner"] }),
    getDashboardData: async () => { throw new Error("sensitive SQL detail"); },
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "Owner dashboard is temporarily unavailable.",
  });
});

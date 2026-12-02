import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { handleOwnerDashboard as dashboardHandler } from "../functions/owner-dashboard.mjs";

const environment = { OWNER_AUTH_SECRET: "synthetic-owner-route-secret-32-bytes" };
const handleOwnerDashboard = (request, store) => dashboardHandler(request, store, environment);

function dashboardRequest(method = "GET", authenticated = true) {
  const headers = {};
  if (authenticated) {
    headers.cookie = `__Host-portfolio-owner=${randomBytes(32).toString("base64url")}`;
  }
  return new Request("https://portfolio.test/.netlify/functions/owner-dashboard", {
    method,
    headers,
  });
}

test("owner dashboard rejects unauthenticated and non-GET requests", async () => {
  const unauthenticated = await handleOwnerDashboard(
    dashboardRequest("GET", false),
    { async validateSession() { return false; } },
  );
  assert.equal(unauthenticated.status, 401);

  const wrongMethod = await handleOwnerDashboard(
    dashboardRequest("POST"),
    {},
  );
  assert.equal(wrongMethod.status, 405);
});

test("owner dashboard returns only aggregate totals and change records after session validation", async () => {
  let tokenHash;
  const response = await handleOwnerDashboard(dashboardRequest(), {
    async validateSession(value) {
      tokenHash = value;
      return true;
    },
    async getDashboardData() {
      return {
        aggregates: [{ Metric: "resume_download_link_click", Total: 3 }],
        feedback: [{ Module: "guide", Vote: "up", Total: 2 }],
        behaviorChanges: [],
        adaptationStatus: [{ Module: "guide", AdaptationStatus: "disabled" }],
      };
    },
  });
  assert.equal(response.status, 200);
  assert.equal(tokenHash.length, 32);
  assert.deepEqual(await response.json(), {
    authenticated: true,
    aggregates: [{ Metric: "resume_download_link_click", Total: 3 }],
    feedback: [{ Module: "guide", Vote: "up", Total: 2 }],
    behaviorChanges: [],
    adaptationStatus: [{ Module: "guide", AdaptationStatus: "disabled" }],
  });
});

test("owner dashboard hides database errors behind a generic unavailable response", async () => {
  const response = await handleOwnerDashboard(dashboardRequest(), {
    async validateSession() { return true; },
    async getDashboardData() { throw new Error("sensitive SQL detail"); },
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "Owner dashboard is temporarily unavailable.",
  });
});

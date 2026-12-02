import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { handleOwnerExport as exportHandler } from "../functions/owner-export.mjs";

const environment = { OWNER_AUTH_SECRET: "synthetic-owner-route-secret-32-bytes" };
const handleOwnerExport = (request, store) => exportHandler(request, store, environment);

function request({ origin = "https://portfolio.test", session = true } = {}) {
  return new Request("https://portfolio.test/.netlify/functions/owner-export", {
    method: "POST",
    headers: {
      origin,
      ...(session ? { cookie: `__Host-portfolio-owner=${randomBytes(32).toString("base64url")}` } : {}),
    },
  });
}

test("export requires same-origin owner session and omits unapproved fields", async () => {
  const store = {
    async validateSession() { return true; },
    async getData() {
      return {
        aggregates: [{ Metric: "page_view", Total: 3, prompt: "private" }],
        feedback: [{ Module: "guide", Vote: "up", Total: 1, ResponseId: "private" }],
        behaviorChanges: [{ Module: "guide", ChangeKind: "revert", answer: "private" }],
      };
    },
  };
  assert.equal((await handleOwnerExport(request({ session: false }), store)).status, 401);
  assert.equal((await handleOwnerExport(request({ origin: "https://evil.test" }), store)).status, 403);
  const response = await handleOwnerExport(request(), store);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /attachment/);
  const text = await response.text();
  assert.doesNotMatch(text, /private|ResponseId|prompt|answer/);
  assert.match(text, /page_view/);
});

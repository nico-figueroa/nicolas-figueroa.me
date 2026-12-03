import assert from "node:assert/strict";
import { test } from "node:test";
import { handleOwnerExport } from "../functions/owner-export.mjs";

function request(origin = "https://portfolio.test") {
  return new Request("https://portfolio.test/.netlify/functions/owner-export", {
    method: "POST",
    headers: { origin },
  });
}

test("export requires same-origin Netlify Identity ownership and allowlists fields", async () => {
  const getData = async () => ({
    aggregates: [{ Metric: "page_view", Total: 3, prompt: "private" }],
    feedback: [{ Module: "guide", Vote: "up", Total: 1, ResponseId: "private" }],
    behaviorChanges: [{ Module: "guide", ChangeKind: "revert", answer: "private" }],
  });
  const options = { getData, resolveUser: async () => ({ roles: ["owner"] }) };
  assert.equal((await handleOwnerExport(request(), {
    ...options,
    resolveUser: async () => null,
  })).status, 401);
  assert.equal((await handleOwnerExport(request("https://evil.test"), options)).status, 403);
  const response = await handleOwnerExport(request(), options);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-disposition"), /attachment/);
  const text = await response.text();
  assert.doesNotMatch(text, /private|ResponseId|prompt|answer/);
  assert.match(text, /page_view/);
});

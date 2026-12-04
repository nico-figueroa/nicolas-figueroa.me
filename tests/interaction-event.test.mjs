import assert from "node:assert/strict";
import { test } from "node:test";
import { handleInteractionEvent } from "../functions/interaction-event.mjs";
import {
  createInteractionStore,
  LINK_CATEGORIES,
} from "../src/server/interactions-store.mjs";

function request(payload, method = "POST") {
  return new Request(
    "https://portfolio.test/.netlify/functions/interaction-event",
    {
      method,
      headers: { "content-type": "application/json" },
      ...(method === "POST" ? { body: JSON.stringify(payload) } : {}),
    },
  );
}

test("event endpoint records only allowlisted aggregate fields", async () => {
  let event;
  const response = await handleInteractionEvent(
    request({ metric: "page_view", module: "site", pageKey: "home" }),
    { ip: "event-valid" },
    async (value) => {
      event = value;
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(event, {
    metric: "page_view",
    module: "site",
    pageKey: "home",
  });
});
test("event endpoint rejects text-bearing and extra fields before persistence", async () => {
  let called = false;
  const response = await handleInteractionEvent(
    request({
      metric: "page_view",
      module: "site",
      pageKey: "home",
      question: "synthetic private input",
    }),
    { ip: "event-invalid" },
    async () => {
      called = true;
    },
  );
  assert.equal(response.status, 400);
  assert.equal(called, false);
});

test("event endpoint fails closed when persistence is unavailable", async () => {
  const response = await handleInteractionEvent(
    request({ metric: "page_view", module: "site", pageKey: "home" }),
    { ip: "event-storage-failure" },
    async () => {
      throw new Error("sensitive provider detail");
    },
  );
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /sensitive provider detail/);
});

test("event endpoint accepts only registered metric/module combinations", async () => {
  for (const payload of [
    { metric: "ai_request", module: "resume", pageKey: "resume" },
    { metric: "resume_download_link_click", module: "resume", pageKey: "home" },
    { metric: "page_view", module: "external", pageKey: "home" },
    {
      metric: "page_view",
      module: "site",
      pageKey: "arbitrary-sensitive-text",
    },
    { metric: "page_view", module: "guide", pageKey: "home" },
    { metric: "ai_request", module: "fit", pageKey: "the-guide" },
  ]) {
    let called = false;
    const response = await handleInteractionEvent(
      request(payload),
      { ip: `event-invalid-${payload.metric}-${payload.module}` },
      async () => {
        called = true;
      },
    );
    assert.equal(response.status, 400);
    assert.equal(called, false);
  }
});

test("actual page keys and module combinations are accepted", async () => {
  for (const [module, pageKey] of [
    ["site", "home"],
    ["site", "projects"],
    ["guide", "the-guide"],
    ["fit", "check-fit"],
    ["resume", "resume-ai-engineering"],
  ]) {
    const response = await handleInteractionEvent(
      request({ metric: "page_view", module, pageKey }),
      { ip: `valid-${pageKey}` },
      async () => {},
    );
    assert.equal(response.status, 200);
  }
});

test("event endpoint persists through the real store with today's UTC date", async () => {
  let values;
  const store = createInteractionStore({
    getClient: async () => ({
      sql: async (_parts, ...params) => {
        values = params;
      },
    }),
  });
  const response = await handleInteractionEvent(
    request({ metric: "page_view", module: "site", pageKey: "home" }),
    { ip: "event-real-store" },
    store.recordAggregateEvent,
  );
  assert.equal(response.status, 200);
  assert.ok(values[0] instanceof Date);
  assert.deepEqual(values.slice(1), ["page_view", "site", "home"]);
});

test("link clicks are accepted only as site-wide categories", async () => {
  for (const category of LINK_CATEGORIES) {
    const response = await handleInteractionEvent(
      request({
        metric: "link_click",
        module: "site",
        pageKey: `link-${category}`,
      }),
      { ip: `link-${category}` },
      async () => {},
    );
    assert.equal(response.status, 200);
  }
  for (const payload of [
    { metric: "link_click", module: "site", pageKey: "home" },
    { metric: "link_click", module: "site", pageKey: "link-https-example-com" },
    { metric: "link_click", module: "resume", pageKey: "link-github" },
    { metric: "page_view", module: "site", pageKey: "link-github" },
  ]) {
    const response = await handleInteractionEvent(
      request(payload),
      {
        ip: `link-invalid-${payload.pageKey}-${payload.module}-${payload.metric}`,
      },
      async () => assert.fail("invalid link event persisted"),
    );
    assert.equal(response.status, 400);
  }
});

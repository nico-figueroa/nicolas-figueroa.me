import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import { newInteractionId, verifyInteractionClaims } from "../src/server/interactions.mjs";
import { isInteractionTokenShape, MAX_INTERACTION_TOKEN_LENGTH } from "../src/shared/interaction-token.mjs";
import { readApiResponse } from "../src/scripts/api-response.mjs";
import { handleInteractionFeedback } from "../functions/interaction-feedback.mjs";

const secret = "test-only-interaction-signing-key-32";
const adaptation = { experimentId: "9c2c2e31-5ee4-4f3c-a010-fb60755bc321",
  arm: "C", half: 1, policyVersion: 3 };
const initialStatus = "Your rating is saved only if the site confirms it.";
const tick = () => new Promise((resolve) => setImmediate(resolve));

class Element extends EventTarget {
  constructor(dataset = {}) {
    super();
    this.dataset = dataset;
    this.hidden = false;
    this.disabled = false;
    this.textContent = "";
  }
}

async function feedbackHarness() {
  const component = await readFile(new URL("../src/components/ResponseFeedback.astro", import.meta.url), "utf8");
  const script = component.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1]
    .replace(/^\s*import .+;\s*$/gm, "");
  const status = new Element();
  const buttons = [new Element({ feedbackVote: "up" }), new Element({ feedbackVote: "down" })];
  const section = new Element({ module: "guide" });
  section.hidden = true;
  section.querySelector = () => status;
  section.querySelectorAll = () => buttons;
  const document = new EventTarget();
  document.querySelectorAll = () => [section];
  const requests = [];
  const fetch = (_url, init) => new Promise((resolve, reject) => {
    requests.push({ body: JSON.parse(init.body), resolve, reject });
  });
  runInNewContext(script, { document, HTMLElement: Element, HTMLButtonElement: Element, CustomEvent, readApiResponse,
    isInteractionTokenShape, fetch });
  return {
    section, status, buttons, requests,
    ready: (token) => document.dispatchEvent(new CustomEvent("response-ready",
      { detail: { module: "guide", interactionId: token } })),
    clear: () => document.dispatchEvent(new CustomEvent("response-cleared", { detail: { module: "guide" } })),
    vote: () => buttons[0].dispatchEvent(new Event("click")),
  };
}

test("UI accepts real ordinary and adaptation tokens and hides invalid or oversized tokens", async () => {
  const ui = await feedbackHarness();
  const normal = newInteractionId("guide", secret);
  const experimental = newInteractionId("guide", secret, Date.now(), adaptation);
  assert.ok(experimental.length > 256 && experimental.length <= MAX_INTERACTION_TOKEN_LENGTH);
  for (const token of [normal, experimental]) {
    assert.ok(verifyInteractionClaims(token, "guide", secret));
    ui.ready(token);
    assert.equal(ui.section.hidden, false);
  }
  for (const invalid of ["x".repeat(513), `${normal}\n`, null]) {
    ui.ready(invalid);
    assert.equal(ui.section.hidden, true);
    ui.vote();
    assert.equal(ui.requests.length, 0);
  }
});

test("stale success cannot affect a newer response or unlock its pending vote", async () => {
  const ui = await feedbackHarness();
  const first = newInteractionId("guide", secret);
  const second = newInteractionId("guide", secret, Date.now(), adaptation);
  ui.ready(first);
  ui.vote();
  ui.ready(second);
  ui.vote();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.requests[0].body.interactionId, first);
  assert.equal(ui.requests[1].body.interactionId, second);
  ui.requests[0].resolve(Response.json({ saved: true }));
  await tick();
  assert.equal(ui.status.textContent, "Saving your rating…");
  assert.equal(ui.buttons[0].disabled, true);
  ui.vote();
  assert.equal(ui.requests.length, 2);
  ui.requests[1].resolve(Response.json({ saved: true }));
  await tick();
  assert.equal(ui.status.textContent, "Thank you. Your rating was saved.");
});

test("stale failures cannot change the status of a new or cleared response", async () => {
  const ui = await feedbackHarness();
  ui.ready(newInteractionId("guide", secret));
  ui.vote();
  ui.ready(newInteractionId("guide", secret));
  ui.vote();
  ui.requests[0].reject(new Error("network"));
  await tick();
  assert.equal(ui.status.textContent, "Saving your rating…");
  assert.equal(ui.buttons[0].disabled, true);
  ui.vote();
  assert.equal(ui.requests.length, 2);
  ui.requests[1].reject(new Error("network"));
  await tick();
  assert.match(ui.status.textContent, /could not be confirmed/);
  assert.equal(ui.buttons[0].disabled, false);
  ui.vote();
  ui.clear();
  ui.requests[2].reject(new Error("network"));
  await tick();
  assert.equal(ui.section.hidden, true);
  assert.equal(ui.status.textContent, initialStatus);
});

test("server accepts the real adaptation token and rejects oversized tokens", async (t) => {
  const previous = process.env.INTERACTION_ID_SECRET;
  process.env.INTERACTION_ID_SECRET = secret;
  t.after(() => {
    if (previous === undefined) delete process.env.INTERACTION_ID_SECRET;
    else process.env.INTERACTION_ID_SECRET = previous;
  });
  const token = newInteractionId("guide", secret, Date.now(), adaptation);
  let saved = 0;
  const store = { async consumeVote(record) { saved += 1; assert.deepEqual(record.adaptation, adaptation); return true; } };
  const post = (interactionId) => new Request("https://example.test/feedback", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ module: "guide", interactionId, vote: "up" }),
  });
  assert.equal((await handleInteractionFeedback(post(token), { ip: "feedback-long-valid" }, store)).status, 200);
  assert.equal((await handleInteractionFeedback(post("x".repeat(513)), { ip: "feedback-too-long" }, store)).status, 400);
  assert.equal(saved, 1);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  handleInteractionFeedback,
} from "../functions/interaction-feedback.mjs";
import productionFeedbackHandler from "../functions/interaction-feedback.mjs";
import { consumeRateLimit } from "../src/server/http.mjs";
import {
  newInteractionId,
  RESPONSE_ID_TTL_SECONDS,
  verifyInteractionClaims,
  verifyInteractionId,
} from "../src/server/interactions.mjs";
import { readFile } from "node:fs/promises";
import { proxyAzureFunction } from "../src/server/azure-api-proxy.mjs";

const responseId = "9c2c2e31-5ee4-4f3c-a010-fb60755bc321";
const testSecret = "test-only-interaction-signing-key-32";

test("Azure proxy supplies the Netlify request origin when a browser omits Origin on GET", async (t) => {
  const previousFetch = globalThis.fetch;
  let forwardedOrigin = "";
  globalThis.fetch = async (url, options) => {
    forwardedOrigin = options.headers.get("origin");
    return new Response(JSON.stringify({ authenticated: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  t.after(() => { globalThis.fetch = previousFetch; });
  const response = await proxyAzureFunction(
    new Request("https://deploy-preview-5--nicolas-figueroa.netlify.app/.netlify/functions/owner-dashboard"),
    "api/owner/dashboard",
    { PUBLIC_AZURE_FUNCTION_BASE_URL: "https://functions.example" },
  );
  assert.equal(response.status, 200);
  assert.equal(forwardedOrigin, "https://deploy-preview-5--nicolas-figueroa.netlify.app");
});

function configureSecret(t) {
  const previous = process.env.INTERACTION_ID_SECRET;
  process.env.INTERACTION_ID_SECRET = testSecret;
  t.after(() => {
    if (previous === undefined) delete process.env.INTERACTION_ID_SECRET;
    else process.env.INTERACTION_ID_SECRET = previous;
  });
}

function feedbackRequest(payload, method = "POST") {
  return new Request("https://portfolio.test/feedback", {
    method,
    headers: { "content-type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify(payload) } : {}),
  });
}

test("interaction IDs are signed, module-bound, short-lived, and reject tampering", () => {
  const now = 1_800_000_000_000;
  const first = newInteractionId("guide", testSecret, now);
  const second = newInteractionId("guide", testSecret, now);
  assert.match(first, /^[A-Za-z0-9_-]{1,212}\.[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first, second);
  const responseId = verifyInteractionId(first, "guide", testSecret, now);
  assert.match(responseId, /^[0-9a-f-]{36}$/i);
  assert.equal(verifyInteractionId(first, "fit", testSecret, now), null);
  const [encodedPayload, signature] = first.split(".");
  const altered = `${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`;
  assert.equal(verifyInteractionId(`${encodedPayload}.${altered}`, "guide", testSecret, now), null);
  assert.equal(verifyInteractionId(first, "guide", "", now), null);
  assert.equal(verifyInteractionId(first, "guide", testSecret,
    now + RESPONSE_ID_TTL_SECONDS * 1_000), null);
});

test("interaction signatures reject malformed, wrong-length and noncanonical encodings", () => {
  const now = 1_800_000_000_000;
  const token = newInteractionId("guide", testSecret, now);
  const [payload, signature] = token.split(".");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const lastIndex = alphabet.indexOf(signature.at(-1));
  const noncanonical = `${signature.slice(0, -1)}${alphabet[lastIndex + 1]}`;
  assert.deepEqual(Buffer.from(noncanonical, "base64url"), Buffer.from(signature, "base64url"));
  assert.ok(verifyInteractionClaims(token, "guide", testSecret, now));
  for (const invalid of [
    "",
    signature.slice(0, -1),
    `${signature}A`,
    `${signature}\n`,
    `${signature.slice(0, 10)}!${signature.slice(11)}`,
    `${signature.slice(0, 10)}=${signature.slice(11)}`,
    noncanonical,
  ]) {
    assert.equal(verifyInteractionClaims(`${payload}.${invalid}`, "guide", testSecret, now), null);
  }
  assert.equal(verifyInteractionClaims(`${token}.extra`, "guide", testSecret, now), null);
});

test("feedback endpoint rejects unsupported methods", async () => {
  const response = await handleInteractionFeedback(feedbackRequest({}, "GET"));
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
});

test("rate limits are independently scoped to Guide, Fit, and feedback endpoints", () => {
  const identifier = `scope-test-${newInteractionId("guide", testSecret)}`;
  const now = 1_800_000_000_000;
  for (let index = 0; index < 12; index += 1) {
    assert.equal(consumeRateLimit(identifier, now, "guide").allowed, true);
  }
  assert.equal(consumeRateLimit(identifier, now, "guide").allowed, false);
  assert.equal(consumeRateLimit(identifier, now, "fit").allowed, true);
  assert.equal(consumeRateLimit(identifier, now, "feedback").allowed, true);
});

test("feedback fails closed without configured persistence", async (t) => {
  configureSecret(t);
  const token = newInteractionId("guide", testSecret);
  const response = await handleInteractionFeedback(
    feedbackRequest({ module: "guide", interactionId: token, vote: "up" }),
    { ip: "feedback-unconfigured" },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "Feedback saving is not available yet. No rating was recorded.",
  });
});

test("production feedback handler returns unavailable when SQL credentials are absent", async (t) => {
  configureSecret(t);
  const names = [
    "AZURE_SQL_SERVER",
    "AZURE_SQL_DATABASE",
    "AZURE_SQL_USER",
    "AZURE_SQL_PASSWORD",
  ];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const token = newInteractionId("guide", testSecret);
  const response = await productionFeedbackHandler(
    feedbackRequest({ module: "guide", interactionId: token, vote: "up" }),
    { ip: "feedback-no-sql-config" },
  );
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /could not be confirmed/);
});

test("feedback accepts only response-linked module and vote fields", async () => {
  for (const payload of [
    { module: "guide", interactionId: responseId, vote: "up", question: "private text" },
    { module: "site", interactionId: responseId, vote: "up" },
    { module: "fit", interactionId: "not-a-response-id", vote: "down" },
    { module: "fit", interactionId: responseId, vote: "maybe" },
  ]) {
    let called = false;
    const response = await handleInteractionFeedback(
      feedbackRequest(payload),
      { ip: `feedback-invalid-${Math.random()}` },
      { consumeVote: async () => { called = true; return true; } },
    );
    assert.equal(response.status, 400);
    assert.equal(called, false);
  }
});

test("feedback passes only the approved non-text record to persistence", async (t) => {
  configureSecret(t);
  const token = newInteractionId("fit", testSecret);
  let record;
  const response = await handleInteractionFeedback(
    feedbackRequest({ module: "fit", interactionId: token, vote: "down" }),
    { ip: "feedback-valid" },
    { consumeVote: async (value) => { record = value; return true; } },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { saved: true });
  assert.deepEqual(Object.keys(record).sort(), ["createdAt", "interactionId", "module", "vote"]);
  assert.equal(record.module, "fit");
  assert.equal(record.interactionId, verifyInteractionId(token, "fit", testSecret));
  assert.equal(record.vote, "down");
  assert.ok(record.createdAt instanceof Date);
});

test("feedback persistence failures do not expose error details", async (t) => {
  configureSecret(t);
  const token = newInteractionId("guide", testSecret);
  const response = await handleInteractionFeedback(
    feedbackRequest({ module: "guide", interactionId: token, vote: "up" }),
    { ip: "feedback-storage-failure" },
    { consumeVote: async () => { throw new Error("sensitive provider detail"); } },
  );
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "Feedback saving could not be confirmed.",
  });
});

test("consumed response IDs cannot be voted twice when persistence is atomic", async (t) => {
  configureSecret(t);
  const token = newInteractionId("guide", testSecret);
  let consumed = false;
  const store = {
    consumeVote: async () => {
      if (consumed) return false;
      consumed = true;
      return true;
    },
  };
  const payload = { module: "guide", interactionId: token, vote: "up" };
  const first = await handleInteractionFeedback(
    feedbackRequest(payload),
    { ip: "feedback-consumed-token" },
    store,
  );
  const second = await handleInteractionFeedback(
    feedbackRequest(payload),
    { ip: "feedback-consumed-token" },
    store,
  );
  assert.equal(first.status, 200);
  assert.equal(second.status, 409);
});

test("feedback UI clearly reports storage status and links the privacy policy", async () => {
  const component = await readFile(
    new URL("../src/components/ResponseFeedback.astro", import.meta.url),
    "utf8",
  );
  assert.match(component, /Your rating is saved only if the site confirms it/);
  assert.match(component, /Saving your rating/);
  assert.match(component, /Your rating was saved/);
  assert.match(component, /rating could not be confirmed/);
  assert.match(component, /href="\/privacy-policy\/"/);
  assert.match(component, /role="group" aria-label="Rate this response"/);
  assert.match(component, /aria-live="polite"/);
  assert.match(component, /data-feedback-vote="up"/);
  assert.match(component, /data-feedback-vote="down"/);
  assert.match(component, /interactionId: requestInteractionId,\s*vote:/);
  assert.doesNotMatch(component, /question:|jobDescription:|answer:/);
});

test("Guide and Fit only reveal response ratings after validated successful responses", async () => {
  const [guide, fit] = await Promise.all([
    readFile(new URL("../src/components/GuideForm.astro", import.meta.url), "utf8"),
    readFile(new URL("../src/components/FitForm.astro", import.meta.url), "utf8"),
  ]);
  assert.match(guide, /<ResponseFeedback module="guide" \/>/);
  assert.match(fit, /<ResponseFeedback module="fit" \/>/);
  assert.match(guide, /href="\/privacy-policy\/"/);
  assert.match(fit, /href="\/privacy-policy\/"/);
  assert.match(guide, /results\.hidden = false;[\s\S]*response-ready/);
  assert.match(fit, /results\.hidden = false;[\s\S]*response-ready/);
  assert.match(guide, /response-cleared/);
  assert.match(fit, /response-cleared/);
});

test("SQL migration is idempotent and encodes the approved record boundaries", async () => {
  const migration = await readFile(
    new URL("../migrations/001_interactions_and_owner_auth.sql", import.meta.url),
    "utf8",
  );
  const retention = await readFile(new URL("../migrations/004_guide_adaptation.sql", import.meta.url), "utf8");
  assert.match(migration, /OBJECT_ID\(N'dbo\.FeedbackVote', N'U'\) IS NULL/);
  assert.match(migration, /OBJECT_ID\(N'dbo\.OwnerSession', N'U'\) IS NULL/);
  assert.match(retention, /DATEADD\(day, -90/);
  assert.match(retention, /DATEADD\(month, -12/);
  assert.match(retention, /DATEADD\(day, -30/);
  assert.match(migration, /FeedbackVote_Response UNIQUE \(Module, ResponseId\)/);
  assert.match(migration, /ChallengeHash binary\(32\)/);
  assert.match(migration, /TokenHash binary\(32\)/);
  assert.match(migration, /DATEADD\(minute, 5, CreatedAt\)/);
  assert.match(migration, /DATEADD\(hour, 8, CreatedAt\)/);
  assert.doesNotMatch(migration, /\b(?:PromptText|JobDescription|AnswerText|VisitorId|VisitorHash)\b/i);
});

test("SQL migration validates existing schema shape before transactional DDL", async () => {
  const migration = await readFile(
    new URL("../migrations/001_interactions_and_owner_auth.sql", import.meta.url),
    "utf8",
  );
  const preflightIndex = migration.indexOf("DECLARE @ExpectedColumns TABLE");
  const transactionIndex = migration.indexOf("BEGIN TRANSACTION;");

  assert.ok(preflightIndex >= 0);
  assert.ok(transactionIndex > preflightIndex);
  assert.match(migration, /existingColumn\.max_length <> expected\.MaxLength/);
  assert.match(migration, /existingColumn\.is_nullable <> expected\.IsNullable/);
  assert.match(migration, /existingColumn\.is_identity <> expected\.IsIdentity/);
  assert.match(migration, /expected\.FourthColumn/);
  assert.match(migration, /'DailyAggregate', 'PK_DailyAggregate', 'PK', 'AggregateDate', 'Metric', 'Module', 'PageKey'/);
  assert.match(migration, /existingCheck\.definition/);
  assert.match(migration, /existingCheck\.is_disabled = 0/);
  assert.match(migration, /existingCheck\.is_not_trusted = 0/);
  assert.match(migration, /Existing interaction table has unexpected primary or unique keys/);
  assert.match(migration, /Existing interaction table has unexpected check constraints/);
});

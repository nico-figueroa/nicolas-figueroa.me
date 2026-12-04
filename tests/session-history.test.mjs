import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  createSessionHistory,
  FIT_HISTORY_KEY,
  GUIDE_HISTORY_KEY,
  sessionHistoryLabel,
} from "../src/scripts/session-history.mjs";

function memoryStorage({ maxBytes = Infinity } = {}) {
  const values = new Map();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      if (value.length > maxBytes) throw new Error("QuotaExceededError");
      values.set(key, value);
    },
    removeItem: (key) => values.delete(key),
  };
}

test("session history lists newest results first and keeps a bounded number", () => {
  const storage = memoryStorage();
  let id = 0;
  const history = createSessionHistory(FIT_HISTORY_KEY, { storage, limit: 3, newId: () => `entry-${++id}`, now: () => id });
  for (const label of ["First role", "Second role", "Third role", "Fourth role"]) {
    history.add(`## ${label}\nDetails`, { matchScore: id });
  }
  assert.deepEqual(history.list().map((entry) => entry.label), ["Fourth role", "Third role", "Second role"]);
  assert.equal(history.get("entry-3").payload.matchScore, 2);
  assert.equal(history.get("entry-1"), null);
  history.clear();
  assert.deepEqual(history.list(), []);
});

test("session history tolerates corrupt, full, or unavailable storage", () => {
  const corrupt = memoryStorage();
  corrupt.setItem(GUIDE_HISTORY_KEY, "{not json");
  assert.deepEqual(createSessionHistory(GUIDE_HISTORY_KEY, { storage: corrupt }).list(), []);

  const small = memoryStorage({ maxBytes: 400 });
  const history = createSessionHistory(GUIDE_HISTORY_KEY, { storage: small });
  history.add("Older question", { answer: "x".repeat(150) });
  history.add("Newer question", { answer: "y".repeat(150) });
  assert.deepEqual(history.list().map((entry) => entry.label), ["Newer question"], "oldest entries are dropped to fit");

  const unavailable = createSessionHistory(GUIDE_HISTORY_KEY, { storage: null });
  assert.equal(unavailable.add("Question", { answer: "A" }).label, "Question");
  assert.deepEqual(unavailable.list(), []);
  assert.equal(sessionHistoryLabel("a".repeat(100)).length, 80);
});

test("Guide and Fit keep results in sessionStorage only and offer them for reopening", async () => {
  const [fit, guide, history] = await Promise.all([
    readFile(new URL("../src/components/FitForm.astro", import.meta.url), "utf8"),
    readFile(new URL("../src/components/GuideForm.astro", import.meta.url), "utf8"),
    readFile(new URL("../src/scripts/session-history.mjs", import.meta.url), "utf8"),
  ]);
  assert.match(history, /globalThis\.sessionStorage/);
  assert.doesNotMatch(history, /localStorage|document\.cookie|fetch\(/);
  assert.match(fit, /data-fit-history\s+hidden/);
  assert.match(fit, /createSessionHistory\(FIT_HISTORY_KEY\)/);
  assert.match(fit, /history\.add\(submissionLabel, payload\)/);
  assert.match(guide, /data-guide-history\s+hidden/);
  assert.match(guide, /createSessionHistory\(GUIDE_HISTORY_KEY\)/);
  assert.match(guide, /history\.add\(question, \{ \.\.\.payload, question \}\)/);
});

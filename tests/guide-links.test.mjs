import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { safeGuideSourceUrl } from "../src/scripts/guide-links.mjs";
import { guideRetrievalUnavailableResponse } from "../src/server/guide-resources.mjs";

test("Guide links accept safe sources and reject unsafe protocols, credentials and controls", () => {
  assert.equal(safeGuideSourceUrl("/projects/"), "/projects/");
  assert.equal(
    safeGuideSourceUrl("https://example.test/a"),
    "https://example.test/a",
  );
  for (const value of [
    "javascript:alert(1)",
    "//evil.test/",
    "/\\evil.test",
    "https://user:pass@evil.test/",
    "https://example.test/\nunsafe",
    null,
  ]) {
    assert.equal(safeGuideSourceUrl(value), null);
  }
});

test("Guide renders answer and evidence with text nodes and distinguishes resource links", async () => {
  const source = await readFile(
    new URL("../src/components/GuideForm.astro", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /\.innerHTML\s*=/);
  assert.match(
    source,
    /The Guide draws on portfolio source material, but generated details may be\s+inaccurate/,
  );
  assert.match(source, /Check the cited sources for important details/);
  assert.doesNotMatch(source, /Answers are limited to cited portfolio sources/);
  assert.match(source, /document\.createTextNode\(part\)/);
  assert.match(source, /excerpt\.textContent = item\.excerpt/);
  assert.match(source, /safeGuideSourceUrl\(source\.url\)/);
  assert.match(source, /"Portfolio resources"\s+: "References"/);
  assert.match(source, /Searching portfolio sources…/);
  assert.match(source, /data-guide-spinner\s+hidden\s+aria-hidden="true"/);
  assert.match(source, /startFitProgress\([\s\S]*GUIDE_PROGRESS_MESSAGES,?\s*\)/);
  assert.match(
    source,
    /finally \{\s*stopProgress\(\);\s*if \(spinner instanceof HTMLElement\) spinner\.hidden = true;/,
  );
  assert.doesNotMatch(source, /verified portfolio/i);
  assert.match(
    source,
    /AI-generated response: details may be inaccurate or incomplete/,
  );
  assert.match(source, /Evidence-only response: use the cited source links/);
  assert.match(source, /No answer was generated/);
});

test("Guide outage response describes retrieval without claiming verification", () => {
  const payload = guideRetrievalUnavailableResponse();
  assert.match(
    payload.answer,
    /portfolio retrieval is temporarily unavailable/i,
  );
  assert.doesNotMatch(payload.answer, /verified/i);
  assert.equal(payload.aiStatus, "unavailable");
  assert.match(payload.notice, /No local retrieval fallback/);
  assert.deepEqual(
    payload.citations.map(({ title }) => title),
    ["Resume", "Projects", "Experience"],
  );
});

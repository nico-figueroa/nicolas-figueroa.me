import assert from "node:assert/strict";
import { test } from "node:test";
import { generateGroundedAnswer, retrieveEvidence } from "../src/server/knowledge.mjs";
import { resetOpenAICreditsCircuit } from "../src/server/openai-credits.mjs";

test("legacy provider helpers use the same default-off operator gate without live calls", async (t) => {
  const names = ["OPENAI_CALLS_ENABLED", "OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED",
    "OPENAI_FREE_CREDITS_ONLY", "OPENAI_MODEL", "OPENAI_EMBEDDING_MODEL"];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  resetOpenAICreditsCircuit();
  t.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetOpenAICreditsCircuit();
  });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    if (url.endsWith("/embeddings")) {
      return Response.json({ data: [{ embedding: Array(1536).fill(1) }] });
    }
    return Response.json({ output_text: JSON.stringify({
      answer: "The project is documented.", used_sources: ["one"], suggested_questions: [],
    }) });
  });
  const evidence = [{ id: "one", title: "Projects", source: "/projects/", text: "Public evidence." }];
  assert.equal((await retrieveEvidence("Python", "synthetic")).searchMode, "lexical");
  await assert.rejects(() => generateGroundedAnswer("Question", evidence, "synthetic", "embeddings"));
  assert.equal(calls.length, 0);
  process.env.OPENAI_CALLS_ENABLED = "true";
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "true";
  assert.equal((await retrieveEvidence("Python", "synthetic")).searchMode, "embeddings");
  assert.equal((await generateGroundedAnswer("Question", evidence, "synthetic", "embeddings")).aiStatus, "generated");
  assert.deepEqual(calls.map((url) => new URL(url).pathname), ["/v1/embeddings", "/v1/responses"]);
});

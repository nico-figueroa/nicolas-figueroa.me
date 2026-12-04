import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  buildGuideSeedMigration,
  prepareGuideRows,
  GUIDE_SOURCE_REVISION,
} from "../scripts/load-guide-vectors.mjs";
import {
  embedGuideQuestion,
  guideContentHash,
  guideProvenanceValid,
  guideStateStamp,
  retrieveGuideVectors,
} from "../src/server/guide-sql.mjs";
import { resetOpenAICreditsCircuit } from "../src/server/openai-credits.mjs";

const vector = Array.from({ length: 1536 }, (_, index) =>
  index === 0 ? 1 : 0,
);

test("state stamps require a valid singleton generation and policy version", async () => {
  let rows = [{ CorpusGeneration: "9007199254740993", PolicyVersion: 2 }];
  const getClient = async () => ({ sql: async () => rows });
  assert.equal(await guideStateStamp({ getClient }), "9007199254740993:2");
  for (const invalid of [
    [],
    [{}],
    [{ CorpusGeneration: "01", PolicyVersion: 1 }],
    [{ CorpusGeneration: "1", PolicyVersion: 0 }],
    [rows[0], rows[0]],
  ]) {
    rows = invalid;
    await assert.rejects(() => guideStateStamp({ getClient }));
  }
});

function row(id, distance) {
  const text = `Public evidence ${id}`;
  const embedding =
    distance === 0.1
      ? vector
      : Array.from({ length: 1536 }, (_, index) => (index === 1 ? 1 : 0));
  return {
    ContentId: id,
    Title: id,
    SourceUri: "/projects/",
    ChunkText: text,
    ContentSha256: guideContentHash(text),
    SourceRevision: GUIDE_SOURCE_REVISION,
    EmbeddingModel: "text-embedding-3-small",
    EmbeddingDimension: 1536,
    Embedding: embedding,
  };
}

test("reviewed corpus artifacts contain 165 valid vectors and generate one replacement migration", async () => {
  const rows = await prepareGuideRows();
  assert.equal(rows.length, 165);
  assert.ok(
    rows.every(
      (item) =>
        item.vector.length === 1536 &&
        item.hash === guideContentHash(item.text),
    ),
  );
  assert.ok(
    rows.some(
      (item) =>
        item.source === "/contact/" &&
        item.text.includes("nico.figueroa.hidalgo@outlook.com"),
    ),
  );
  const migration = await buildGuideSeedMigration();
  assert.equal((migration.match(/\n\),?\n?/g) || []).length > 165, true);
  assert.match(migration, /DELETE FROM guide_vector_content;/);
  assert.match(migration, /INSERT INTO guide_vector_content/);
  assert.doesNotMatch(migration, /CREATE TABLE|UPDATE guide_adaptation/i);
});

test("embedding requires operator opt-in and validates model and dimensions", async (t) => {
  const names = [
    "OPENAI_FREE_CREDITS_ONLY",
    "OPENAI_EMBEDDING_MODEL",
    "OPENAI_CALLS_ENABLED",
    "OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED",
  ];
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
  await assert.rejects(() =>
    embedGuideQuestion("question", "synthetic", async () =>
      assert.fail("disabled"),
    ),
  );
  process.env.OPENAI_FREE_CREDITS_ONLY = "true";
  await assert.rejects(() =>
    embedGuideQuestion("question", "synthetic", async () =>
      assert.fail("disabled"),
    ),
  );
  process.env.OPENAI_CALLS_ENABLED = "true";
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "true";
  const fakeFetch = async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/embeddings");
    assert.equal(JSON.parse(options.body).model, "text-embedding-3-small");
    return Response.json({
      model: "text-embedding-3-small",
      data: [{ embedding: vector }],
    });
  };
  assert.deepEqual(
    await embedGuideQuestion("question", "synthetic", fakeFetch),
    vector,
  );
});

test("Postgres retrieval computes exact cosine distance and ranks source records", async () => {
  const rows = [row("second", 0.4), row("first", 0.1)];
  let calls = 0;
  const queries = [];
  const getClient = async () => ({
    sql: async (strings, ...values) => {
      calls += 1;
      queries.push({ text: strings.join("?"), values });
      return calls === 1
        ? rows
        : [
            {
              ContentId: "first",
              Title: "first",
              SourceUri: "/projects/",
              ChunkText: "Public evidence first",
              Distance: 0,
            },
            {
              ContentId: "second",
              Title: "second",
              SourceUri: "/projects/",
              ChunkText: "Public evidence second",
              Distance: 1,
            },
          ];
    },
  });
  const result = await retrieveGuideVectors(vector, { getClient, limit: 2 });
  assert.deepEqual(
    result.map((item) => item.id),
    ["first", "second"],
  );
  assert.deepEqual(
    result.map((item) => item.distance),
    [0, 1],
  );
  assert.match(queries[1].text, /UNNEST\(corpus\.embedding\)/);
  assert.match(queries[1].text, /jsonb_array_elements_text/);
  assert.match(queries[1].text, /LIMIT \?/);
  assert.equal(queries[1].values.at(-1), 2);
});

test("empty and invalid Postgres corpus rows fail closed", async () => {
  for (const rows of [
    [],
    [{ ...row("a", 0.1), ContentSha256: "wrong" }],
    [{ ...row("a", 0.1), SourceUri: "javascript:alert(1)" }],
    [{ ...row("a", 0.1), ChunkText: "x".repeat(12_001) }],
    [{ ...row("a", 0.1), Embedding: [1] }],
  ]) {
    await assert.rejects(() =>
      retrieveGuideVectors(vector, {
        getClient: async () => ({ sql: async () => rows }),
      }),
    );
  }
  await assert.rejects(() =>
    retrieveGuideVectors([1], { getClient: async () => ({}) }),
  );
});

test("Guide runtime does not import local retrieval", async () => {
  const source = await readFile(
    new URL("../functions/ai-guide.mjs", import.meta.url),
    "utf8",
  );
  const sqlSource = await readFile(
    new URL("../src/server/guide-sql.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source + sqlSource, /from ["'][^"']*knowledge\.mjs/);
});

test("provenance validation accepts compatible corpus changes and rejects tampering", () => {
  const original = row("a", 0.1);
  const added = row("b", 0.2);
  assert.equal(guideProvenanceValid([original, added]), true);
  assert.equal(guideProvenanceValid([original, original]), false);
  assert.equal(
    guideProvenanceValid([{ ...original, ContentSha256: "0".repeat(64) }]),
    false,
  );
});

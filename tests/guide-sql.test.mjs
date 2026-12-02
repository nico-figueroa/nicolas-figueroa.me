import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { loadGuideVectors, prepareGuideRows, GUIDE_SOURCE_REVISION } from "../scripts/load-guide-vectors.mjs";
import { embedGuideQuestion, guideContentHash, guideProvenanceValid, guideStateStamp, retrieveGuideVectors } from "../src/server/guide-sql.mjs";
import { resetOpenAICreditsCircuit } from "../src/server/openai-credits.mjs";

const vector = Array.from({ length: 1536 }, (_, index) => index === 0 ? 1 : 0);

test("state stamps require a valid singleton generation and policy version", async () => {
  let rows = [{ CorpusGeneration: "9007199254740993", PolicyVersion: 2 }];
  const getPool = async () => ({ request: () => ({ async query() { return { recordset: rows }; } }) });
  assert.equal(await guideStateStamp({ getPool }), "9007199254740993:2");
  for (const invalid of [[], [{}], [{ CorpusGeneration: "01", PolicyVersion: 1 }],
    [{ CorpusGeneration: "1", PolicyVersion: 0 }], [rows[0], rows[0]]]) {
    rows = invalid;
    await assert.rejects(() => guideStateStamp({ getPool }));
  }
});

function row(id, distance) {
  const text = `Public evidence ${id}`;
  return { ContentId: id, Title: id, SourceUri: "/projects/", ChunkText: text,
    ContentSha256: guideContentHash(text), SourceRevision: GUIDE_SOURCE_REVISION,
    EmbeddingModel: "text-embedding-3-small", EmbeddingDimension: 1536, Distance: distance };
}

test("the real corpus artifacts contain 85 real vectors with matching shape", async () => {
  const rows = await prepareGuideRows();
  assert.equal(rows.length, 85);
  assert.ok(rows.every((item) => item.vector.length === 1536 && item.hash === guideContentHash(item.text)));
});

test("embedding requires operator opt-in and validates provider model and dimensions", async (t) => {
  const names = ["OPENAI_FREE_CREDITS_ONLY", "OPENAI_EMBEDDING_MODEL", "OPENAI_CALLS_ENABLED",
    "OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED"];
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
  await assert.rejects(() => embedGuideQuestion("question", "synthetic", async () => assert.fail("disabled")));
  process.env.OPENAI_FREE_CREDITS_ONLY = "true";
  await assert.rejects(() => embedGuideQuestion("question", "synthetic", async () => assert.fail("disabled")));
  process.env.OPENAI_CALLS_ENABLED = "true";
  process.env.OPENAI_PROVIDER_USD_50_MONTHLY_LIMIT_CONFIRMED = "true";
  const fakeFetch = async (url, options) => {
    assert.equal(url, "https://api.openai.com/v1/embeddings");
    assert.equal(JSON.parse(options.body).model, "text-embedding-3-small");
    return Response.json({ model: "text-embedding-3-small", data: [{ embedding: vector }] });
  };
  assert.deepEqual(await embedGuideQuestion("question", "synthetic", fakeFetch), vector);
  await assert.rejects(() => embedGuideQuestion("question", "synthetic", async () =>
    Response.json({ model: "wrong", data: [{ embedding: vector }] })));
});

test("prepared import inserts only real vectors using parameters and refuses a nonempty table", async () => {
  const statements = [];
  let count = 0;
  class Request {
    constructor() { this.values = {}; }
    input(name, type, value) { this.values[name] = value; return this; }
    async query(statement) {
      statements.push({ statement, values: this.values });
      return { recordset: [{ Total: count }] };
    }
  }
  class Transaction {
    async begin() {}
    async commit() {}
    async rollback() {}
  }
  const driver = { Request, Transaction, NVarChar: (n) => n, Char: (n) => n, MAX: -1,
    Int: "int", ISOLATION_LEVEL: { SERIALIZABLE: "serializable" } };
  assert.equal(await loadGuideVectors({ driver, getPool: async () => ({}) }), 85);
  assert.equal(statements.filter(({ statement }) => /INSERT INTO/.test(statement)).length, 85);
  assert.match(statements[1].statement, /CAST\(@vector AS VECTOR\(1536\)\)/);
  assert.equal(JSON.parse(statements[1].values.vector).length, 1536);
  count = 1;
  const before = statements.length;
  await assert.rejects(() => loadGuideVectors({ driver, getPool: async () => ({}) }));
  assert.equal(statements.length, before + 1);
});

test("exact SQL retrieval parameterizes the vector and returns ranked source records", async () => {
  const values = {};
  let statement;
  const request = {
    input(name, type, value) { values[name] = value; return this; },
    async query(query) { statement = query; const rows = [row("second", 0.4), row("first", 0.1)]; return { recordset: rows, recordsets: [rows, rows] }; },
  };
  const driver = { NVarChar: (n) => n, MAX: -1, Int: "int" };
  const result = await retrieveGuideVectors(vector, { driver, getPool: async () => ({ request: () => request }) });
  assert.deepEqual(result.map((item) => item.id), ["first", "second"]);
  assert.deepEqual(JSON.parse(values.embedding), vector);
  assert.equal(values.limit, 5);
  assert.match(statement, /VECTOR_DISTANCE\('cosine'/);
  assert.match(statement, /CAST\(@embedding AS VECTOR\(1536\)\)/);
  assert.doesNotMatch(statement, /VECTOR_SEARCH|CREATE VECTOR INDEX/);
});

test("empty, failed, stale and invalid-source retrieval fail closed", async () => {
  const driver = { NVarChar: (n) => n, MAX: -1, Int: "int" };
  for (const records of [[], [{ ...row("a", 0.1), ContentSha256: "wrong" }],
    [{ ...row("a", 0.1), SourceUri: "javascript:alert(1)" }],
    [{ ...row("a", 0.1), SourceUri: "https://user:password@example.com/" }],
    [{ ...row("a", 0.1), SourceUri: "https://example.com/\n" }],
    [{ ...row("a", 0.1), SourceUri: "https://example.com\\attacker.example/" }],
    [{ ...row("a", 0.1), ChunkText: "x".repeat(12_001) }]]) {
    const request = { input() { return this; }, async query() { return { recordset: records, recordsets: [records, records] }; } };
    await assert.rejects(() => retrieveGuideVectors(vector, { driver, getPool: async () => ({ request: () => request }) }));
  }
  await assert.rejects(() => retrieveGuideVectors(vector, { driver, getPool: async () => { throw new Error("SQL"); } }));
  await assert.rejects(() => retrieveGuideVectors([1], { driver }));
});

test("Guide runtime does not import the local retrieval module", async () => {
  const source = await readFile(new URL("../functions/ai-guide.mjs", import.meta.url), "utf8");
  const sqlSource = await readFile(new URL("../src/server/guide-sql.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source + sqlSource, /from ["'][^"']*knowledge\.mjs/);
});

test("compatible additions, deletions, edits and reversions do not rely on a fixed manifest", () => {
  const original = row("a", 0.1);
  const added = row("b", 0.2);
  const edited = { ...original, ChunkText: "updated", ContentSha256: guideContentHash("updated"),
    SourceRevision: "a".repeat(64) };
  for (const rows of [[original], [original, added], [edited, added], [edited], [original]]) {
    assert.equal(guideProvenanceValid(rows), true);
  }
  for (const invalid of [{ ...edited, ContentSha256: "0".repeat(64) },
    { ...edited, EmbeddingModel: "other" }, { ...edited, EmbeddingDimension: 1 },
    { ...edited, SourceUri: "javascript:alert(1)" }, { ...edited, Title: "" },
    { ...edited, SourceRevision: "bad" }]) assert.equal(guideProvenanceValid([invalid]), false);
  assert.equal(guideProvenanceValid([]), false);
  assert.equal(guideProvenanceValid([original, original]), false);
});

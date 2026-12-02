// Explicit offline-prepared import helper. Never runs on import; invoking it
// requires a separate authorized SQL activation step.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeSqlPool, getSqlPool, sql } from "../src/server/sql.mjs";
import { GUIDE_DIMENSIONS, GUIDE_EMBEDDING_MODEL,
  guideContentHash, validGuideVector } from "../src/server/guide-sql.mjs";

// Reviewed one-time import artifact, not a runtime corpus allowlist.
export const GUIDE_SOURCE_REVISION = "b570e3579095dd66e280eeec0232a76bba160567287d18d5938a25cf99b96b5a";

export async function prepareGuideRows() {
  const [corpusBytes, metadataBytes, embeddingBytes] = await Promise.all([
    readFile(new URL("../data/corpus.json", import.meta.url)),
    readFile(new URL("../data/metadata.json", import.meta.url)),
    readFile(new URL("../data/embeddings.json", import.meta.url)),
  ]);
  if (createHash("sha256").update(corpusBytes).digest("hex") !== GUIDE_SOURCE_REVISION) {
    throw new Error("Corpus revision differs from the reviewed snapshot.");
  }
  if (createHash("sha256").update(metadataBytes).digest("hex")
      !== "7154e6bf11bee904cbff2f940aec31018519e082a0743967686152da1ac9251c"
    || createHash("sha256").update(embeddingBytes).digest("hex")
      !== "b7a0c8a1add25ab2d9346b794b1a5861267fd32ce2750065ccbc1c26a3e3980a") {
    throw new Error("Corpus metadata or embedding artifact differs from the reviewed snapshot.");
  }
  const corpus = JSON.parse(corpusBytes);
  const metadata = JSON.parse(metadataBytes);
  const embeddings = JSON.parse(embeddingBytes);
  if (!Array.isArray(corpus) || !Array.isArray(metadata) || !Array.isArray(embeddings.embeddings)
    || embeddings.model !== GUIDE_EMBEDDING_MODEL
    || corpus.length !== metadata.length || corpus.length !== embeddings.embeddings.length) {
    throw new Error("Corpus artifacts are inconsistent.");
  }
  const byId = (items) => new Map(items.map((item) => [item.id, item]));
  const metadataById = byId(metadata);
  const embeddingsById = byId(embeddings.embeddings);
  if (!corpus.length || byId(corpus).size !== corpus.length
    || metadataById.size !== metadata.length || embeddingsById.size !== embeddings.embeddings.length) {
    throw new Error("Corpus identifiers are invalid.");
  }
  return corpus.map((item) => {
    const meta = metadataById.get(item.id);
    const embedding = embeddingsById.get(item.id);
    if (typeof item.id !== "string" || !item.id || item.id.length > 160
      || typeof item.text !== "string" || !item.text
      || typeof meta?.title !== "string" || !meta.title || meta.title.length > 300
      || typeof meta?.source !== "string" || !meta.source || meta.source.length > 500
      || !validGuideVector(embedding?.vector)) {
      throw new Error("Invalid corpus artifact.");
    }
    return { ...item, title: meta.title, source: meta.source, vector: embedding.vector,
      hash: guideContentHash(item.text) };
  });
}

export async function loadGuideVectors({ getPool = getSqlPool, driver = sql } = {}) {
  const rows = await prepareGuideRows();
  const transaction = new driver.Transaction(await getPool());
  await transaction.begin(driver.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const check = await new driver.Request(transaction).query(
      "SELECT COUNT_BIG(*) AS Total FROM dbo.GuideVectorContent WITH (UPDLOCK, HOLDLOCK);",
    );
    if (Number(check.recordset[0]?.Total) !== 0) throw new Error("Guide vector table must be empty.");
    for (const row of rows) {
      const request = new driver.Request(transaction);
      request.input("id", driver.NVarChar(160), row.id);
      request.input("title", driver.NVarChar(300), row.title);
      request.input("source", driver.NVarChar(500), row.source);
      request.input("text", driver.NVarChar(driver.MAX), row.text);
      request.input("hash", driver.Char(64), row.hash);
      request.input("revision", driver.Char(64), GUIDE_SOURCE_REVISION);
      request.input("model", driver.NVarChar(100), GUIDE_EMBEDDING_MODEL);
      request.input("dimension", driver.Int, GUIDE_DIMENSIONS);
      request.input("vector", driver.NVarChar(driver.MAX), JSON.stringify(row.vector));
      await request.query(`
        INSERT INTO dbo.GuideVectorContent
          (ContentId, Title, SourceUri, ChunkText, ContentSha256, SourceRevision,
           EmbeddingModel, EmbeddingDimension, Embedding)
        VALUES (@id, @title, @source, @text, @hash, @revision, @model, @dimension,
                CAST(@vector AS VECTOR(1536)));
      `);
    }

    await transaction.commit();
    return rows.length;
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

async function main(args) {
  if (args.length === 1 && args[0] === "--check") {
    const rows = await prepareGuideRows();
    console.log(`Reviewed vector artifacts: ${rows.length} rows; no SQL connection made.`);
    return;
  }
  if (args.length !== 2 || args[0] !== "--load" || args[1] !== "--confirm-empty-guide-table") {
    throw new Error("Invalid invocation.");
  }
  try {
    const count = await loadGuideVectors();
    console.log(`Loaded ${count} reviewed vector rows.`);
  } finally {
    await closeSqlPool();
  }
}

const entryPath = process.argv[1] && resolve(process.argv[1]);
const modulePath = fileURLToPath(import.meta.url);
if (entryPath && (process.platform === "win32"
  ? entryPath.toLowerCase() === modulePath.toLowerCase() : entryPath === modulePath)) {
  main(process.argv.slice(2)).catch(() => {
    console.error("Vector operation failed or was not confirmed. Inspect authoritative SQL state before retrying.");
    process.exitCode = 1;
  });
}

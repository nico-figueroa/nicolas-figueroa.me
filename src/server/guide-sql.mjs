// This module provides functions for handling guide content, embeddings, and SQL retrieval operations.
import { createHash } from "node:crypto";
import { getSqlPool, sql } from "./sql.mjs";
import { openAIEnabled, stopOpenAIForProcess } from "./openai-credits.mjs";
import { safeGuideSourceUrl } from "../scripts/guide-links.mjs";

export const GUIDE_EMBEDDING_MODEL = "text-embedding-3-small";
export const GUIDE_DIMENSIONS = 1536;
export const GUIDE_EXCERPT_LENGTH = 3_000;
// Validates that the provided vector is a proper guide embedding with the expected dimensions and numeric values
// Returns true if the vector is valid, false otherwise
export function validGuideVector(vector) {
  return Array.isArray(vector) && vector.length === GUIDE_DIMENSIONS
    && vector.every((value) => typeof value === "number" && Number.isFinite(value))
    && vector.some((value) => value !== 0);
}

// Computes the SHA-256 hash of the provided guide content text
// Returns the hash as a hexadecimal string
export function guideContentHash(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// Validates the provenance of guide content rows, ensuring uniqueness, proper formatting, and integrity
// Returns true if all rows are valid, false otherwise
export function guideProvenanceValid(rows) {
  if (!Array.isArray(rows) || !rows.length) return false;
  const ids = new Set();
  for (const row of rows) {
    if (typeof row.ContentId !== "string" || !row.ContentId.trim() || row.ContentId.length > 160
      || ids.has(row.ContentId)
      || typeof row.Title !== "string" || !row.Title.trim() || row.Title.length > 300
      || typeof row.SourceUri !== "string" || row.SourceUri.length > 500 || !safeGuideSourceUrl(row.SourceUri)
      || typeof row.ChunkText !== "string" || !row.ChunkText.trim() || row.ChunkText.length > 12_000
      || row.EmbeddingModel !== GUIDE_EMBEDDING_MODEL || row.EmbeddingDimension !== GUIDE_DIMENSIONS
      || !/^[a-f0-9]{64}$/.test(row.SourceRevision || "")
      || row.ContentSha256 !== guideContentHash(row.ChunkText)) return false;
    ids.add(row.ContentId);
  }
  return true;
}

// Embeds a guide question using the OpenAI embedding model
// Returns the resulting embedding vector as an array of numbers
export async function embedGuideQuestion(question, apiKey, fetchImpl = fetch, isEnabled = openAIEnabled) {
  if (!apiKey || !isEnabled()
    || (process.env.OPENAI_EMBEDDING_MODEL && process.env.OPENAI_EMBEDDING_MODEL !== GUIDE_EMBEDDING_MODEL)) {
    throw new Error("Embedding service is disabled.");
  }
  const response = await fetchImpl("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: GUIDE_EMBEDDING_MODEL, input: question, encoding_format: "float" }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    stopOpenAIForProcess(response.status);
    throw new Error("Embedding service is unavailable.");
  }
  const payload = await response.json();
  const vector = payload?.data?.[0]?.embedding;
  if (payload.model !== GUIDE_EMBEDDING_MODEL || !validGuideVector(vector)) {
    throw new Error("Embedding model or dimensions do not match.");
  }
  return vector;
}
// Retrieves the current committed state of the guide, including corpus generation and policy version
// Returns a string in the format "CorpusGeneration:PolicyVersion"
// Committed, monotonic stamps bracket all retrieval reads and provider work.
export async function guideStateStamp({ getPool = getSqlPool } = {}) {
  const result = await (await getPool()).request().query(`
    SELECT CONVERT(varchar(20), CorpusGeneration) AS CorpusGeneration, PolicyVersion
      FROM dbo.GuideAdaptation WHERE Id = 1;
  `);
  const row = result.recordset?.[0];
  if (result.recordset?.length !== 1 || !/^(0|[1-9][0-9]{0,18})$/.test(row?.CorpusGeneration || "")
    || !Number.isSafeInteger(row.PolicyVersion) || row.PolicyVersion < 1) {
    throw new Error("Guide state is unavailable.");
  }
  return `${row.CorpusGeneration}:${row.PolicyVersion}`;
}

// Retrieves guide vectors similar to the provided query vector, limited by the specified number of results
// Validates the query vector and limit before performing the SQL retrieval
// Returns an array of guide content rows with id, title, source, text, and distance
export async function retrieveGuideVectors(vector, { getPool = getSqlPool, driver = sql, limit = 5 } = {}) {
  if (!validGuideVector(vector) || !Number.isInteger(limit) || limit < 1 || limit > 10) {
    throw new TypeError("Invalid vector query.");
  }
  const pool = await getPool();
  const request = pool.request();
  request.input("embedding", driver.NVarChar(driver.MAX), JSON.stringify(vector));
  request.input("limit", driver.Int, limit);
  // Exact scan deliberately avoids ANN indexes, which require >=100 real rows.
  const result = await request.query(`
    SELECT TOP (@limit) ContentId, Title, SourceUri, ChunkText, ContentSha256,
           SourceRevision, EmbeddingModel, EmbeddingDimension,
           VECTOR_DISTANCE('cosine', Embedding, CAST(@embedding AS VECTOR(1536))) AS Distance
      FROM dbo.GuideVectorContent
     ORDER BY Distance ASC, ContentId ASC;
    SELECT ContentId, Title, SourceUri, ChunkText, ContentSha256,
           SourceRevision, EmbeddingModel, EmbeddingDimension
      FROM dbo.GuideVectorContent;
  `);
  if (!guideProvenanceValid(result.recordsets?.[1])) throw new Error("Invalid retrieval corpus.");
  if (!Array.isArray(result.recordset) || !result.recordset.length) throw new Error("No retrieval evidence.");
  const rows = result.recordset.map((row) => {
    if (typeof row.ContentId !== "string" || !row.ContentId
      || row.ContentId.length > 160
      || typeof row.Title !== "string" || !row.Title
      || row.Title.length > 300
      || typeof row.ChunkText !== "string" || !row.ChunkText
      || row.ChunkText.length > 12_000
      || typeof row.SourceUri !== "string" || row.SourceUri.length > 500
      || !safeGuideSourceUrl(row.SourceUri)
      || row.EmbeddingModel !== GUIDE_EMBEDDING_MODEL || row.EmbeddingDimension !== GUIDE_DIMENSIONS
      || !/^[a-f0-9]{64}$/.test(row.SourceRevision || "")
      || guideContentHash(row.ChunkText) !== row.ContentSha256
      || !Number.isFinite(row.Distance) || row.Distance < 0 || row.Distance >= 1) {
      throw new Error("Invalid retrieval evidence.");
    }
    return { id: row.ContentId, title: row.Title, source: row.SourceUri, text: row.ChunkText, distance: row.Distance };
  });
  return rows.sort((a, b) => a.distance - b.distance || a.id.localeCompare(b.id));
}

// Formats the guide evidence response for the client, including answer excerpt, supporting evidence, citations, and metadata
// Expects an array of evidence items with id, title, source, text, and distance
// Returns an object suitable for API response with structured fields
export function guideEvidenceResponse(evidence) {
  if (!Array.isArray(evidence) || !evidence.length) throw new Error("No retrieval evidence.");
  const sources = [...new Map(evidence.map((item) => [item.source, { title: item.title, url: item.source }])).values()];
  return {
    answer: evidence[0].text.slice(0, GUIDE_EXCERPT_LENGTH),
    supportingEvidence: evidence.map((item) => ({ id: item.id, title: item.title,
      excerpt: item.text.slice(0, GUIDE_EXCERPT_LENGTH), source: item.source })),
    citations: sources,
    sources,
    suggestedQuestions: [],
    searchMode: "azure-sql-exact",
    aiStatus: "evidence-only",
    notice: "Showing source excerpts retrieved from the portfolio corpus.",
  };
}

import { createHash } from "node:crypto";
import { getDatabaseClient } from "./sql.mjs";
import { openAIEnabled, stopOpenAIForProcess } from "./openai-credits.mjs";
import { safeGuideSourceUrl } from "../scripts/guide-links.mjs";

export const GUIDE_EMBEDDING_MODEL = "text-embedding-3-small";
export const GUIDE_DIMENSIONS = 1536;
export const GUIDE_EXCERPT_LENGTH = 3_000;

export function validGuideVector(vector) {
  return (
    Array.isArray(vector) &&
    vector.length === GUIDE_DIMENSIONS &&
    vector.every(
      (value) => typeof value === "number" && Number.isFinite(value),
    ) &&
    vector.some((value) => value !== 0)
  );
}

export function guideContentHash(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function guideProvenanceValid(rows) {
  if (!Array.isArray(rows) || !rows.length) return false;
  const ids = new Set();
  for (const row of rows) {
    if (
      typeof row.ContentId !== "string" ||
      !row.ContentId.trim() ||
      row.ContentId.length > 160 ||
      ids.has(row.ContentId) ||
      typeof row.Title !== "string" ||
      !row.Title.trim() ||
      row.Title.length > 300 ||
      typeof row.SourceUri !== "string" ||
      row.SourceUri.length > 500 ||
      !safeGuideSourceUrl(row.SourceUri) ||
      typeof row.ChunkText !== "string" ||
      !row.ChunkText.trim() ||
      row.ChunkText.length > 12_000 ||
      row.EmbeddingModel !== GUIDE_EMBEDDING_MODEL ||
      row.EmbeddingDimension !== GUIDE_DIMENSIONS ||
      !/^[a-f0-9]{64}$/.test(row.SourceRevision || "") ||
      row.ContentSha256 !== guideContentHash(row.ChunkText) ||
      ("Embedding" in row && !validGuideVector(row.Embedding))
    )
      return false;
    ids.add(row.ContentId);
  }
  return true;
}

export async function embedGuideQuestion(
  question,
  apiKey,
  fetchImpl = fetch,
  isEnabled = openAIEnabled,
) {
  if (
    !apiKey ||
    !isEnabled() ||
    (process.env.OPENAI_EMBEDDING_MODEL &&
      process.env.OPENAI_EMBEDDING_MODEL !== GUIDE_EMBEDDING_MODEL)
  ) {
    throw new Error("Embedding service is disabled.");
  }
  const response = await fetchImpl("https://api.openai.com/v1/embeddings", {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: GUIDE_EMBEDDING_MODEL,
      input: question,
      encoding_format: "float",
    }),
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

export async function guideStateStamp({ getClient = getDatabaseClient } = {}) {
  const database = await getClient();
  const rows = await database.sql`
    SELECT corpus_generation::text AS "CorpusGeneration",
           policy_version AS "PolicyVersion"
      FROM guide_adaptation
     WHERE id = 1
  `;
  const row = rows[0];
  if (
    rows.length !== 1 ||
    !/^(0|[1-9][0-9]{0,18})$/.test(row?.CorpusGeneration || "") ||
    !Number.isSafeInteger(row.PolicyVersion) ||
    row.PolicyVersion < 1
  ) {
    throw new Error("Guide state is unavailable.");
  }
  return `${row.CorpusGeneration}:${row.PolicyVersion}`;
}

export async function retrieveGuideVectors(
  vector,
  { getClient = getDatabaseClient, limit = 5 } = {},
) {
  if (
    !validGuideVector(vector) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 10
  ) {
    throw new TypeError("Invalid vector query.");
  }
  const database = await getClient();
  const rows = await database.sql`
    SELECT content_id AS "ContentId",
           title AS "Title",
           source_uri AS "SourceUri",
           chunk_text AS "ChunkText",
           content_sha256 AS "ContentSha256",
           source_revision AS "SourceRevision",
           embedding_model AS "EmbeddingModel",
           embedding_dimension AS "EmbeddingDimension"
      FROM guide_vector_content
  `;
  if (!guideProvenanceValid(rows)) throw new Error("Invalid retrieval corpus.");
  const evidence = await database.sql`
    WITH query_vector AS (
      SELECT ARRAY(
        SELECT element::double precision
          FROM jsonb_array_elements_text(${JSON.stringify(vector)}::jsonb)
            AS expanded(element)
      ) AS elements
    ),
    ranked AS (
      SELECT corpus.content_id AS "ContentId",
             corpus.title AS "Title",
             corpus.source_uri AS "SourceUri",
             corpus.chunk_text AS "ChunkText",
             score.distance AS "Distance"
        FROM guide_vector_content AS corpus
        CROSS JOIN query_vector AS query
        CROSS JOIN LATERAL (
          SELECT CASE
            WHEN SUM(document.element * document.element) <= 0
              OR SUM(query_element.element * query_element.element) <= 0
              THEN NULL
            ELSE GREATEST(
              0.0,
              LEAST(
                2.0,
                1 - SUM(document.element * query_element.element)
                  / (
                    SQRT(SUM(document.element * document.element))
                      * SQRT(SUM(query_element.element * query_element.element))
                  )
              )
            )
          END AS distance
            FROM UNNEST(corpus.embedding) WITH ORDINALITY
              AS document(element, position)
            JOIN UNNEST(query.elements) WITH ORDINALITY
              AS query_element(element, position)
              USING (position)
        ) AS score
    )
    SELECT "ContentId",
           "Title",
           "SourceUri",
           "ChunkText",
           "Distance"
      FROM ranked
     WHERE "Distance" BETWEEN 0 AND 2
     ORDER BY "Distance" ASC, "ContentId" ASC
     LIMIT ${limit}
  `;
  const ranked = evidence.map((row) => {
    const distance = Number(row.Distance);
    if (
      typeof row.ContentId !== "string" ||
      !row.ContentId ||
      typeof row.Title !== "string" ||
      !row.Title ||
      typeof row.SourceUri !== "string" ||
      !safeGuideSourceUrl(row.SourceUri) ||
      typeof row.ChunkText !== "string" ||
      !row.ChunkText ||
      !Number.isFinite(distance) ||
      distance < 0 ||
      distance > 2
    ) {
      throw new Error("Invalid retrieval evidence.");
    }
    return {
      id: row.ContentId,
      title: row.Title,
      source: row.SourceUri,
      text: row.ChunkText,
      distance,
    };
  });
  if (!ranked.length) throw new Error("No retrieval evidence.");
  return ranked.slice(0, limit);
}

export function guideEvidenceResponse(evidence) {
  if (!Array.isArray(evidence) || !evidence.length)
    throw new Error("No retrieval evidence.");
  const sources = [
    ...new Map(
      evidence.map((item) => [
        item.source,
        { title: item.title, url: item.source },
      ]),
    ).values(),
  ];
  return {
    answer: evidence[0].text.slice(0, GUIDE_EXCERPT_LENGTH),
    supportingEvidence: evidence.map((item) => ({
      id: item.id,
      title: item.title,
      excerpt: item.text.slice(0, GUIDE_EXCERPT_LENGTH),
      source: item.source,
    })),
    citations: sources,
    sources,
    suggestedQuestions: [],
    searchMode: "netlify-postgres-exact",
    aiStatus: "evidence-only",
    notice: "Showing source excerpts retrieved from the portfolio corpus.",
  };
}

import { readFile, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GUIDE_DIMENSIONS, GUIDE_EMBEDDING_MODEL,
  guideContentHash, validGuideVector } from "../src/server/guide-sql.mjs";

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
      || typeof item.text !== "string" || !item.text || item.text.length > 12_000
      || typeof meta?.title !== "string" || !meta.title || meta.title.length > 300
      || typeof meta?.source !== "string" || !meta.source || meta.source.length > 500
      || !validGuideVector(embedding?.vector)) {
      throw new Error("Invalid corpus artifact.");
    }
    return {
      ...item,
      title: meta.title,
      source: meta.source,
      vector: embedding.vector,
      hash: guideContentHash(item.text),
    };
  });
}

function sqlText(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

export async function buildGuideSeedMigration() {
  const rows = await prepareGuideRows();
  const values = rows.map((row) => `(
  ${sqlText(row.id)},
  ${sqlText(row.title)},
  ${sqlText(row.source)},
  ${sqlText(row.text)},
  ${sqlText(row.hash)},
  ${sqlText(GUIDE_SOURCE_REVISION)},
  ${sqlText(GUIDE_EMBEDDING_MODEL)},
  ${GUIDE_DIMENSIONS},
  ARRAY[${row.vector.join(",")}]::double precision[]
)`).join(",\n");
  return `BEGIN;

INSERT INTO guide_vector_content (
  content_id,
  title,
  source_uri,
  chunk_text,
  content_sha256,
  source_revision,
  embedding_model,
  embedding_dimension,
  embedding
) VALUES
${values};

COMMIT;
`;
}

async function main(args) {
  if (args.length === 1 && args[0] === "--check") {
    const rows = await prepareGuideRows();
    console.log(`Reviewed vector artifacts: ${rows.length} rows.`);
    return;
  }
  if (args.length !== 3 || args[0] !== "--write" || args[2] !== "--confirm-reviewed-artifacts") {
    throw new Error("Invalid invocation.");
  }
  const target = resolve(args[1]);
  try {
    await stat(target);
    throw new Error("Refusing to modify an existing migration.");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  await writeFile(target, await buildGuideSeedMigration(), "utf8");
  console.log(`Generated reviewed vector migration: ${target}`);
}

const entryPath = process.argv[1] && resolve(process.argv[1]);
const modulePath = fileURLToPath(import.meta.url);
if (entryPath && (process.platform === "win32"
  ? entryPath.toLowerCase() === modulePath.toLowerCase() : entryPath === modulePath)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : "Vector migration generation failed.");
    process.exitCode = 1;
  });
}

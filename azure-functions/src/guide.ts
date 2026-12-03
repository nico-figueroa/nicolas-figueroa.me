const CONTENT_ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,159}$/i;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 10;

// Guide evidence query parsing logic for validating and extracting query parameters
// This function ensures that the provided ID and limit conform to expected formats and constraints
export function parseEvidenceQuery(
  searchParams: URLSearchParams,
): { id?: string; limit: number } | null {
  const id = searchParams.get("id")?.trim();
  const rawLimit = searchParams.get("limit");
  if (id !== undefined && (!id || !CONTENT_ID_PATTERN.test(id))) return null;
  let limit = DEFAULT_LIMIT;
  if (rawLimit !== null) {
    if (!/^\d{1,2}$/.test(rawLimit)) return null;
    limit = Number(rawLimit);
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return null;
  return id ? { id, limit: 1 } : { limit };
}

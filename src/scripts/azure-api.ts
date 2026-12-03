// Azure API utility functions for constructing URLs and making requests to the Azure Functions endpoints
// This module defines functions for interacting with the guide evidence and health check APIs
const rawBaseUrl = import.meta.env.PUBLIC_AZURE_FUNCTION_BASE_URL;

// Constructs the full API URL for a given path, ensuring proper base URL and HTTPS usage
function apiUrl(path: string): URL {
  if (!rawBaseUrl) throw new Error("Azure API is not configured.");
  const base = new URL(rawBaseUrl);
  if (base.protocol !== "https:" || base.username || base.password) {
    throw new Error("Azure API must use an HTTPS URL without embedded credentials.");
  }
  return new URL(path.replace(/^\/+/, ""), `${base.origin}/`);
}

// Makes a GET request to the specified API path and returns the parsed JSON response
async function requestJson(path: string): Promise<unknown> {
  const response = await fetch(apiUrl(path), {
    method: "GET",
    headers: { accept: "application/json" },
    credentials: "omit",
  });
  if (!response.ok) throw new Error("Azure API request failed.");
  return response.json();
}

// Retrieves guide evidence based on the provided ID or a specified limit of recent evidence
export function getGuideEvidence(id: string | undefined, limit = 5): Promise<unknown> {
  const query = new URLSearchParams();
  if (id) query.set("id", id);
  else query.set("limit", String(limit));
  return requestJson(`api/guide/evidence?${query}`);
}

// Checks the health status of the Azure API
export function getApiHealth(): Promise<unknown> {
  return requestJson("api/health");
}

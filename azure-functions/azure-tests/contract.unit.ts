import assert from "node:assert/strict";
import test from "node:test";
import type { HttpRequest } from "@azure/functions";
import { createSqlConfiguration } from "../src/db.js";
import { parseEvidenceQuery } from "../src/guide.js";
import { allowedOrigin, allowedOrigins, corsHeaders } from "../src/http.js";

// Helper function to create a mock HTTP request for testing purposes
function request(
  url: string,
  headers: Record<string, string> = {},
  method = "GET",
): HttpRequest {
  return { method, url, headers: new Headers(headers), query: new URL(url).searchParams } as HttpRequest;
}

test("SQL configuration requires runtime credentials and keeps TLS verification enabled", () => {
  const configuration = createSqlConfiguration({
    AZURE_SQL_SERVER: "tcp:example.database.windows.net,1433",
    AZURE_SQL_DATABASE: "portfolio",
    AZURE_SQL_RUNTIME_USER: "runtime",
    AZURE_SQL_RUNTIME_PASSWORD: "synthetic",
  });
  assert.equal(configuration.server, "example.database.windows.net");
  assert.equal(configuration.options?.encrypt, true);
  assert.equal(configuration.options?.trustServerCertificate, false);
  assert.throws(() => createSqlConfiguration({
    AZURE_SQL_SERVER: "example.database.windows.net",
    AZURE_SQL_DATABASE: "portfolio",
    AZURE_SQL_RUNTIME_USER: "",
    AZURE_SQL_RUNTIME_PASSWORD: "synthetic",
  }));
});

// Test suite for verifying CORS behavior with a single allowed HTTPS origin
test("CORS accepts exactly one configured HTTPS origin", () => {
  const environment = {
    API_ALLOWED_ORIGIN: "https://portfolio.example, https://deploy-preview.example",
  };
  assert.equal(allowedOrigin(environment), "https://portfolio.example");
  assert.deepEqual(allowedOrigins(environment), [
    "https://portfolio.example",
    "https://deploy-preview.example",
  ]);
  assert.equal(corsHeaders(request("https://api.example", {
    origin: "https://portfolio.example",
  }), "GET, OPTIONS", environment)?.["access-control-allow-origin"], "https://portfolio.example");
  assert.equal(corsHeaders(request("https://api.example", {
    origin: "https://other.example",
  }), "GET, OPTIONS", environment), null);
  assert.equal(allowedOrigin({ API_ALLOWED_ORIGIN: "http://portfolio.example" }), null);
  assert.equal(allowedOrigin({ API_ALLOWED_ORIGIN: "https://portfolio.example/path" }), null);
});

// Test suite for validating guide evidence query parsing logic
test("Guide evidence query validates bounded identifiers and limits", () => {
  assert.deepEqual(parseEvidenceQuery(request("https://api.example?limit=10").query), { limit: 10 });
  assert.deepEqual(parseEvidenceQuery(request("https://api.example?id=profile-summary-000").query), {
    id: "profile-summary-000",
    limit: 1,
  });
  assert.equal(parseEvidenceQuery(request("https://api.example?limit=0").query), null);
  assert.equal(parseEvidenceQuery(request("https://api.example?limit=11").query), null);
  assert.equal(parseEvidenceQuery(request("https://api.example?id=%27%20OR%201%3D1--").query), null);
});

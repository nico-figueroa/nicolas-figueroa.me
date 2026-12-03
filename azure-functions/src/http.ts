// HTTP utility functions for Azure Functions, including CORS handling and JSON responses
import type { HttpRequest, HttpResponseInit } from "@azure/functions";

// Standard response headers for JSON responses
export const RESPONSE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
} as const;

// Determines the allowed origin for CORS based on environment configuration
export function allowedOrigin(
  environment: NodeJS.ProcessEnv = process.env,
): string | null {
  return allowedOrigins(environment)[0] ?? null;
}

export function allowedOrigins(
  environment: NodeJS.ProcessEnv = process.env,
): string[] {
  const raw = environment.API_ALLOWED_ORIGIN?.split(",") ?? [];
  const valid = raw.map((value) => value.trim()).map((value) => {
    try {
      const parsed = new URL(value);
      if (
        parsed.protocol !== "https:"
        || parsed.username
        || parsed.password
        || parsed.pathname !== "/"
        || parsed.search
        || parsed.hash
      ) return null;
      return parsed.origin;
    } catch {
      return null;
    }
  });
  return [...new Set(valid.filter((value): value is string => value !== null))];
}

// Generates CORS headers for a given request if the origin is allowed
export function corsHeaders(
  request: Pick<HttpRequest, "headers" | "method">,
  methods: string,
  environment: NodeJS.ProcessEnv = process.env,
): Record<string, string> | null {
  const expected = allowedOrigins(environment);
  const origin = request.headers.get("origin");
  if (!origin || !expected.includes(origin)) return null;
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": methods,
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "600",
    vary: "Origin",
  };
}

// Constructs a JSON HTTP response with the specified status, body, and headers
export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): HttpResponseInit {
  return {
    status,
    headers: { ...RESPONSE_HEADERS, ...headers },
    jsonBody: body,
  };
}

// Constructs a 403 response indicating the origin is not allowed
export function invalidOriginResponse(): HttpResponseInit {
  return jsonResponse(403, { error: "Origin is not allowed." });
}

// Constructs a response for CORS preflight requests
export function preflightResponse(
  request: HttpRequest,
  methods: string,
): HttpResponseInit {
  const headers = corsHeaders(request, methods, process.env);
  if (!headers) return invalidOriginResponse();
  return { status: 204, headers: { ...headers, "x-content-type-options": "nosniff" } };
}

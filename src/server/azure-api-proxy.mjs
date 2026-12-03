function functionBaseUrl(environment = process.env) {
  const raw = environment.PUBLIC_AZURE_FUNCTION_BASE_URL?.trim();
  if (!raw) throw new Error("Azure Functions backend is not configured.");
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Azure Functions backend URL is invalid.");
  }
  return url;
}

export async function postAzureFunction(path, body, origin, environment = process.env) {
  const base = functionBaseUrl(environment);
  const url = new URL(path.replace(/^\/+/, ""), `${base.origin}/`);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error("Azure Functions backend request failed.");
  return response;
}

export async function proxyAzureFunction(request, path, environment = process.env) {
  const base = functionBaseUrl(environment);
  const url = new URL(path.replace(/^\/+/, ""), `${base.origin}/`);
  const headers = new Headers();
  for (const name of ["content-type", "cookie"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const forwardedOrigin = request.headers.get("origin") || new URL(request.url).origin;
  headers.set("origin", forwardedOrigin);
  const method = request.method;
  const response = await fetch(url, {
    method,
    headers,
    body: method === "GET" || method === "HEAD" ? undefined : await request.clone().text(),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  const responseHeaders = new Headers(response.headers);
  const setCookies = response.headers.getSetCookie?.();
  if (setCookies?.length) {
    responseHeaders.delete("set-cookie");
    for (const cookie of setCookies) responseHeaders.append("set-cookie", cookie);
  }
  responseHeaders.delete("access-control-allow-origin");
  return new Response(await response.arrayBuffer(), {
    status: response.status,
    headers: responseHeaders,
  });
}

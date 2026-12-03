import ownerAuthHandler from "../src/server/owner-auth.mjs";
import { proxyAzureFunction } from "../src/server/azure-api-proxy.mjs";
import { jsonResponse } from "../src/server/http.mjs";
export { handleOwnerAuth } from "../src/server/owner-auth.mjs";

export default async function handler(request, context) {
  if (process.env.PUBLIC_AZURE_FUNCTION_BASE_URL) {
    try {
      return await proxyAzureFunction(request, "api/owner/auth");
    } catch {
      return jsonResponse({ error: "Owner sign-in is temporarily unavailable." }, 503);
    }
  }
  return ownerAuthHandler(request, context);
}

# Portfolio Azure Functions API

Minimal Azure Functions v4 TypeScript API for the Netlify frontend. It keeps Azure SQL
credentials server-side and exposes only:

- `GET /api/health`
- `GET /api/guide/evidence?id=<content-id>`
- `GET /api/guide/evidence?limit=<1-10>`

Requests from any origin other than `API_ALLOWED_ORIGIN` receive `403`. The allowed origin is
configured as an exact HTTPS origin. CORS is not authentication; these read-only endpoints are
intentionally limited to public portfolio evidence.

## Configuration

Set these Function App settings in `local.settings.json` for local work and in Azure Function App
**Configuration > Application settings** for deployment:

| Setting | Purpose |
| --- | --- |
| `AZURE_SQL_SERVER` | Azure SQL host, with optional `tcp:`/port in the local value |
| `AZURE_SQL_DATABASE` | Azure SQL database name |
| `AZURE_SQL_RUNTIME_USER` | Contained least-privilege SQL user |
| `AZURE_SQL_RUNTIME_PASSWORD` | Password for that runtime user |
| `API_ALLOWED_ORIGIN` | Comma-separated exact HTTPS origins, for example the production Netlify domain and a specific deploy-preview origin; no wildcard or path |
| `PUBLIC_AZURE_FUNCTION_BASE_URL` | Public Function App base URL used by the frontend, for example `https://app.azurewebsites.net/` |

`AZURE_SQL_RUNTIME_USER` must be the runtime user, not the migration/admin user. It needs only
database `CONNECT` and `SELECT` on `dbo.GuideVectorContent` for the sample API. Do not grant
`db_owner`, DDL, `ALTER`, corpus writes, owner-session writes, or audit writes.

The code requires TLS with certificate validation and never accepts
`TrustServerCertificate=true`.

## Local development

Requirements: Node.js 22 and Azure Functions Core Tools v4.

```powershell
Copy-Item local.settings.example.json local.settings.json
# Fill the settings without committing local.settings.json.
npm install
npm run build
npm test
npm start
```

Send the configured origin with each request:

```powershell
curl.exe -i -H "Origin: https://YOUR-NETLIFY-ORIGIN" http://localhost:7071/api/health
curl.exe -i -H "Origin: https://YOUR-NETLIFY-ORIGIN" "http://localhost:7071/api/guide/evidence?id=profile-summary-000"
```

The Functions host is configured separately from the application-level CORS check. The exact
origin must be allowed in both places for deployed browser requests.

## Deployment

No Azure resources are created by this project. Deploy to an existing Node 22 Linux Function App
using the Flex Consumption plan where available.

1. Build and test from this directory:

   ```powershell
   npm ci
   npm run build
   npm test
   ```

   For full local host health, run the bundled storage emulator in a separate terminal:

   ```powershell
   npm run storage
   ```

2. Configure the Function App settings in the Azure Portal. Add only:

   - `AZURE_SQL_SERVER`
   - `AZURE_SQL_DATABASE`
   - `AZURE_SQL_RUNTIME_USER`
   - `AZURE_SQL_RUNTIME_PASSWORD`
   - `API_ALLOWED_ORIGIN`

   Keep `AZURE_SQL_RUNTIME_PASSWORD` in the secure portal setting; do not place it in a frontend
   or Netlify environment exposed to builds.

3. Restrict Function App CORS to the same single origin:

   ```powershell
   az functionapp cors add `
     --resource-group <RESOURCE-GROUP> `
     --name <FUNCTION-APP-NAME> `
     --allowed-origins "https://YOUR-NETLIFY-ORIGIN"
   ```

   Remove any unused wildcard origin:

   ```powershell
   az functionapp cors remove `
     --resource-group <RESOURCE-GROUP> `
     --name <FUNCTION-APP-NAME> `
     --allowed-origins "*"
   ```

4. Confirm Azure SQL networking permits the Function App path. This sample assumes
   **Allow Azure services and resources to access this server** is enabled. This allows many
   Azure-hosted services, so it is not an identity or data-access control. SQL authentication and
   the object grants above remain mandatory.

5. Publish the Function App:

   ```powershell
   func azure functionapp publish <FUNCTION-APP-NAME> --typescript
   ```

6. Set `PUBLIC_AZURE_FUNCTION_BASE_URL` in Netlify to the deployed HTTPS Function App origin.
   It is intentionally public and may reach the browser. Never set SQL usernames, passwords, or
   application secrets with a `PUBLIC_` prefix.

7. Verify:

   ```powershell
   curl.exe -i -H "Origin: https://YOUR-NETLIFY-ORIGIN" `
     "https://<FUNCTION-APP-NAME>.azurewebsites.net/api/health"
   ```

   A 200 response confirms the Function-to-SQL path. A 403 usually means the request or Function
   App CORS origin does not match `API_ALLOWED_ORIGIN`; a 503 means configuration or database
   connectivity needs investigation.

## Error and query behavior

- Values are validated before SQL is called.
- SQL values use bound `mssql` parameters.
- Responses contain sanitized errors and never return database exception details.
- The client module at `../src/scripts/azure-api.ts` sends no credentials and exposes only the
  public Function base URL.

# LinkedIn Post Plugin for Microsoft Copilot Cowork

A Microsoft 365 Copilot Cowork plugin that lets Cowork draft and publish LinkedIn posts on your behalf, using a Node.js MCP (Model Context Protocol) server as the backend connector.

> **Requires:** Microsoft 365 Copilot with Cowork (currently available via the [Microsoft Copilot Frontier program](https://adoption.microsoft.com/en-us/copilot/frontier-program/))

---

## What it does

Once installed, you can say things like:

- *"Post to LinkedIn about our new product launch"*
- *"Write a LinkedIn update about my talk at the conference"*
- *"Share this article on LinkedIn with a professional comment"*

Cowork will draft the post, show it to you for approval, then publish it directly to your LinkedIn profile.

---

## Why a static access token instead of OAuth

You might expect this plugin to use OAuth so each user can connect their own LinkedIn account. Unfortunately, **LinkedIn OAuth does not work reliably with Microsoft Copilot Studio or Copilot Cowork** due to two incompatibilities:

**1. Token endpoint authentication method mismatch**
LinkedIn requires OAuth client credentials (`client_id` and `client_secret`) to be sent as `POST` body parameters during the token exchange step. Copilot Studio sends them as HTTP Basic Auth in the `Authorization` header instead. LinkedIn silently rejects this, causing the connection to fail after a successful login — which is why you see "Unable to sign in" immediately after the LinkedIn login popup closes.

**2. No token refresh support**
LinkedIn does not support OAuth refresh tokens for standard (non-partner) apps. Copilot Studio's OAuth connector requires a working refresh token URL to maintain connections. LinkedIn tokens expire after 60 days with no automatic renewal path, making a persistent OAuth connection impractical.

**The solution:** The MCP server holds a pre-generated LinkedIn access token as a server-side environment variable. Copilot Studio connects to the MCP server with no authentication — the server handles all LinkedIn API calls using the stored token. When the token expires (~60 days), you regenerate it manually via the LinkedIn Developer Portal token generator and redeploy the environment variable.

This approach works reliably today. If Microsoft and LinkedIn resolve the OAuth compatibility issues in the future, the server can be updated to support per-user OAuth without changing the plugin manifest or Cowork configuration.

---

## Architecture overview

```
User → Copilot Cowork
           │
           │  GET /mcp  (SSE handshake — opens persistent event stream)
           ↓
    MCP Server (Azure App Service)
           │
           │  POST /mcp?sessionId=xxx  (JSON-RPC tool calls)
           ↓
      LinkedIn API  ←  LINKEDIN_ACCESS_TOKEN (env variable)
```

The plugin has two components:

| Component | What it does |
|-----------|-------------|
| `skills/linkedin-post/SKILL.md` | Tells Cowork when and how to use the plugin (trigger phrases, workflow, confirmation step) |
| `connector/index.js` | Node.js MCP server that exposes two tools to Cowork: `get_linkedin_profile` and `create_linkedin_post` |

---

## How Copilot Cowork connects to an MCP server (SSE transport)

This is the most important thing to understand if you're building your own Cowork MCP connector — and the part that is **not documented anywhere by Microsoft** as of this writing.

Copilot Cowork does **not** use plain HTTP POST to communicate with MCP servers. It uses the **MCP SSE (Server-Sent Events) transport**, which works as follows:

1. **Cowork opens a persistent `GET /mcp` connection** — this is a long-lived HTTP response with `Content-Type: text/event-stream`. This is the SSE channel Cowork listens on for events from the server.

2. **The server responds with an `endpoint` event** — this tells Cowork the URL it should use to POST JSON-RPC messages (tool calls, `tools/list`, `initialize`, etc.). The URL includes a unique session ID so the server can route responses back to the correct SSE stream.

3. **Cowork POSTs tool calls to `/mcp?sessionId=xxx`** — these are standard JSON-RPC 2.0 requests. The server processes them, calls LinkedIn, and writes the response back through the SSE stream associated with that session ID.

4. **A keepalive ping is sent every 25 seconds** — Azure Load Balancer enforces an idle connection timeout of 4 minutes (~230 seconds) on all App Service traffic. This is documented in the [Microsoft Azure SSE guide](https://learn.microsoft.com/en-us/azure/api-management/how-to-server-sent-events). An SSE comment line (`: ping`) counts as traffic and resets the timer, preventing the connection from being dropped during quiet periods between tool calls.

**Without the `GET /mcp` SSE endpoint, Cowork cannot discover or connect to your MCP server at all.** It will silently fail to load the tools and Cowork will behave as if the plugin has no connector.

The full GET endpoint implementation that makes this work:

```javascript
import { randomUUID } from "crypto";

// In-memory session store: sessionId → { res, keepAlive }
const sseSessions = new Map();

// Helper to write a properly formatted SSE event
function writeSseEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${data}\n\n`);
}

// GET /mcp — SSE handshake for Copilot Cowork.
// Opens a long-lived event stream and tells the client where to POST messages.
app.get("/mcp", (req, res) => {
  const sessionId = randomUUID();

  res.status(200).set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",   // Prevents nginx/Azure from buffering the stream
  });
  res.flushHeaders();

  // Tell Cowork where to POST its JSON-RPC messages for this session
  const messageUrl = `/mcp?sessionId=${sessionId}`;
  writeSseEvent(res, "endpoint", messageUrl);

  // Keep the connection alive through idle proxies (Azure App Service: 4 min default)
  const keepAlive = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, 25000);

  sseSessions.set(sessionId, { res, keepAlive });
  console.log(`SSE session opened: ${sessionId}`);

  req.on("close", () => {
    clearInterval(keepAlive);
    sseSessions.delete(sessionId);
    console.log(`SSE session closed: ${sessionId}`);
  });
});
```

The POST `/mcp` handler also needs to read `sessionId` from the query string and write JSON-RPC responses back through the matching SSE stream rather than returning them in the HTTP response body. See `connector/index.js` for the full implementation.

---

## Project structure

```
linkedin-cowork-plugin/
├── manifest.json                  ← M365 App Package manifest
├── color.png                      ← 192×192 app icon (add yours)
├── outline.png                    ← 32×32 outline icon (add yours)
├── skills/
│   └── linkedin-post/
│       └── SKILL.md               ← Skill workflow definition
└── connector/
    ├── package.json
    ├── index.js                   ← MCP connector server (Node.js)
    └── .env.example               ← Environment variable reference
```

---

## Setup

### Step 1 — Create a LinkedIn Developer App

1. Go to [https://www.linkedin.com/developers/apps](https://www.linkedin.com/developers/apps) and sign in
2. Click **Create app**
3. Fill in the required fields:
   - **App name**: anything (e.g. "Cowork LinkedIn Connector")
   - **LinkedIn Page**: associate it with your company LinkedIn page (required — create one if needed)
   - **App logo**: upload any image
4. After creating the app, go to the **Products** tab and request access to both of these products:
   - **Sign In with LinkedIn using OpenID Connect** — grants the `openid` and `profile` scopes needed to retrieve your LinkedIn person URN
   - **Share on LinkedIn** — grants the `w_member_social` scope needed to create posts
5. Both products should be approved automatically within a few minutes. Refresh the Products tab and confirm both show **Added**
6. Go to the **Auth** tab and note your **Client ID** and **Client Secret** — you'll need these in Step 2

> **Important:** Without both products approved, the access token you generate in Step 2 will not include the required scopes and posting will fail.

---

### Step 2 — Generate a LinkedIn access token

Because OAuth through Copilot Studio doesn't work (see [Why a static access token](#why-a-static-access-token-instead-of-oauth) above), you generate a token manually using LinkedIn's OAuth token generator tool.

1. Go to [https://www.linkedin.com/developers/tools/oauth](https://www.linkedin.com/developers/tools/oauth)
2. Select your app from the **Select an app** dropdown
3. Under **Select scopes**, check all three:
   - `openid`
   - `profile`
   - `w_member_social`
4. Click **Request access token**
5. A LinkedIn consent screen will open — click **Allow**
6. The page will display your access token. Click **Copy token** and save it somewhere safe.

> **Token expiry:** LinkedIn access tokens expire after approximately 60 days. When your token expires, return to this URL, generate a new one, and update the `LINKEDIN_ACCESS_TOKEN` environment variable on your Azure App Service (Step 4). No code changes are required.

---

### Step 3 — Deploy the MCP connector server

The MCP connector must be publicly accessible over HTTPS. Azure App Service is recommended.

**Prerequisites:**
- [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli) installed
- Logged in: run `az login` and complete the browser sign-in

#### Option A — Azure App Service (recommended)

> **Choose a unique app name:** Azure App Service names are globally unique across all Azure customers. Replace `YOUR-APP-NAME` throughout all commands below with a name of your choosing (e.g. `contoso-linkedin-mcp`). If the name is already taken, the `az webapp create` command will fail — just pick a different name and rerun from that step.

```bash
# 1. Create a Resource Group (skip if you already have one)
az group create \
  --name linkedin-cowork-rg \
  --location eastus

# 2. Create an App Service Plan
#    B1 is the lowest paid tier. Free tier (F1) does not support always-on
#    and will cause cold-start failures when Cowork calls the MCP server.
az appservice plan create \
  --name linkedin-cowork-plan \
  --resource-group linkedin-cowork-rg \
  --sku B1 \
  --is-linux

# 3. Create the Web App
az webapp create \
  --name YOUR-APP-NAME \
  --resource-group linkedin-cowork-rg \
  --plan linkedin-cowork-plan \
  --runtime "NODE:20-lts"

# 4. Set environment variables
#    Azure App Service uses port 8080 internally — set PORT accordingly.
#    Replace the token value with the token you copied in Step 2.
az webapp config appsettings set \
  --name YOUR-APP-NAME \
  --resource-group linkedin-cowork-rg \
  --settings \
    PORT=8080 \
    WEBSITE_NODE_DEFAULT_VERSION="~20" \
    LINKEDIN_ACCESS_TOKEN="YOUR_TOKEN_FROM_STEP_2"

# 5. Set the startup command
az webapp config set \
  --name YOUR-APP-NAME \
  --resource-group linkedin-cowork-rg \
  --startup-file "node index.js"

# 6. Package and deploy the connector code
#    Deploy only index.js and package.json — Azure runs npm install automatically.
cd connector
powershell Compress-Archive -Path index.js, package.json -DestinationPath ..\connector-deploy.zip -Force
cd ..
az webapp deploy \
  --name YOUR-APP-NAME \
  --resource-group linkedin-cowork-rg \
  --src-path connector-deploy.zip \
  --type zip
```

Your connector will be live at:
`https://YOUR-APP-NAME.azurewebsites.net`

**Verify the deployment:**

```bash
# Health check — confirms server is running and token is configured
curl https://YOUR-APP-NAME.azurewebsites.net/health

# Expected response:
# {"status":"ok","service":"YOUR-APP-NAME","version":"1.0.0","linkedinToken":"configured"}

# If linkedinToken shows "MISSING", the env var didn't apply — re-run step 4 above.
```

**Test the MCP tools directly:**

```bash
# List available tools
curl -X POST https://YOUR-APP-NAME.azurewebsites.net/mcp ^
  -H "Content-Type: application/json" ^
  -d "{\"jsonrpc\":\"2.0\",\"method\":\"tools/list\",\"id\":1}"

# Test LinkedIn profile retrieval
curl -X POST https://YOUR-APP-NAME.azurewebsites.net/mcp ^
  -H "Content-Type: application/json" ^
  -d "{\"jsonrpc\":\"2.0\",\"method\":\"tools/call\",\"params\":{\"name\":\"get_linkedin_profile\",\"arguments\":{}},\"id\":2}"
```

> **Windows note:** The `^` character is the line-continuation character for Windows Command Prompt. In PowerShell, use a backtick `` ` `` instead.

#### Option B — Railway

1. Fork or push this repo to GitHub
2. Go to [railway.app](https://railway.app) and create a new project from your GitHub repo
3. Select the `connector` folder as the root
4. Add the environment variable `LINKEDIN_ACCESS_TOKEN` with your token value
5. Railway will assign a public HTTPS URL — note it for Step 4 (manifest configuration)

#### Option C — Local dev with ngrok (testing only)

```bash
cd connector
npm install
node index.js &
ngrok http 3000
# Use the ngrok HTTPS URL as your MCP server URL for testing
# Note: ngrok URLs change every restart on the free plan
```

---

### Step 4 — Configure the manifest

Open `manifest.json` and update these fields before packaging:

**Required changes:**

| Field | What to change |
|-------|---------------|
| `id` | Replace the placeholder GUID with a real unique GUID (see below) |
| `packageName` | Replace `com.yourorg` with your organization's reverse domain (e.g. `com.acmecorp`) |
| `developer.name` | Your organization name |
| `developer.websiteUrl` | A real, publicly reachable URL for your organization |
| `developer.privacyUrl` | A real privacy policy URL (M365 validates this on upload) |
| `developer.termsOfUseUrl` | A real terms of use URL (M365 validates this on upload) |
| `mcpServerUrl` | Your deployed MCP server URL + `/mcp` (e.g. `https://YOUR-APP-NAME.azurewebsites.net/mcp`) |

**Generate a GUID:**

PowerShell:
```powershell
[guid]::NewGuid()
```

Node.js:
```js
crypto.randomUUID()
```

Online: [https://www.uuidgenerator.net](https://www.uuidgenerator.net)

> **Important:** The `developer.websiteUrl`, `privacyUrl`, and `termsOfUseUrl` must be real, reachable URLs. M365 Admin Center validates them on upload and will reject the package if they contain placeholder values like `yourorganization.com`.

---

### Step 5 — Add icons

The app package requires two icon files:

| File | Size | Notes |
|------|------|-------|
| `color.png` | 192×192 px | Full color icon. LinkedIn blue `#0A66C2` works well. |
| `outline.png` | 32×32 px | Single color outline on transparent background |

Both files must be present in the root of the zip package or the upload will fail.

---

### Step 6 — Package the plugin

**Windows (PowerShell):**
```powershell
Compress-Archive -Path manifest.json, color.png, outline.png, skills `
  -DestinationPath linkedin-cowork-plugin.zip -Force
```

**macOS / Linux:**
```bash
zip -r linkedin-cowork-plugin.zip manifest.json color.png outline.png skills/
```

> **Do not include** the `connector/` folder in the plugin zip — the MCP server is deployed separately to Azure. The zip only needs the manifest, icons, and skills folder.

---

### Step 7 — Upload and install via M365 Admin Center

1. Go to [https://admin.microsoft.com](https://admin.microsoft.com)
2. Navigate to **Settings** → **Integrated Apps**
3. Click **Upload custom apps**
4. Select **Teams app** as the app type
5. Upload your `linkedin-cowork-plugin.zip`
6. Complete the wizard — when prompted for deployment scope, choose **Specific users/groups** and add yourself first for testing
7. Click **Deploy**

> **Important:** Use **Integrated Apps** (under Settings), not "Manage Apps" under Teams. Integrated Apps is the correct location for Cowork plugins and is what triggers the deployment flow that makes the plugin appear in Cowork.

Once deployed, open a Copilot Cowork conversation. The plugin activates automatically when your prompt matches a trigger phrase — no manual enabling required.

---

## Usage

Once deployed, start a Cowork conversation and use any of these phrases:

- *"Post to LinkedIn about our Q2 results"*
- *"Write a LinkedIn update saying we just launched our new product"*
- *"Share on LinkedIn that I'm speaking at [conference name] next month"*
- *"Post this to my LinkedIn: [paste your content]"*

Cowork will:

1. Retrieve your LinkedIn profile to get your author identifier
2. Draft a professional post based on your request
3. Show you the full draft and ask for approval
4. Publish it to LinkedIn once you confirm — and return a direct link to the post

---

## Customizing the skill

Edit `skills/linkedin-post/SKILL.md` to change the plugin's behavior:

- **Trigger phrases** — edit the `description` field to add or change the phrases that activate the skill
- **Post length** — default is 150–300 words; adjust the instructions in the Workflow section
- **Hashtag count** — default is 3–5 hashtags
- **Tone** — default is professional; change to match your brand voice
- **Emoji policy** — default is no emojis unless the user asks for them
- **Visibility** — default is PUBLIC; change to CONNECTIONS if preferred

---

## Refreshing an expired token

LinkedIn access tokens expire after approximately 60 days. When your token expires:

1. Go to [https://www.linkedin.com/developers/tools/oauth](https://www.linkedin.com/developers/tools/oauth)
2. Select your app, check the same scopes (`openid`, `profile`, `w_member_social`), and generate a new token
3. Update the token on Azure:

```bash
az webapp config appsettings set \
  --name YOUR-APP-NAME \
  --resource-group linkedin-cowork-rg \
  --settings LINKEDIN_ACCESS_TOKEN="YOUR_NEW_TOKEN"
```

No redeployment of code is required — the app setting update takes effect within a minute.

---

## Troubleshooting

**Plugin doesn't appear in Cowork after deployment**
- Confirm you deployed via **Settings → Integrated Apps**, not Teams admin center
- Allow up to 15 minutes for the deployment to propagate
- Try starting a fresh Cowork conversation

**"Unable to connect" or connector not found errors**
- Run the health check: `curl https://your-server.azurewebsites.net/health`
- Confirm `linkedinToken` shows `"configured"` not `"MISSING"`
- Confirm the `mcpServerUrl` in your manifest ends with `/mcp` and matches your deployed server exactly

**Post publishes but only shows partial content**
- Confirm your MCP server is running the latest `index.js`
- Check Azure logs: `az webapp log tail --name YOUR-APP-NAME --resource-group linkedin-cowork-rg`
- The full post text is passed as a single string — truncation usually indicates a cold-start timeout; upgrade from F1 to B1 tier if on free plan

**Token expired**
- Follow the [Refreshing an expired token](#refreshing-an-expired-token) steps above
- Symptoms: `get_linkedin_profile` returns a 401 error in the Azure logs

**Deployment zip rejected by M365 Admin Center**
- Confirm `id` is a real GUID (not the placeholder `a1b2c3d4-...`)
- Confirm `developer.websiteUrl`, `privacyUrl`, and `termsOfUseUrl` are real reachable URLs
- Confirm `color.png` and `outline.png` are included in the zip at the root level

---

## MCP tools reference

### `get_linkedin_profile`
Retrieves the authenticated user's LinkedIn profile.

**Input:** none

**Returns:**
```json
{
  "personUrn": "urn:li:person:abc123",
  "name": "Mark Smith",
  "headline": "Cloud Architect at Acme Corp",
  "picture": "https://..."
}
```

### `create_linkedin_post`
Publishes a text post to LinkedIn.

**Input:**

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `person_urn` | string | yes | From `get_linkedin_profile` |
| `text` | string | yes | Post content, max 3,000 characters |
| `visibility` | string | no | `PUBLIC` (default) or `CONNECTIONS` |

**Returns:**
```json
{
  "postUrn": "urn:li:share:7654321",
  "postUrl": "https://www.linkedin.com/feed/update/urn:li:share:7654321/",
  "message": "Post published successfully. View it at: ..."
}
```

---

## Reference links

**LinkedIn:**
- [Developer Portal](https://www.linkedin.com/developers/apps)
- [OAuth Token Generator](https://www.linkedin.com/developers/tools/oauth)
- [Posts API documentation](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api)
- [OAuth 2.0 scopes](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authentication)

**Microsoft:**
- [Copilot Cowork plugin development](https://learn.microsoft.com/en-us/microsoft-365/copilot/cowork/cowork-plugin-development)
- [Integrated Apps in M365 Admin Center](https://learn.microsoft.com/en-us/microsoft-365/admin/manage/test-and-deploy-microsoft-365-apps)
- [Frontier program](https://adoption.microsoft.com/en-us/copilot/frontier-program/)
- [Azure CLI install](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli)

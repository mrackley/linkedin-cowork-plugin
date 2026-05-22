/**
 * LinkedIn Cowork Connector
 * MCP server supporting BOTH transports:
 *   • Streamable HTTP (Copilot Studio) — POST /mcp returns JSON inline
 *   • SSE             (Copilot Cowork) — GET /mcp opens a stream, POST /mcp?sessionId=X
 *                                          routes the JSON-RPC response back through it
 *
 * LinkedIn access token is stored server-side as an environment variable.
 * Copilot Studio connects with no auth (or API key) — LinkedIn OAuth is
 * handled manually: generate a token via the LinkedIn token generator tool
 * and store it in LINKEDIN_ACCESS_TOKEN. Tokens last 60 days; regenerate
 * and redeploy when they expire.
 *
 * Deploy to: Azure Functions, Railway, Render, or any HTTPS host
 * Required env vars:
 *   LINKEDIN_ACCESS_TOKEN  — your LinkedIn OAuth token (required)
 *   PORT                   — port to listen on (optional, defaults to 3000)
 */

import express from "express";
import { randomUUID } from "crypto";

const app = express();
app.use(express.json());

// ─── Tool definitions ──────────────────────────────────────────────────────────

const TOOLS = [
  {
    name: "get_linkedin_profile",
    description:
      "Retrieves the authenticated user's LinkedIn profile including their personUrn, " +
      "display name, and headline. The personUrn is required as the author field when creating posts.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "create_linkedin_post",
    description:
      "Publishes a text post to LinkedIn on behalf of the authenticated user. " +
      "Always confirm the post content with the user before calling this tool.",
    inputSchema: {
      type: "object",
      properties: {
        person_urn: {
          type: "string",
          description:
            "The LinkedIn person URN of the post author, e.g. 'urn:li:person:abc123'. " +
            "Obtain this from get_linkedin_profile before calling this tool.",
        },
        text: {
          type: "string",
          description:
            "The full text content of the LinkedIn post. Max 3,000 characters. " +
            "Should be approved by the user before submission.",
        },
        visibility: {
          type: "string",
          enum: ["PUBLIC", "CONNECTIONS"],
          description:
            "Who can see the post. PUBLIC = anyone on LinkedIn, " +
            "CONNECTIONS = only 1st-degree connections. Defaults to PUBLIC.",
          default: "PUBLIC",
        },
      },
      required: ["person_urn", "text"],
    },
  },
];

// ─── LinkedIn API helpers ──────────────────────────────────────────────────────

function getLinkedInToken() {
  const token = process.env.LINKEDIN_ACCESS_TOKEN;
  if (!token) {
    throw new Error(
      "LINKEDIN_ACCESS_TOKEN environment variable is not set. " +
      "Generate a token at https://www.linkedin.com/developers/apps and set it in your deployment config."
    );
  }
  return token;
}

async function getLinkedInProfile(accessToken) {
  const res = await fetch("https://api.linkedin.com/v2/userinfo", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": "202502",
    },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`LinkedIn userinfo failed (${res.status}): ${body}`);
  }

  const data = await res.json();
  const personId = data.sub;
  const personUrn = `urn:li:person:${personId}`;

  return {
    personUrn,
    name: data.name || `${data.given_name ?? ""} ${data.family_name ?? ""}`.trim(),
    headline: data.headline ?? null,
    picture: data.picture ?? null,
  };
}

function escapeLinkedInText(text) {
  return text.replace(/([\(\)\{\}\[\]\|@<>\#\*_~\\\\])/g, "\\$1");
}

async function createLinkedInPost(accessToken, personUrn, text, visibility = "PUBLIC") {
  const body = {
    author: personUrn,
    commentary: escapeLinkedInText(text),
    visibility: visibility,
    distribution: {
      feedDistribution: "MAIN_FEED",
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };

  const jsonBody = JSON.stringify(body);
  const byteLength = Buffer.byteLength(jsonBody, "utf8");

  console.log("=== Calling LinkedIn Posts API ===");
  console.log("Request body:", jsonBody);
  console.log("Calculated Byte Length:", byteLength);

  const res = await fetch("https://api.linkedin.com/rest/posts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": byteLength.toString(),
      "LinkedIn-Version": "202502",
      "X-Restli-Protocol-Version": "2.0.0",
    },
    body: jsonBody,
  });

  console.log("LinkedIn response status:", res.status);
  console.log("LinkedIn response headers:", JSON.stringify(Object.fromEntries(res.headers)));

  if (!res.ok) {
    const errBody = await res.text();
    console.log("LinkedIn error body:", errBody);
    throw new Error(`LinkedIn post creation failed (${res.status}): ${errBody}`);
  }

  const postUrn = res.headers.get("x-restli-id") || res.headers.get("X-RestLi-Id") || null;
  const postId = postUrn ? postUrn.split(":").pop() : null;
  const postUrl = postId
    ? `https://www.linkedin.com/feed/update/urn:li:share:${postId}/`
    : null;

  return {
    postUrn,
    postUrl,
    message: postUrl
      ? `Post published successfully. View it at: ${postUrl}`
      : "Post published successfully.",
  };
}

// ─── Tool dispatch ─────────────────────────────────────────────────────────────

async function dispatchTool(toolName, toolInput) {
  const accessToken = getLinkedInToken();
  switch (toolName) {
    case "get_linkedin_profile": {
      const profile = await getLinkedInProfile(accessToken);
      return {
        content: [{ type: "text", text: JSON.stringify(profile, null, 2) }],
      };
    }

    case "create_linkedin_post": {
      const { person_urn, text, visibility = "PUBLIC" } = toolInput;

      console.log("=== create_linkedin_post called ===");
      console.log("person_urn:", person_urn);
      console.log("visibility:", visibility);
      console.log("text length:", text?.length);
      console.log("text content:\n", text);
      console.log("===================================");

      if (!person_urn) throw new Error("person_urn is required");
      if (!text) throw new Error("text is required");
      if (text.length > 3000) {
        throw new Error(`Post text exceeds 3,000 character limit (got ${text.length})`);
      }

      const result = await createLinkedInPost(accessToken, person_urn, text, visibility);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}

// ─── JSON-RPC 2.0 handler ──────────────────────────────────────────────────────

function jsonRpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function jsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

async function handleJsonRpc(body) {
  const { jsonrpc, method, params, id } = body;

  if (jsonrpc !== "2.0") {
    return jsonRpcError(id, -32600, "Invalid JSON-RPC version");
  }

  try {
    switch (method) {
      case "initialize": {
        return jsonRpcResult(id, {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: {
            name: "linkedin-cowork-connector",
            version: "1.0.0",
          },
        });
      }

      case "notifications/initialized":
        return null;

      case "tools/list": {
        return jsonRpcResult(id, { tools: TOOLS });
      }

      case "tools/call": {
        const { name: toolName, arguments: toolInput = {} } = params ?? {};
        if (!toolName) {
          return jsonRpcError(id, -32602, "tools/call requires 'name' in params");
        }
        const toolResult = await dispatchTool(toolName, toolInput);
        return jsonRpcResult(id, toolResult);
      }

      default:
        return jsonRpcError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    return jsonRpcError(id, -32000, err.message || "Internal server error");
  }
}

// ─── SSE session management (Cowork transport) ─────────────────────────────────

const sseSessions = new Map(); // sessionId -> { res, keepAlive }

function writeSseEvent(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${data}\n\n`);
}

// ─── HTTP endpoints ────────────────────────────────────────────────────────────

// GET /mcp — SSE handshake for Copilot Cowork.
// Opens a long-lived event stream and tells the client where to POST messages.
app.get("/mcp", (req, res) => {
  const sessionId = randomUUID();

  res.status(200).set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();

  // Tell the client where to POST JSON-RPC messages. Per the MCP SSE spec
  // the endpoint event carries a URL the client should POST to.
  const messageUrl = `/mcp?sessionId=${sessionId}`;
  writeSseEvent(res, "endpoint", messageUrl);

  // Keep the connection alive through idle proxies (Azure App Service: 4 min default).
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

// POST /mcp — JSON-RPC entry point.
//   • With ?sessionId=X  → response is delivered through the SSE stream, HTTP returns 202.
//   • Without sessionId  → response is returned inline as JSON (Copilot Studio).
app.post("/mcp", async (req, res) => {
  const body = req.body;
  const sessionId = req.query.sessionId;
  const session = sessionId ? sseSessions.get(sessionId) : null;

  // Helper: where does the response go?
  const deliver = (payload) => {
    if (session && !session.res.writableEnded) {
      writeSseEvent(session.res, "message", JSON.stringify(payload));
    } else if (!session && sessionId) {
      // Client referenced a session we don't know about
      // (server restart, etc.) — fall back to inline.
      res.json(payload);
      return;
    } else {
      res.json(payload);
    }
  };

  // JSON-RPC batch
  if (Array.isArray(body)) {
    const responses = await Promise.all(body.map(handleJsonRpc));
    const filtered = responses.filter(Boolean);

    if (session) {
      for (const r of filtered) writeSseEvent(session.res, "message", JSON.stringify(r));
      return res.status(202).end();
    }
    return res.json(filtered);
  }

  // Single request
  const response = await handleJsonRpc(body);

  // Notifications: no body
  if (response === null) {
    return res.status(session ? 202 : 204).end();
  }

  if (session) {
    deliver(response);
    return res.status(202).end();
  }

  return res.json(response);
});

// Health check
app.get("/health", (_req, res) => {
  const tokenConfigured = !!process.env.LINKEDIN_ACCESS_TOKEN;
  res.json({
    status: tokenConfigured ? "ok" : "degraded",
    service: "linkedin-cowork-connector",
    version: "1.0.0",
    linkedinToken: tokenConfigured ? "configured" : "MISSING — set LINKEDIN_ACCESS_TOKEN",
    activeSseSessions: sseSessions.size,
  });
});

// ─── Start ─────────────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`LinkedIn Cowork Connector running on port ${PORT}`);
  console.log(`MCP endpoint (Studio): POST http://localhost:${PORT}/mcp`);
  console.log(`MCP endpoint (Cowork): GET  http://localhost:${PORT}/mcp  +  POST http://localhost:${PORT}/mcp?sessionId=X`);
  console.log(`Health check:          GET  http://localhost:${PORT}/health`);
});

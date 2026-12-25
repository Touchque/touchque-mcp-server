// Touchque's MCP server: https://api.touchque.com/mcp (Streamable HTTP, MCP
// authorization 2025-06+). Add it to Claude, Cursor or any MCP client by its
// URL and sign in once with Touchque: the client finds Touchque SSO through
// the protected resource metadata below, registers itself (or names itself
// with a client ID metadata document), and gets a 10-minute token for exactly
// this server (PKCE, audience-bound), refreshed in the background.
//
// The tools: the signed-in person's workspace (remote/tools.js), the SDK docs,
// types and static checks (index.js handlers, shared with the old stdio
// server), and the slash commands (remote/prompts.js).
//
// Stateless: every POST builds a server for that request, so a restart loses
// nothing a client cannot redo. The active organization of a connection, the
// confirm tokens and pending changes are kept in this process (remote/workspace.js,
// remote/tools.js): run one copy (DEPLOY-CONTAINERS.md).
//
// Probes (multi-server contract 2026-12-03): GET /health is liveness (200 while
// the process runs); GET /ready and GET /mcp-health check the SSO's signing
// keys and the DPoP replay cache, and turn 503 from the first SIGTERM / SIGINT,
// after which requests in flight get SHUTDOWN_GRACE_MS before the server closes.

const express = require("express");
const { Server } = require("@modelcontextprotocol/sdk/server/index.js");
const { StreamableHTTPServerTransport } = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const {
  ListToolsRequestSchema, CallToolRequestSchema, ListPromptsRequestSchema, GetPromptRequestSchema,
  ListResourcesRequestSchema, ReadResourceRequestSchema,
} = require("@modelcontextprotocol/sdk/types.js");
const core = require("../index.js");
const { loadConfig } = require("./config");
const { createVerifier, challenge } = require("./auth");
const { createWorkspace } = require("./workspace");
const tools = require("./tools");
const prompts = require("./prompts");
const errorTracker = require("../utils/errorTracker");

// Error tracking (utils/errorTracker.js): every event is the MCP product's.
// The actor is the signed-in member with their organisation, which makes the
// event that organisation's error; an event without one is Touchque's own.
errorTracker.configure({
  service: "mcp",
  product: "mcp",
  resolveActor: (req) => (req.mcpClaims ? { type: "member", userId: req.mcpClaims.sub || null, orgId: req.mcpClaims.org_id || null } : { type: "anonymous" }),
});

// Every call comes to this one address: its request times are counted by the
// JSON-RPC method and, for a tool, by the tool (req.tqTimingName). Only names
// this server knows, never one as the caller wrote it.
const METHODS = new Set(["initialize", "notifications/initialized", "ping", "tools/list", "tools/call", "prompts/list", "prompts/get", "resources/list", "resources/read"]);
const TOOL_NAMES = new Set(tools.TOOLS.map((t) => t.name));

function timingName(body) {
  if (!body || !METHODS.has(body.method)) return undefined;
  const tool = body.method === "tools/call" && body.params ? body.params.name : null;
  return TOOL_NAMES.has(tool) ? tool : body.method;
}

// What every answer should follow. The member's own facts are added below it
// at initialize (instructionsFor), so a question about them needs no tool.
const ROUTING = `Touchque MCP. Answer in the person's language, in a few lines; do not narrate tool calls.
- Their account (organization, role, features, API key, webhook, action types, passkey domain, Touchque Login tenant and apps, other organizations): use the facts below; no tool call. They are as of the time shown: after a change, an organization switch or a long pause, touchque_whoami.
- What is Touchque or a feature in general: answer from the summary below; no tool call.
- How-to or concept: one touchque_search_docs call (Turkish questions work). An SDK detail: get_touchque_docs with a section, get_sdk_types with a symbol.
- Is an SDK published, how to install: touchque_pick_sdk (product mobile: the company's own app; device_risk: Touchque Device Risk).
- Write an integration: read their code and run their tests first, touchque_generate_integration (it gives the integration contract), change only what the feature needs in their style, run their tests again, then touchque_check_integration with the diff and test results. Only for features that are ON.
- Action type statistics (by day, category, device): touchque_action_type_stats.
- Changes (action type, API key, redirect URI, test approval): only when the person asks. Call without confirm (it explains and gives a confirmToken), ask them, and only on their yes call again with confirm: true and that confirmToken. An API key or a redirect URI also asks their phone: tell them the number, then touchque_wait.
- If your client loads tools on demand, load the Touchque tools you need in one search.
- Not in this server: prices, plans, billing (Touchque does not publish them; ask Touchque on support.touchque.com), billing usage and logs (dashboard → Usage; Reports → System log), changing the webhook URL (dashboard → 2FA API → Webhooks).
Touchque, two halves: Workforce, for a company's own people (SSO for work apps, directory and lifecycle, VPN/server sign-in over RADIUS, shared accounts, device trust, threat protection, AI agents and MCP) and Customer & developer identity, for the company's own app and customers (2FA API: phone approval with number matching, passkeys, offline sign; Touchque Login: hosted sign-up and sign-in for the company's customers, not employee SSO; Device risk: recognises browsers on sign-in pages and app installs (iOS, Android), its own SDKs (Touchque Device Risk); Mobile SDK: the company's own app approves).
Slash commands: touchque-setup, add-phone-approval, add-passkeys, add-touchque-login, check-integration.`;

/** The instructions with the member's facts, or the routing alone when they cannot be read in time. */
async function instructionsFor(ws, { timeoutMs = 2500 } = {}) {
  const facts = (async () => {
    const ctx = await ws.context();
    const setup = await tools.workspaceSetup(ws, ctx).catch(() => null);
    return tools.snapshotText(ctx, setup, ws);
  })();
  const snapshot = await Promise.race([facts.catch(() => null), new Promise((r) => setTimeout(() => r(null), timeoutMs))]);
  const asOf = new Date().toISOString().slice(0, 16).replace("T", " ");
  return snapshot ? `${ROUTING}\n\nThe person's Touchque facts (as of ${asOf} UTC):\n${snapshot}` : `${ROUTING}\n\n(The person's facts could not be read just now: call touchque_whoami.)`;
}

function buildServer(auth, config, instructions = ROUTING) {
  const ws = createWorkspace(config, auth);
  const server = new Server(
    { name: "touchque", title: "Touchque", version: core.PACKAGE_VERSION, websiteUrl: config.docsUrl },
    { capabilities: { tools: {}, prompts: {}, resources: {} }, instructions },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools.TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const result = await tools.callTool(name, args, ws, core.handlers, config);
    if (result) return result;
    return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
  });
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: prompts.listPrompts() }));
  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const mine = prompts.getPrompt(request.params.name, request.params.arguments);
    if (!mine) throw new Error(`Unknown prompt: ${request.params.name}`);
    return mine;
  });
  server.setRequestHandler(ListResourcesRequestSchema, core.handlers.listResources);
  server.setRequestHandler(ReadResourceRequestSchema, core.handlers.readResource);
  return server;
}

function createApp(config = loadConfig(), { verify = null } = {}) {
  if (!config.secret || config.secret.length < 32) throw new Error("TOUCHQUE_MCP_SECRET (32+ characters, the same as the SSO's) is required");
  verify = verify || createVerifier(config);
  const state = { draining: false, inFlight: 0 };
  const app = express();
  const mcpPath = new URL(config.resource).pathname;
  app.locals.state = state;
  app.locals.verify = verify;
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);

  // Probes first, before anything that could refuse a plain request.
  app.get("/health", (req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ status: "ok", version: core.PACKAGE_VERSION });
  });
  const readiness = async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (state.draining) return res.status(503).json({ status: "draining", version: core.PACKAGE_VERSION });
    const { ok, checks } = await verify.ready();
    return res.status(ok ? 200 : 503).json({ status: ok ? "ok" : "not_ready", version: core.PACKAGE_VERSION, ...checks });
  };
  app.get("/ready", readiness);
  app.get("/mcp-health", readiness);

  // The requests being served, so a stop can wait for them.
  app.use((req, res, next) => {
    state.inFlight += 1;
    let done = false;
    const end = () => {
      if (done) return;
      done = true;
      state.inFlight -= 1;
    };
    res.on("finish", end);
    res.on("close", end);
    next();
  });

  // The request id (a valid X-Request-Id or a new one, echoed back) and the
  // error tracking context, after the MCP body is read; any 5xx JSON answer
  // other than a JSON-RPC one (sent below with its code in error.data) gets a caseCode.
  app.use(mcpPath, express.json({ limit: "2mb" }));
  app.use(errorTracker.requestId());
  app.use(errorTracker.answer500());

  // Browser-based MCP clients (an inspector) call with a bearer token, never cookies.
  app.use((req, res, next) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Headers", "authorization, content-type, mcp-session-id, mcp-protocol-version, last-event-id, dpop");
    res.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.set("Access-Control-Expose-Headers", "mcp-session-id, www-authenticate, x-request-id");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    return next();
  });

  // Protected resource metadata (RFC 9728): where to sign in for this server.
  const prm = (req, res) => {
    res.set("Cache-Control", "public, max-age=3600");
    res.json({
      resource: config.resource,
      authorization_servers: [config.issuer],
      scopes_supported: ["touchque:read", "touchque:write", "offline_access"],
      bearer_methods_supported: ["header"],
      resource_name: "Touchque",
      resource_documentation: `${config.docsUrl}/mcp`,
      dpop_signing_alg_values_supported: ["ES256", "EdDSA"],
    });
  };
  app.get(`/.well-known/oauth-protected-resource${mcpPath}`, prm);
  app.get("/.well-known/oauth-protected-resource", prm);

  const unauthorized = (res, err) => {
    res.set("WWW-Authenticate", challenge(config, err));
    res.set("Cache-Control", "no-store");
    return res.status(err.status || 401).json({ error: err.code, error_description: err.message });
  };

  app.post(mcpPath, express.json({ limit: "2mb" }), async (req, res) => {
    let auth;
    try {
      auth = await verify(req);
    } catch (err) {
      return unauthorized(res, err);
    }
    req.mcpClaims = auth.claims;
    req.tqTimingName = timingName(req.body);
    const isInit = (m) => m && m.method === "initialize";
    const initializing = Array.isArray(req.body) ? req.body.some(isInit) : isInit(req.body);
    const instructions = initializing ? await instructionsFor(createWorkspace(config, auth)) : ROUTING;
    const server = buildServer(auth, config, instructions);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      const caseCode = errorTracker.capture(err, req, { status: 500 });
      console.error(`MCP request failed (${caseCode}):`, errorTracker.logged(err));
      // JSON-RPC allows no extra members at the top: the code goes in error.data.
      if (!res.headersSent) {
        res.status(500).type("application/json").send(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error", data: { caseCode, requestId: req.id } }, id: null }));
      }
    }
  });

  // Stateless: no server-sent stream to open and no session to end.
  const notAllowed = async (req, res) => {
    try {
      await verify(req);
    } catch (err) {
      return unauthorized(res, err);
    }
    res.set("Allow", "POST");
    return res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });
  };
  app.get(mcpPath, notAllowed);
  app.delete(mcpPath, notAllowed);

  return app;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Listens, and stops gracefully on SIGTERM / SIGINT: not ready at once, the
 * requests in flight get config.shutdownGraceMs, then the server and the
 * replay cache close, the error events still queued are sent and the process
 * exits 0. A second signal exits 1. An uncaught exception or rejection exits 1
 * once its crash event is sent.
 */
function serve(config = loadConfig(), { exit = (code) => process.exit(code), on = (signal, fn) => process.on(signal, fn), log = console, pollMs = 100, onListening = () => {} } = {}) {
  // Nothing else here handles a crash: the process ends once its crash event is sent, and a clean one is started.
  errorTracker.installProcessHooks({ exit: true });
  errorTracker.wrapFetch();
  const app = createApp(config);
  const { state, verify } = app.locals;
  const server = app.listen(config.port, config.host, () => {
    // Build the docs index now, so the first question does not wait for it.
    require("./docsSearch").search(config.docsUrl, "touchque").catch((err) => log.error("docs index:", errorTracker.logged(err)));
    log.error(`Touchque MCP ${core.PACKAGE_VERSION} on http://${config.host}:${config.port}${new URL(config.resource).pathname} (resource ${config.resource}, issuer ${config.issuer})`);
    if (config.publicFallbacks.length) log.error(`${config.publicFallbacks.join(", ")} not set: calling the public address; set the internal one`);
    onListening(server);
  });
  // Longer than the Google load balancer's 600 s keep-alive.
  server.keepAliveTimeout = 620 * 1000;
  server.headersTimeout = 625 * 1000;

  let stopping = null;
  async function stop(signal) {
    state.draining = true;
    log.error(`${signal}: not ready any more; ${state.inFlight} request(s) in flight, waiting up to ${config.shutdownGraceMs} ms`);
    const until = Date.now() + config.shutdownGraceMs;
    while (state.inFlight > 0 && Date.now() < until) await sleep(pollMs);
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
      setTimeout(() => { server.closeAllConnections?.(); resolve(); }, 5000).unref();
    });
    await Promise.race([verify.close().catch(() => {}), sleep(5000)]);
    // The queued events and this minute's burst stubs; flush() takes a few seconds at most and never rejects.
    await errorTracker.flush();
    log.error("stopped");
    exit(0);
  }
  for (const signal of ["SIGTERM", "SIGINT"]) {
    on(signal, () => {
      if (stopping) {
        exit(1);
        return;
      }
      stopping = stop(signal).catch(() => exit(1));
    });
  }
  return { app, server, stop: (signal = "SIGTERM") => (stopping = stopping || stop(signal)) };
}

if (require.main === module) serve();

module.exports = { createApp, serve, buildServer, instructionsFor, ROUTING };

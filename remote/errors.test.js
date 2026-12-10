// Error codes in the remote server: touchque_explain_case reads error events
// (7K2-P9Q-XMA, and the older TQ-7K2P-9QXM and OR-7K2P-9QXM) as it reads
// decisions and answers both in plain words, a failure of the server itself
// gets a code (an event of the MCP product), so do Touchque's 5xx and 401
// answers to its calls, every request has an id that its calls carry on, and
// a crash ends the process once its event is sent.

const test = require("node:test");
const assert = require("node:assert");
const { callTool } = require("./tools");
const { loadConfig } = require("./config");
const { createApp, serve } = require("./server");
const { WorkspaceError, createWorkspace } = require("./workspace");
const errorTracker = require("../utils/errorTracker");

const cfg = loadConfig({});

function recordingWs(answer = { ok: true }) {
  const calls = [];
  return { calls, dash: async (method, path) => { calls.push([method, path]); return answer; } };
}

test("an error code is read from /v1/errors by its stored form, however it was typed", async () => {
  const ws = recordingWs({ event: { code: "7K2P9QXMA", service: "auth" } });
  const r = await callTool("touchque_explain_case", { code: " 7k2-p9q-xma " }, ws, {}, cfg);
  assert.match(r.content[0].text, /^Error code: 7K2-P9Q-XMA$/m);
  for (const typed of ["7K2P9QXMA", "7k2 p9q xma", "or-7k2p-9qxm", "TQ-7K2P-9QXM", "TQ7K2P9QXM"]) await callTool("touchque_explain_case", { code: typed }, ws, {}, cfg);
  assert.deepEqual(ws.calls, [["GET", "/v1/errors/7K2P9QXMA"], ["GET", "/v1/errors/7K2P9QXMA"], ["GET", "/v1/errors/7K2P9QXMA"],
    ["GET", "/v1/errors/OR7K2P9QXM"], ["GET", "/v1/errors/TQ7K2P9QXM"], ["GET", "/v1/errors/TQ7K2P9QXM"]]);
});

test("a decision code still goes to /v1/cases; anything else is refused", async () => {
  const ws = recordingWs();
  await callTool("touchque_explain_case", { code: "k7p2qx" }, ws, {}, cfg);
  assert.deepEqual(ws.calls, [["GET", "/v1/cases/K7P-2QX"]]);
  const bad = await callTool("touchque_explain_case", { code: "nope" }, ws, {}, cfg);
  assert.equal(bad.isError, true);
  assert.equal(bad.content[0].text, "A case code looks like K7P-2QX; an error code like 7K2-P9Q-XMA (older TQ- and OR- codes still work).");
});

test("a failure of the server itself names its code, an event of the MCP product; Touchque's 5xx names Touchque's", async () => {
  errorTracker.configure({ url: "http://127.0.0.1:9", secret: "x".repeat(40) });
  try {
    const broken = { dash: async () => { throw new TypeError("x is not a function"); } };
    const own = await callTool("touchque_explain_case", { code: "7K2-P9Q-XMA" }, broken, {}, cfg);
    assert.equal(own.isError, true);
    const shown = /Reference: ([A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3})\b/.exec(own.content[0].text);
    assert.ok(shown, own.content[0].text);
    const queued = errorTracker._internals.queue.find((q) => errorTracker.formatCode(q.event.code) === shown[1]);
    assert.equal(queued.event.service, "mcp");
    assert.equal(queued.event.product, "mcp");
    assert.equal(queued.event.space, undefined);
    assert.deepEqual(queued.event.data, { tool: "touchque_explain_case" });
    const refused = { dash: async () => { throw new WorkspaceError(500, "server_error", "Internal Server Error", { caseCode: "AAA-HBB-BHC" }); } };
    const theirs = await callTool("touchque_explain_case", { code: "7K2-P9Q-XMA" }, refused, {}, cfg);
    assert.match(theirs.content[0].text, /Reference: AAA-HBB-BHC/);
  } finally {
    errorTracker._internals._reset();
    errorTracker.configure({ url: null, secret: null });
  }
});

test("answers carry the request id, a valid incoming one kept", async () => {
  const app = createApp(loadConfig({ TOUCHQUE_MCP_SECRET: "s".repeat(40), TOUCHQUE_MCP_RESOURCE: "https://api.example.com/mcp" }), { verify: Object.assign(async () => { throw Object.assign(new Error("no"), { status: 401, code: "invalid_token" }); }, { ready: async () => ({ ok: true, checks: {} }), close: async () => {} }) });
  const srv = app.listen(0);
  const base = `http://localhost:${srv.address().port}`;
  try {
    const kept = await fetch(`${base}/.well-known/oauth-protected-resource`, { headers: { "x-request-id": "rq_client_1" } });
    assert.equal(kept.headers.get("x-request-id"), "rq_client_1");
    const made = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", "x-request-id": "bad id!" }, body: "{}" });
    assert.equal(made.status, 401);
    assert.match(made.headers.get("x-request-id"), /^rq_[a-z2-9]{16}$/);
  } finally {
    srv.close();
  }
});

const explainCase = async (code, ws) => (await callTool("touchque_explain_case", { code }, ws, {}, cfg));

test("an error code is answered in plain words: the code, the product, when, what happened and what to change", async () => {
  const ws = recordingWs({ event: {
    code: "7K2P9QXMA", shown: "7K2-P9Q-XMA", product: "touchque_login", service: "auth", occurredAt: "2026-12-10T14:03:27.000Z",
    error: { type: "Error", message: "redirect_uri mismatch", status: 400 }, request: { id: "rq_abc", method: "GET", route: "/oauth/authorize" },
    explanation: { cause: "The app sent a redirect address that is not registered.", fix: "Add the address to the app's redirect URIs.", source: "event" },
  } });
  const r = await explainCase("7K2-P9Q-XMA", ws);
  assert.equal(r.isError, undefined);
  assert.equal(r.content[0].text, [
    "Error code: 7K2-P9Q-XMA",
    "Product: Touchque Login",
    "When: 2026-12-10 14:03 UTC",
    "What happened: The app sent a redirect address that is not registered.",
    "What to change: Add the address to the app's redirect URIs.",
    "Request: GET /oauth/authorize, answered 400",
    "Request id: rq_abc",
  ].join("\n"));
});

test("a code given during a burst says so, with its error's product and times", async () => {
  const ws = recordingWs({ event: {
    stub: true, code: "7K2P9QXMA", shown: "7K2-P9Q-XMA", occurredAt: "2026-12-10T14:03:00.000Z",
    group: { type: "TypeError", product: "sso", firstAt: "2026-12-09T08:00:00.000Z", lastAt: "2026-12-10T14:05:00.000Z" },
    explanation: { cause: "This request failed because of a problem in Touchque’s own code.", fix: "Nothing to change on your side: send this code to Touchque support so it can be fixed.", source: "general" },
  } });
  const t = (await explainCase("7K2-P9Q-XMA", ws)).content[0].text;
  assert.match(t, /^Error code: 7K2-P9Q-XMA\nProduct: SSO\nWhen: 2026-12-10 14:03 UTC\nThis code was given during a burst of the same error/);
  assert.match(t, /first seen 2026-12-09 08:00 UTC and last 2026-12-10 14:05 UTC\./);
  assert.match(t, /\nWhat to change: Nothing to change on your side: send this code to Touchque support so it can be fixed\.$/);
});

test("an error Touchque cannot explain gives its message and Touchque support; one that asks for nothing says so", async () => {
  const bare = (await explainCase("7K2-P9Q-XMA", recordingWs({ event: { code: "7K2P9QXMA", service: "dash-be", error: { type: "Error", message: "boom" } } }))).content[0].text;
  assert.equal(bare, [
    "Error code: 7K2-P9Q-XMA",
    "Product: Dashboard",
    "What happened: Touchque has no plain explanation for this error. Its message: boom",
    "What to change: Nothing known to change on your side. If it keeps happening, send this code to Touchque support (support.touchque.com).",
  ].join("\n"));
  const handled = recordingWs({ event: { code: "7K2P9QXMA", kind: "reference", explanation: { cause: "Touchque handled this on purpose and showed this code: nothing failed.", fix: null, source: "general" } } });
  assert.match((await explainCase("7K2-P9Q-XMA", handled)).content[0].text, /\nWhat to change: Nothing\.$/);
});

test("a code that is not this workspace's says who can open it; Touchque's other refusals stay errors", async () => {
  const notHere = (code, message) => ({ dash: async () => { throw new WorkspaceError(404, code, message); } });
  const r = await explainCase("7k2p9qxma", notHere("error_not_found", "No error with this code in this workspace."));
  assert.equal(r.isError, undefined);
  assert.equal(r.content[0].text, "No error with the code 7K2-P9Q-XMA in this workspace. Codes Touchque shows can be opened by Touchque support (support.touchque.com).");
  const c = await explainCase("k7p2qx", notHere("case_not_found", "No decision with this code in this workspace."));
  assert.equal(c.content[0].text, "No decision or Touchque Login error page with the code K7P-2QX in this workspace. Check the code with the person who saw it.");
  const refused = await explainCase("7K2-P9Q-XMA", { dash: async () => { throw new WorkspaceError(403, "forbidden", "Not allowed"); } });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /^Touchque answered 403 forbidden: Not allowed/);
});

test("a decision's case code says the outcome, the check that decided, why and what would have passed", async () => {
  const ws = recordingWs({ case: {
    code: "K7P-2QX", at: "2026-12-10T09:30:00.000Z", type: "RISK_DECISION", externalUsername: "alice@example.com", requestId: "lr_1",
    outcome: "deny", decidedBy: "geo_policy", inputs: { country: "NG" }, evaluators: [], timeline: [],
    reasons: [{ code: "geo_policy", text: "The workspace does not allow requests from this country" }],
    counterfactual: { wouldPass: true, changes: [{ field: "country", text: "a request from TR" }] },
    request: { status: "REJECTED" },
  } });
  assert.equal((await explainCase("K7P-2QX", ws)).content[0].text, [
    "Case code: K7P-2QX",
    "Product: 2FA API",
    "When: 2026-12-10 09:30 UTC",
    "Who: alice@example.com",
    "Outcome: Denied",
    "Decided by: Country rule",
    "What happened: The workspace does not allow requests from this country.",
    "What to change: Would have passed with a request from TR.",
    "Approval request: rejected",
  ].join("\n"));
});

test("a Touchque Login error page's code says what the person saw, why, what to change and the app, not where they were", async () => {
  const ws = recordingWs({ case: {
    kind: "sign_in_error", product: "touchque_login", code: "M4N-8RT", at: "2026-12-10T10:00:00.000Z", externalUsername: null,
    error: {
      code: "redirect_uri_mismatch", shown: "This app's sign-in is not set up correctly.", cause: "The app asked to come back to an address it has not registered.",
      fix: "Add the address to the app's redirect URIs.", app: { id: "c1", name: "Shop" }, clientId: "c1",
      redirectUri: "https://shop.example.com/cb", registeredRedirectUris: ["https://shop.example.com/callback"],
    },
    ip: "203.0.113.9", device: { browser: "Safari" },
  } });
  const t = (await explainCase("M4N-8RT", ws)).content[0].text;
  assert.equal(t, [
    "Case code: M4N-8RT",
    "Product: Touchque Login",
    "When: 2026-12-10 10:00 UTC",
    "What the person saw: This app's sign-in is not set up correctly.",
    "What happened: The app asked to come back to an address it has not registered.",
    "What to change: Add the address to the app's redirect URIs.",
    "App: Shop (client ID c1)",
    "Redirect URI sent: https://shop.example.com/cb",
    "Registered redirect URIs: https://shop.example.com/callback",
  ].join("\n"));
});

test("Touchque's 401 to the SSO exchange and a 5xx of the dashboard are error events with a code; the calls carry the request id; other refusals are no events", async () => {
  errorTracker.configure({ url: "http://127.0.0.1:9", secret: "x".repeat(40) });
  const realFetch = globalThis.fetch;
  const seen = [];
  const answers = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), headers: init.headers });
    const [status, body] = answers.shift();
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  const config = loadConfig({ TOUCHQUE_MCP_SECRET: "s".repeat(40), TOUCHQUE_SSO_URL: "http://sso.test", TOUCHQUE_DASHBOARD_API: "http://dash.test" });
  const inRequest = (id, fn) => new Promise((resolve, reject) => {
    errorTracker.requestId()({ headers: { "x-request-id": id } }, { setHeader() {} }, () => fn().then(resolve, reject));
  });
  const queuedOf = (shown) => errorTracker._internals.queue.find((q) => errorTracker.formatCode(q.event.code) === shown);
  try {
    const ws = createWorkspace(config, { claims: { jti: "j1", gid: "g1", sub: "u1", org_id: "o1" }, token: "access", scopes: ["touchque:read"] });

    answers.push([401, { error: "invalid_token", error_description: "The access token is not valid for Touchque's MCP server" }]);
    const exchange = await inRequest("rq_mcp_test_1", () => explainCase("7K2-P9Q-XMA", ws));
    assert.equal(seen[0].url, "http://sso.test/sso/mcp/touchque/exchange");
    assert.equal(seen[0].headers["x-request-id"], "rq_mcp_test_1");
    assert.equal(exchange.isError, true);
    const own = /\nReference: ([A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3})$/.exec(exchange.content[0].text);
    assert.ok(own, exchange.content[0].text);
    const ev = queuedOf(own[1]).event;
    assert.deepEqual([ev.error.type, ev.error.status, ev.error.code, ev.request.id, ev.service], ["WorkspaceError", 401, "invalid_token", "rq_mcp_test_1", "mcp"]);
    assert.deepEqual(ev.data, { call: "sso", path: "/sso/mcp/touchque/exchange" });

    answers.push([200, { dashboard_token: "dt", expires_in: 300, organization: { id: "o1", name: "Acme" } }]);
    answers.push([500, { error: "Internal Server Error", caseCode: "AAA-HBB-BHC" }]);
    const failed = await inRequest("rq_mcp_test_2", () => explainCase("7K2-P9Q-XMA", ws));
    assert.equal(seen[2].url, "http://dash.test/v1/errors/7K2P9QXMA");
    assert.equal(seen[2].headers["x-request-id"], "rq_mcp_test_2");
    assert.match(failed.content[0].text, /\nReference: AAA-HBB-BHC$/);
    const dashEvent = errorTracker._internals.queue.map((q) => q.event).find((e) => e.request && e.request.id === "rq_mcp_test_2");
    assert.deepEqual([dashEvent.error.status, dashEvent.data], [500, { call: "dashboard", path: "/v1/errors/7K2P9QXMA", caseCode: "AAA-HBB-BHC" }]);

    const before = errorTracker._internals.queue.length;
    answers.push([403, { error: "forbidden", message: "Not allowed" }]);
    const refused = await inRequest("rq_mcp_test_3", () => explainCase("7K2-P9Q-XMA", ws));
    assert.doesNotMatch(refused.content[0].text, /Reference:/);
    assert.equal(errorTracker._internals.queue.length, before);
  } finally {
    globalThis.fetch = realFetch;
    errorTracker._internals._reset();
    errorTracker.configure({ url: null, secret: null });
  }
});

test("the server has the tracker end the process once a crash's event is sent", async () => {
  const docs = require("./docsSearch");
  const real = { hooks: errorTracker.installProcessHooks, wrap: errorTracker.wrapFetch, search: docs.search };
  const asked = [];
  errorTracker.installProcessHooks = (options) => { asked.push(options); };
  errorTracker.wrapFetch = () => {};
  docs.search = async () => [];
  let exited = null;
  try {
    const config = loadConfig({ PORT: "0", TOUCHQUE_MCP_SECRET: "s".repeat(40), SHUTDOWN_GRACE_MS: "0", TOUCHQUE_MCP_RESOURCE: "https://api.example.com/mcp" });
    let stop;
    await new Promise((resolve) => {
      ({ stop } = serve(config, { exit: (code) => { exited = code; }, on: () => {}, log: { error: () => {} }, pollMs: 5, onListening: resolve }));
    });
    assert.deepEqual(asked, [{ exit: true }]);
    await stop("SIGTERM");
    assert.equal(exited, 0);
  } finally {
    errorTracker.installProcessHooks = real.hooks;
    errorTracker.wrapFetch = real.wrap;
    docs.search = real.search;
  }
});

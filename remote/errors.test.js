// Error codes in the remote server: touchque_explain_case reads error events
// (7K2-P9Q-XMA, and the older TQ-7K2P-9QXM and OR-7K2P-9QXM) as it reads
// decisions, a failure of the server itself gets a code (an event of the MCP
// product), and every request has an id.

const test = require("node:test");
const assert = require("node:assert");
const { callTool } = require("./tools");
const { loadConfig } = require("./config");
const { createApp } = require("./server");
const { WorkspaceError } = require("./workspace");
const errorTracker = require("../utils/errorTracker");

const cfg = loadConfig({});

function recordingWs(answer = { ok: true }) {
  const calls = [];
  return { calls, dash: async (method, path) => { calls.push([method, path]); return answer; } };
}

test("an error code is read from /v1/errors by its stored form, however it was typed", async () => {
  const ws = recordingWs({ event: { code: "7K2P9QXMA", service: "auth" } });
  const r = await callTool("touchque_explain_case", { code: " 7k2-p9q-xma " }, ws, {}, cfg);
  assert.match(r.content[0].text, /7K2P9QXMA/);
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

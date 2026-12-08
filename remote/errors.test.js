// Error codes in the remote server: touchque_explain_case reads error events
// (TQ-/OR-) as it reads decisions, a failure of the server itself gets a
// code, and every request has an id.

const test = require("node:test");
const assert = require("node:assert");
const { callTool } = require("./tools");
const { loadConfig } = require("./config");
const { createApp } = require("./server");
const { WorkspaceError } = require("./workspace");

const cfg = loadConfig({});

function recordingWs(answer = { ok: true }) {
  const calls = [];
  return { calls, dash: async (method, path) => { calls.push([method, path]); return answer; } };
}

test("an error code is read from /v1/errors, however it was typed", async () => {
  const ws = recordingWs({ event: { code: "OR7K2P9QXM", service: "auth" } });
  const r = await callTool("touchque_explain_case", { code: " or-7k2p-9qxm " }, ws, {}, cfg);
  assert.deepEqual(ws.calls, [["GET", "/v1/errors/OR-7K2P-9QXM"]]);
  assert.match(r.content[0].text, /OR7K2P9QXM/);
});

test("a decision code still goes to /v1/cases; anything else is refused", async () => {
  const ws = recordingWs();
  await callTool("touchque_explain_case", { code: "k7p2qx" }, ws, {}, cfg);
  assert.deepEqual(ws.calls, [["GET", "/v1/cases/K7P-2QX"]]);
  const bad = await callTool("touchque_explain_case", { code: "nope" }, ws, {}, cfg);
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /TQ-7K2P-9QXM/);
});

test("a failure of the server itself names its code; Touchque's 5xx names Touchque's", async () => {
  const broken = { dash: async () => { throw new TypeError("x is not a function"); } };
  const own = await callTool("touchque_explain_case", { code: "TQ-7K2P-9QXM" }, broken, {}, cfg);
  assert.equal(own.isError, true);
  assert.match(own.content[0].text, /Reference: TQ-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}/);
  const refused = { dash: async () => { throw new WorkspaceError(500, "server_error", "Internal Server Error", { caseCode: "TQ-AAAA-BBBB" }); } };
  const theirs = await callTool("touchque_explain_case", { code: "TQ-7K2P-9QXM" }, refused, {}, cfg);
  assert.match(theirs.content[0].text, /Reference: TQ-AAAA-BBBB/);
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

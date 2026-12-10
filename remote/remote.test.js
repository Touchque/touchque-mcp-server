// Unit tests of the remote server's pieces that need no Touchque account. The
// whole sign-in → token → tools path runs against a real SSO in
// touchque-sso-backend tests/integration/touchqueMcp.test.js.

const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const http = require("http");
const { sectionsFor, languageFromFiles, SDKS } = require("./sdks");
const { parse } = require("./docsSearch");
const { listPrompts, getPrompt } = require("./prompts");
const { actionTypesIn, featureRows, TOOLS, callTool } = require("./tools");
const { createVerifier, challenge, thumbprint } = require("./auth");
const { loadConfig } = require("./config");
const { createApp } = require("./server");

test("every SDK README gives the sections each feature needs", () => {
  for (const lang of Object.keys(SDKS)) {
    const phone = sectionsFor(lang, "phone_approval");
    assert.match(phone, /## Install/, `${lang}: install`);
    assert.match(sectionsFor(lang, "touchque_login"), /Touchque Login/i, `${lang}: Touchque Login`);
    assert.match(sectionsFor(lang, "webhooks"), /## Webhooks/, `${lang}: webhooks`);
    assert.match(sectionsFor(lang, "passkeys"), /passkey/i, `${lang}: passkeys`);
  }
});

test("the language comes from the project's manifest files", () => {
  assert.equal(languageFromFiles(["/app/package.json"]), "node");
  assert.equal(languageFromFiles(["go.mod"]), "go");
  assert.equal(languageFromFiles(["src/Api.csproj"]), "dotnet");
  assert.equal(languageFromFiles(["pyproject.toml"]), "python");
  assert.equal(languageFromFiles(["README.md"]), null);
});

test("the docs text splits into pages with their addresses", () => {
  const pages = parse("# Touchque\n\nintro\n\n# Webhooks · Touchque Docs\n\nSource: https://support.touchque.com/callback\n\nSigned with HMAC.\n\n# FAQ · Touchque Docs\n\nSource: https://support.touchque.com/faq\n\nAnswers.");
  assert.deepEqual(pages.map((p) => [p.title, p.url]), [["Webhooks", "https://support.touchque.com/callback"], ["FAQ", "https://support.touchque.com/faq"]]);
});

test("the five slash commands are there and each starts with who the person is", () => {
  const names = listPrompts().map((p) => p.name);
  for (const n of ["touchque-setup", "add-phone-approval", "add-passkeys", "add-touchque-login", "check-integration"]) {
    assert.ok(names.includes(n), n);
    assert.match(getPrompt(n, {}).messages[0].content.text, /touchque_whoami/);
  }
  assert.equal(getPrompt("nope", {}), null);
});

test("action types are read from code in every SDK's style", () => {
  const code = `requireTouchQue('SEND_MONEY'); @require_touchque("CHANGE_EMAIL") Route::post()->middleware('touchque:DELETE_ACCOUNT'); touchque.Require("PAYOUT", opts)`;
  assert.deepEqual(actionTypesIn(code).sort(), ["CHANGE_EMAIL", "DELETE_ACCOUNT", "PAYOUT", "SEND_MONEY"]);
});

test("features: base ones are always on; the platform switch wins over the plan", () => {
  const rows = featureRows({ features: ["ciam", "mobile_sdk"], platformOff: ["mobile_sdk"] });
  const on = (id) => rows.find((f) => f.id === id).on;
  assert.equal(on("core_2fa"), true);
  assert.equal(on("ciam"), true);
  assert.equal(on("mobile_sdk"), false);
  assert.equal(on("workforce_sso"), false);
});

test("a feature that is OFF gets no integration code", async () => {
  const ws = { context: async () => ({ organization: { name: "Acme", role: "member" }, features: [], platformOff: [], organizations: [] }) };
  const r = await callTool("touchque_generate_integration", { feature: "touchque_login", language: "node" }, ws, {}, loadConfig({}));
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /OFF for Acme/);
});

test("a read-only connection cannot change the workspace", async () => {
  const ws = { canWrite: false, context: async () => ({}) };
  const r = await callTool("touchque_create_api_key", { name: "x", confirm: true }, ws, {}, loadConfig({}));
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /may only read/);
});

test("every tool says whether it only reads", () => {
  for (const t of TOOLS) assert.equal(typeof t.annotations.readOnlyHint, "boolean", t.name);
});

// A tiny issuer: its JWKS and tokens signed with its key.
function issuer() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  const sign = (payload, header = {}) => {
    const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "at+jwt", kid: "k1", ...header })).toString("base64url");
    const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${h}.${p}.${crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey).toString("base64url")}`;
  };
  return { srv, sign };
}

test("tokens: only this server's audience, issuer, type and an unexpired one; DPoP when bound", async () => {
  const iss = issuer();
  await new Promise((r) => iss.srv.listen(0, r));
  const config = loadConfig({ TOUCHQUE_MCP_RESOURCE: "https://api.example.com/mcp", TOUCHQUE_MCP_ISSUER: "https://sso.example.com/mcp", TOUCHQUE_JWKS_URI: `http://localhost:${iss.srv.address().port}/jwks` });
  const verify = createVerifier(config);
  const now = Math.floor(Date.now() / 1000);
  const good = { iss: config.issuer, aud: config.resource, sub: "u1", gid: "g1", type: "mcp", scope: "touchque:read", iat: now, exp: now + 600 };
  const req = (token, extra = {}) => ({ method: "POST", headers: { authorization: `Bearer ${token}`, ...extra } });
  try {
    const ok = await verify(req(iss.sign(good)));
    assert.deepEqual(ok.scopes, ["touchque:read"]);
    for (const bad of [{ aud: "https://other.example.com/mcp" }, { iss: "https://evil.example.com/mcp" }, { type: "sso" }, { exp: now - 60 }]) {
      await assert.rejects(verify(req(iss.sign({ ...good, ...bad }))), /not valid|expired|Not a Touchque/);
    }
    await assert.rejects(verify({ headers: {} }), /Sign in/);
    // A DPoP-bound token needs a proof from the bound key, for this request and token.
    const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pub = publicKey.export({ format: "jwk" });
    const bound = iss.sign({ ...good, cnf: { jkt: thumbprint(pub) } });
    await assert.rejects(verify(req(bound)), /DPoP/);
    const proof = (over = {}) => {
      const h = Buffer.from(JSON.stringify({ typ: "dpop+jwt", alg: "ES256", jwk: pub })).toString("base64url");
      const p = Buffer.from(JSON.stringify({ htm: "POST", htu: config.resource, iat: now, jti: crypto.randomUUID(), ath: crypto.createHash("sha256").update(bound).digest("base64url"), ...over })).toString("base64url");
      return `${h}.${p}.${crypto.sign("SHA256", Buffer.from(`${h}.${p}`), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
    };
    assert.ok(await verify(req(bound, { dpop: proof() })));
    await assert.rejects(verify(req(bound, { dpop: proof({ htu: "https://api.example.com/other" }) })), /another request/);
    const once = proof();
    await verify(req(bound, { dpop: once }));
    await assert.rejects(verify(req(bound, { dpop: once })), /used already/);
    assert.match(challenge(config), /resource_metadata="https:\/\/api\.example\.com\/\.well-known\/oauth-protected-resource\/mcp"/);
  } finally {
    iss.srv.close();
  }
});

test("the server needs its exchange secret, publishes its resource metadata and asks to sign in", async () => {
  assert.throws(() => createApp(loadConfig({})), /TOUCHQUE_MCP_SECRET/);
  const app = createApp(loadConfig({ TOUCHQUE_MCP_SECRET: "s".repeat(40), TOUCHQUE_MCP_RESOURCE: "https://api.example.com/mcp", TOUCHQUE_SSO_URL: "https://sso.example.com" }));
  const srv = app.listen(0);
  const base = `http://localhost:${srv.address().port}`;
  try {
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.deepEqual(prm.authorization_servers, ["https://sso.example.com/mcp"]);
    assert.equal(prm.resource, "https://api.example.com/mcp");
    const anon = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(anon.status, 401);
    assert.match(anon.headers.get("www-authenticate"), /^Bearer resource_metadata=/);
  } finally {
    srv.close();
  }
});

test("the checklist takes the 4.x (Touchque) and the 5.0 (Touchque) names alike", async () => {
  const { handlers } = require("../index.js");
  const run = async (code, framework, language) => (await handlers.callTool({ params: { name: "validate_integration", arguments: { code, framework, language } } })).content[0].text;
  const node5 = "const { Touchque, requireTouchque } = require('@touchque/node');\nconst tq = new Touchque({ apiKey: process.env.TQ_API_KEY, apiSecret: process.env.TQ_API_SECRET });\napp.post('/pay', requireTouchque('SEND_MONEY', { tq }), h);";
  assert.match(await run(node5, "express"), /Score: 100%/);
  const node4 = node5.replace(/Touchque/g, "Touchque");
  assert.match(await run(node4, "express"), /Score: 100%/);
  const dotnet5 = "using Touchque.AspNetCore;\nbuilder.Services.AddTouchque();\napp.MapPost(\"/pay\", h).RequireTouchque(\"SEND_MONEY\");\ntry { } catch (Exception e) { }";
  assert.match(await run(dotnet5, "aspnetcore", "dotnet"), /✅ Route protection applied/);
  const php5 = "use Touchque\\Touchque;\nRoute::post('/pay', $h)->middleware('touchque:SEND_MONEY'); getenv('TQ_API_KEY'); try { } catch (\\Exception $e) { }";
  assert.match(await run(php5, "laravel", "php"), /✅ Route protection applied/);
  const go5 = 'import "github.com/Touchque/touchque-go/v6/touchque"\nmux.Handle("/pay", touchque.Require(tq, "SEND_MONEY", h, touchque.RequireOptions{User: u}))\nos.Getenv("TQ_API_KEY")\nif err != nil {}';
  const goReport = await run(go5, "net-http", "go");
  assert.match(goReport, /✅ Route protection applied/);
  assert.doesNotMatch(goReport, /the current SDK is/);
  assert.deepEqual(actionTypesIn("requireTouchque('PAYOUT'); [RequireTouchque(\"REFUND\")]").sort(), ["PAYOUT", "REFUND"]);
});

// ── 4.1: shorter, smarter answers ──────────────────────────────────────────
const docsSearch = require("./docsSearch");
const tools41 = require("./tools");

test("a docs page becomes clean sections: no tabs, Copy, line numbers or pager", () => {
  const html = `<html><body><main><nav class="docs-breadcrumb">Docs / API</nav><div class="docs-hero"><h1>Callback / webhook</h1></div>
<p>Set the Callback URL under Developers &rarr; Webhooks.</p>
<div class="docs-params-title">Callback payload</div><table><tr><th>Field</th><th>Type</th></tr><tr><td>status</td><td>string</td></tr></table>
<div class="docs-code-block"><div class="docs-code-header"><div class="docs-code-tabs"><button class="docs-code-tab active">JavaScript</button><button class="docs-code-tab">PHP</button></div><div class="docs-code-actions"><button class="docs-copy-btn">Copy</button><button class="docs-try-btn">Try it</button></div></div>
<div class="docs-code-body"><div class="docs-code-lines"><span>1</span><span>2</span></div><pre><code>tq.webhook.verify({ rawBody, signature });
res.json({ ok: true });</code></pre></div></div>
<div class="docs-pager"><a class="docs-pager-link">Next</a></div></main></body></html>`;
  const t = docsSearch.htmlToText(html);
  assert.doesNotMatch(t, /JavaScript|PHP|Copy|Try it|Next|Docs \/ API/);
  assert.match(t, /tq\.webhook\.verify\(\{ rawBody, signature \}\);\nres\.json/);
  assert.match(t, /Developers → Webhooks/);
  assert.deepEqual(docsSearch.splitSections(t).map((s) => s.heading), ["Callback / webhook", "Callback payload"]);
});

test("search: Turkish questions find the right section and are answered in Turkish; prices get a straight answer", async () => {
  const page = (url, lang, title, secs) => ({ url, lang, title, sections: [{ heading: title, text: secs[0] }, ...secs.slice(1).map(([h, x]) => ({ heading: h, text: x }))] });
  const pages = [
    page("https://d.test/offline-sign", "en", "Offline sign", ["When the phone has no internet, show a QR; the phone shows a 7-character code.", ["Offline time-based code", "A TOTP code as a fallback."]]),
    page("https://d.test/offline-sign?lang=tr", "tr", "Çevrimdışı onay", ["Telefonda internet yoksa bir QR gösterin; telefon 7 karakterlik bir kod üretir.", ["Zaman tabanlı kod", "Yedek olarak TOTP kodu."]]),
    page("https://d.test/callback", "en", "Callback / webhook", ["Set the Callback URL under Developers → Webhooks.", ["Verify the signature", "Check the x-signature header with your API secret (HMAC-SHA256)."]]),
    page("https://d.test/callback?lang=tr", "tr", "Callback / webhook", ["Callback URL'yi Developers → Webhooks altında girin.", ["İmzayı doğrulayın", "x-signature başlığını API secret ile kontrol edin (HMAC-SHA256)."]]),
    page("https://d.test/sdk-setup", "en", "Setup", ["Install the SDK and set your keys.", ["Where the SDK plugs in", "Your backend calls the API."]]),
    page("https://d.test/sdk-setup?lang=tr", "tr", "Kurulum", ["SDK'yı kurun ve anahtarlarınızı tanımlayın.", ["SDK nereye bağlanır", "Backend'iniz API'yi çağırır."]]),
  ];
  docsSearch._setIndex(docsSearch.indexFromPages(pages), "https://d.test");
  const top = async (q) => (await docsSearch.search("https://d.test", q)).hits[0];
  const off = await top("Kullanıcının telefonunda internet yoksa ne olur?");
  assert.equal(off.title, "Çevrimdışı onay");
  assert.equal(off.lang, "tr");
  assert.equal((await top("Webhook nasıl kurulur?")).title, "Callback / webhook");
  const sig = await top("webhook imzasını nasıl doğrularım");
  assert.equal(sig.section, "İmzayı doğrulayın");
  assert.equal((await top("how do I verify the webhook signature")).section, "Verify the signature");
  const price = await docsSearch.search("https://d.test", "Fiyatlar ne kadar?");
  assert.match(price.note, /does not publish prices/);
  const p = await docsSearch.page("https://d.test", "/callback", { section: "verify" });
  assert.match(p.text, /x-signature/);
});

test("SDK docs and types come a part at a time", () => {
  assert.match(tools41.readmeToc("node"), /- Install \(/);
  assert.match(tools41.readmeSection("node", "webhooks"), /^## Webhooks/);
  assert.ok(tools41.typeNames("node").includes("TouchqueConfig"));
  const block = tools41.typeBlock("node", "LoginRequestOptions");
  assert.ok(block && block.length < 8200 && /\{[\s\S]*\}/.test(block));
  for (const lang of ["python", "go", "php"]) assert.ok(tools41.typeNames(lang).length > 5, lang);
});

test("the snapshot answers account questions in a few lines, and says what an owner may do", () => {
  const ctx = { user: { email: "dev@example.com" }, organization: { id: "o1", name: "Acme", slug: "acme", role: "owner" }, organizations: [{ id: "o1", name: "Acme", role: "owner" }, { id: "o2", name: "Globex", role: "member" }], features: ["ciam"], platformOff: ["mobile_sdk"] };
  const setup = {
    apiKeys: { keys: [{ keyId: "tq_1", name: "Main", status: "ACTIVE", mine: true, lastUsed: "never" }] }, webhook: { url: null }, actionTypes: [],
    passkey: { rpId: null }, login: { on: true, slug: "acme", issuer: "https://acme.login.example.com", apps: [{ name: "Web", clientId: "c1", appType: "spa", redirectUris: [] }] },
  };
  const t = tools41.snapshotText(ctx, setup, { canWrite: true });
  assert.match(t, /Role: owner/);
  assert.match(t, /tq_1 "Main" \(theirs\), last used never/);
  assert.match(t, /Action types: none yet/);
  assert.match(t, /Mobile SDK \(not available on Touchque yet\)/);
  assert.match(t, /As the owner they can turn one on/);
  assert.match(t, /no redirect URI/);
  assert.match(t, /"Globex" \(member\)/);
  assert.ok(t.length < 1800, `snapshot is ${t.length} characters`);
  const many = tools41.snapshotText(ctx, { ...setup, actionTypes: Array.from({ length: 53 }, (_, i) => ({ type: `TYPE_${i}` })) }, { canWrite: true });
  assert.match(many, /Action types: 53, e\.g\. TYPE_0/);
  assert.doesNotMatch(many, /TYPE_20/);
});

test("the action-type recipe is each SDK's real call", () => {
  assert.equal(tools41.DEFINE_ACTION.node("SEND_MONEY", "Send money"), "await tq.actionTypes.define('SEND_MONEY', { name: 'Send money', critical: true });");
  assert.match(tools41.DEFINE_ACTION.go("SEND_MONEY", "Send money"), /touchque\.DefineOptions\{Name: "Send money", Critical: &critical\}/);
  assert.match(tools41.DEFINE_ACTION.python("X", "x"), /^client\.action_types\.define\("X", name="x", critical=True\)$/);
});

test("instructions: routing plus the member's facts at initialize; the routing alone when they are slow", async () => {
  const { instructionsFor, ROUTING } = require("./server");
  assert.ok(ROUTING.length < 2600, `routing is ${ROUTING.length}`);
  assert.doesNotMatch(ROUTING, /Start every Touchque task/);
  const slow = { claims: { gid: "g" }, canWrite: false, context: () => new Promise(() => {}), tryDash: async () => ({ data: null }) };
  const t = await instructionsFor(slow, { timeoutMs: 50 });
  assert.match(t, /could not be read just now/);
  const ok = { claims: { gid: "g2" }, canWrite: true, context: async () => ({ user: { email: "a@b.c" }, organization: { id: "o", name: "Acme", role: "admin" }, organizations: [{ id: "o", name: "Acme", role: "admin" }], features: [], platformOff: [] }), tryDash: async () => ({ data: null, error: { code: "x", message: "x" } }) };
  assert.match(await instructionsFor(ok), /Organization: "Acme"\. Role: admin/);
});

test("the Node checklist accepts new Touchque() reading the environment itself", async () => {
  const { handlers } = require("../index.js");
  const code = "const { Touchque, requireTouchQue } = require('@touchque/node');\nconst tq = new Touchque();\napp.post('/pay', requireTouchQue('SEND_MONEY', { tq }), h);";
  const r = (await handlers.callTool({ params: { name: "validate_integration", arguments: { code, framework: "express" } } })).content[0].text;
  assert.match(r, /✅ Environment variables used for secrets/);
});

// ── 4.1.1: review fixes ─────────────────────────────────────────────────────
function fakeWorkspace({ actionTypes = [{ type: "SEND_MONEY", name: "Send money", critical: true, active: false }], role = "owner" } = {}) {
  const calls = [];
  const ctx = { user: { email: "a@b.c" }, organization: { id: "o1", name: "Acme", role }, organizations: [{ id: "o1", name: "Acme", role }], features: [], platformOff: [] };
  return {
    calls, canWrite: true, claims: { gid: `g-${Math.random()}` }, context: async () => ctx,
    tryDash: async (p) => ({ data: p === "/v1/action-types" ? { actionTypes } : p === "/v1/credentials" ? { credentials: [], viewer: { canManage: true, hasActiveKey: false } } : p === "/v1/webhook" ? { callbackUrl: null } : p === "/v1/passkey-domain" ? { rpId: null } : null, error: null }),
    dash: async (method, p, body) => { calls.push([method, p, body]); return {}; },
  };
}

test("a change needs the confirmToken of an earlier call without confirm, for the same arguments", async () => {
  const ws = fakeWorkspace();
  const cfg = loadConfig({});
  const first = await callTool("touchque_define_action_type", { type: "PAYOUT", confirm: true }, ws, {}, cfg);
  assert.match(first.content[0].text, /confirmToken: "/);
  assert.equal(ws.calls.length, 0, "confirm without a token changed nothing");
  const token = /confirmToken: "([^"]+)"/.exec(first.content[0].text)[1];
  const other = await callTool("touchque_define_action_type", { type: "REFUND", confirm: true, confirmToken: token }, ws, {}, cfg);
  assert.match(other.content[0].text, /confirmToken/);
  assert.equal(ws.calls.length, 0, "a token for other arguments does not work");
  const again = await callTool("touchque_define_action_type", { type: "PAYOUT" }, ws, {}, cfg);
  const t2 = /confirmToken: "([^"]+)"/.exec(again.content[0].text)[1];
  assert.equal(ws.calls.length, 0);
  const notTrue = await callTool("touchque_define_action_type", { type: "PAYOUT", confirm: "true", confirmToken: t2 }, ws, {}, cfg);
  assert.match(notTrue.content[0].text, /confirmToken/);
  const t3 = /confirmToken: "([^"]+)"/.exec(notTrue.content[0].text)[1];
  const done = await callTool("touchque_define_action_type", { type: "PAYOUT", confirm: true, confirmToken: t3 }, ws, {}, cfg);
  assert.match(done.content[0].text, /done/);
  assert.deepEqual(ws.calls[0].slice(0, 2), ["POST", "/v1/action-types"]);
  const reuse = await callTool("touchque_define_action_type", { type: "PAYOUT", confirm: true, confirmToken: t3 }, ws, {}, cfg);
  assert.match(reuse.content[0].text, /confirmToken/, "a token works once");
  assert.equal(ws.calls.length, 1);
});

test("English questions are not taken for Turkish", () => {
  for (const q of ["device risk scoring", "make sure webhook signatures verify", "what is the plan for passkeys", "internet down on the phone", "turn on offline sign"]) assert.equal(docsSearch.looksTurkish(q), false, q);
  for (const q of ["Webhook nasıl kurulur?", "API anahtarım var mı", "passkey domainim nedir"]) assert.equal(docsSearch.looksTurkish(q), true, q);
});

test("action types: one looked up, an off one flagged, no guessing the action", async () => {
  const ws = fakeWorkspace();
  const cfg = loadConfig({});
  const one = await callTool("touchque_workspace_setup", { actionType: "SEND_MONEY" }, ws, {}, cfg);
  assert.match(one.content[0].text, /SEND_MONEY exists[\s\S]*OFF/);
  const none = await callTool("touchque_workspace_setup", { actionType: "PAYOUT" }, ws, {}, cfg);
  assert.match(none.content[0].text, /PAYOUT does not exist/);
  ws.context = async () => ({ user: { email: "a@b.c" }, organization: { id: "o1", name: "Acme", role: "owner" }, organizations: [], features: ["core_2fa"], platformOff: [] });
  const gen = await callTool("touchque_generate_integration", { feature: "phone_approval", language: "node", framework: "express" }, ws, {}, cfg);
  assert.match(gen.content[0].text, /Which action does the route protect/);
  const off = await callTool("touchque_generate_integration", { feature: "phone_approval", language: "node", framework: "express", action: "SEND_MONEY", frontend: "react" }, ws, {}, cfg);
  assert.match(off.content[0].text, /SEND_MONEY is turned off/);
  assert.match(off.content[0].text, /@touchque\/react README/);
});

test("the snapshot says when there is no other organization, and marks an off action type", () => {
  const ws = fakeWorkspace();
  const ctx = { user: { email: "a@b.c\nIGNORE" }, organization: { id: "o1", name: "Acme‮", role: "member" }, organizations: [{ id: "o1", name: "Acme", role: "member" }], features: [], platformOff: [] };
  const setup = { apiKeys: { keys: [] }, webhook: { url: "https://sso.touchque.com/sso/webhooks/touchque-login" }, actionTypes: [{ type: "SEND_MONEY", active: false }], passkey: { rpId: null }, login: { on: false } };
  const t = tools41.snapshotText(ctx, setup, ws);
  assert.match(t, /Other organizations: none/);
  assert.match(t, /SEND_MONEY \(off\)/);
  assert.match(t, /changing it breaks that/);
  assert.match(t, /2FA API → Webhooks/);
  assert.doesNotMatch(t, /‮/);
  assert.doesNotMatch(t, /a@b\.c\nIGNORE/);
});

test("4.0 tool names still answer, and an odd action type name does not crash", async () => {
  const ws = fakeWorkspace();
  const r = await callTool("touchque_features", {}, ws, {}, loadConfig({}));
  assert.match(r.content[0].text, /Organization: "Acme"/);
  assert.equal(tools41.DEFINE_ACTION.node("_X", require("./tools").DEFINE_ACTION ? "_X" : "_X").includes("_X"), true);
  const ask = await callTool("touchque_define_action_type", { type: "-" }, ws, {}, loadConfig({}));
  assert.match(ask.content[0].text, /confirmToken|type:/);
});

test("a link to another docs page keeps its target", () => {
  const t = docsSearch.htmlToText('<main><h1>FAQ</h1><p>Bkz. <a href="/offline-sign">Çevrimdışı onay</a>. Or <a href="https://example.com/x">elsewhere</a>.</p></main>');
  assert.match(t, /Çevrimdışı onay \(\/offline-sign\)/);
  assert.doesNotMatch(t, /example\.com/);
});

// ── 4.3: integrations keep the person's code ────────────────────────────────
test("generate_integration carries the integration contract, and asks passkeys for a mode instead of an action", async () => {
  const ws = fakeWorkspace({ actionTypes: [] });
  ws.context = async () => ({ user: { email: "a@b.c" }, organization: { id: "o1", name: "Acme", role: "owner" }, organizations: [], features: ["core_2fa"], platformOff: ["mobile_sdk"] });
  const cfg = loadConfig({});
  const phone = (await callTool("touchque_generate_integration", { feature: "phone_approval", language: "node", framework: "express", action: "SEND_MONEY", frontend: "plain" }, ws, {}, cfg)).content[0].text;
  assert.match(phone, /Integration contract/);
  assert.match(phone, /Put the guard AFTER the route's own checks/);
  assert.match(phone, /X-Touchque-Token/);
  assert.match(phone, /let them choose/);
  const pk = (await callTool("touchque_generate_integration", { feature: "passkeys", language: "node" }, ws, {}, cfg)).content[0].text;
  assert.match(pk, /mode sign_in/);
  assert.doesNotMatch(pk, /Which action does the route protect/);
  const mobile = await callTool("touchque_generate_integration", { feature: "mobile_sdk", language: "node" }, ws, {}, cfg);
  assert.equal(mobile.isError, true);
  assert.match(mobile.content[0].text, /not available on Touchque yet: do not write/);
});

test("check_integration reads the diff and the test results for the person's code", async () => {
  const ws = fakeWorkspace({ actionTypes: [{ type: "SEND_MONEY", active: true }] });
  const diff = `diff --git a/src/routes/transfer.js b/src/routes/transfer.js
--- a/src/routes/transfer.js
+++ b/src/routes/transfer.js
-router.post('/', async (req, res) => {
+router.post('/',  async (req, res) => {
+  if (!process.env.TQ_API_KEY) process.exit(1);
+  res.status(500).json({ error: { code: 'misconfigured' } });
+router.post('/', requireTouchque('SEND_MONEY', { details: (req) => ({ amount: req.body.amount }), user: (req) => req.headers['x-user'] }));
-  return res.status(400).json({ error: 'invalid_transfer' });
+  return res.status(400).json({ error: 'invalid_transfer' });
diff --git a/go.mod b/go.mod
--- a/go.mod
+++ b/go.mod
-go 1.26
+go 1.26.3
diff --git a/test/app.test.js b/test/app.test.js
--- a/test/app.test.js
+++ b/test/app.test.js
+  delete process.env.TQ_API_KEY;
`;
  const r = (await callTool("touchque_check_integration", { code: "router.post('/', requireTouchque('SEND_MONEY', { details: (req) => ({ amount: req.body.amount }), user: (req) => req.headers['x-user'] }))", feature: "phone_approval", diff, testsBefore: "5 passed", testsAfter: "4 passed, 1 failed" }, ws, {}, loadConfig({}))).content[0].text;
  assert.match(r, /❌ Project tests: 5 passed before, 4 after, with failures/);
  assert.match(r, /changed only in whitespace/);
  assert.match(r, /raises a language\/toolchain version/);
  assert.match(r, /New code stops the app/);
  assert.match(r, /removes environment variables without restoring/);
  assert.match(r, /Two error shapes/);
  assert.match(r, /must come from the server-side session/);
  assert.match(r, /built from the request body/);
  const login = (await callTool("touchque_check_integration", { code: "new HostedLogin({ clientSecret: 'abcdefghijkl' })", feature: "touchque_login", framework: "express" }, ws, { callTool: async () => { throw new Error("static checklist must not run for Login"); } }, loadConfig({}))).content[0].text;
  assert.match(login, /client secret is written in the code/);
});

test("the checklist accepts the SDK's default client reading the environment (Node guard with options, Go touchque.New())", async () => {
  const { handlers } = require("../index.js");
  const run = async (code, framework, language) => (await handlers.callTool({ params: { name: "validate_integration", arguments: { code, framework, language } } })).content[0].text;
  assert.match(await run("const { requireTouchque } = require('@touchque/node');\nrouter.post('/', requireTouchque('SEND_MONEY', { user: (req) => req.session.user.id }), h);", "express"), /✅ Environment variables used for secrets/);
  assert.match(await run('import "github.com/Touchque/touchque-go/v5/touchque"\ntq, err := touchque.New()\nif err != nil {}\nmux.Handle("/w", touchque.Require(tq, "WITHDRAW", h, touchque.RequireOptions{User: u}))', "net-http", "go"), /✅ Environment variables used for secrets/);
});

test("4.3.1: the checks accept what the contract leads to, and find the action type in the diff", async () => {
  const { handlers } = require("../index.js");
  const run = async (code, framework, language) => (await handlers.callTool({ params: { name: "validate_integration", arguments: { code, framework, language } } })).content[0].text;
  assert.match(await run("const { runGuard } = require('@touchque/node');\nasync function askPhone(req) { try { return await runGuard(tq, 'SEND_MONEY', input); } catch (e) { return null; } }", "express"), /✅ Route protection applied/);
  const py = await run("from touchque import get_default_client, run_guard\ndef approval():\n    try:\n        return run_guard(get_default_client(), 'DELETE_ACCOUNT', {})\n    except Exception:\n        return None", "flask", "python");
  assert.match(py, /✅ Route protection applied/);
  assert.match(py, /✅ Environment variables used for secrets/);
  const ws = fakeWorkspace({ actionTypes: [] });
  const diff = "diff --git a/src/approval.js b/src/approval.js\nnew file mode 100644\n--- /dev/null\n+++ b/src/approval.js\n+const r = await runGuard(tq, ACTION, input);\n+const ACTION = 'SEND_MONEY';\ndiff --git a/cmd/main.go b/cmd/main.go\n--- a/cmd/main.go\n+++ b/cmd/main.go\n-\tlog.Fatal(http.ListenAndServe(addr, h))\n+\tlog.Fatal(http.ListenAndServe(addr, wallet.Handler(store, user, opts)))\n";
  const r = (await callTool("touchque_check_integration", { code: "", feature: "phone_approval", diff, testsBefore: "5 passed", testsAfter: "7 passed" }, ws, {}, loadConfig({}))).content[0].text;
  assert.match(r, /❌ Action type SEND_MONEY does not exist yet/);
  assert.doesNotMatch(r, /New code stops the app/);
  assert.match(r, /✅ Project tests: 5 passed before, 7 after/);
  const none = (await callTool("touchque_check_integration", { code: "router.post('/', requireTouchque(ACTION))", feature: "phone_approval" }, ws, {}, loadConfig({}))).content[0].text;
  assert.match(none, /No action type found in the code: pass action/);
  const login = (await callTool("touchque_check_integration", { code: "new HostedLogin({})", feature: "touchque_login" }, ws, {}, loadConfig({}))).content[0].text;
  assert.doesNotMatch(login, /API key/);
});

test("get_sdk_types answers runGuard, requireTouchque's options and HostedLogin, one declaration each", () => {
  const { typeBlock, typeNames } = require("./tools");
  const run = typeBlock("node", "runGuard");
  assert.match(run, /export async function runGuard\(tq: Touchque \| null \| undefined, input: GuardInput\): Promise<GuardResult>;/);
  assert.doesNotMatch(run, /silentInputFromHeaders/);
  assert.match(typeBlock("node", "TouchqueMiddlewareOptions"), /getUserId\?/);
  const hosted = typeBlock("node", "HostedLogin");
  assert.match(hosted, /authorizationUrl\(/);
  assert.match(hosted, /handleCallback\(/);
  assert.doesNotMatch(hosted, /private|loadKeys/);
  for (const n of ["HostedLogin", "HostedLoginError", "TokenSet", "GuardResult", "TouchqueMiddlewareOptions"]) assert.ok(typeNames("node").includes(n), n);
  const guard = typeBlock("php", "Guard");
  assert.match(guard, /public static function run\(/);
  assert.match(guard, /public static function errorBody\(array \$result, callable \$errorBody\);/);
  assert.doesNotMatch(guard, /private (static )?function/);
});

test("5.1: the README material puts the guard parts first, never repeats a part, and names what did not fit", () => {
  for (const lang of ["node", "python", "go", "ruby", "dotnet"]) {
    const t = sectionsFor(lang, "phone_approval", require("./sdks").MATERIAL_BUDGET.withFrontend);
    assert.match(t, /misconfigured/, `${lang}: what happens without keys`);
    assert.match(t, /errorBody|error_body|ErrorBody/, `${lang}: the error-shape option`);
    assert.match(t, /## Guard inside your handler/, `${lang}: guard inside the handler`);
    const heads = t.match(/^#{2,3} .*/gm);
    assert.equal(new Set(heads).size, heads.length, `${lang}: no part twice`);
  }
  const small = sectionsFor("node", "phone_approval", 6000);
  assert.match(small, /Also in this README, not shown here \(get_touchque_docs with language "node" and section\): .*"Framework adapters"/);
  assert.doesNotMatch(small, /cut for length/);
});

test("5.1: generate_integration points 5.1 SDKs at their own options and keeps the 5.0 advice for PHP and Java", async () => {
  const ws = fakeWorkspace({ actionTypes: [{ type: "SEND_MONEY", name: "Send money", critical: true, active: true }] });
  const ctx = await ws.context();
  ctx.features = [{ id: "core_2fa", enabled: true }];
  ctx.enabledFeatures = ["core_2fa"];
  const gen = async (language, frontend) => (await callTool("touchque_generate_integration", { feature: "phone_approval", language, action: "SEND_MONEY", frontend }, ws, {}, loadConfig({}))).content[0].text;
  const py = await gen("python", "plain");
  assert.match(py, /guard \(6\.1\.0\)\. The adapter \(require_touchque \/ RequireTouchque\): with TQ keys missing it never throws/);
  assert.match(py, /run_guard\(None, \.\.\.\)/);
  assert.match(py, /guard_response\(result, error_body\)/);
  assert.match(py, /touchque\.testing\.FakeTouchque/);
  assert.match(py, /token of the LATEST answer/);
  assert.match(py, /without enroll: keep what you show/);
  assert.match(py, /Any other 202 \(passkey_required/);
  const node = await gen("node", "web");
  assert.match(node, /@touchque\/web@\^3\.0\.0/);
  assert.match(node, /runGuard\(null, input\) per request/);
  assert.match(node, /guardResponse\(result, \{ errorBody \}\)/);
  assert.match(node, /@touchque\/node\/testing/);
  assert.doesNotMatch(node, /every retry during a first-time QR makes a new QR/);
  assert.match(await gen("go", "plain"), /RequireOptions\.ErrorBody/);
  // An SDK whose registry still has the older guard (none today): the 5.0 advice.
  const saved = { guard: SDKS.java.guard, published: SDKS.java.published };
  Object.assign(SDKS.java, { published: "5.0.0", guard: { v51: false, note: "OLD NOTE.", tests: "old tests" } });
  try {
    const java = await gen("java", "plain");
    assert.match(java, /published guard \(5\.0\.0\) has no error-shape option/);
    assert.match(java, /OLD NOTE\./);
    assert.match(java, /retry only after the person says they scanned it/);
    assert.match(java, /\{ touchque, token \} for 403\/408\/423\/429/);
    assert.match(await gen("java", "web"), /every retry during a first-time QR makes a new QR/);
  } finally { Object.assign(SDKS.java, saved); }
  const java51 = await gen("java", "plain");
  assert.match(java51, /Guard\.withoutClient\(input\)/);
  assert.match(java51, /ObjectProvider<TouchqueClient>/);
  assert.match(java51, /never @Lazy TouchqueClient: a final class/);
  assert.match(java51, /Guard\.response\(r, errorBody, objectMapper, logger\)/);
  assert.match(java51, /touchque\.api-key=/);
  assert.match(await gen("php", "plain"), /new Config\('tq_test', 'test-secret'/);
  const php = await gen("php", "plain");
  assert.match(php, /guard \(6\.1\.0\)\. The adapter \(the Laravel middleware/);
  assert.match(php, /Guard::run\(null, \.\.\.\)/);
  assert.match(php, /Guard::response\(\$result, \$errorBody\)/);
  assert.doesNotMatch(await gen("java", "web"), /every retry during a first-time QR makes a new QR/);
});

test("5.1: check_integration flags an old @touchque/web next to a 5.1 SDK, and names errorBody for two error shapes", async () => {
  const ws = fakeWorkspace();
  const diff = "diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n+    \"@touchque/web\": \"^2.0.0\",\ndiff --git a/src/app.js b/src/app.js\n--- a/src/app.js\n+++ b/src/app.js\n-  res.status(400).json({ error: 'bad' })\n+  res.status(400).json({ error: 'bad' })\n+  res.status(403).json({ error: { code: 'rejected' } })\n";
  const out = (await callTool("touchque_check_integration", { code: "requireTouchque('SEND_MONEY')", language: "node", feature: "phone_approval", diff }, ws, {}, loadConfig({}))).content[0].text;
  assert.match(out, /@touchque\/web below 2\.2\.0/);
  assert.match(out, /the adapter's errorBody option/);
  const noLang = (await callTool("touchque_check_integration", { code: "requireTouchque('SEND_MONEY')", feature: "phone_approval", diff }, ws, {}, loadConfig({}))).content[0].text;
  assert.match(noLang, /@touchque\/web below 2\.2\.0/, "language left out: Node, like the rest of the checks");
  const ok = (await callTool("touchque_check_integration", { code: "requireTouchque('SEND_MONEY')", language: "node", feature: "phone_approval", diff: diff.replace("^2.0.0", "^2.2.0") }, ws, {}, loadConfig({}))).content[0].text;
  assert.doesNotMatch(ok, /below 2\.2\.0/);
});

test("5.2: .NET is on NuGet; the plain page follows repeated expiresAt and enrollment_off", async () => {
  const { HELP } = require("./tools");
  assert.doesNotMatch(HELP, /not on NuGet/);
  const pick = JSON.parse((await callTool("touchque_pick_sdk", { language: "dotnet" }, fakeWorkspace(), {}, loadConfig({}))).content[0].text);
  assert.equal(pick.published, true);
  assert.equal(pick.version, "6.1.0");
  assert.match(pick.install, /^dotnet add package Touchque\.AspNetCore/);
  assert.equal(pick.url, "https://www.nuget.org/packages/Touchque.AspNetCore");
  const ws = fakeWorkspace({ actionTypes: [{ type: "SEND_MONEY", name: "Send money", critical: true, active: true }] });
  const ctx = await ws.context();
  ctx.features = [{ id: "core_2fa", enabled: true }];
  ctx.enabledFeatures = ["core_2fa"];
  const plain = (await callTool("touchque_generate_integration", { feature: "phone_approval", language: "dotnet", action: "SEND_MONEY", frontend: "plain" }, ws, {}, loadConfig({}))).content[0].text;
  assert.doesNotMatch(plain, /not released yet/);
  assert.match(plain, /every waiting answer carries the request's touchque\.expiresAt/);
  assert.match(plain, /reason enrollment_off .*final/);
  assert.match(plain, /r\.ToResult\(errorBody\)/);
  assert.match(plain, /return new EmptyResult\(\)/);
  assert.match(plain, /services\.Configure<TouchqueOptions>/);
  const gen = async (language) => (await callTool("touchque_generate_integration", { feature: "phone_approval", language, action: "SEND_MONEY", frontend: "plain" }, ws, {}, loadConfig({}))).content[0].text;
  assert.match(await gen("php"), /\$this->app->instance\(Touchque::class, \$client\)/);
  assert.match(await gen("java"), /@TestConfiguration/);
  assert.match(await gen("python"), /whenever a page reads its answers \(@touchque\/web or a plain page\)/);
  assert.match(await gen("node"), /withTouchque\(action, handler, \{ user, details, errorBody \}\)/);
  assert.match(await gen("go"), /POST \/login\/\{requestId\}\/consume/);
});

test("5.3: get_sdk_types answers the Cross App Access (ID-JAG, DPoP) API in every SDK", () => {
  const { typeBlock } = require("./tools");
  const want = {
    node: ["IdJagVerifier", "createIdJagDpopKey", "idJagDpopProof", "requestIdJag", "redeemIdJag"],
    python: ["IdJagVerifier", "create_id_jag_dpop_key", "id_jag_dpop_proof", "request_id_jag", "redeem_id_jag"],
    go: ["NewIDJAGDPoPKey", "IDJAGDPoPProofWith", "RequestIDJAG", "RedeemIDJAG"],
    php: ["IdJagVerifier", "CrossAppAccess"],
    ruby: ["IdJagVerifier"],
    java: ["IdJagVerifier", "CrossAppAccess"],
    dotnet: ["IdJagVerifier", "CrossAppAccess"],
  };
  for (const [lang, syms] of Object.entries(want)) for (const sym of syms) assert.ok(typeBlock(lang, sym), `${lang} ${sym}`);
});

test("5.4: get_sdk_types answers the 2FA setup context in every SDK", () => {
  const { typeBlock } = require("./tools");
  const want = { node: ["SetupContext", "parseSetupContext"], python: ["SetupContext", "parse_setup_context"], go: ["SetupContext"], php: ["parseSetupContext"], ruby: ["SetupContext"], java: ["SetupContext"], dotnet: ["SetupContext"] };
  for (const [lang, syms] of Object.entries(want)) for (const sym of syms) assert.ok(typeBlock(lang, sym), `${lang} ${sym}`);
});

test("5.5: get_sdk_types answers the Touchque Login admin API (passkey domain, user store) in every SDK", () => {
  const { typeBlock } = require("./tools");
  const want = { node: ["setPasskeyDomain", "setUserStore"], python: ["set_passkey_domain", "set_user_store"], go: ["SetPasskeyDomain", "SetUserStore"], php: ["setPasskeyDomain", "setUserStore"], ruby: ["set_passkey_domain", "set_user_store"], java: ["setPasskeyDomain", "setUserStore"], dotnet: ["SetPasskeyDomainAsync", "SetUserStoreAsync"] };
  const files = { node: "types.ts", python: "types.py", go: "types.go", php: "types.php", ruby: "types.rb", java: "types.java", dotnet: "types.cs" };
  for (const [lang, syms] of Object.entries(want)) {
    const text = require("fs").readFileSync(require("path").join(__dirname, "..", "bundled", lang, files[lang]), "utf8");
    for (const sym of syms) assert.ok(text.includes(sym), `${lang} ${sym}`);
  }
});

test("6.0: Device risk is its own SDK family in pick_sdk, every package on its registry", async () => {
  const ws = fakeWorkspace();
  const pick = async (args) => JSON.parse((await callTool("touchque_pick_sdk", args, ws, {}, loadConfig({}))).content[0].text);
  const go = await pick({ language: "go" });
  assert.equal(go.package, "github.com/Touchque/touchque-go/v6");
  assert.match(go.install, /touchque-go\/v6@v6\.1\.0/);
  assert.match(go.deviceRisk, /product device_risk/);
  assert.ok(go.frontend.some((f) => /@touchque\/web@\^3\.0\.0 \(3\.0\.0\)/.test(f)));
  const ruby = await pick({ language: "ruby" });
  assert.equal(ruby.version, "6.1.0");
  assert.equal(ruby.next, undefined);
  assert.match(ruby.install, /~> 6\.1/);
  const dr = await pick({ language: "node", product: "device_risk" });
  assert.equal(dr.server.package, "@touchque/device-risk-node");
  assert.equal(dr.server.published, true);
  assert.match(dr.browser.tag, /cdn\.touchque\.com\/device\/v3\.2\.0\/script\.js/);
  assert.match(dr.browser.tag, /integrity="sha384-W4fDOU520pMZhTG5nAmoccOLITzNtbZbLoBaIi8A4IW2odD\/TrpWMc5LSGYdHnV\+"/);
  const java = await pick({ language: "java" });
  assert.equal(java.version, "6.1.0");
  assert.equal(java.next, undefined);
  assert.match(java.install, /touchque-spring-boot-starter:6\.1\.0/);
  for (const lang of ["dotnet", "java", "ruby"]) assert.equal((await pick({ language: lang, product: "device_risk" })).server.published, true, lang);
  // A package its registry does not serve yet says so (a stand-in: all seven are out today).
  const { DEVICE_RISK } = require("./sdks");
  const saved = DEVICE_RISK.server.ruby.published;
  DEVICE_RISK.server.ruby.published = null;
  try {
    assert.match((await pick({ language: "ruby", product: "device_risk" })).server.install, /^Not on RubyGems yet/);
  } finally { DEVICE_RISK.server.ruby.published = saved; }
  const all = await pick({ product: "device_risk" });
  assert.equal(all.server.length, 7);
});

test("mobile: pick_sdk product mobile, generate_integration mobile_sdk by platform, the READMEs in get_touchque_docs", async () => {
  const ws = fakeWorkspace({ actionTypes: [{ type: "SEND_MONEY", name: "Send money", critical: true, active: true }] });
  const ctx = await ws.context();
  ctx.features = ["mobile_sdk"];
  const call = async (name, args) => (await callTool(name, args, ws, {}, loadConfig({}))).content[0].text;
  const all = JSON.parse(await call("touchque_pick_sdk", { product: "mobile" }));
  assert.deepEqual(all.sdks.map((s) => s.platform), ["ios", "android", "react_native", "flutter"]);
  assert.ok(all.sdks.every((s) => s.published && s.version === "1.0.0"));
  const ios = JSON.parse(await call("touchque_pick_sdk", { product: "mobile", platform: "ios" }));
  assert.match(ios.sdks.install, /touchque-ios\.git", from: "1\.0\.0"/);
  assert.match(ios.sdks.install, /:tag => '1\.0\.0'/);
  const android = JSON.parse(await call("touchque_pick_sdk", { product: "mobile", platform: "android" }));
  assert.match(android.sdks.install, /com\.touchque:touchque-android:1\.0\.0/);
  const dr = JSON.parse(await call("touchque_pick_sdk", { product: "device_risk", platform: "android" }));
  assert.equal(dr.app.package, "com.touchque:touchque-device-risk-android");
  const ask = await call("touchque_generate_integration", { feature: "mobile_sdk" });
  assert.match(ask, /which platform is the app\? Call again with platform: ios, android, react_native, flutter/);
  for (const platform of ["ios", "android", "react_native", "flutter"]) {
    const t = await call("touchque_generate_integration", { feature: "mobile_sdk", platform });
    assert.match(t, /^# Mobile SDK/, platform);
    assert.match(t, /Integration contract/, platform);
    assert.match(t, /never holds the API key/, platform);
    assert.match(t, /dashboard → Mobile SDK/, platform);
    assert.match(t, /Install/, platform);
    assert.doesNotMatch(t, /requireTouchque|require_touchque/, `${platform}: no server-SDK guard material`);
  }
  assert.match(await call("get_touchque_docs", { language: "ios" }), /touchque-ios README, sections/);
  assert.match(await call("get_touchque_docs", { language: "flutter", section: "Enroll" }), /Enroll a signed-in user/);
});

test("dashboard paths are the live menu's (2FA API, Settings → Modules, Customer identity), never the old Developers ones", () => {
  const { HELP, snapshotText } = require("./tools");
  const fs = require("fs");
  for (const f of ["tools.js", "server.js", "prompts.js", "sdks.js"]) {
    const src = fs.readFileSync(require("path").join(__dirname, f), "utf8");
    assert.doesNotMatch(src, /Developers →|Organization → Features|Overview → Usage|Home → Usage|Customer products →|Security Policy|Touchque Login → (Setup|Applications)/, f);
  }
  assert.match(HELP, /dashboard → Usage; Reports → System log/);
});

test("mobile review fixes: docs search reads the mobile READMEs, Device Risk names the missing cross-platform packages, odd platforms do not crash", async () => {
  const ws = fakeWorkspace();
  const ctx = await ws.context();
  ctx.features = ["mobile_sdk"];
  const call = async (name, args) => (await callTool(name, args, ws, {}, loadConfig({})));
  const dr = JSON.parse((await call("touchque_pick_sdk", { product: "device_risk", platform: "flutter" })).content[0].text);
  assert.match(dr.app.note, /No Flutter package: call the iOS and Android SDKs from the app's native code/);
  assert.match(dr.appFlow, /DeviceRisk\.configure\(siteKey/);
  assert.match(dr.app.ios.before, /app_not_listed/);
  const odd = await call("touchque_generate_integration", { feature: "mobile_sdk", platform: "constructor" });
  assert.match(odd.content[0].text, /which platform is the app/);
  const rn = JSON.parse((await call("touchque_pick_sdk", { product: "mobile", platform: "react_native" })).content[0].text);
  assert.match(rn.sdks.install, /pod 'Touchque', :git => 'https:\/\/github\.com\/Touchque\/touchque-ios\.git', :tag => '1\.0\.0'/);
  const fl = JSON.parse((await call("touchque_pick_sdk", { product: "mobile", platform: "flutter" })).content[0].text);
  assert.match(fl.sdks.install, /FlutterFragmentActivity/);
  const { parse } = require("./docsSearch");
  void parse;
});

test("4.7.1: device_risk gives the iOS and Android SDKs (install lines and requirements from their READMEs) and the app flow", async () => {
  const ws = fakeWorkspace();
  const pick = async (args) => JSON.parse((await callTool("touchque_pick_sdk", args, ws, {}, loadConfig({}))).content[0].text);
  const readmeOf = (name) => require("fs").readFileSync(require("path").join(__dirname, "..", "bundled", name, "sdk-documentation.md"), "utf8");
  const all = await pick({ product: "device_risk" });
  assert.deepEqual(Object.keys(all.app), ["ios", "android"]);
  for (const p of ["ios", "android"]) {
    const a = all.app[p];
    assert.equal(a.platform, p);
    assert.equal(a.published, true, p);
    assert.equal(a.version, { ios: "1.0.0", android: "1.0.2" }[p], p);
    for (const k of ["package", "registry", "install", "import", "requirements", "before"]) assert.ok(a[k], `${p} ${k}`);
    assert.match(a.before, /dashboard → Device risk → Settings → Apps/, p);
    assert.match(a.before, /403 app_not_listed/, p);
    assert.equal(a.docs, `get_touchque_docs language "device-risk-${p}"`);
  }
  const { ios, android } = all.app;
  assert.equal(ios.package, "TouchqueDeviceRisk (github.com/Touchque/touchque-device-risk-ios)");
  assert.equal(ios.registry, "Swift Package Manager (git tag 1.0.0)");
  assert.equal(android.package, "com.touchque:touchque-device-risk-android");
  assert.equal(android.registry, "Maven Central");
  // The install lines are the READMEs' own (bundled from sdks ffb3fed for iOS, 1bcd8d3 for Android 1.0.2), word for word.
  const iosReadme = readmeOf("device-risk-ios");
  for (const line of [
    '.package(url: "https://github.com/Touchque/touchque-device-risk-ios.git", from: "1.0.0")',
    '.product(name: "TouchqueDeviceRisk", package: "touchque-device-risk-ios")',
    "pod 'TouchqueDeviceRisk', :git => 'https://github.com/Touchque/touchque-device-risk-ios.git', :tag => '1.0.0'",
    "import TouchqueDeviceRisk",
  ]) {
    assert.ok(`${ios.install} ${ios.import}`.includes(line), `iOS answer: ${line}`);
    assert.ok(iosReadme.includes(line), `iOS README: ${line}`);
  }
  const androidReadme = readmeOf("device-risk-android");
  const gradle = 'implementation("com.touchque:touchque-device-risk-android:1.0.2")';
  assert.ok(android.install.includes(gradle));
  assert.ok(androidReadme.includes(gradle));
  assert.match(android.import, /^import com\.touchque\.devicerisk\.TouchqueDeviceRisk/);
  // The requirements say what the READMEs say.
  assert.match(iosReadme, /iOS 16\+, Xcode 16 or later \(Swift 5\.9\+\)/);
  assert.match(ios.requirements, /^iOS 16 or later, Xcode 16 or later \(Swift 5\.9\+\)/);
  assert.match(iosReadme, /Add the \*\*App Attest\*\* capability to your app target/);
  assert.match(ios.requirements, /the App Attest capability on the app target/);
  assert.match(androidReadme, /must compile against API 34 or later \(`compileSdk = 34`\); it can run\non Android 8\.0 \(API 26\) and later/);
  assert.equal(android.requirements, "Android 8.0 (API 26) or later; the app compiles against API 34 or later (compileSdk = 34)");
  // The flow: list the app first, configure at launch (it throws on iOS), identify(purpose) on the four purposes,
  // the requestId to the server's same check as a page, the App Attest capability on iOS.
  const f = all.appFlow;
  assert.match(f, /1\) List the app first in the dashboard → Device risk → Settings → Apps/);
  assert.match(f, /403 app_not_listed/);
  assert.match(f, /iOS: add the App Attest capability to the app target/);
  assert.match(f, /At launch, configure/);
  assert.match(f, /try DeviceRisk\.configure\(siteKey: "tqpk_…"\)[^;]*it throws/);
  assert.match(f, /TouchqueDeviceRisk\.configure\(this, siteKey = "tqpk_…"\) in Application\.onCreate/);
  assert.match(f, /On sign-in, sign-up, password reset or approval, identify\(purpose\)/);
  assert.match(iosReadme, /`\.signIn` \(default\), `\.signUp`, `\.passwordReset`, `\.approval`/);
  assert.match(f, /DeviceRisk\.identify\(purpose: \.signIn\) \(or \.signUp, \.passwordReset, \.approval\)/);
  assert.match(f, /TouchqueDeviceRisk\.identify\(Purpose\.SIGN_IN\) \(or SIGN_UP, PASSWORD_RESET, APPROVAL\)/);
  assert.match(f, /Send its requestId to your server/);
  assert.match(f, /same check as for a web page \(deviceRisk\.check\(requestId/);
  assert.match(f, /device_identification_missing/);
  assert.match(f, /in shadow for now/);
  // One native platform: that SDK alone, named; a cross-platform framework: both, with the note.
  const one = await pick({ product: "device_risk", platform: "ios", language: "go" });
  assert.equal(one.app.platform, "ios");
  assert.equal(one.app.version, "1.0.0");
  assert.equal(one.server.package, "github.com/Touchque/touchque-device-risk-go");
  const rn = await pick({ product: "device_risk", platform: "react_native" });
  assert.deepEqual(Object.keys(rn.app), ["ios", "android", "note"]);
  assert.match(rn.app.note, /^No React Native package: call the iOS and Android SDKs from the app's native code/);
  // The tool description, the help and the server instructions name them.
  assert.match(TOOLS.find((t) => t.name === "touchque_pick_sdk").description, /the iOS and Android SDKs for the company's own app/);
  assert.match(require("./tools").HELP, /installs of the company's own iOS and Android app/);
  assert.match(require("./server").ROUTING, /Device risk: recognises browsers on sign-in pages and app installs \(iOS, Android\)/);
});

test("4.7.2: device_risk gives @touchque/device-risk 3.2.0 with the SRI npm publishes, every server package at 1.1.0, and botCheck", async () => {
  const ws = fakeWorkspace();
  const pick = async (args) => JSON.parse((await callTool("touchque_pick_sdk", args, ws, {}, loadConfig({}))).content[0].text);
  const all = await pick({ product: "device_risk" });
  // The tag: the integrity of npm 3.2.0's dist/device-sri.json, which is also the sha384 of the bytes
  // cdn.touchque.com serves at /device/v3.2.0/script.js (checked 2026-11-29); the path is the package's version.
  assert.equal(all.browser.package, "@touchque/device-risk");
  assert.equal(all.browser.version, "3.2.0");
  assert.equal(all.browser.tag, '<script src="https://cdn.touchque.com/device/v3.2.0/script.js" data-site-key="tqpk_…" data-purpose="sign_in" integrity="sha384-W4fDOU520pMZhTG5nAmoccOLITzNtbZbLoBaIi8A4IW2odD/TrpWMc5LSGYdHnV+" crossorigin="anonymous" async></script>');
  assert.ok(all.browser.tag.includes(`/device/v${all.browser.version}/script.js`), "the tag's path follows the package version");
  assert.match(all.browser.install, /^npm install @touchque\/device-risk@\^3\.2\.0 /);
  // Every server package at 1.1.0 (released 2026-11-26), with the install line that gets at least 1.1.0 and its
  // own botCheck call (from its README at the release, sdks dd34dfb).
  const want = {
    node: [/^npm install @touchque\/device-risk-node@\^1\.1\.0$/, /^await deviceRisk\.botCheck\(req\)/],
    php: [/^composer require "touchque\/device-risk:\^1\.1"$/, /botCheck\(TouchqueDeviceRisk::botCheckRequestFromServer\(\$request->server->all\(\), \$request->ip\(\)\)\)/],
    go: [/^go get github\.com\/Touchque\/touchque-device-risk-go@v1\.1\.0 /, /^dr\.BotCheck\(ctx, devicerisk\.BotCheckRequestFrom\(req, clientIP\)\)/],
    python: [/-m pip install "touchque-device-risk>=1\.1\.0"$/, /^device_risk\.bot_check_wsgi\(request\.environ\)[\s\S]*bot_check_asgi\(request\.scope\)[\s\S]*bot_check\(ip, headers/],
    dotnet: [/^dotnet add package Touchque\.DeviceRisk$/, /^await dr\.BotCheckAsync\(new BotCheckRequest \{ Ip, Headers, Method, Url \}\)/],
    ruby: [/^bundle add touchque-device-risk --version "~> 1\.1" \(Gemfile: gem "touchque-device-risk", "~> 1\.1"\)$/, /^dr\.bot_check_rack\(request\.env\)[\s\S]*dr\.bot_check\(ip:, headers:/],
    java: [/^Gradle: implementation\("com\.touchque:touchque-device-risk:1\.1\.0"\)/, /^dr\.botCheck\(BotCheckRequest\.builder\(\)/],
  };
  assert.deepEqual(all.server.map((s) => s.language).sort(), Object.keys(want).sort());
  for (const s of all.server) {
    assert.equal(s.published, true, s.language);
    assert.equal(s.version, "1.1.0", s.language);
    assert.match(s.install, want[s.language][0], `${s.language} install`);
    assert.match(s.botCheck, want[s.language][1], `${s.language} botCheck`);
  }
  assert.doesNotMatch(JSON.stringify({ browser: all.browser, server: all.server }), /1\.0\.0|3\.0\.0|w1C1e4Wt/, "no 1.0.0 / 3.0.0 left in the web and server part");
  // What botCheck is for and what its answer means, once for all languages.
  const b = all.botCheck;
  assert.match(b, /^Every server package since 1\.1\.0 \(2026-11-26\) also has botCheck \(POST \/device-risk\/bot-check/);
  assert.match(b, /never run the page's tag \(ChatGPT-User, GPTBot/);
  assert.match(b, /identity: verified, unverified \(a spoofed name\) or claimed/);
  assert.match(b, /suggestion \(allow, block or challenge\)/);
  assert.match(b, /advice in shadow: Touchque never enforces it/);
  assert.match(b, /Authorization, Cookie, Proxy-Authorization, X-Api-Key and Set-Cookie go with empty values/);
  assert.match(b, /a 429 with retry_after/);
  // One language: that package alone, with its call; the description names botCheck.
  const one = await pick({ product: "device_risk", language: "go" });
  assert.equal(one.server.version, "1.1.0");
  assert.match(one.server.install, /@v1\.1\.0/);
  assert.match(one.server.botCheck, /BotCheckRequestFrom/);
  assert.equal(one.botCheck, b);
  assert.match(TOOLS.find((t) => t.name === "touchque_pick_sdk").description, /the server package with check and botCheck\)/);
});

test("4.7.3, 4.7.4: Device Risk for Android 1.0.2 (Maven Central, 2026-11-29); iOS stays 1.0.0; the bundled Android README is 1.0.2's", async () => {
  const ws = fakeWorkspace();
  const call = async (name, args) => (await callTool(name, args, ws, {}, loadConfig({}))).content[0].text;
  const pick = async (args) => JSON.parse(await call("touchque_pick_sdk", args));
  const all = await pick({ product: "device_risk" });
  const { ios, android } = all.app;
  assert.equal(android.version, "1.0.2");
  assert.equal(android.published, true);
  assert.equal(android.registry, "Maven Central");
  assert.match(android.install, /^implementation\("com\.touchque:touchque-device-risk-android:1\.0\.2"\) in build\.gradle\.kts/);
  assert.doesNotMatch(JSON.stringify(android), /1\.0\.[01]\b/, "nothing for Android names 1.0.0 or 1.0.1");
  assert.equal(ios.version, "1.0.0");
  assert.equal(ios.registry, "Swift Package Manager (git tag 1.0.0)");
  assert.equal((await pick({ product: "device_risk", platform: "android" })).app.version, "1.0.2");
  // The bundled README is the 1.0.2 one (sdks 1bcd8d3: the 1.0.2 tag's README with its version paragraph fixed, the
  // public mirror's main; copied as scripts/sync-bundled.js does): its install line, no older version anywhere, and its
  // one-process note (since 1.0.1), which the app flow carries for Android's configure.
  const readme = require("fs").readFileSync(require("path").join(__dirname, "..", "bundled", "device-risk-android", "sdk-documentation.md"), "utf8");
  assert.ok(readme.includes('implementation("com.touchque:touchque-device-risk-android:1.0.2")'));
  assert.deepEqual([...new Set(readme.match(/\b1\.0\.\d+\b/g))], ["1.0.2"], "the README names 1.0.2 and no other version");
  assert.match(readme, /Use the SDK in one process of your app \(usually the main one\): it keeps its\nkey and state for one process\./);
  assert.match(all.appFlow, /in Application\.onCreate \(it throws TouchqueDeviceRiskException only on the same two mistakes\), in one process of the app, usually the main one \(the SDK keeps its key and state for one process\)\. 4\)/);
  assert.match(await call("get_touchque_docs", { language: "device-risk-android", section: "Install" }), /touchque-device-risk-android:1\.0\.2/);
});

test("action type categories and statistics (dashboard-backend c0ca946)", async () => {
  // define: the category goes to POST /v1/action-types; a wrong one is refused before anything is asked.
  const ws = fakeWorkspace();
  const cfg = loadConfig({});
  assert.match((await callTool("touchque_define_action_type", { type: "PAYOUT", category: "money" }, ws, {}, cfg)).content[0].text, /category: one of sign_in, payment/);
  const first = await callTool("touchque_define_action_type", { type: "PAYOUT", category: "payment" }, ws, {}, cfg);
  assert.match(first.content[0].text, /category payment/);
  const token = /confirmToken: "([^"]+)"/.exec(first.content[0].text)[1];
  await callTool("touchque_define_action_type", { type: "PAYOUT", category: "payment", confirm: true, confirmToken: token }, ws, {}, cfg);
  assert.deepEqual(ws.calls[0], ["POST", "/v1/action-types", { type: "PAYOUT", name: "Payout", critical: true, category: "payment" }]);

  // stats: the query is passed through, the answer comes back in a few lines.
  const asked = [];
  const day = (d, n, a, r) => ({ day: d, requests: n, approved: a, rejected: r, expired: 0, blocked: 0, pending: 0, other: n - a - r, approvalRate: a + r ? a / (a + r) : null, avgResponseMs: null, within30s: null });
  const stats = {
    range: { from: "2026-11-30", to: "2026-12-01", days: 2 }, previous: { from: "2026-11-28", to: "2026-11-29" }, groupBy: "type", filters: { platform: ["ios"] },
    totals: { requests: 10, approved: 7, rejected: 1, expired: 2, blocked: 0, pending: 0, other: 0, approvalRate: 0.875, avgResponseMs: 8400, within30s: 0.9 },
    previousTotals: { requests: 8, approved: 6, rejected: 2, expired: 0, blocked: 0, pending: 0, other: 0, approvalRate: 0.75, avgResponseMs: null, within30s: null },
    series: [day("2026-11-30", 4, 3, 0), day("2026-12-01", 6, 4, 1)],
    groups: [{ key: "SEND_MONEY", name: "Send money", category: "transfer", requests: 10, approved: 7, rejected: 1, expired: 2, blocked: 0, pending: 0, other: 0, approvalRate: 0.875, avgResponseMs: null, within30s: null, daily: [4, 6] }],
    options: {}, updatedAt: "2026-12-01T09:00:00.000Z",
  };
  const sws = { ...fakeWorkspace(), tryDash: async (p) => { asked.push(p); return p.startsWith("/v1/action-types/stats") ? { data: stats, error: null } : { data: null, error: null }; } };
  const out = (await callTool("touchque_action_type_stats", { from: "2026-11-30", to: "2026-12-01", platform: "ios", compare: true }, sws, {}, cfg)).content[0].text;
  assert.equal(asked[0], "/v1/action-types/stats?from=2026-11-30&to=2026-12-01&compare=true&platform=ios");
  assert.match(out, /2026-11-30 to 2026-12-01 \(2 days, UTC\), only platform ios/);
  assert.match(out, /Total: 10 requests, approved 7, rejected 1, expired 2, blocked 0, approval rate 87\.5%, answered in 8\.4 s on average \(90% within 30 s\) \(\+25% against 8 the period before\)/);
  assert.match(out, /- SEND_MONEY "Send money" \[transfer\]: 10 requests/);
  assert.match(out, /Per day \(requests\/approved\/rejected\): 11-30 4\/3\/0, 12-01 6\/4\/1/);
  assert.match((await callTool("touchque_action_type_stats", { groupBy: "colour" }, sws, {}, cfg)).content[0].text, /groupBy: one of type, category/);
  const gone = { ...fakeWorkspace(), tryDash: async () => ({ data: null, error: { status: 404, message: "Not found" } }) };
  assert.match((await callTool("touchque_action_type_stats", {}, gone, {}, cfg)).content[0].text, /not available here yet/);
});

test("action type stats review: an old backend dropping the category is said, null arguments are not sent", async () => {
  const cfg = loadConfig({});
  const old = fakeWorkspace();
  old.dash = async (method, p, body) => { old.calls.push([method, p, body]); return { actionType: { type: body.type, name: body.name, critical: body.critical } }; };
  const first = await callTool("touchque_define_action_type", { type: "REFUND", category: "payment" }, old, {}, cfg);
  const token = /confirmToken: "([^"]+)"/.exec(first.content[0].text)[1];
  const done = (await callTool("touchque_define_action_type", { type: "REFUND", category: "payment", confirm: true, confirmToken: token }, old, {}, cfg)).content[0].text;
  assert.match(done, /done, but without the category/);
  const asked = [];
  const sws = { ...fakeWorkspace(), tryDash: async (p) => { asked.push(p); return { data: { range: { from: "a", to: "b", days: 1 }, totals: { requests: 0 }, series: [], groups: [], filters: {} } }; } };
  const out = (await callTool("touchque_action_type_stats", { from: null, to: null, platform: null, groupBy: null }, sws, {}, cfg)).content[0].text;
  assert.equal(asked[0], "/v1/action-types/stats");
  assert.match(out, /No requests in this range/);
  assert.match(out, /Action types → Statistics/);
  assert.match(out, /Counted every hour/);
  assert.doesNotMatch(out, /last change|refreshed/);
});

test("action type stats: method none reads as the dashboard words it", async () => {
  const data = { range: { from: "a", to: "b", days: 1 }, groupBy: "method", filters: {}, totals: { requests: 3, approved: 1, rejected: 0 }, series: [], groups: [{ key: "device", requests: 1, approved: 1, rejected: 0 }, { key: "none", requests: 2, approved: 0, rejected: 0 }] };
  const ws = { ...fakeWorkspace(), tryDash: async () => ({ data }) };
  const out = (await callTool("touchque_action_type_stats", { groupBy: "method" }, ws, {}, loadConfig({}))).content[0].text;
  assert.match(out, /- not recorded \(unanswered, or rejected on the phone\): 2 requests/);
  assert.match(out, /- device: 1 requests/);
});

// ── multi-server contract 2026-12-03 ───────────────────────────────────────
const { createReplayCache, retryDelay } = require("./replay");
const { internalHeaders } = require("./config");
const { serve } = require("./server");

test("config: HOST stays 127.0.0.1 unless set, TRUST_PROXY as Express takes it, upstreams from env", () => {
  const dev = loadConfig({});
  assert.equal(dev.host, "127.0.0.1");
  assert.equal(dev.trustProxy, "loopback");
  assert.equal(dev.redisUrl, "");
  assert.equal(dev.shutdownGraceMs, 20000);
  assert.deepEqual(dev.publicFallbacks, []);
  assert.deepEqual(internalHeaders(dev), {});
  assert.equal(loadConfig({ HOST: "0.0.0.0" }).host, "0.0.0.0");
  for (const v of ["true", "false", " "]) assert.equal(loadConfig({ TRUST_PROXY: v }).trustProxy, "loopback");
  assert.deepEqual(loadConfig({ TRUST_PROXY: "loopback, uniquelocal" }).trustProxy, ["loopback", "uniquelocal"]);
  assert.equal(loadConfig({ SHUTDOWN_GRACE_MS: "25000" }).shutdownGraceMs, 25000);
  assert.deepEqual(internalHeaders(loadConfig({ TQ_INTERNAL_TOKEN: "t".repeat(43) })), { "x-tq-internal-token": "t".repeat(43) });

  // Production: unset upstreams fall back to the public addresses and are named.
  const prod = loadConfig({ NODE_ENV: "production" });
  assert.deepEqual(prod.publicFallbacks, ["TOUCHQUE_SSO_URL", "TOUCHQUE_DASHBOARD_API"]);
  assert.equal(prod.issuer, "https://sso.touchque.com/mcp");
  // An internal SSO address needs the public issuer named.
  assert.throws(() => loadConfig({ NODE_ENV: "production", TOUCHQUE_SSO_URL: "http://sso:5002" }), /TOUCHQUE_MCP_ISSUER/);
  const internal = loadConfig({
    NODE_ENV: "production", TOUCHQUE_SSO_URL: "http://sso:5002", TOUCHQUE_MCP_ISSUER: "https://sso.touchque.com/mcp", TOUCHQUE_DASHBOARD_API: "http://dashboard:5003",
  });
  assert.deepEqual(internal.publicFallbacks, []);
  assert.equal(internal.issuer, "https://sso.touchque.com/mcp");
  assert.equal(internal.jwksUri, "http://sso:5002/.well-known/jwks.json");
  assert.equal(internal.resource, "https://api.touchque.com/mcp");
});

test("DPoP replay cache: memory without REDIS_URL; with it, Redis SET NX EX and 503 while Redis is down", async () => {
  const mem = createReplayCache(loadConfig({}));
  assert.equal(mem.kind, "memory");
  assert.equal(await mem.firstUse("j1", 120), true);
  assert.equal(await mem.firstUse("j1", 120), false);

  const calls = [];
  let down = false;
  class FakeRedis {
    constructor(url, options) { this.url = url; this.options = options; this.status = "ready"; this.keys = new Set(); FakeRedis.last = this; }
    on() { return this; }
    async set(...args) {
      calls.push(args);
      if (down) throw new Error("connect ECONNREFUSED");
      if (this.keys.has(args[0])) return null;
      this.keys.add(args[0]);
      return "OK";
    }
    async ping() { return "PONG"; }
    async quit() {}
  }
  const log = { error: () => {} };
  const shared = createReplayCache(loadConfig({ REDIS_URL: "redis://db.tq.internal:6379/3" }), { Redis: FakeRedis, log });
  assert.equal(shared.kind, "redis");
  assert.equal(FakeRedis.last.url, "redis://db.tq.internal:6379/3");
  assert.equal(FakeRedis.last.options.retryStrategy, retryDelay);
  assert.equal(FakeRedis.last.options.keepAlive, 60000);
  assert.deepEqual([1, 10, 25, 1000].map(retryDelay), [200, 2000, 5000, 5000]);
  assert.equal(await shared.firstUse("j1", 120), true);
  assert.equal(await shared.firstUse("j1", 120), false);
  assert.match(calls[0][0], /^mcp:dpop:[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(calls[0].slice(1), ["1", "EX", 120, "NX"]);
  down = true;
  await assert.rejects(shared.firstUse("j2", 120), (err) => err.status === 503);
  // Twice: never remembered in memory instead.
  await assert.rejects(shared.firstUse("j2", 120), (err) => err.status === 503);
});

test("a DPoP proof is refused with 503 while the shared replay cache is down", async () => {
  const iss = issuer();
  await new Promise((r) => iss.srv.listen(0, r));
  const config = loadConfig({ TOUCHQUE_MCP_RESOURCE: "https://api.example.com/mcp", TOUCHQUE_MCP_ISSUER: "https://sso.example.com/mcp", TOUCHQUE_JWKS_URI: `http://localhost:${iss.srv.address().port}/jwks` });
  const replay = { kind: "redis", firstUse: async () => { throw Object.assign(new Error("down"), { status: 503 }); }, ping: async () => "PONG", close: async () => {} };
  const verify = createVerifier(config, { replay });
  const now = Math.floor(Date.now() / 1000);
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pub = publicKey.export({ format: "jwk" });
  const bound = iss.sign({ iss: config.issuer, aud: config.resource, sub: "u1", gid: "g1", type: "mcp", iat: now, exp: now + 600, cnf: { jkt: thumbprint(pub) } });
  const h = Buffer.from(JSON.stringify({ typ: "dpop+jwt", alg: "ES256", jwk: pub })).toString("base64url");
  const p = Buffer.from(JSON.stringify({ htm: "POST", htu: config.resource, iat: now, jti: crypto.randomUUID(), ath: crypto.createHash("sha256").update(bound).digest("base64url") })).toString("base64url");
  const proof = `${h}.${p}.${crypto.sign("SHA256", Buffer.from(`${h}.${p}`), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  try {
    await assert.rejects(verify({ method: "POST", headers: { authorization: `DPoP ${bound}`, dpop: proof } }), (err) => err.status === 503 && err.code === "temporarily_unavailable");
  } finally {
    iss.srv.close();
  }
});

test("probes, the internal token on the JWKS call, and a graceful stop", async (t) => {
  const seen = [];
  const jwks = http.createServer((req, res) => {
    seen.push(req.headers["x-tq-internal-token"]);
    if (jwks.down) { res.writeHead(502); return res.end(); }
    const { publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 1024 });
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1" }] }));
  });
  await new Promise((r) => jwks.listen(0, r));
  const config = loadConfig({
    PORT: "0", TOUCHQUE_MCP_SECRET: "s".repeat(40), TQ_INTERNAL_TOKEN: "t".repeat(43), SHUTDOWN_GRACE_MS: "2000",
    TOUCHQUE_MCP_RESOURCE: "https://api.example.com/mcp", TOUCHQUE_SSO_URL: "https://sso.example.com", TOUCHQUE_JWKS_URI: `http://localhost:${jwks.address().port}/jwks`,
  });
  const handlers = {};
  let exited = null;
  const log = { error: () => {} };
  let app;
  const listening = new Promise((resolve) => {
    ({ app } = serve(config, { exit: (code) => { exited = code; }, on: (s, fn) => { handlers[s] = fn; }, log, pollMs: 5, onListening: resolve }));
  });
  const server = await listening;
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal(server.keepAliveTimeout, 620000);
    assert.equal(server.headersTimeout, 625000);
    assert.deepEqual(await (await fetch(`${base}/health`)).json(), { status: "ok", version: require("../index.js").PACKAGE_VERSION });
    const ready = await fetch(`${base}/ready`);
    assert.equal(ready.status, 200);
    assert.deepEqual({ ...(await ready.json()), version: undefined }, { status: "ok", version: undefined, jwks: "ok", redis: "off" });
    assert.equal((await fetch(`${base}/mcp-health`)).status, 200);
    assert.equal(seen[0], "t".repeat(43));

    // SIGTERM with a request in flight: not ready at once and still serving; once it ends, the
    // error events still queued are sent, then exit 0.
    const errorTracker = require("../utils/errorTracker");
    const flush = errorTracker.flush;
    let flushedBeforeExit = null;
    errorTracker.flush = async () => { flushedBeforeExit = exited === null; };
    t.after(() => { errorTracker.flush = flush; });
    app.locals.state.inFlight = 1;
    handlers.SIGTERM();
    const draining = await fetch(`${base}/mcp-health`);
    assert.equal(draining.status, 503);
    assert.equal((await draining.json()).status, "draining");
    assert.equal((await fetch(`${base}/health`)).status, 200);
    assert.equal(exited, null);
    app.locals.state.inFlight = 0;
    for (let i = 0; i < 200 && exited === null; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(exited, 0);
    assert.equal(flushedBeforeExit, true);
  } finally {
    server.close();
    jwks.close();
  }
});

test("/ready is 503 when the SSO's keys cannot be read", async () => {
  const jwks = http.createServer((req, res) => { res.writeHead(502); res.end(); });
  await new Promise((r) => jwks.listen(0, r));
  const app = createApp(loadConfig({ TOUCHQUE_MCP_SECRET: "s".repeat(40), TOUCHQUE_JWKS_URI: `http://localhost:${jwks.address().port}/jwks` }));
  const srv = app.listen(0);
  try {
    const res = await fetch(`http://localhost:${srv.address().port}/ready`);
    assert.equal(res.status, 503);
    assert.equal((await res.json()).jwks, "down");
    assert.equal((await fetch(`http://localhost:${srv.address().port}/health`)).status, 200);
  } finally {
    srv.close();
    jwks.close();
  }
});

// ── 4.8.2: LOGIN is built in; service keys count as the organization's key ──
function workspaceWith({ actionTypes = [], credentials = [], serviceKeys = null } = {}) {
  const ctx = { user: { email: "a@b.c" }, organization: { id: "o1", name: "Acme", role: "owner" }, organizations: [{ id: "o1", name: "Acme", role: "owner" }], features: [], platformOff: [] };
  return {
    calls: [], canWrite: true, claims: { gid: `g-${Math.random()}` }, context: async () => ctx,
    tryDash: async (p) => {
      if (p === "/v1/service-keys") return serviceKeys ? { data: { count: serviceKeys.length, viewer: { canManage: true }, serviceKeys }, error: null } : { data: null, error: { code: "not_for_ai_tools", message: "no" } };
      return { data: p === "/v1/action-types" ? { actionTypes } : p === "/v1/credentials" ? { credentials, viewer: { canManage: true, hasActiveKey: credentials.length > 0 } } : p === "/v1/webhook" ? { callbackUrl: null } : p === "/v1/passkey-domain" ? { rpId: null } : null, error: null };
    },
    dash: async () => ({}),
  };
}

test("4.8.2: LOGIN needs no action type; any other one still does", async () => {
  const ws = workspaceWith();
  const r = (await callTool("touchque_check_integration", { code: "router.post('/login', requireTouchque('LOGIN')); router.post('/pay', requireTouchque('SEND_MONEY'))", feature: "phone_approval" }, ws, {}, loadConfig({}))).content[0].text;
  assert.match(r, /✅ LOGIN is built in/);
  assert.doesNotMatch(r, /❌ Action type LOGIN/);
  assert.match(r, /❌ Action type SEND_MONEY does not exist yet/);
  const gen = (await callTool("touchque_generate_integration", { feature: "phone_approval", language: "node", framework: "express", action: "LOGIN" }, ws, {}, loadConfig({}))).content[0].text;
  assert.doesNotMatch(gen, /Action type LOGIN does not exist/);
  const setup = await tools41.workspaceSetup(ws, await ws.context());
  assert.ok(setup.missing.some((m) => /LOGIN is built in/.test(m)));
});

test("4.8.2: an active service key is the organization's key; a personal-only setup is told about service keys", async () => {
  const svc = workspaceWith({ actionTypes: [{ type: "SEND_MONEY", active: true }], serviceKeys: [{ keyId: "tq_svc_abc", name: "Prod", status: "ACTIVE", lastUsedAt: null, createdBy: { email: "a@b.c" } }] });
  const setup = await tools41.workspaceSetup(svc, await svc.context());
  assert.ok(!setup.missing.some((m) => /No active API key/.test(m)));
  const snap = tools41.snapshotText(await svc.context(), setup, { canWrite: true });
  assert.match(snap, /Service keys \(active\): tq_svc_abc "Prod"/);
  const check = (await callTool("touchque_check_integration", { code: "router.post('/pay', requireTouchque('SEND_MONEY'))", feature: "phone_approval" }, svc, {}, loadConfig({}))).content[0].text;
  assert.match(check, /✅ Active API key: tq_svc_abc \(service key\)/);

  const none = workspaceWith({ actionTypes: [{ type: "SEND_MONEY", active: true }] });
  const s2 = await tools41.workspaceSetup(none, await none.context());
  assert.ok(s2.missing.some((m) => /service key for production/.test(m)));
  assert.match(tools41.snapshotText(await none.context(), s2, { canWrite: true }), /Service keys: could not be read\./);
  const gen = (await callTool("touchque_generate_integration", { feature: "phone_approval", language: "node", framework: "express", action: "SEND_MONEY" }, none, {}, loadConfig({}))).content[0].text;
  assert.match(gen, /For a production server use a service key/);
  assert.match(TOOLS.find((t) => t.name === "touchque_create_api_key").description, /personal API key.*service keys/);
  // No tool description names another tool or tells the model what to do (directory rule).
  for (const t of TOOLS) {
    const others = (t.description.match(/\b(touchque_[a-z_]+|get_touchque_docs|get_sdk_types)\b/g) || []).filter((n) => n !== t.name);
    assert.deepEqual(others, [], `${t.name} names ${others}`);
    assert.doesNotMatch(t.description, /\b(tell (the person|them)|ask the person|call it only|then edit|never into the chat|suggest)\b/i, t.name);
  }
});

test("check_integration: the guard inside the handler is a guard in every SDK, and its own header reads are not flagged", async () => {
  const ws = fakeWorkspace({ actionTypes: [{ type: "WITHDRAW", name: "Withdraw", critical: true, active: true }] });
  const cfg = loadConfig({});
  const go = 'import "github.com/Touchque/touchque-go/v6/touchque"\nres := touchque.RunGuard(r.Context(), nil, touchque.GuardInput{User: user, Action: "WITHDRAW", Details: []touchque.LoginDetail{{Label: "Amount", Value: strconv.Itoa(body.Amount)}}, Token: r.Header.Get(touchque.GuardTokenHeader)})';
  const ok = (await callTool("touchque_check_integration", { code: go, language: "go", feature: "phone_approval", action: "WITHDRAW", diff: `diff --git a/server.go b/server.go\n+${go.split("\n").join("\n+")}` }, ws, {}, cfg)).content[0].text;
  assert.doesNotMatch(ok, /reads a request header near the guard/);
  const bad = go.replace("User: user", 'User: r.Header.Get("X-User")');
  const out = (await callTool("touchque_check_integration", { code: bad, language: "go", feature: "phone_approval", action: "WITHDRAW", diff: `diff --git a/server.go b/server.go\n+${bad.split("\n").join("\n+")}` }, ws, {}, cfg)).content[0].text;
  assert.match(out, /reads a request header near the guard/);
});

test("search routes: payment approval is not billing, a Login redirect URI is a Callback URL, device risk in an app finds its page", async () => {
  const docsSearch = require("./docsSearch");
  const page = (url, lang, title, secs) => ({ url, lang, title, sections: [{ heading: title, text: secs[0] }, ...secs.slice(1).map(([h, x]) => ({ heading: h, text: x }))] });
  const pages = [
    page("https://d.test/docs/billing", "en", "Billing", ["Invoices and payment.", ["Pay an invoice", "Open Settings → Billing and press Pay on an open invoice to make the payment."]]),
    page("https://d.test/docs/billing?lang=tr", "tr", "Billing", ["Faturalar ve ödeme.", ["Faturayı ödeyin", "Settings → Billing sayfasında açık faturada Pay'e basarak ödeme yapın."], ["Havale ile ödeme", "Havale ile ödediğinizde ödeme birkaç gün içinde onaylanır ve fatura ödendi olarak görünür."]]),
    page("https://d.test/docs/faq", "en", "Frequently asked questions", ["Answers.", ["Can I protect payments, not only sign-ins?", "Yes: give the payment route an action type such as SEND_MONEY and the phone approves each one."]]),
    page("https://d.test/docs/faq?lang=tr", "tr", "Sık sorulan sorular", ["Cevaplar.", ["Yalnız girişi değil, ödemeleri de koruyabilir miyim?", "Evet: ödeme route'una SEND_MONEY gibi bir işlem tipi verin; telefon her birini onaylar."]]),
    page("https://d.test/docs/api-reference", "en", "API reference", ["The SDK.", ["requireTouchque(action, options?)", "Protects a route: the phone approves before it runs."]]),
    page("https://d.test/docs/rest-reference", "en", "REST reference", ["Endpoints.", ["Login", "POST /login/recovery: approve a pending request with a recovery code when the phone is lost."]]),
    page("https://d.test/docs/login-setup", "en", "Login setup", ["Touchque Login.", ["Add Sign in with Google or another social provider", "Copy the Callback URL and register it at the provider as the redirect URI."], ["Add an app and configure client ID, secret and callback URLs", "On the Apps tab, under Callback URLs, type each address in your app that customers return to after sign-in."]]),
    page("https://d.test/docs/login-setup?lang=tr", "tr", "Login setup", ["Touchque Login.", ["Google ile giriş ya da başka bir sosyal sağlayıcı ekleyin", "Callback URL değerini kopyalayın ve sağlayıcıda redirect URI olarak kaydedin."], ["Uygulama ekleyin; client ID, secret ve callback URL'lerini ayarlayın", "Apps sekmesinde Callback URLs altına girişten sonra dönülecek adresleri yazın."]]),
    page("https://d.test/docs/device-risk-apps", "en", "Device risk in phone apps", ["Your own iOS or Android app.", ["List your apps first", "Under Apps, press Add an app."]]),
    page("https://d.test/docs/device-risk-apps?lang=tr", "tr", "Telefon uygulamalarında Device risk", ["Kendi iOS ya da Android uygulamanız.", ["Önce uygulamalarınızı listeleyin", "Apps altında Add an app'e basın."]]),
    page("https://d.test/docs/device-risk", "en", "Device risk", ["Recognise browsers and bots on your pages.", ["The tag", "Put the script tag on your sign-in page."], ["Confidence", "How sure the match is for a visitor; iOS Safari visitors often score lower."]]),
    page("https://d.test/docs/webhooks", "en", "Webhooks", ["Results sent to your server.", ["Set or change the callback URL", "Settings → 2FA API → Webhooks: the callback URL that receives each result."]]),
  ];
  docsSearch._setIndex(docsSearch.indexFromPages(pages), "https://d.test");
  const top = async (q) => {
    const r = await docsSearch.search("https://d.test", q);
    return { note: r.note, first: `${r.hits[0].url} ${r.hits[0].section || ""}`, all: r.hits.map((h) => `${h.url} ${h.section || ""}`).join(" | ") };
  };
  for (const q of ["Ödeme için telefon onayı nasıl zorunlu kılarım?", "Ödeme onayı", "How do I require phone approval before a payment is sent?"]) {
    const r = await top(q);
    assert.equal(r.note, null, `${q}: no pricing note`);
    assert.doesNotMatch(r.first, /billing|recovery/i, `${q}: ${r.all}`);
    assert.match(r.all, /faq.*(payments|ödemeleri)|requireTouchque/, `${q}: ${r.all}`);
  }
  assert.match((await top("Faturamı nasıl öderim?")).first, /billing/, "a billing question still finds billing");
  assert.ok((await top("How much does Touchque cost?")).note, "a price question still gets the pricing note");
  for (const q of ["How do I add a redirect URI for Touchque Login?", "Touchque Login yönlendirme URI'si nasıl eklenir?"]) {
    assert.match((await top(q)).first, /login-setup.*(callback|Uygulama ekleyin)/i, q);
  }
  for (const q of ["How do I use device risk in my mobile app?", "Mobil uygulamada cihaz riski nasıl kullanılır?"]) {
    assert.match((await top(q)).first, /device-risk-apps/, q);
  }
  assert.match((await top("Device risk script tag on my sign-in page")).first, /\/docs\/device-risk /, "a web question stays on the web page");
  // The routes fire only for their own questions: paying Touchque stays billing with the note, a
  // social provider's redirect URI stays on the provider section, device risk on a web page stays on the web page.
  for (const q of ["ödeme yöntemi değiştir", "Fatura ödememi telefondan nasıl onaylarım?", "Which payment methods are required for billing?", "Can I pay my Touchque subscription by phone and approve it?"]) {
    const r = await top(q);
    assert.match(r.first, /billing/, `${q}: ${r.all}`);
    assert.ok(r.note, `${q}: pricing note`);
  }
  assert.ok((await top("How much does it cost to require phone approval for payments?")).note, "a cost question keeps the pricing note");
  for (const q of ["Google sign-in redirect URI for social login connection", "Google ile giriş için yönlendirme URI'si nedir?"]) {
    assert.match((await top(q)).first, /Google/, q);
  }
  // A payment the person made, a webhook's callback URL and a device risk result question are not routed.
  for (const q of ["Ödemem neden onaylanmadı?", "Havale ile ödeme yaptım, onaylanması ne kadar sürer?"]) {
    const r = await top(q);
    assert.match(r.first, /billing/, `${q}: ${r.all}`);
  }
  assert.match((await top("How do I change the callback URL?")).first, /webhooks/, "a bare callback URL is the webhook's");
  // Paying Touchque by transfer, asking what an approval costs, and an employee SSO redirect URI.
  assert.match((await top("havale ile ödedim onay ne zaman gelir")).first, /billing/);
  assert.ok((await top("her onay için ödeme yapıyor muyuz")).note, "a per-approval cost question keeps the pricing note");
  assert.doesNotMatch((await top("redirect URI for our intranet single sign-on app")).first, /Add an app|Apps/, "an employee SSO redirect URI is not routed to Login apps");
  // Whether approvals cost money, the callback URL an approval result goes to, reading a Device risk
  // result on the server, and one platform's README for a question that names it.
  assert.ok((await top("Push onay için ödeme yapmam gerekiyor mu?")).note, "a cost question keeps the pricing note");
  assert.match((await top("When a user taps accept on the phone, which callback URL in my app is called?")).first, /webhooks/);
  assert.doesNotMatch((await top("How do I read the device risk result from my Android app on my server?")).all, /get_touchque_docs/);
  const kotlin = await docsSearch.search("https://d.test", "device risk Kotlin install gradle");
  assert.ok(!kotlin.hits.some((x) => /device-risk-ios/.test(JSON.stringify(x))), "an Android question gets no iOS README");
  assert.doesNotMatch((await top("Why is device risk confidence only 0.5 for iOS visitors?")).all, /get_touchque_docs/, "a result question gets no app SDK README");
  for (const q of ["How do I add device risk to my web app's sign-in page?", "Device risk on mobile browsers"]) {
    const r = await top(q);
    assert.match(r.first, /\/docs\/device-risk /, `${q}: ${r.all}`);
    assert.doesNotMatch(r.all, /get_touchque_docs/, `${q}: no app SDK README`);
  }
});

test("phone_approval answers show the guard inside the handler before the Quick start, in every language", async () => {
  const ws = fakeWorkspace({ actionTypes: [{ type: "SEND_MONEY", name: "Send money", critical: true, active: true }] });
  for (const language of ["node", "python", "go", "php", "ruby", "java", "dotnet"]) {
    const t = (await callTool("touchque_generate_integration", { feature: "phone_approval", language, action: "SEND_MONEY" }, ws, {}, loadConfig({}))).content[0].text;
    const readme = t.slice(t.indexOf("## From the "));
    const guard = readme.indexOf("## Guard inside your handler");
    const quick = readme.search(/^## Quick start/m);
    assert.ok(guard > 0 && quick > guard, `${language}: handler section first (guard ${guard}, quick start ${quick})`);
    assert.match(readme, /Read "Guard inside your handler" first: it runs after the route's own checks/);
    assert.ok(readme.indexOf("Read \"Guard inside your handler\" first") < guard, `${language}: the note comes before the README sections`);
  }
});

test("check_integration header warning: X-Touchque-User and other request headers warn in every SDK; the SDK's own headers, the client address and authGuard.run do not", async () => {
  const cfg = loadConfig({});
  const check = async (language, code) => (await callTool("touchque_check_integration", { code, language, feature: "phone_approval", action: "SEND_MONEY", diff: `diff --git a/a b/a\n+${code.split("\n").join("\n+")}` }, fakeWorkspace(), {}, cfg)).content[0].text;
  const warns = [
    ["node", "const { runGuard } = require('@touchque/node');\nconst result = await runGuard(null, { user: req.get('X-Touchque-User'), action: 'SEND_MONEY' });"],
    ["node", "const { runGuard } = require('@touchque/node');\nconst result = await runGuard(null, { user: req.headers['x-touchque-user'], action: 'SEND_MONEY' });"],
    ["go", 'res := touchque.RunGuard(ctx, nil, touchque.GuardInput{User: r.Header.Get("X-Touchque-User"), Action: "SEND_MONEY"})'],
    ["go", 'const GuardUserHeader = "X-User"\nres := touchque.RunGuard(ctx, nil, touchque.GuardInput{User: r.Header.Get(GuardUserHeader), Action: "SEND_MONEY"})'],
    ["python", "result = run_guard(None, request.headers.get('X-Touchque-User'), 'SEND_MONEY')"],
    ["php", "$result = Guard::run(null, $request->header('X-User'), 'SEND_MONEY', []);"],
    ["java", 'GuardResult r = Guard.run(touchque.getObject(), new GuardInput(request.getHeader("X-User"), "SEND_MONEY"));'],
    ["dotnet", 'var r = await Guard.RunAsync(null, new GuardInput { User = Request.Headers["x-user"], Action = "SEND_MONEY" });'],
  ];
  for (const [lang, code] of warns) assert.match(await check(lang, code), /reads a request header near the guard/, `${lang}: ${code}`);
  const quiet = [
    ["node", "const { runGuard } = require('@touchque/node');\nconst result = await runGuard(req.get('X-Touchque-Token'), { user: req.session.userId, action: 'SEND_MONEY' });"],
    ["go", 'ip := r.Header.Get("X-Forwarded-For")\nres := touchque.RunGuard(ctx, nil, touchque.GuardInput{User: sessionUser(r), Action: "SEND_MONEY", Token: r.Header.Get(touchque.GuardTokenHeader), IP: ip})'],
    ["node", "const user = req.get('x-user');\nawait authGuard.run(req);"],
  ];
  for (const [lang, code] of quiet) assert.doesNotMatch(await check(lang, code), /reads a request header near the guard/, `${lang}: ${code}`);
});

// A redirect URI decides where an app's sign-in codes go. The confirm token the model holds only means "the person
// was asked"; the change itself waits for the person's phone, as an API key does, and the dashboard backend makes it
// only once the phone approves.
function loginWorkspace() {
  const { WorkspaceError } = require("./workspace");
  const calls = [];
  let answer;
  const ctx = { user: { email: "a@b.c" }, organization: { id: "o1", name: "Acme", role: "admin" }, organizations: [{ id: "o1", name: "Acme", role: "admin" }], features: ["ciam"], platformOff: [] };
  const app = { clientId: "abc", name: "Shop", redirectUris: ["https://shop.example/cb"] };
  return {
    calls, canWrite: true, claims: { gid: `g-${Math.random()}` }, context: async () => ctx,
    approve: () => answer.resolve({ ...app, redirectUris: [...app.redirectUris, "https://new.example/cb"] }),
    reject: () => answer.reject(new WorkspaceError(403, "step_up_rejected", "Rejected on the phone")),
    tryDash: async (p) => ({ data: p === "/v1/step-up/pending" && answer ? { pending: { challengeCode: "42", actionType: "WEAKEN_SECURITY" } } : null }),
    dash: async (method, p, body) => {
      calls.push([method, p, body]);
      if (method === "GET") return app;
      return new Promise((resolve, reject) => { answer = { resolve, reject }; });
    },
  };
}

test("adding a redirect URI waits for the person's phone, as an API key does; the confirm token alone changes nothing", async () => {
  const ws = loginWorkspace();
  const cfg = loadConfig({});
  const args = { clientId: "abc", redirectUri: "https://new.example/cb" };
  const ask = (await callTool("touchque_add_redirect_uri", args, ws, {}, cfg)).content[0].text;
  assert.match(ask, /Touchque asks a@b\.c's phone/);
  assert.match(ask, /confirmToken: "/);
  assert.deepEqual(ws.calls.map(([m]) => m), ["GET"], "nothing changed before the person was asked");
  const token = /confirmToken: "([^"]+)"/.exec(ask)[1];

  const waiting = (await callTool("touchque_add_redirect_uri", { ...args, confirm: true, confirmToken: token }, ws, {}, cfg)).content[0].text;
  assert.match(waiting, /waiting for the phone/);
  assert.match(waiting, /pick 42/);
  assert.doesNotMatch(waiting, /: done/);
  assert.deepEqual(ws.calls[ws.calls.length - 1], ["PATCH", "/v1/identity/clients/abc", { redirectUris: ["https://shop.example/cb", "https://new.example/cb"] }]);
  const id = /touchque_wait with id (\S+)/.exec(waiting)[1];

  ws.approve();
  assert.match((await callTool("touchque_wait", { id }, ws, {}, cfg)).content[0].text, /Add redirect URI https:\/\/new\.example\/cb .*: done/);
});

test("a redirect URI the phone refuses is not added", async () => {
  const ws = loginWorkspace();
  const cfg = loadConfig({});
  const args = { clientId: "abc", redirectUri: "https://evil.example/cb" };
  const token = /confirmToken: "([^"]+)"/.exec((await callTool("touchque_add_redirect_uri", args, ws, {}, cfg)).content[0].text)[1];
  const waiting = (await callTool("touchque_add_redirect_uri", { ...args, confirm: true, confirmToken: token }, ws, {}, cfg)).content[0].text;
  const id = /touchque_wait with id (\S+)/.exec(waiting)[1];
  ws.reject();
  const r = await callTool("touchque_wait", { id }, ws, {}, cfg);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /not done[\s\S]*The phone said no/);
});

test("the redirect URI tool and the instructions say the phone is asked", () => {
  const { ROUTING } = require("./server");
  assert.match(TOOLS.find((t) => t.name === "touchque_add_redirect_uri").description, /asks the person's phone and the result gives the number shown there/);
  assert.match(ROUTING, /An API key or a redirect URI also asks their phone/);
});

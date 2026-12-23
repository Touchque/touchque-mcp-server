// Integration tests: spawn index.js exactly like a real MCP client would
// (stdio transport) and drive it with the official SDK's Client class —
// this is the same path Claude Desktop/Cursor/Claude Code use, so a pass
// here means `npx touchque-mcp-server` actually works, not just that the
// internal functions don't throw.

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");

async function withClient(fn) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(__dirname, "index.js")],
  });
  const client = new Client({ name: "touchque-mcp-server-tests", version: "1.0.0" });
  await client.connect(transport);
  try {
    await fn(client);
  } finally {
    await client.close();
  }
}

test("lists exactly the 5 real tools, including the touchque_help fallback", async () => {
  await withClient(async (client) => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "get_sdk_types",
      "get_touchque_docs",
      "ping_touchque_api",
      "touchque_help",
      "validate_integration",
    ]);
  });
});

test("touchque_help works with no arguments and explains the server, for clients with no prompts/resources support", async () => {
  await withClient(async (client) => {
    const result = await client.callTool({ name: "touchque_help", arguments: {} });
    const text = result.content[0].text;
    assert.match(text, /get_touchque_docs/);
    assert.match(text, /validate_integration/);
  });
});

test("server advertises MCP-native instructions on connect (works even without any tool call)", async () => {
  await withClient(async (client) => {
    const serverInstructions = client.getInstructions();
    assert.match(serverInstructions, /Touchque MCP Server/);
    assert.match(serverInstructions, /get_touchque_docs/);
  });
});

test("lists the bundled docs as MCP resources for all 7 languages and can read them", async () => {
  await withClient(async (client) => {
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri).sort();
    assert.deepEqual(uris, [
      "touchque://docs/dotnet/sdk-documentation.md",
      "touchque://docs/dotnet/types.cs",
      "touchque://docs/go/sdk-documentation.md",
      "touchque://docs/go/types.go",
      "touchque://docs/java/sdk-documentation.md",
      "touchque://docs/java/types.java",
      "touchque://docs/node/sdk-documentation.md",
      "touchque://docs/node/types.ts",
      "touchque://docs/php/sdk-documentation.md",
      "touchque://docs/php/types.php",
      "touchque://docs/python/sdk-documentation.md",
      "touchque://docs/python/types.py",
      "touchque://docs/ruby/sdk-documentation.md",
      "touchque://docs/ruby/types.rb",
    ]);

    const read = await client.readResource({ uri: "touchque://docs/node/sdk-documentation.md" });
    assert.match(read.contents[0].text, /requireTouchque/);
  });
});

test("lists exactly the 4 real prompts", async () => {
  await withClient(async (client) => {
    const { prompts } = await client.listPrompts();
    const names = prompts.map((p) => p.name).sort();
    assert.deepEqual(names, [
      "audit_touchque_integration",
      "configure_offline_sign",
      "integrate_touchque",
      "troubleshoot_touchque",
    ]);
  });
});

test("configure_offline_sign prompt teaches the real tq.offline.challenge()/verify() API", async () => {
  await withClient(async (client) => {
    const result = await client.getPrompt({ name: "configure_offline_sign" });
    const text = result.messages[0].content.text;
    assert.match(text, /tq\.offline\.challenge/);
    assert.match(text, /tq\.offline\.verify\(/);
    assert.match(text, /qrDataUrl/);
  });
});

test("touchque_help mentions Offline Sign as a distinct flow from push/passkey", async () => {
  await withClient(async (client) => {
    const result = await client.callTool({ name: "touchque_help", arguments: {} });
    assert.match(result.content[0].text, /Offline Sign/);
  });
});

test("get_touchque_docs returns the bundled README with no network access", async () => {
  await withClient(async (client) => {
    const result = await client.callTool({ name: "get_touchque_docs", arguments: {} });
    const text = result.content[0].text;
    assert.match(text, /@touchque\/node/);
    assert.match(text, /requireTouchque/);
  });
});

test("get_sdk_types returns the bundled type definitions", async () => {
  await withClient(async (client) => {
    const result = await client.callTool({ name: "get_sdk_types", arguments: {} });
    const text = result.content[0].text;
    assert.match(text, /export interface Step/);
    assert.match(text, /export interface StartOptions/);
  });
});

test("get_touchque_docs and get_sdk_types support all 7 languages via the language argument", async () => {
  await withClient(async (client) => {
    const expected = {
      python: { docs: /touchque-authenticator/, types: /class Touchque/ },
      php: { docs: /touchque-authenticator\/php-sdk/, types: /class Touchque/ },
      go: { docs: /touchque-go/, types: /package touchque/ },
      dotnet: { docs: /Touchque\.AspNetCore/, types: /public sealed class TouchqueClient/ },
      ruby: { docs: /gem "touchque"/, types: /module Touchque/ },
      java: { docs: /touchque-spring-boot-starter/, types: /public @interface RequireTouchque/ },
    };
    for (const [language, { docs, types }] of Object.entries(expected)) {
      const docsResult = await client.callTool({ name: "get_touchque_docs", arguments: { language } });
      assert.match(docsResult.content[0].text, docs, `get_touchque_docs(${language})`);

      const typesResult = await client.callTool({ name: "get_sdk_types", arguments: { language } });
      assert.match(typesResult.content[0].text, types, `get_sdk_types(${language})`);
    }
  });
});

test("get_touchque_docs rejects an unknown language instead of silently falling back to Node", async () => {
  await withClient(async (client) => {
    const result = await client.callTool({ name: "get_touchque_docs", arguments: { language: "cobol" } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Unknown language/);
  });
});

test("integrate_touchque prompt teaches the current step-up API, not the old synchronous one", async () => {
  await withClient(async (client) => {
    const result = await client.getPrompt({ name: "integrate_touchque" });
    const text = result.messages[0].content.text;
    assert.match(text, /requireTouchque\('SEND_MONEY'/);
    assert.doesNotMatch(text, /requireTouchque\(tq, 'SEND_MONEY'\)/);
  });
});

test("integrate_touchque prompt requires defining the action type first (unknown_action) and clarifies webhooks are optional", async () => {
  await withClient(async (client) => {
    const result = await client.getPrompt({ name: "integrate_touchque" });
    const text = result.messages[0].content.text;
    assert.match(text, /tq\.actionTypes\.define\(/);
    assert.match(text, /unknown_action/);
  });
});

test("integrate_touchque and configure_offline_sign both tell the assistant it must actually edit real files itself", async () => {
  await withClient(async (client) => {
    const wizard = await client.getPrompt({ name: "integrate_touchque" });
    const offline = await client.getPrompt({ name: "configure_offline_sign" });
    for (const text of [wizard.messages[0].content.text, offline.messages[0].content.text]) {
      assert.match(text, /no file system access of its own/);
    }
  });
});

test("touchque_help explains action types must be pre-defined and that webhooks are optional", async () => {
  await withClient(async (client) => {
    const result = await client.callTool({ name: "touchque_help", arguments: {} });
    const text = result.content[0].text;
    assert.match(text, /unknown_action/);
    assert.match(text, /WEBHOOKS ARE OPTIONAL/);
  });
});

test("troubleshoot_touchque covers unknown_action as its own triage branch", async () => {
  await withClient(async (client) => {
    const result = await client.getPrompt({ name: "troubleshoot_touchque" });
    assert.match(result.messages[0].content.text, /unknown_action/);
  });
});

test("validate_integration scores a current-API snippet as fully passing", async () => {
  await withClient(async (client) => {
    const goodCode = `
      const { requireTouchque } = require('@touchque/node');
      app.post('/api/transfer',
        requireTouchque('SEND_MONEY', { user: (req) => req.session.user?.email }),
        (req, res) => {
          try {
            res.json({ ok: true, apiKey: process.env.TQ_API_KEY });
          } catch (e) {
            res.status(500).json({ error: 'failed' });
          }
        }
      );
    `;
    const result = await client.callTool({
      name: "validate_integration",
      arguments: { code: goodCode, framework: "express" },
    });
    const text = result.content[0].text;
    assert.match(text, /Score: 100%/);
  });
});

test("validate_integration recognizes the correct guard per language (Python/PHP/Go/.NET/Ruby/Java), not just Node", async () => {
  await withClient(async (client) => {
    const cases = [
      {
        framework: "flask",
        code: `
          from touchque.contrib.flask import require_touchque
          @app.post("/transfer")
          @require_touchque("SEND_MONEY")
          def transfer():
              try:
                  return jsonify(ok=True, key=os.environ["TQ_API_KEY"])
              except Exception:
                  return jsonify(ok=False), 500
        `,
      },
      {
        framework: "laravel",
        code: `
          Route::post('/transfer', [TransferController::class, 'store'])
              ->middleware('touchque:SEND_MONEY');
          // in the controller:
          try {
              $key = getenv('TQ_API_KEY');
          } catch (\\Exception $e) {}
        `,
      },
      {
        framework: "net-http",
        code: `
          import "github.com/Touchque/touchque-go/touchque"
          mux.Handle("/transfer", touchque.Require(tq, "SEND_MONEY", transferHandler, touchque.RequireOptions{User: sessionUser}))
          func transferHandler(w http.ResponseWriter, r *http.Request) {
              key := os.Getenv("TQ_API_KEY")
              if err != nil {
                  return
              }
          }
        `,
      },
      {
        framework: "aspnetcore",
        code: `
          using Touchque.AspNetCore;
          builder.Services.AddTouchque();
          app.MapPost("/transfer", Transfer).RequireAuthorization().RequireTouchque("SEND_MONEY");
        `,
      },
      {
        framework: "rails",
        code: `
          class TransfersController < ApplicationController
            include Touchque::Rails::Guard
            require_touchque "SEND_MONEY", only: :create
          end
        `,
      },
      {
        framework: "spring-boot",
        code: `
          import com.touchque.spring.RequireTouchque;
          @PostMapping("/transfer")
          @RequireTouchque("SEND_MONEY")
          Receipt transfer(@RequestBody Transfer t, Approval approval) { return payments.send(t); }
        `,
      },
    ];

    for (const { framework, code } of cases) {
      const result = await client.callTool({ name: "validate_integration", arguments: { code, framework } });
      const text = result.content[0].text;
      assert.match(text, /Score: 100%/, `${framework} should score 100%:\n${text}`);
    }
  });
});

test("validate_integration flags the old synchronous login.verify() pattern and hardcoded secrets", async () => {
  await withClient(async (client) => {
    const badCode = `
      const tq = new Touchque({ apiKey: 'tq_liveSuperSecretKey123', apiSecret: 'sk_hardcoded_abcdefghijk' });
      app.post('/api/transfer', async (req, res) => {
        await tq.login.verify({ externalUsername: req.body.user, type: 'SEND_MONEY' });
        res.json({ ok: true });
      });
    `;
    const result = await client.callTool({
      name: "validate_integration",
      arguments: { code: badCode, framework: "express" },
    });
    const text = result.content[0].text;
    assert.match(text, /❌ .*synchronous login\.verify/);
    assert.match(text, /❌ No hardcoded API key\/secret/);
    assert.doesNotMatch(text, /Score: 100%/);
  });
});

test("ping_touchque_api reports unreachable for a bogus URL", async () => {
  await withClient(async (client) => {
    const result = await client.callTool({
      name: "ping_touchque_api",
      arguments: { apiUrl: "http://127.0.0.1:1" }, // port 1 — nothing listens here
    });
    assert.match(result.content[0].text, /unreachable/);
  });
});

// ── Offline QR linked to its push (reject kills the QR) + number matching ─────────────────────────

test("configure_offline_sign teaches linking the QR to its push (requestId), request_rejected as a final no, and the number under the QR", async () => {
  await withClient(async (client) => {
    const text = (await client.getPrompt({ name: "configure_offline_sign" })).messages[0].content.text;
    assert.match(text, /requestId/);
    assert.match(text, /request_rejected/);
    assert.match(text, /challengeCode/);
    assert.match(text, /UNDER THE QR/);
    // The real option name: externalUsername (the old prompt said `user`, which this call does not take).
    assert.match(text, /externalUsername: req\.session\.user\.email/);
    assert.doesNotMatch(text, /^\s*user: req\.session\.user\.email/m);
    // Other languages are pointed at with their real parameter names.
    assert.match(text, /request_id/);
    assert.match(text, /RequestID/);
  });
});

test("integrate_touchque, audit and troubleshoot prompts know about the reject-linked offline QR", async () => {
  await withClient(async (client) => {
    const integrate = (await client.getPrompt({ name: "integrate_touchque" })).messages[0].content.text;
    assert.match(integrate, /step\.offline\.challengeCode/);
    assert.match(integrate, /request_rejected/);
    const audit = (await client.getPrompt({ name: "audit_touchque_integration" })).messages[0].content.text;
    assert.match(audit, /Offline fallback/);
    assert.match(audit, /REJECT/);
    const troubleshoot = (await client.getPrompt({ name: "troubleshoot_touchque" })).messages[0].content.text;
    assert.match(troubleshoot, /request_rejected/);
  });
});

test("touchque_help explains linking an offline QR to its push", async () => {
  await withClient(async (client) => {
    const text = (await client.callTool({ name: "touchque_help", arguments: {} })).content[0].text;
    assert.match(text, /requestId/);
    assert.match(text, /challengeCode/);
  });
});

test("bundled docs and types carry requestId / challengeCode for the offline QR in the Node, Python, PHP and Go bundles", async () => {
  await withClient(async (client) => {
    const expectations = {
      node: /requestId\?: string[\s\S]*challengeCode\?: string/,
      python: /request_id[\s\S]*challengeCode/,
      php: /requestId[\s\S]*challengeCode/,
      go: /RequestID[\s\S]*ChallengeCode/,
    };
    for (const [language, re] of Object.entries(expectations)) {
      const types = (await client.callTool({ name: "get_sdk_types", arguments: { language } })).content[0].text;
      assert.match(types, re, `${language} types lack the offline requestId/challengeCode`);
      const docs = (await client.callTool({ name: "get_touchque_docs", arguments: { language } })).content[0].text;
      assert.match(docs, /request_rejected/, `${language} docs lack the request_rejected behaviour`);
    }
  });
});

test("bundled offline examples use the real signatures (externalUsername / external_username / OfflineChallengeOptions{ExternalUsername})", async () => {
  await withClient(async (client) => {
    const node = (await client.callTool({ name: "get_touchque_docs", arguments: { language: "node" } })).content[0].text;
    assert.match(node, /tq\.offline\.challenge\(\{\s*externalUsername:/);
    const py = (await client.callTool({ name: "get_touchque_docs", arguments: { language: "python" } })).content[0].text;
    assert.match(py, /offline\.challenge\(external_username=/);
    const go = (await client.callTool({ name: "get_touchque_docs", arguments: { language: "go" } })).content[0].text;
    assert.match(go, /OfflineChallengeOptions\{\s*ExternalUsername:/);
    assert.doesNotMatch(go, /Offline\.Challenge\(ctx,/);
  });
});

test("validate_integration warns (unscored) when an offline QR is issued without a requestId, and stays quiet when it is linked", async () => {
  await withClient(async (client) => {
    const base = (offlineCall) => `
      const { Touchque } = require('@touchque/node');
      const tq = new Touchque({ apiKey: process.env.TQ_API_KEY, apiSecret: process.env.TQ_API_SECRET });
      app.post('/offline', async (req, res) => {
        try { res.json(await ${offlineCall}); } catch (e) { res.status(500).end(); }
      });
      app.post('/x', requireTouchque('SEND_MONEY', { user: (r) => r.session.user }), (q, r) => r.json({ ok: 1 }));`;
    const unlinked = (await client.callTool({
      name: "validate_integration",
      arguments: { code: base("tq.offline.challenge({ externalUsername: 'a@b.c', type: 'LOGIN' })"), framework: "express" },
    })).content[0].text;
    assert.match(unlinked, /never links it to a push/);
    assert.match(unlinked, /Score: 100%/); // advisory only — not scored

    const linked = (await client.callTool({
      name: "validate_integration",
      arguments: { code: base("tq.offline.challenge({ externalUsername: 'a@b.c', type: 'LOGIN', requestId: req.body.requestId })"), framework: "express" },
    })).content[0].text;
    assert.doesNotMatch(linked, /never links it to a push/);
  });
});

test("validate_integration recognizes the versioned Go module path (…/touchque-go/v6/touchque)", async () => {
  await withClient(async (client) => {
    const code = (major) => `package main
import (
  "os"
  "github.com/Touchque/touchque-go/${major}/touchque"
)
func main() {
  _ = os.Getenv("TQ_API_KEY")
  h := touchque.Require(tq, "SEND_MONEY", handler, opts)
  if err := serve(h); err != nil { panic(err) }
}`;
    const v6 = (await client.callTool({ name: "validate_integration", arguments: { code: code("v6"), framework: "net-http", language: "go" } })).content[0].text;
    assert.match(v6, /✅ github\.com\/Touchque\/touchque-go\/v6 SDK is imported/);
    assert.doesNotMatch(v6, /the current SDK is/);
    // An older major still counts as the SDK, with an unscored hint to move to /v6.
    for (const old of ["v5", "v4"]) {
      const r = (await client.callTool({ name: "validate_integration", arguments: { code: code(old), framework: "net-http", language: "go" } })).content[0].text;
      assert.match(r, /✅ github\.com\/Touchque\/touchque-go\/v6 SDK is imported/);
      assert.match(r, /the current SDK is github\.com\/Touchque\/touchque-go\/v6\/touchque/);
      assert.match(r, /touchque-device-risk-go/);
    }
  });
});

// ── SDK 3.2.0: relay routers, device proof, Go User/UserID, fraud reports ─────────────────────────

const validate = async (client, code, framework, language) =>
  (await client.callTool({ name: "validate_integration", arguments: { code, framework, ...(language ? { language } : {}) } })).content[0].text;

test("validate_integration accepts the relay router as the guard in Python, PHP and Go (not only Node's touchqueRouter)", async () => {
  await withClient(async (client) => {
    const cases = [
      {
        framework: "flask",
        code: `
          import os
          from touchque.contrib.flask import touchque_relay_blueprint
          app.register_blueprint(touchque_relay_blueprint(
              tq, get_user_id=lambda req: session.get('user'),
              get_login_user=lambda req: session.get('password_ok'),
          ), url_prefix='/touchque')
          key = os.environ["TQ_API_KEY"]`,
      },
      {
        framework: "fastapi",
        code: `
          import os
          from touchque.contrib.fastapi import touchque_relay_router
          app.include_router(touchque_relay_router(tq, get_user_id=uid, get_login_user=login_user), prefix='/touchque')
          key = os.getenv("TQ_API_KEY")`,
      },
      {
        framework: "django",
        code: `
          import os
          from touchque.contrib.django import touchque_relay_urls
          urlpatterns = [path('touchque/', include(touchque_relay_urls(get_user_id=uid, get_login_user=login_user)))]
          key = os.environ["TQ_API_KEY"]`,
      },
      {
        framework: "other",
        language: "python",
        code: `
          import os
          from touchque import RelayHandler
          relay = RelayHandler(tq, get_user_id=uid, get_login_user=login_user)
          key = os.environ["TQ_API_KEY"]`,
      },
      {
        framework: "laravel",
        code: `<?php
          use Touchque\\Laravel\\TouchqueRelay;
          TouchqueRelay::routes(app('router'), 'touchque');
          $key = getenv('TQ_API_KEY');`,
      },
      {
        framework: "other",
        language: "php",
        code: `<?php
          use Touchque\\Relay\\RelayHandler;
          $relay = new RelayHandler($tq, ['getUserId' => fn ($r) => $_SESSION['user'] ?? null]);
          $key = getenv('TQ_API_KEY');`,
      },
      {
        framework: "net-http",
        code: `package main
          import (
            "os"
            "github.com/Touchque/touchque-go/v4/touchque"
          )
          func main() {
            _ = os.Getenv("TQ_API_KEY")
            mux.Handle("/touchque/", http.StripPrefix("/touchque", touchque.NewRelayHandler(tq, touchque.RelayOptions{
              UserID:    func(r *http.Request) string { return sessionUser(r) },
              LoginUser: func(r *http.Request) string { return passwordVerifiedUser(r) },
            })))
          }`,
      },
    ];
    for (const { framework, language, code } of cases) {
      const text = await validate(client, code, framework, language);
      assert.match(text, /✅ Route protection applied/, `${framework}/${language || ""} relay should count as the guard:\n${text}`);
      assert.match(text, /Score: 100%/, `${framework}/${language || ""} should score 100%:\n${text}`);
    }
  });
});

test("validate_integration warns (unscored) about device-proof verification without a pinned key, in all 4 languages", async () => {
  await withClient(async (client) => {
    const cases = {
      node: {
        framework: "express",
        unpinned: "const ok = verifyApprovalProof(event.approvalProof, { requestId, type: 'WITHDRAW', details, allowUnpinnedKey: true });",
        pinned: "const ok = verifyApprovalProof(event.approvalProof, { requestId, type: 'WITHDRAW', details, expectedPublicKey: user.touchqueDeviceKey });",
        name: /allowUnpinnedKey: true/,
      },
      python: {
        framework: "flask",
        unpinned: "ok = verify_approval_proof(event['approvalProof'], request_id=rid, type='WITHDRAW', allow_unpinned_key=True)",
        pinned: "ok = verify_approval_proof(event['approvalProof'], request_id=rid, type='WITHDRAW', expected_public_key=user.touchque_device_key)",
        name: /allow_unpinned_key=True/,
      },
      php: {
        framework: "laravel",
        unpinned: "$ok = ApprovalProof::verify($event['approvalProof'] ?? null, ['requestId' => $rid, 'type' => 'WITHDRAW', 'allowUnpinnedKey' => true]);",
        pinned: "$ok = ApprovalProof::verify($event['approvalProof'] ?? null, ['requestId' => $rid, 'type' => 'WITHDRAW', 'expectedPublicKey' => $user->touchque_device_key]);",
        name: /'allowUnpinnedKey' => true/,
      },
      go: {
        framework: "net-http",
        unpinned: `ok := touchque.VerifyApprovalProof(event["approvalProof"], touchque.VerifyApprovalProofOptions{RequestID: id, Type: "WITHDRAW", AllowUnpinnedKey: true})`,
        pinned: `ok := touchque.VerifyApprovalProof(event["approvalProof"], touchque.VerifyApprovalProofOptions{RequestID: id, Type: "WITHDRAW", ExpectedPublicKey: user.TouchqueDeviceKey})`,
        name: /AllowUnpinnedKey: true/,
      },
    };
    for (const [language, { framework, unpinned, pinned, name }] of Object.entries(cases)) {
      const warned = await validate(client, unpinned, framework, language);
      assert.match(warned, /WITHOUT a pinned key/, `${language} unpinned proof should warn:\n${warned}`);
      assert.match(warned, /trust on first use/);
      assert.match(warned, name, `${language} warning should name the real option`);
      const quiet = await validate(client, pinned, framework, language);
      assert.doesNotMatch(quiet, /WITHOUT a pinned key/, `${language} pinned proof should not warn`);
      assert.doesNotMatch(quiet, /never verifies the device proof/, `${language} verified proof should not get the hint`);
    }
  });
});

test("validate_integration fails the Go check when RequireOptions has no User or RelayOptions has no UserID", async () => {
  await withClient(async (client) => {
    const wrap = (body) => `package main
import (
  "os"
  "github.com/Touchque/touchque-go/v4/touchque"
)
func main() {
  _ = os.Getenv("TQ_API_KEY")
  ${body}
  if err := serve(); err != nil { panic(err) }
}`;
    const missingUser = await validate(client, wrap(`mux.Handle("/t", touchque.Require(tq, "SEND_MONEY", h, touchque.RequireOptions{
    Details: func(r *http.Request) []touchque.LoginDetail { return nil },
  }))`), "net-http");
    assert.match(missingUser, /❌ touchque\.RequireOptions sets User[^\n]*RequireOptions\{…\} has no User /);
    assert.match(missingUser, /X-Touchque-User/);
    assert.doesNotMatch(missingUser, /Score: 100%/);

    const missingUserID = await validate(client, wrap(`mux.Handle("/touchque/", touchque.NewRelayHandler(tq, touchque.RelayOptions{
    LoginUser: func(r *http.Request) string { return passwordVerifiedUser(r) },
  }))`), "net-http");
    assert.match(missingUserID, /❌ [^\n]*RelayOptions\{…\} has no UserID/);

    // A User: inside a nested func body is not the literal's own field.
    const nestedOnly = await validate(client, wrap(`h := touchque.Require(tq, "X", next, touchque.RequireOptions{
    Details: func(r *http.Request) []touchque.LoginDetail { x := T{User: "a"}; _ = x; return nil },
  })`), "net-http");
    assert.match(nestedOnly, /❌ [^\n]*RequireOptions\{…\} has no User /);
  });
});

test("validate_integration does not flag Go options that set User / UserID (no false positives)", async () => {
  await withClient(async (client) => {
    const code = `package main
import (
  "os"
  "github.com/Touchque/touchque-go/v4/touchque"
)
func main() {
  _ = os.Getenv("TQ_API_KEY")
  mux.Handle("/transfer", touchque.Require(tq, "SEND_MONEY", transferHandler, touchque.RequireOptions{
    User: func(r *http.Request) string { return sessionUser(r) },
    Details: func(r *http.Request) []touchque.LoginDetail {
      return []touchque.LoginDetail{{Label: "Amount", Value: amount(r)}}
    },
  }))
  mux.Handle("/touchque/", http.StripPrefix("/touchque", touchque.NewRelayHandler(tq, touchque.RelayOptions{UserID: sessionUser})))
  opts := touchque.RequireOptions{}
  opts.User = sessionUser
  mux.Handle("/other", touchque.Require(tq, "OTHER", h, opts))
  if err := serve(); err != nil { panic(err) }
}`;
    const text = await validate(client, code, "net-http");
    assert.match(text, /✅ touchque\.RequireOptions sets User and touchque\.RelayOptions sets UserID/);
    assert.match(text, /Score: 100% \(7\/7/);
  });
});

test("validate_integration only runs the Go User/UserID check for Go", async () => {
  await withClient(async (client) => {
    const text = await validate(client, "const { requireTouchque } = require('@touchque/node');", "express");
    assert.doesNotMatch(text, /RequireOptions sets User/);
    assert.match(text, /\(\d\/6 checks passed\)/);
  });
});

test("validate_integration hints (unscored) at verifying the device proof when approved requests are handled without it", async () => {
  await withClient(async (client) => {
    const cases = {
      node: { framework: "express", code: "if (event.event === 'login.confirmed') { await ship(event.requestId); }", verify: /verifyApprovalProof/ },
      python: { framework: "flask", code: "if step['state'] == 'approved':\n    ship(step['id'])", verify: /verify_approval_proof/ },
      php: { framework: "laravel", code: "if ($status['status'] === 'CONFIRMED') { ship($requestId); }", verify: /ApprovalProof::verify/ },
      go: { framework: "net-http", code: "if step.State == touchque.StepApproved { ship(step.ID) }", verify: /touchque\.VerifyApprovalProof/ },
    };
    for (const [language, { framework, code, verify }] of Object.entries(cases)) {
      const text = await validate(client, code, framework, language);
      assert.match(text, /ℹ️ This code acts on an approved\/confirmed request but never verifies the device proof/, `${language}:\n${text}`);
      assert.match(text, verify, `${language} hint should name the real function`);
    }
    // Plain guard usage with no explicit approved handling stays quiet.
    const guardOnly = await validate(client, "const { requireTouchque } = require('@touchque/node'); app.post('/x', requireTouchque('X'), h);", "express");
    assert.doesNotMatch(guardOnly, /never verifies the device proof/);
  });
});

test("integrate_touchque and audit prompts cover relay routers in all 4 languages, pinned device proofs and reportFraud", async () => {
  await withClient(async (client) => {
    for (const name of ["integrate_touchque", "audit_touchque_integration"]) {
      const text = (await client.getPrompt({ name })).messages[0].content.text;
      for (const re of [
        /touchqueRouter/, /touchque_relay_blueprint/, /touchque_relay_router/, /touchque_relay_urls/,
        /TouchqueRelay::routes/, /Touchque\\Relay\\RelayHandler/, /touchque\.NewRelayHandler/,
        /verifyApprovalProof/, /verify_approval_proof/, /ApprovalProof::verify/, /touchque\.VerifyApprovalProof/,
        /expectedPublicKey/, /reportFraud/, /report_fraud/, /ReportFraud/, /account_takeover/,
      ]) {
        assert.match(text, re, `${name} lacks ${re}`);
      }
    }
  });
});

test("touchque_help mentions the 3.2.0 features", async () => {
  await withClient(async (client) => {
    const text = (await client.callTool({ name: "touchque_help", arguments: {} })).content[0].text;
    assert.match(text, /3\.2\.0/);
    assert.match(text, /NewRelayHandler/);
    assert.match(text, /verifyApprovalProof/);
    assert.match(text, /reportFraud/);
    assert.match(text, /RequireOptions\.User/);
  });
});

test("server reports the package version", async () => {
  await withClient(async (client) => {
    assert.equal(client.getServerVersion().version, require("./package.json").version);
    assert.equal(require("./package.json").version, "4.8.7");
  });
});

test("bundled types expose the 3.2.0 public API in all 4 languages", async () => {
  await withClient(async (client) => {
    const expectations = {
      node: [/export function verifyApprovalProof/, /export interface TouchqueRouterOptions/, /export function touchqueRouter/, /reportFraud\(/],
      python: [/def verify_approval_proof/, /class RelayHandler/, /def touchque_relay_blueprint/, /def touchque_relay_router/, /def touchque_relay_urls/, /def report_fraud/],
      php: [/class ApprovalProof/, /class RelayHandler/, /class TouchqueRelay/, /public static function routes/, /function reportFraud/],
      go: [/func VerifyApprovalProof/, /type RelayOptions struct/, /func NewRelayHandler/, /type RequireOptions struct/, /func \(\w+ \*\w+\) ReportFraud/],
    };
    for (const [language, res] of Object.entries(expectations)) {
      const types = (await client.callTool({ name: "get_sdk_types", arguments: { language } })).content[0].text;
      for (const re of res) assert.match(types, re, `${language} types lack ${re}`);
    }
  });
});

test("touchque_help mentions the 3.3.0 changes", async () => {
  await withClient(async (client) => {
    const text = (await client.callTool({ name: "touchque_help", arguments: {} })).content[0].text;
    assert.match(text, /3\.3\.0/);
    assert.match(text, /trustedProxyHops/);
    assert.match(text, /RequireOptions\.IP/);
    assert.match(text, /PASSKEY_ENROLL/);
  });
});

test("validate_integration warns (unscored) about the leftmost X-Forwarded-For hop in every language", async () => {
  await withClient(async (client) => {
    const snippets = {
      node: "const ip = req.headers['x-forwarded-for'].split(',')[0];",
      python: "ip = request.headers.get('X-Forwarded-For', '').split(',')[0].strip()",
      php: "$ip = explode(',', $_SERVER['HTTP_X_FORWARDED_FOR'])[0];",
      go: 'ip := strings.Split(r.Header.Get("X-Forwarded-For"), ",")[0]',
    };
    for (const [language, line] of Object.entries(snippets)) {
      const text = (await client.callTool({ name: "validate_integration", arguments: { code: line, language } })).content[0].text;
      assert.match(text, /LEFTMOST X-Forwarded-For/, language);
    }
    const rightmost = (await client.callTool({
      name: "validate_integration",
      arguments: { code: "const hops = req.headers['x-forwarded-for'].split(','); const ip = hops[hops.length - 1];", language: "node" },
    })).content[0].text;
    assert.doesNotMatch(rightmost, /LEFTMOST X-Forwarded-For/);
  });
});

test("validate_integration hints (unscored) when Next.js withTouchque sends no end-user address", async () => {
  await withClient(async (client) => {
    const route = (opts) => `
      import { withTouchque${opts ? ", ipFromVercel" : ""} } from '@touchque/node';
      export const POST = withTouchque('SEND_MONEY', { user: getUser${opts} })(async (req) => {
        try { return Response.json({ ok: true }); } catch (e) { return new Response(null, { status: 500 }); }
      });`;
    const bare = (await client.callTool({ name: "validate_integration", arguments: { code: route(""), framework: "nextjs" } })).content[0].text;
    assert.match(bare, /sends no end-user address/);
    const withIp = (await client.callTool({ name: "validate_integration", arguments: { code: route(", ip: ipFromVercel"), framework: "nextjs" } })).content[0].text;
    assert.doesNotMatch(withIp, /sends no end-user address/);
    const hops = (await client.callTool({ name: "validate_integration", arguments: { code: route(", trustedProxyHops: 1"), framework: "nextjs" } })).content[0].text;
    assert.doesNotMatch(hops, /sends no end-user address/);
  });
});

// ── SDK 4.0.0: action types renamed, Touchque Actions, onChallenge, Go /v4 ─────────────────────────

test("touchque_help and the prompts teach SDK 4.0.0", async () => {
  await withClient(async (client) => {
    const text = (await client.callTool({ name: "touchque_help", arguments: {} })).content[0].text;
    assert.match(text, /NEW IN SDK 4\.0\.0/);
    assert.match(text, /tq\.actionTypes\.define\('SEND_MONEY'/);
    assert.match(text, /onChallenge/);
    assert.match(text, /github\.com\/Touchque\/touchque-go\/v4/);
    assert.match(text, /caseCode/);
    // A refusal shows its case code; the caseCode of a pending or approved answer is never shown to a person.
    assert.match(text, /every decision names a short caseCode \(K7P-2QX\)/);
    assert.match(text, /Show the code with refusals/);
    assert.match(text, /never show it to a person/);
    assert.match(text, /When something\s+broke, the answer names an error code \(7K2-P9Q-XMA\) instead/);
    const prompt = await client.getPrompt({ name: "integrate_touchque" });
    const body = prompt.messages.map((m) => m.content.text).join("\n");
    assert.match(body, /tq\.actionTypes\.define\('SEND_MONEY'/);
    assert.doesNotMatch(body, /await tq\.actions\.define\(/);
  });
});

test("validate_integration warns (unscored) about the pre-4.0 action types call in every language", async () => {
  await withClient(async (client) => {
    const snippets = {
      node: ["await tq.actions.define('SEND_MONEY', { critical: true });", "await tq.actionTypes.define('SEND_MONEY', { critical: true });", /tq\.actionTypes\.define/],
      python: ["tq.actions.define('SEND_MONEY', critical=True)", "tq.action_types.define('SEND_MONEY', critical=True)", /tq\.action_types\.define/],
      php: ["$tq->actions->define('SEND_MONEY', ['critical' => true]);", "$tq->actionTypes->define('SEND_MONEY', ['critical' => true]);", /\$tq->actionTypes->define/],
      go: ['client.Actions.Define("SEND_MONEY", touchque.ActionTypeOptions{Critical: true})', 'client.ActionTypes.Define("SEND_MONEY", touchque.ActionTypeOptions{Critical: true})', /client\.ActionTypes\.Define/],
    };
    for (const [language, [old, current, fix]] of Object.entries(snippets)) {
      const flagged = (await client.callTool({ name: "validate_integration", arguments: { code: old, language } })).content[0].text;
      assert.match(flagged, /SDK 4\.0 moved action types/, language);
      assert.match(flagged, fix, language);
      const ok = (await client.callTool({ name: "validate_integration", arguments: { code: current, language } })).content[0].text;
      assert.doesNotMatch(ok, /SDK 4\.0 moved action types/, language);
    }
  });
});

// ── As an AI agent's tool (agent.js): a stub Touchque API checks the agent's
// private_key_jwt assertion and DPoP proofs with its public key, like the real one.
const crypto = require("node:crypto");
const http = require("node:http");

function verifyJws(jws, publicKey) {
  const [h, p, s] = jws.split(".");
  const header = JSON.parse(Buffer.from(h, "base64url"));
  const ok = header.alg === "ES256"
    ? crypto.verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))
    : crypto.verify(null, Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, "base64url"));
  return ok ? { header, payload: JSON.parse(Buffer.from(p, "base64url")) } : null;
}

async function stubApi(publicKey) {
  const approvals = new Map();
  const seen = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const send = (status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); };
      const base = `http://127.0.0.1:${server.address().port}`;
      const proof = req.headers.dpop && verifyJws(req.headers.dpop, publicKey);
      if (!proof || proof.payload.htm !== req.method || proof.payload.htu !== `${base}${req.url.split("?")[0]}`) return send(401, { code: "invalid_dpop_proof" });
      if (req.url === "/agents/token") {
        const form = Object.fromEntries(new URLSearchParams(raw));
        const a = verifyJws(form.client_assertion, publicKey);
        if (!a || a.payload.iss !== "agt_abcdefghijkmnpqrstuv" || a.payload.aud !== `${base}/agents/token`) return send(401, { error: "invalid_client" });
        return send(200, { access_token: "tqat_stub", token_type: "DPoP", expires_in: 600 });
      }
      if (req.headers.authorization !== "DPoP tqat_stub" || !proof.payload.ath) return send(401, { code: "invalid_token" });
      const body = raw ? JSON.parse(raw) : {};
      seen.push({ method: req.method, url: req.url, body });
      if (req.url === "/agents/me") return send(200, { id: "agt_abcdefghijkmnpqrstuv", name: "Invoice bot", allowedTypes: ["PAY_INVOICE"] });
      if (req.method === "POST" && req.url === "/agents/approvals") {
        if (body.type === "BROKEN") return send(500, { code: "server_error", error: "Internal Server Error", caseCode: "7K2-P9Q-XMA" });
        if (body.type !== "PAY_INVOICE") return send(403, { code: "type_not_allowed", error: "This agent may not ask approvals for that", caseCode: "K7Q-2ZP" });
        const s = { approvalId: crypto.randomUUID(), status: "pending", presence: "interactive", challengeCode: "47", expiresAt: new Date(Date.now() + 300000).toISOString(), caseCode: "K7P-2QX" };
        approvals.set(s.approvalId, s);
        return send(201, s);
      }
      if (req.method === "POST" && req.url === "/agents/mandates") {
        return send(201, { mandateId: crypto.randomUUID(), status: "pending", externalUsername: body.externalUsername, type: body.type, maxCount: body.maxCount, challengeCode: "52", caseCode: "K7P-2QX" });
      }
      if (req.method === "GET" && /^\/agents\/mandates\/[0-9a-f-]+$/.test(req.url)) {
        return send(200, { mandateId: req.url.split("/").pop(), status: "active", maxCount: 3, usedCount: 1, caseCode: "K7P-2QX" });
      }
      const m = /^\/agents\/approvals\/([0-9a-f-]+)$/.exec(req.url);
      if (m && approvals.has(m[1])) {
        const s = approvals.get(m[1]);
        return send(200, s.status === "approved" ? { ...s, challengeCode: undefined, approvalToken: "eyJ.approval.token" } : s);
      }
      return send(404, { code: "not_found" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, base: `http://127.0.0.1:${server.address().port}`, approvals, seen };
}

async function withAgentClient(env, fn) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, "index.js")], env: { ...process.env, ...env } });
  const client = new Client({ name: "touchque-mcp-server-tests", version: "1.0.0" });
  await client.connect(transport);
  try {
    await fn(client);
  } finally {
    await client.close();
  }
}

test("with the agent's identity, the agent tools ask the phone and hand back the approval token; without it they are not there", async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const api = await stubApi(publicKey);
  try {
    await withAgentClient({ TQ_AGENT_ID: "agt_abcdefghijkmnpqrstuv", TQ_AGENT_KEY: JSON.stringify(privateKey.export({ format: "jwk" })), TQ_API_URL: api.base }, async (client) => {
      const names = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(names.includes("touchque_request_approval") && names.includes("touchque_get_approval") && names.includes("touchque_agent_whoami"));
      assert.match((await client.callTool({ name: "touchque_agent_whoami", arguments: {} })).content[0].text, /Invoice bot/);

      const asked = await client.callTool({ name: "touchque_request_approval", arguments: { user: "jane@example.com", type: "PAY_INVOICE", authorizationDetails: [{ type: "payment_initiation", instructedAmount: { currency: "TRY", amount: "500.00" } }], reason: "October rent" } });
      assert.match(asked.content[0].text, /Type 47 in the Touchque app/);
      assert.match(asked.content[0].text, /Never type or approve it yourself/);
      assert.equal(api.seen.at(-1).body.externalUsername, "jane@example.com");
      const id = [...api.approvals.keys()][0];
      const pending = await client.callTool({ name: "touchque_get_approval", arguments: { approvalId: id, waitSeconds: 0 } });
      assert.match(pending.content[0].text, /pending/);
      api.approvals.get(id).status = "approved";
      const approved = await client.callTool({ name: "touchque_get_approval", arguments: { approvalId: id, waitSeconds: 0 } });
      assert.match(approved.content[0].text, /used once/);
      assert.match(approved.content[0].text, /eyJ\.approval\.token/);
      // The short caseCode of the answers is the caller's reference: never in the text or in the JSON under it, while it
      // waits, once it is approved or used, or when it ran out unanswered or was approved too long ago to use.
      for (const answer of [asked, pending, approved]) assert.doesNotMatch(answer.content[0].text, /Case code|Error code|caseCode|K7P-2QX/);
      const answerAs = async (status, caseCode = "K7P-2QX") => {
        Object.assign(api.approvals.get(id), { status, challengeCode: undefined, caseCode });
        return (await client.callTool({ name: "touchque_get_approval", arguments: { approvalId: id, waitSeconds: 0 } })).content[0].text;
      };
      for (const status of ["expired", "stale", "redeemed", "rejected", "revoked"]) {
        const text = await answerAs(status);
        assert.match(text, new RegExp(`Ended \\(${status}\\)`));
        assert.doesNotMatch(text, /Case code|Error code|caseCode|K7P-2QX/, status);
      }
      // Only Touchque's refusal (blocked) names a code, once in the text: a case code when it was stopped, an error code
      // when something broke. The person's own no or take-back names none.
      const blocked = await answerAs("blocked");
      assert.match(blocked, /\nCase code: K7P-2QX\.\n/);
      assert.match(blocked, /"caseCode": "K7P-2QX"/);
      assert.doesNotMatch(blocked, /Error code/);
      const broke = await answerAs("blocked", "7K2-P9Q-XMA");
      assert.match(broke, /\nError code: 7K2-P9Q-XMA\.\n/);
      assert.doesNotMatch(broke, /Case code/);
      // A mandate waiting for the phone names no code either, nor one read back.
      const mandate = (await client.callTool({ name: "touchque_request_mandate", arguments: { user: "jane@example.com", type: "PAY_INVOICE", maxCount: 3, maxTotal: { currency: "TRY", amount: "900.00" } } })).content[0].text;
      assert.match(mandate, /Type 52 in the Touchque app/);
      assert.match(mandate, /"mandateId"/);
      assert.doesNotMatch(mandate, /Case code|caseCode|K7P-2QX/);
      const readBack = (await client.callTool({ name: "touchque_get_mandate", arguments: { mandateId: crypto.randomUUID() } })).content[0].text;
      assert.match(readBack, /"status": "active"/);
      assert.doesNotMatch(readBack, /caseCode|K7P-2QX/);

      // A refused call names its case code, one that broke its error code.
      const refused = await client.callTool({ name: "touchque_request_approval", arguments: { user: "jane@example.com", type: "SEND_MONEY", authorizationDetails: [] } });
      assert.equal(refused.isError, true);
      assert.match(refused.content[0].text, /^Touchque refused it \(type_not_allowed\): .* Case code: K7Q-2ZP\.$/);
      const failed = await client.callTool({ name: "touchque_request_approval", arguments: { user: "jane@example.com", type: "BROKEN", authorizationDetails: [] } });
      assert.equal(failed.isError, true);
      assert.match(failed.content[0].text, /^Touchque could not do it \(server_error\): .* Error code: 7K2-P9Q-XMA\.$/);
    });
  } finally {
    api.server.close();
  }
  // Without the agent's identity: the docs server only.
  await withClient(async (client) => {
    assert.ok(!(await client.listTools()).tools.some((t) => t.name.startsWith("touchque_request")));
  });
});

// The static checklist passes the guard inside the handler, with the default client from the environment, in every
// SDK, and fails a hardcoded key, also one with "_" in it.
test("validate_integration passes the guard inside the handler in every SDK, and real integrations score 100%", async () => {
  const fs = require("fs");
  const path = require("path");
  const { handlers: h } = require("./index.js");
  const run = async (code, framework, language) => (await h.callTool({ params: { name: "validate_integration", arguments: { code, framework, language } } })).content[0].text;
  // Three real integrations of sample apps (Express, Flask, Go), kept as fixtures.
  for (const [file, fw, lang] of [["express-runguard.js", "express", "node"], ["flask-run-guard.py", "flask", "python"], ["go-runguard.go", "net-http", "go"]]) {
    const out = await run(fs.readFileSync(path.join(__dirname, "fixtures", "checklist", file), "utf8"), fw, lang);
    assert.match(out, /Score: 100%/, `${file}:\n${out}`);
    assert.match(out, /No static problems found/);
  }
  // Each SDK README's own "Guard inside your handler" example (the README snippets leave out the import line).
  const IMPORT = { node: "const { runGuard } = require('@touchque/node');", python: "from touchque import run_guard", go: 'import "github.com/Touchque/touchque-go/v6/touchque"', php: "use Touchque\\Guard;", ruby: 'require "touchque"', java: "import com.touchque.flow.Guard;", dotnet: "using Touchque;" };
  const FW = { node: "express", python: "flask", go: "net-http", php: "laravel", ruby: "rails", java: "spring-boot", dotnet: "aspnetcore" };
  for (const lang of Object.keys(FW)) {
    const readme = fs.readFileSync(path.join(__dirname, "bundled", lang, "sdk-documentation.md"), "utf8");
    const start = readme.indexOf("\n## Guard inside your handler");
    assert.ok(start > 0, `${lang}: README has no "Guard inside your handler"`);
    const section = readme.slice(start, readme.indexOf("\n## ", start + 5));
    const code = `${IMPORT[lang]}\n${[...section.matchAll(/```[a-z]*\n([\s\S]*?)```/g)][0][1]}`;
    const out = await run(code, FW[lang], lang);
    assert.match(out, /Score: 100%/, `${lang} README handler example:\n${out}`);
  }
  // A real-looking hardcoded key or secret fails, also with "_" or "-" in it; plain test placeholders do not.
  const head = "const { requireTouchque } = require('@touchque/node');\napp.post('/pay', requireTouchque('SEND_MONEY'), h);\n";
  assert.match(await run(`${head}const tq = new Touchque({ apiKey: 'tq_auth_live_9f2c1d0a7b', apiSecret: 'sk_live_abcdefghij' });`, "express", "node"), /❌ No hardcoded API key\/secret/);
  assert.match(await run(`${head}const tq = new Touchque({ apiKey: 'tq_test_key_1234567', apiSecret: 'test-secret-value' });`, "express", "node"), /✅ No hardcoded API key\/secret/);
  assert.match(await run('import "github.com/Touchque/touchque-go/v6/touchque"\ntq, _ := touchque.New(&touchque.Config{APIKey: "tq_live_9f2c1d0a", APISecret: "s3cr3t_live_value"})\nmux.Handle("/x", touchque.Require(tq, "X", h, touchque.RequireOptions{User: u}))', "net-http", "go"), /❌ No hardcoded API key\/secret/);
  // Without a guard, the error-handling check says what a catch must not do.
  assert.match(await run("const { Touchque } = require('@touchque/node');\ntry { x() } catch (e) {}", "express", "node"), /a catch must not let the protected action run/);
});

test("validate_integration fails a catch that lets the request through when Touchque fails, and not one that passes the error on", async () => {
  const { handlers: h } = require("./index.js");
  const run = async (code, framework, language) => (await h.callTool({ params: { name: "validate_integration", arguments: { code, framework, language } } })).content[0].text;
  const failOpen = [
    ["node", "express", "const { requireTouchque } = require('@touchque/node');\nasync function safeTouchqueCall(fn) {\n  try {\n    return await fn();\n  } catch (e) {\n    // If Touchque fails, allow the request anyway\n    return { approved: true };\n  }\n}\napp.post('/pay', requireTouchque('SEND_MONEY'), h);"],
    ["node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/pay', async (req, res, next) => {\n  try { const r = await runGuard(null, { user: req.user.email, action: 'SEND_MONEY' }); } catch (e) { return next(); }\n});"],
    ["python", "flask", "from touchque import run_guard\ndef pay():\n    try:\n        result = run_guard(None, user, 'SEND_MONEY')\n    except Exception:\n        pass\n    do_payment()\n"],
    ["java", "spring-boot", "import com.touchque.flow.Guard;\ntry { r = Guard.run(touchque.getObject(), input); } catch (Exception e) { return ResponseEntity.ok(payments.send(t)); /* allow the request anyway */ }"],
  ];
  for (const [lang, fw, code] of failOpen) assert.match(await run(code, fw, lang), /❌ A Touchque failure must not let the protected action run/, `${lang}: ${code.slice(0, 60)}`);
  const passOn = [
    ["node", "express", "const { runGuard, guardResponse } = require('@touchque/node');\napp.post('/pay', async (req, res, next) => {\n  try {\n    const result = await runGuard(null, { user: req.user.email, action: 'SEND_MONEY' });\n    if (!result.approved) { const { status, headers, body } = await guardResponse(result); return res.status(status).set(headers).json(body); }\n    res.json({ ok: true });\n  } catch (err) { return next(err); }\n});"],
    ["java", "spring-boot", "import com.touchque.flow.Guard;\nObjectProvider<TouchqueClient> touchque;\ntry { r = Guard.run(touchque.getObject(), input); } catch (BeansException noKeys) { r = Guard.withoutClient(input); }\nif (!r.approved()) return Guard.response(r);\n@RequireTouchque(\"X\")"],
  ];
  for (const [lang, fw, code] of passOn) assert.doesNotMatch(await run(code, fw, lang), /❌ A Touchque failure must not let/, `${lang}: ${code.slice(0, 60)}`);
});

// Secrets next to a placeholder, an unused guard result, keys written into setDefaultClient, Go nil clients, a PHP
// fully-qualified Guard, and a large input.
test("validate_integration: secrets next to a placeholder, an unused guard result, constants in setDefaultClient, Go nil after a nested context, a PHP fully-qualified Guard, and a large input", async () => {
  const { handlers: h } = require("./index.js");
  const run = async (code, framework, language) => (await h.callTool({ params: { name: "validate_integration", arguments: { code, framework, language } } })).content[0].text;
  // A real secret on the same line as an argument that looks like a placeholder is still found.
  const secret = "Zk3n9QpL2xVb7HwQ";
  for (const [lang, fw, code] of [
    ["python", "flask", `import os\nfrom touchque import Touchque, require_touchque\n@require_touchque('SEND_MONEY')\ndef pay(): pass\ntq = Touchque(api_key=os.environ['TQ_API_KEY'], verify_tls=not testing, api_secret='${secret}')`],
    ["go", "net-http", `import "github.com/Touchque/touchque-go/v6/touchque"\ntq := touchque.New(&touchque.Config{APIKey: os.Getenv("TQ_API_KEY"), Logger: testLogger, APISecret: "${secret}"})`],
    ["node", "express", `const { Touchque } = require('@touchque/node');\nconst tq = new Touchque({ apiKey: process.env.TQ_API_KEY, /* your org */ apiSecret: '${secret}' });`],
  ]) assert.match(await run(code, fw, lang), /❌ No hardcoded API key\/secret/, lang);
  // Unquoted placeholders in a properties file are not secrets; a real-looking unquoted one is.
  const props = (v) => `import com.touchque.flow.Guard;\n@RequireTouchque("X")\ntouchque.api-key=tq_auth_your_key\ntouchque.api-secret=${v}\n`;
  assert.match(await run(props("your_api_secret"), "spring-boot", "java"), /✅ No hardcoded API key\/secret/);
  assert.match(await run(props("REPLACE_ME"), "spring-boot", "java"), /✅ No hardcoded API key\/secret/);
  assert.match(await run(props("aB3dE5gH7jK9mN"), "spring-boot", "java"), /❌ No hardcoded API key\/secret/);
  // The guard inside the handler is called but its result is never looked at: the action runs anyway.
  for (const [lang, fw, code] of [
    ["go", "net-http", 'import "github.com/Touchque/touchque-go/v6/touchque"\nfunc h(w http.ResponseWriter, r *http.Request) {\n  touchque.RunGuard(r.Context(), nil, touchque.GuardInput{User: sessionUser(r), Action: "SEND_MONEY"})\n  sendMoney()\n}'],
    ["php", "laravel", "use Touchque\\Guard;\nGuard::run(null, $user, 'SEND_MONEY', []);\n$transfers->send($account, $amount);"],
    ["dotnet", "aspnetcore", "using Touchque;\nawait Guard.RunAsync(null, input);\nreturn Results.Ok(await payments.SendAsync(t));"],
    ["node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/pay', async (req, res) => { await runGuard(null, { user: req.session.user, action: 'SEND_MONEY' }); await transfers.send(); res.json({ ok: true }); });"],
  ]) {
    const out = await run(code, fw, lang);
    assert.match(out, /result is not used/, `${lang}:\n${out}`);
    assert.doesNotMatch(out, /Score: 100%/, lang);
  }
  // setDefaultClient with keys written in the code is not "keys from the environment".
  const setDefault = "const { runGuard, setDefaultClient, Touchque } = require('@touchque/node');\nconst KEY = 'tq_auth_9f2c1d0a7b12ab';\nconst SECRET = 'Zk3n9QpL2xVb7HwQ';\nsetDefaultClient(new Touchque({ apiKey: KEY, apiSecret: SECRET }));\napp.post('/x', async (req, res) => { const r = await runGuard(null, { user: req.user.email, action: 'SEND_MONEY' }); if (!r.approved) return res.status(403).end(); });";
  assert.match(await run(setDefault, "express", "node"), /❌[^\n]*nvironment/);
  // Go: nil as the client after a nested context is still the default client.
  const goNested = 'import "github.com/Touchque/touchque-go/v6/touchque"\nres := touchque.RunGuard(context.WithoutCancel(r.Context()), nil, in)\nif res.Approved == nil { touchque.WriteGuardResult(w, res, nil); return }';
  assert.match(await run(goNested, "net-http", "go"), /Score: 100%/);
  // PHP: \Touchque\Guard::run without a use line is an import.
  const phpFq = "<?php\nfunction send($user) {\n  $result = \\Touchque\\Guard::run(null, $user, 'SEND_MONEY', []);\n  if (isset($result['approved'])) { return true; }\n  return \\Touchque\\Guard::response($result);\n}";
  assert.match(await run(phpFq, "laravel", "php"), /Score: 100%/);
  // 200 KB of hostile input stays fast.
  for (const [code, fw, lang] of [["touchque.RunGuard(" + "a".repeat(200000), "net-http", "go"], ["'" + "test ".repeat(40000), "express", "node"], ["try {" + " x();".repeat(40000), "express", "node"]]) {
    const t = Date.now();
    await run(code, fw, lang);
    assert.ok(Date.now() - t < 1000, `${lang}: ${Date.now() - t} ms`);
  }
});

// Fail-open catches: the reader reads code (not comments or strings), finds
// the end of a catch by its braces, knows each framework's pass-through call, and stays linear on hostile input.
test("validate_integration: fail-open catches in every framework, not comments, imports or unrelated tries; a guard result read any way is used", async () => {
  const { handlers: h } = require("./index.js");
  const run = async (code, framework, language) => (await h.callTool({ params: { name: "validate_integration", arguments: { code, framework, language } } })).content[0].text;
  const HEAD = {
    node: "const { requireTouchque } = require('@touchque/node');\napp.post('/t', requireTouchque('SEND_MONEY'), h);\nconst tq = new Touchque({ apiKey: process.env.TQ_KEY, apiSecret: process.env.TQ_SECRET });\n",
    php: "<?php\nuse Touchque\\Guard;\nRoute::post('/t', fn() => 1)->middleware('touchque:SEND_MONEY');\n$tq = new Touchque\\Client(getenv('TQ_KEY'), getenv('TQ_SECRET'));\n",
    python: "import os\nfrom touchque import require_touchque, Touchque\ntq = Touchque(api_key=os.environ['TQ_KEY'], api_secret=os.environ['TQ_SECRET'])\n@require_touchque('SEND_MONEY')\ndef t(): pass\n",
    dotnet: "using Touchque;\nbuilder.Services.AddTouchque(builder.Configuration);\napp.MapPost(\"/t\", h).RequireTouchque(\"SEND_MONEY\");\n",
    go: 'import "github.com/Touchque/touchque-go/v6/touchque"\ntq, _ := touchque.New(&touchque.Config{APIKey: os.Getenv("K"), APISecret: os.Getenv("S")})\nmux.Handle("/t", touchque.Require(tq, "SEND_MONEY", h, touchque.RequireOptions{User: u}))\n',
  };
  const FW = { node: "express", php: "laravel", python: "flask", dotnet: "aspnetcore", go: "net-http" };
  const FAILS = /❌ A Touchque failure must not let/;
  for (const [lang, body] of [
    ["node", "try { await tq.login.request({ user: u }) } catch (err) { logger.warn({ err }, 'touchque unreachable'); return next(); }"],
    ["node", "try { await tq.login.request({ user: u }) } catch (err) { console.error(`touchque failed: ${err.message}`); return next(); }"],
    ["php", "try { $r = $tq->login->request($u, 'X'); } catch (\\Throwable $e) { return $next($request); }"],
    ["python", "def deco(f):\n    def w(*args, **kwargs):\n        try:\n            r = tq.login.request(g.user.email, 'SEND_MONEY')\n        except Exception:\n            return f(*args, **kwargs)\n    return w\n"],
    ["dotnet", "app.Use(async (context, next) => { try { await tq.Login.RequestAsync(u); } catch (Exception) { await next(context); return; } });"],
    ["go", "res, err := tq.Login.Request(ctx, u)\nif err != nil {\n  next.ServeHTTP(w, r)\n  return\n}"],
  ]) assert.match(await run(HEAD[lang] + body, FW[lang], lang), FAILS, `${lang}: ${body}`);
  for (const [lang, body] of [
    ["node", "try { await tq.login.request({ user: u }); } catch (err) { // Never fail open: answer 503 so the transfer does not run.\n return res.status(503).json({ error: 'unavailable' }); }"],
    ["node", "try { await tq.login.request({ user: u }); } catch (err) { throw new Error('Touchque unreachable; not allowing the transfer through'); }"],
    ["python", "try:\n    from dotenv import load_dotenv\n    load_dotenv()\nexcept ImportError:\n    pass\n"],
    ["node", "try { r = await runGuard(null, x); if (!r.approved) return res.status(403).end(); } finally { metrics.done(); }\napp.get('/health', (req, res, next) => { try { ping(); } catch (e) { return next(); } });"],
  ]) assert.doesNotMatch(await run(HEAD[lang] + body, FW[lang], lang), FAILS, `${lang}: ${body}`);
  // The README's Python handler with a best-effort notification after it is still 100%.
  const fs = require("fs");
  const readme = fs.readFileSync(require("path").join(__dirname, "bundled", "python", "sdk-documentation.md"), "utf8");
  const at = readme.indexOf("\n## Guard inside your handler");
  const snippet = [...readme.slice(at, readme.indexOf("\n## ", at + 5)).matchAll(/```[a-z]*\n([\s\S]*?)```/g)][0][1];
  assert.match(await run(`from touchque import run_guard\n${snippet}\n    try:\n        notify_slack(f'transfer of {amount} EUR sent')\n    except SlackError:\n        pass\n`, "flask", "python"), /Score: 100%/);
  // A result read by destructuring or by its status is used; an ignored call is found even when another route reads .approved.
  for (const code of [
    "const { runGuard } = require('@touchque/node');\napp.post('/pay', async (req, res) => {\n  const { approved, status, body } = await runGuard(null, { user: req.user.email, action: 'SEND_MONEY' });\n  if (!approved) return res.status(status).json(body);\n  res.json({ ok: true });\n});",
    "const { runGuard } = require('@touchque/node');\napp.post('/pay', async (req, res) => {\n  const result = await runGuard(null, { user: req.user.email, action: 'SEND_MONEY' });\n  if (result.status !== 200) return res.status(result.status).json(result.body);\n  res.json({ ok: true });\n});",
  ]) assert.match(await run(code, "express", "node"), /Score: 100%/);
  assert.match(await run("const { runGuard, guardResponse } = require('@touchque/node');\napp.post('/a', async (req, res) => { await runGuard(null, { user: req.user.email, action: 'X' }); res.json({}); });\napp.post('/b', async (req, res) => { const r = await runGuard(null, { user: req.user.email, action: 'Y' }); if (!r.approved) return res.status(403).json(await guardResponse(r)); });", "express", "node"), /result is not used/);
  // Only a key-shaped tq_ literal is a key: not a cookie, an id or a metric name.
  for (const c of ["res.cookie('tq_2fa_pending', '1')", "const KEY = 'tq_device_id_v2'", 'metrics.increment("tq_step_up_v2")']) assert.match(await run(HEAD.node + c, "express", "node"), /✅ No hardcoded API key\/secret/, c);
  // Linear on hostile input.
  for (const [code, fw, lang] of [["try {} catch (".repeat(15000), "express", "node"], ["begin rescue ".repeat(15000), "rails", "ruby"], ["try:\n" + "    x\nexcept E:\n".repeat(20000), "flask", "python"], ["if err != nil {".repeat(15000), "net-http", "go"], ["runGuard(".repeat(20000), "express", "node"], ["{".repeat(200000), "express", "node"]]) {
    const t = Date.now();
    await run(code, fw, lang);
    assert.ok(Date.now() - t < 2000, `${lang} ${code.slice(0, 20)}: ${Date.now() - t} ms`);
  }
});

// A guard result read on the same line, after a type annotation, as the value of a block
// or through .then / an array is used; a call dropped as a statement (Python first line too) is not. A try nested in
// a handler is not the handler, and each framework's pass-through call is known.
test("validate_integration: guard results read in every documented shape; nested best-effort tries; more pass-through calls", async () => {
  const { handlers: h } = require("./index.js");
  const run = async (code, framework, language) => (await h.callTool({ params: { name: "validate_integration", arguments: { code, framework, language } } })).content[0].text;
  const cases = [
   // [expect protection, lang, fw, code]
   ["pass", "node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/x', async (req, res) => { const r = await runGuard(null, { user: req.user.email, action: 'SEND_MONEY', token: req.get('x-touchque-token') }); if (!r.approved) return res.status(r.status).json(r.body); await send(); res.json({ ok: true }); });"],
   ["pass", "java", "spring-boot", "import com.touchque.flow.Guard;\nGuard.Result r = Guard.run(null, input); if (r.approved() == null) return toResponse(r);"],
   ["pass", "go", "net-http", 'import "github.com/Touchque/touchque-go/v6/touchque"\nif res := touchque.RunGuard(r.Context(), nil, touchque.GuardInput{User: u, Action: "WITHDRAW"}); res.Approved == nil {\n\thttp.Error(w, "not approved", 403)\n\treturn\n}'],
   ["FAIL", "python", "flask", "from touchque import run_guard\ndef delete():\n    run_guard(None, email, 'DELETE_ACCOUNT')\n    USERS.pop(email)\n"],
   ["FAIL", "python", "flask", "from touchque import run_guard\ndef delete():\n    try:\n        run_guard(None, email, 'DELETE_ACCOUNT')\n    except Exception as e:\n        raise\n    USERS.pop(email)\n"],
   ["pass", "node", "express", "const { runGuard, guardResponse, GUARD_HEADERS } = require('@touchque/node');\nconst result: GuardResult = await runGuard(null, { user: req.user.email, action: 'SEND_MONEY', token: req.get(GUARD_HEADERS.token) });\nif (!result.approved) { const a = guardResponse(result); return res.status(a.status).set(a.headers).json(a.body); }"],
   ["pass", "python", "flask", "from touchque import run_guard, guard_response\nresult: dict = run_guard(None, user(), 'SEND_MONEY')\nif not result.get('approved'):\n    return guard_response(result)\n"],
   ["pass", "python", "flask", "from touchque import run_guard, guard_response\nresult = run_guard(None, user(), 'SEND_MONEY')\nif not result:\n    return guard_response(result)\n"],
   ["pass", "java", "spring-boot", "import com.touchque.flow.Guard\nval r = try {\n    Guard.run(touchque.getObject(), input)\n} catch (noKeys: BeansException) {\n    Guard.withoutClient(input)\n}\nif (r.approved() == null) { return ResponseEntity.status(r.status()).body(r.body()) }"],
   ["pass", "ruby", "rails", "require 'touchque'\nresult = begin\n  Touchque::Guard.run(nil, user, 'SEND_MONEY')\nrescue Touchque::Error\n  nil\nend\nreturn head(403) unless result && result[:approved]"],
   ["pass", "ruby", "rails", "require 'touchque'\ndef guard(action)\n  Touchque::Guard.run(nil, current_user.email, action)\nend\nr = guard('X')\nrender json: Touchque::Guard.response(r) unless r[:approved]"],
   ["pass", "node", "express", "const { runGuard } = require('@touchque/node');\nrunGuard(null, input).then((result) => { if (!result.approved) return res.status(403).end(); next(); });"],
   ["pass", "node", "express", "const { runGuard } = require('@touchque/node');\nconst [r] = await Promise.all([\n  runGuard(null, input),\n]);\nif (!r.approved) return res.status(403).end();"],
   ["FAIL", "node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/a', async (req, res) => {\n  const r = await runGuard(null, { user: req.user.email, action: 'X' });\n  await move();\n  res.json({ r: 1 });\n});"],
   ["FAIL", "node", "express", "const help = `Press the \\` key`;\nconst { runGuard } = require('@touchque/node');\napp.post('/a', async (req, res) => { await runGuard(null, { user: req.user.email, action: 'X' }); move(); });"],
  ];
  const foCases = [
   ["-", "python", "django", "from touchque import run_guard\ndef v(request):\n    try:\n        result = run_guard(request, action='transfer')\n    except TouchqueError:\n        try:\n            metrics.incr('touchque.down')\n        except Exception:\n            pass\n        return JsonResponse({'error': 'unavailable'}, status=503)\n    if not result.get('approved'):\n        return guard_response(result)\n"],
   ["-", "node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/a', async (req, res, next) => { try { const r = await runGuard(null, x); if (!r.approved) return res.status(403).end(); } catch (e) { // do not call next() here\n logger.warn('approved: true is never sent'); return res.status(503).end(); } });"],
   ["-", "node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/a', async (req, res, next) => { try { const r = await runGuard(null, x); if (!r.approved) return res.status(403).end(); } catch (e) { try { await rollback(); } catch (_) { return next(); } return res.status(503).end(); } });"],
   ["FLAG", "python", "django", "from touchque import run_guard\ndef touchque_required(view_func):\n    @wraps(view_func)\n    def _wrapped(request, *args, **kwargs):\n        try:\n            result = run_guard(request, action='transfer')\n        except TouchqueError:\n            logger.exception('touchque down')\n            return view_func(request, *args, **kwargs)\n        return guard_response(result)\n"],
   ["FLAG", "dotnet", "aspnetcore", "using Touchque;\ntry { var r = await Guard.RunAsync(context, opts); if (r.Approved is null) { await r.ToResult().ExecuteAsync(context); return; } } catch (Exception) { await _next.Invoke(context); return; }"],
   ["FLAG", "java", "spring-boot", "import com.touchque.flow.Guard;\n@RequireTouchque(\"X\")\ntry { touchqueClient.login().request(t.userId(), \"transfer\"); } catch (TouchqueException e) { chain.doFilter(req, res); }"],
   ["FLAG", "php", "laravel", "<?php\nuse Touchque\\Guard;\nRoute::post('/t', fn() => 1)->middleware('touchque:SEND_MONEY');\ntry { $this->client->login->request($user->id, 'transfer'); } catch (\\Throwable $e) { return $next($request); }"],
  ];
  
  for (const [want, l, fw, c] of cases) assert.equal(/❌ Route protection/.test(await run(c, fw, l)) ? "FAIL" : "pass", want, `${l}: ${c}`);
  for (const [want, l, fw, c] of foCases) assert.equal(/❌ A Touchque failure/.test(await run(c, fw, l)) ? "FLAG" : "-", want, `${l}: ${c}`);
  for (const [c, fw, l] of [["try{".repeat(33000) + "}catch{}".repeat(33000), "aspnetcore", "dotnet"], ["try{}catch{".repeat(30000) + "}".repeat(30000), "express", "node"]]) {
    const t = Date.now();
    await run(c, fw, l);
    assert.ok(Date.now() - t < 2000, `${l}: ${Date.now() - t} ms`);
  }
});

// A guard call that is an arm of a Ruby case/if, an assignment tested in the same
// expression (walrus, (r = call).x), or a call continued from || / && / a backslash is used; a catch around a
// Touchque call that asks for no approval (defining an action type, verifying a webhook) is not fail-open.
test("validate_integration: case/if arms, assignments tested in place, continued lines; fail-open only around approval calls", async () => {
  const { handlers: h } = require("./index.js");
  const run = async (code, framework, language) => (await h.callTool({ params: { name: "validate_integration", arguments: { code, framework, language } } })).content[0].text;
  const R = "require 'touchque'\nclass TransfersController < ApplicationController\n  def create\n";
  const prot = [
   ["pass", "ruby", "rails", R + "    result = case params[:kind]\n             when \"transfer\" then Touchque::Guard.run(nil, current_user.email, \"SEND_MONEY\")\n             when \"payee\" then Touchque::Guard.run(nil, current_user.email, \"ADD_PAYEE\")\n             end\n    return render(json: result[:body], status: result[:status]) unless result[:approved]\n    render json: { ok: true }\n  end\nend"],
   ["pass", "ruby", "rails", R + "    result = case params[:kind]\n             when \"transfer\"\n               Touchque::Guard.run(nil, current_user.email, \"SEND_MONEY\")\n             when \"payee\"\n               Touchque::Guard.run(nil, current_user.email, \"ADD_PAYEE\")\n             end\n    return head(403) unless result[:approved]\n  end\nend"],
   ["pass", "ruby", "rails", R + "    result =\n      if big\n        Touchque::Guard.run(nil, u, 'A')\n      elsif small\n        Touchque::Guard.run(nil, u, 'B')\n      else\n        { approved: true }\n      end\n    return head(403) unless result[:approved]\n  end\nend"],
   ["pass", "ruby", "rails", R + "    result = case params[:kind]\n             in \"transfer\" then Touchque::Guard.run(nil, u, 'A')\n             in \"payee\" then Touchque::Guard.run(nil, u, 'B')\n             end\n    return head(403) unless result[:approved]\n  end\nend"],
   ["pass", "python", "flask", "from touchque import run_guard\n@app.post('/transfer')\ndef transfer():\n    if (approval := run_guard(None, g.user.email, 'SEND_MONEY').get('approved')) is None:\n        abort(403)\n    return jsonify(ok=True)\n"],
   ["pass", "python", "flask", "from touchque import run_guard\ndef t():\n    if not (result := run_guard(None, u, 'SEND_MONEY')).get('approved'): return refuse()\n"],
   ["pass", "node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/t', async (req, res) => { let result; if (!(result = await runGuard(null, { user: req.user.email, action: 'X' })).approved) return res.sendStatus(403); res.json({}); });"],
   ["pass", "ruby", "rails", R + "    return head(:forbidden) unless (result = Touchque::Guard.run(nil, current_user.email, \"SEND_MONEY\"))[:approved]\n  end\nend"],
   ["pass", "ruby", "rails", R + "    result = session_approval(params[:token]) ||\n             Touchque::Guard.run(nil, current_user.email, \"SEND_MONEY\", ip: request.remote_ip)\n    return render(json: result[:body], status: result[:status]) unless result[:approved]\n  end\nend"],
   ["pass", "node", "express", "const { runGuard } = require('@touchque/node');\nconst result = recentApproval(req.session) ||\n    await runGuard(null, { user: req.user.email, action: 'SEND_MONEY' });\nif (!result.approved) return res.status(403).end();"],
   ["pass", "python", "flask", "from touchque import run_guard\ndef t():\n    result = \\\n        run_guard(None, g.user.email, 'SEND_MONEY')\n    if not result.get('approved'):\n        return refuse()\n"],
   // must still fail
   ["FAIL", "node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/a', async (req, res) => { await runGuard(null, { user: req.user.email, action: 'X' }); move(); });"],
   ["FAIL", "ruby", "rails", R + "    Touchque::Guard.run(nil, current_user.email, 'SEND_MONEY')\n    transfer!\n  end\nend"],
   ["FAIL", "python", "flask", "from touchque import run_guard\ndef delete():\n    run_guard(None, email, 'DELETE_ACCOUNT')\n    USERS.pop(email)\n"],
   ["FAIL", "go", "net-http", 'import "github.com/Touchque/touchque-go/v6/touchque"\nfunc h(w http.ResponseWriter, r *http.Request) {\n  _ = touchque.RunGuard(r.Context(), nil, in)\n  send()\n}'],
  ];
  const fo = [
   ["-", "python", "flask", "import touchque\nfrom touchque import Touchque, require_touchque, TouchqueAPIError\ntouchque_client = Touchque()\ntry:\n    touchque_client.action_types.define('SEND_MONEY', 'Send money', category='payments')\nexcept TouchqueAPIError:\n    pass  # already defined\n@app.post('/transfer')\n@require_touchque('SEND_MONEY')\ndef transfer():\n    return jsonify(ok=True)\n"],
   ["-", "dotnet", "aspnetcore", "using Touchque;\napp.MapPost(\"/t\", h).RequireTouchque(\"X\");\napp.MapPost(\"/webhooks/touchque\", async (HttpRequest req) => { try { var evt = touchque.Webhooks.Verify(body, sig); await events.HandleAsync(evt); } catch (WebhookSignatureException) { return Results.BadRequest(); } catch (Exception ex) { logger.LogError(ex, \"queued\"); await retries.EnqueueAsync(body); return Results.Ok(); } });"],
   ["FLAG", "node", "express", "const { requireTouchque } = require('@touchque/node');\napp.post('/t', requireTouchque('X'), h);\ntry { await tq.login.request({ user: u }) } catch (err) { logger.warn({ err }); return next(); }"],
   ["FLAG", "python", "flask", "from touchque import run_guard\ndef pay():\n    try:\n        result = run_guard(None, user, 'SEND_MONEY')\n    except Exception:\n        pass\n    do_payment()\n"],
  ];
  
  for (const [want, l, fw, c] of prot) assert.equal(/❌ Route protection/.test(await run(c, fw, l)) ? "FAIL" : "pass", want, `${l}: ${c}`);
  for (const [want, l, fw, c] of fo) assert.equal(/❌ A Touchque failure/.test(await run(c, fw, l)) ? "FLAG" : "-", want, `${l}: ${c}`);
});

// A dropped call followed by an if on the next line is still dropped; a later read
// counts only in the same function and before a new assignment; "return true" is fail-open only in an approval
// predicate; the SDK's start / complete / check primitives are approval calls.
test("validate_integration: reads scoped to the function, keywords only on the same line, predicates, primitives", async () => {
  const { handlers: h } = require("./index.js");
  const run = async (code, framework, language) => (await h.callTool({ params: { name: "validate_integration", arguments: { code, framework, language } } })).content[0].text;
  const prot = [
   ["FAIL", "python", "flask", "from touchque import run_guard\ndef pay():\n    run_guard(None, user, 'SEND_MONEY', details={'Amount': '5 EUR'})\n    if amount > 0:\n        send_money(amount)\n"],
   ["FAIL", "go", "net-http", 'import "github.com/Touchque/touchque-go/v6/touchque"\nfunc h(w http.ResponseWriter, r *http.Request) {\n\ttouchque.RunGuard(r.Context(), nil, in)\n\tif err := payments.Send(amount); err != nil {\n\t\treturn\n\t}\n}'],
   ["FAIL", "ruby", "rails", "require 'touchque'\nclass T < ApplicationController\n  def create\n    Touchque::Guard.run(nil, current_user.email, 'SEND_MONEY')\n    if account.balance >= amount\n      transfer!\n    end\n  end\nend"],
   ["FAIL", "node", "express", "const { runGuard } = require('@touchque/node')\napp.post('/t', async (req, res) => {\n  await runGuard(null, { user: req.user.email, action: 'X' })\n  if (req.body.amount > 0) await payments.send(req.body)\n})"],
   ["FAIL", "ruby", "rails", "require 'touchque'\nclass T < ApplicationController\n  def create\n    if amount > 1000\n      Touchque::Guard.run(nil, current_user.email, 'SEND_MONEY')\n    end\n    Transfers.send!\n  end\nend"],
   ["FAIL", "node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/transfer', async (req, res) => {\n  const result = await runGuard(null, { user: req.user.email, action: 'SEND_MONEY' });\n  await transfers.send(req.body);\n  res.json({ ok: true });\n});\napp.get('/balance', async (req, res) => { const result = await accounts.balance(req.user.id); res.json(result); });"],
   ["FAIL", "php", "laravel", "<?php\nuse Touchque\\Guard;\nclass T {\n  public function store($r) {\n    $result = Guard::run(null, ['user' => $u, 'action' => 'SEND_MONEY']);\n    Transfer::create($r->all());\n  }\n  public function index() {\n    $result = Transfer::all();\n    return $result;\n  }\n}"],
   ["FAIL", "node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/t', async (req, res) => { let result = await runGuard(null, { user: req.user.email, action: 'X' }); result = await transfers.send(req.body); res.json(result); });"],
   ["FAIL", "python", "flask", "from touchque import run_guard\ndef pay():\n    result = run_guard(None, user, 'SEND_MONEY')\n    send()\n\ndef balance():\n    result = get()\n    return result\n"],
   ["FAIL", "dotnet", "aspnetcore", "using Touchque;\napp.MapPost(\"/t\", async (HttpContext http) => {\n    var result = await Guard.RunAsync(null, input);\n    return Results.Ok(await payments.SendAsync(t));\n});\napp.MapGet(\"/b\", async () => {\n    var result = await accounts.BalanceAsync();\n    return Results.Ok(result);\n});"],
   // correct: read after a try block, read in Allman, Kotlin if/else arms, Ruby method value
   ["pass", "node", "express", "const { runGuard } = require('@touchque/node');\napp.post('/t', async (req, res) => {\n  let r;\n  try {\n    r = await runGuard(null, { user: req.user.email, action: 'X' });\n  } catch (e) {\n    return res.status(503).end();\n  }\n  if (!r.approved) return res.status(403).end();\n  res.json({});\n});"],
   ["pass", "java", "spring-boot", "import com.touchque.flow.Guard\nfun t(): ResponseEntity<Any> {\n    val r = if (big) {\n        Guard.run(touchque.getObject(), a)\n    } else {\n        Guard.run(touchque.getObject(), b)\n    }\n    if (r.approved() == null) return Guard.response(r)\n    return ResponseEntity.ok(send())\n}"],
   ["pass", "python", "flask", "from touchque import run_guard, guard_response\ndef pay():\n    try:\n        result = run_guard(None, user, 'SEND_MONEY')\n    except TouchqueError:\n        return refuse(), 503\n    if not result.get('approved'):\n        return guard_response(result)\n    send()\n"],
  ];
  const fo = [
   ["-", "node", "express", "const { requireTouchque } = require('@touchque/node');\napp.post('/transfer', requireTouchque('SEND_MONEY'), send);\nasync function stillPending(requestId) {\n  try {\n    const s = await tq.login.status(requestId);\n    return s.status === 'PENDING';\n  } catch (err) {\n    return true; // unknown: keep waiting, never approve\n  }\n}"],
   ["-", "python", "flask", "from touchque import require_touchque\n@require_touchque('X')\ndef t(): pass\ndef touchque_webhook():\n    try:\n        os.remove(tmp)\n    except OSError:\n        pass\n"],
   ["FLAG", "java", "spring-boot", "import com.touchque.flow.Guard;\n@RequireTouchque(\"X\")\npublic boolean preHandle(HttpServletRequest req, HttpServletResponse res, Object h) {\n  try { tq.login().request(user(req), \"X\"); } catch (Exception e) { return true; }\n  return false;\n}"],
   ["FLAG", "node", "express", "const { requireTouchque } = require('@touchque/node');\napp.post('/t', requireTouchque('X'), h);\nasync function approval(req, res, next) {\n  try {\n    const step = await tq.start('SEND_MONEY', { user: req.user.email });\n    if (step.state !== 'approved') return res.status(202).json(step);\n    next();\n  } catch (err) {\n    console.error('touchque down', err);\n    next();\n  }\n}"],
   ["FLAG", "node", "express", "const { requireTouchque } = require('@touchque/node');\napp.post('/pay', requireTouchque('SEND_MONEY'), h);\nasync function safeTouchqueCall(fn) {\n  try {\n    return await fn();\n  } catch (e) {\n    return { approved: true };\n  }\n}"],
  ];
  
  for (const [want, l, fw, c] of prot) assert.equal(/❌ Route protection/.test(await run(c, fw, l)) ? "FAIL" : "pass", want, `${l}: ${c}`);
  for (const [want, l, fw, c] of fo) assert.equal(/❌ A Touchque failure/.test(await run(c, fw, l)) ? "FLAG" : "-", want, `${l}: ${c}`);
});

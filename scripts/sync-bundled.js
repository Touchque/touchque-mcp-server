#!/usr/bin/env node
// Regenerates bundled/<lang>/ from the SDK sources so the docs and types an AI assistant reads are exactly what
// the released SDKs ship. Run it whenever an SDK's public API or README changes:
//
//   node scripts/sync-bundled.js [path/to/sdks] [path/to/mobile-sdks]
//   (default: ../sdks, the monorepo layout; the mobile READMEs only when the second path is given, since the mobile
//   SDKs release on their own)
//
// Each bundle is a concatenation of the listed source files (see README "Local development"). Small files go in
// verbatim. The relay routers are large and mostly private route handlers, so only their public part (module docs,
// options type, constructor/entry point) is bundled — see excerpt() below. That keeps every get_sdk_types answer
// well inside the tool-output limits of MCP clients. The script fails loudly when a file or a cut marker is
// missing, so an SDK refactor can never silently produce a stale or truncated bundle.

const fs = require("fs");
const path = require("path");

const SDKS = path.resolve(process.argv[2] || path.join(__dirname, "..", "..", "sdks"));
// The mobile SDKs release on their own: their READMEs may come from a later checkout of the monorepo than the
// server SDKs (node scripts/sync-bundled.js <server release checkout> <mobile release checkout>).
// Without the second argument the mobile bundles are left as they are, so a server-SDK sync cannot overwrite them
// with an older checkout's READMEs.
const MOBILE_SDKS = process.argv[3] ? path.resolve(process.argv[3]) : null;
const OUT = path.join(__dirname, "..", "bundled");

const read = (...p) => {
  const file = path.join(SDKS, ...p);
  if (!fs.existsSync(file)) throw new Error(`missing SDK source: ${file}`);
  return fs.readFileSync(file, "utf8");
};
const sep = (c, label) => {
  const line = `${c} ${"─".repeat(61)}`;
  return `${line}\n${c} ${label}\n${line}\n`;
};
const write = (lang, name, text) => {
  fs.mkdirSync(path.join(OUT, lang), { recursive: true });
  fs.writeFileSync(path.join(OUT, lang, name), text.endsWith("\n") ? text : `${text}\n`);
  console.log(`bundled/${lang}/${name}  ${text.split("\n").length} lines`);
};
const stripPhpOpen = (s) => s.replace(/^<\?php\r?\n/, "");

// Returns the part of `text` from the line matching `from` (or the start, when null) up to, not including, the
// line matching `to`. Both are line-anchored regexes; a missing marker throws instead of bundling the wrong slice.
const excerpt = (label, text, from, to) => {
  const start = from ? text.search(from) : 0;
  if (start < 0) throw new Error(`${label}: start marker ${from} not found — update scripts/sync-bundled.js`);
  const end = text.slice(start).search(to);
  if (end < 0) throw new Error(`${label}: end marker ${to} not found — update scripts/sync-bundled.js`);
  return text.slice(start, start + end).trimEnd();
};
// Turns `export function f(...): T {` lines into bodiless declarations, for excerpts that cut the body away.
const signature = (label, text, re) => {
  const m = text.match(re);
  if (!m) throw new Error(`${label}: signature ${re} not found — update scripts/sync-bundled.js`);
  return `${m[0].replace(/\s*\{\s*$/, "")};  // implementation omitted`;
};

// A function's declaration without its body, also when its parameters span several lines: `export function f(\n a,\n): T {`
// becomes `export function f(a): T;`. Doc comments right above are kept.
const fnSignature = (label, text, name) => {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => new RegExp(`^export\\s+(?:async\\s+)?function\\s+${name}\\b`).test(l));
  if (i < 0) throw new Error(`${label}: function ${name} not found — update scripts/sync-bundled.js`);
  let start = i;
  while (start > 0 && /^\s*(\/\*\*|\*|\*\/|\/\/)/.test(lines[start - 1])) start -= 1;
  let end = i;
  while (end < lines.length && !/\{\s*$/.test(lines[end])) end += 1;
  if (end >= lines.length) throw new Error(`${label}: body of ${name} not found — update scripts/sync-bundled.js`);
  const decl = lines.slice(i, end + 1).map((l) => l.trim()).join(" ").replace(/\(\s+/g, "(").replace(/,\s*\)/g, ")").replace(/\s*\{\s*$/, "");
  return [...lines.slice(start, i), `${decl};  // implementation omitted`].join("\n");
};
// A class with its public fields and method signatures only (private members and bodies cut away).
const classPublic = (label, text, name) => {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => new RegExp(`^export\\s+class\\s+${name}\\b.*\\{\\s*$`).test(l));
  if (i < 0) throw new Error(`${label}: class ${name} not found — update scripts/sync-bundled.js`);
  const end = lines.findIndex((l, j) => j > i && /^\}/.test(l));
  if (end < 0) throw new Error(`${label}: end of class ${name} not found — update scripts/sync-bundled.js`);
  const out = [lines[i]];
  let doc = [];
  for (const l of lines.slice(i + 1, end)) {
    if (/^ {2}(\/\*\*|\/\/)/.test(l) || (doc.length && /^ {3}\*/.test(l))) { doc.push(l); continue; }
    const member = /^ {2}\S/.test(l);
    if (member && /^ {2}(private|protected)\b/.test(l)) { doc = []; continue; }
    if (member && /^ {2}(public\s+)?(readonly\s+)?\w+\??\s*:[^(]*;\s*$/.test(l)) { out.push(...doc, l); doc = []; continue; }
    if (member && /^ {2}(?:public\s+)?(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?(?:constructor|\w+)\s*\(/.test(l)) {
      if (!/\{\s*$/.test(l)) throw new Error(`${label}: ${name} member spans lines: ${l.trim()} — update scripts/sync-bundled.js`);
      out.push(...doc, l.replace(/\s*\{\s*$/, ";"));
    }
    if (member) doc = [];
  }
  return [...out, "}"].join("\n");
};

// A PHP class with its public constants and method signatures only (doc comments kept, bodies and private members
// cut away). Signatures may span lines up to the opening brace.
const phpPublic = (label, text, name) => {
  const lines = stripPhpOpen(text).split("\n");
  const i = lines.findIndex((l) => new RegExp(`^(final\\s+|abstract\\s+)?class\\s+${name}\\b`).test(l));
  if (i < 0) throw new Error(`${label}: class ${name} not found — update scripts/sync-bundled.js`);
  // The class's own doc comment (its contract) right above it.
  let d = i;
  while (d > 0 && /^(\/\*\*|\s*\*)/.test(lines[d - 1])) d -= 1;
  const out = [...lines.slice(0, d).filter((l) => /^(namespace|use) /.test(l)), "", ...lines.slice(d, i + 1)];
  let j = i;
  while (!/\{\s*$/.test(lines[j])) {
    j += 1;
    if (j >= lines.length || j - i > 5) throw new Error(`${label}: opening brace of class ${name} not found — update scripts/sync-bundled.js`);
    out.push(lines[j]);
  }
  j += 1;
  // The class must end at the file's last "}" line: a "}" at column 0 earlier (a heredoc, a second class) would cut
  // it short without a sound, so that throws instead.
  const last = lines.map((l, k) => (/^\}/.test(l) ? k : -1)).filter((k) => k > i);
  if (!last.length || last[0] !== last[last.length - 1] || lines.slice(last[0] + 1).some((l) => l.trim())) {
    throw new Error(`${label}: class ${name} is not the file's only top-level block — update scripts/sync-bundled.js`);
  }
  let doc = [];
  for (; j < last[0]; j += 1) {
    const l = lines[j];
    if (/^ {4}\/\*\*/.test(l)) { doc = [l]; if (/\*\/\s*$/.test(l)) continue; for (j += 1; j < lines.length; j += 1) { doc.push(lines[j]); if (/\*\/\s*$/.test(lines[j])) break; } continue; }
    if (/^ {4}public\s+const\s/.test(l)) {
      if (!/;\s*$/.test(l)) throw new Error(`${label}: ${name} constant spans lines: ${l.trim()} — update scripts/sync-bundled.js`);
      out.push(...doc, l); doc = []; continue;
    }
    if (/^ {4}public\s+(static\s+)?function\s/.test(l)) {
      const sig = [l];
      while (!/\{\s*$/.test(sig[sig.length - 1]) && !/;\s*$/.test(sig[sig.length - 1])) {
        j += 1;
        if (sig.length > 30 || /^ {4}\S/.test(lines[j]) && !/^ {4}\{|^ {4}\)/.test(lines[j])) throw new Error(`${label}: ${name} signature not closed: ${l.trim()} — update scripts/sync-bundled.js`);
        sig.push(lines[j]);
      }
      if (/\}\s*$/.test(sig[sig.length - 1].replace(/\{\s*$/, ""))) throw new Error(`${label}: ${name} one-line body: ${l.trim()} — update scripts/sync-bundled.js`);
      sig[sig.length - 1] = sig[sig.length - 1].replace(/\s*\{\s*$/, ";");
      if (sig.length > 1 && sig[sig.length - 1].trim() === ";") { sig.pop(); sig[sig.length - 1] += ";"; } // brace on its own line
      out.push("", ...doc, ...sig);
      doc = [];
      continue;
    }
    if (/^ {4}\S/.test(l)) doc = [];
  }
  return [...out, "}"].join("\n");
};

// node
const nodeRouter = read("touchque-node", "src", "router.ts");
const nodeGuard = read("touchque-node", "src", "guard.ts");
const nodeExpress = read("touchque-node", "src", "middleware", "express.ts");
const nodeHosted = read("touchque-node", "src", "hostedLogin.ts");
write("node", "sdk-documentation.md", read("touchque-node", "README.md"));
write("node", "types.ts", [
  "// Touchque Node.js SDK — bundled type reference for AI assistants.",
  "// Concatenation of touchque-node/src/{types.ts,steps.ts,approvalProof.ts,resources/Login.ts}",
  "// plus the public parts of src/guard.ts (runGuard), src/middleware/express.ts (requireTouchque),",
  "// src/hostedLogin.ts (HostedLogin, Touchque Login) and src/router.ts (touchqueRouter), from the SDK source.",
  "// Regenerate with `node scripts/sync-bundled.js` whenever the SDK's public API",
  "// changes (see touchque-mcp-server/README.md).",
  "",
  read("touchque-node", "src", "types.ts").trimEnd(),
  "",
  sep("//", "From src/steps.ts — the headless step-up flow (start/check/complete)"),
  read("touchque-node", "src", "steps.ts").trimEnd(),
  "",
  sep("//", "From src/approvalProof.ts — verifyApprovalProof (device proof, pin the key)"),
  read("touchque-node", "src", "approvalProof.ts").trimEnd(),
  "",
  sep("//", "From src/resources/Login.ts — tq.login (request/status/verify/reportFraud)"),
  read("touchque-node", "src", "resources", "Login.ts").trimEnd(),
  "",
  sep("//", "From src/router.ts — touchqueRouter, the relay routes @touchque/web calls (public part)"),
  excerpt("node router.ts", nodeRouter, null, /^\/\*\* Same status-code mapping/m),
  "",
  signature("node router.ts", nodeRouter, /^export function touchqueRouter\([^\n]*\{$/m),
  "",
  sep("//", "From src/guard.ts — runGuard, the framework-agnostic guard (run it inside a handler, after its own checks)"),
  excerpt("node guard.ts", nodeGuard, /^export const GUARD_HEADERS/m, /^export async function runGuard\(/m),
  "",
  ["runGuard", "silentInputFromHeaders", "isStatusPoll", "guardInputFromHeaders"].map((f) => fnSignature("node guard.ts", nodeGuard, f)).join("\n\n"),
  "",
  sep("//", "From src/middleware/express.ts — requireTouchque and its options (public part)"),
  excerpt("node express.ts", nodeExpress, /^export interface TouchqueMiddlewareOptions/m, /^export function requireTouchque\(\s*$/m),
  "",
  sep("//", "From src/hostedLogin.ts — HostedLogin, Touchque Login (OpenID Connect) for the app's customers (public part)"),
  excerpt("node hostedLogin.ts", nodeHosted, /^export class HostedLoginError/m, /^export class HostedLogin \{/m),
  "",
  classPublic("node hostedLogin.ts", nodeHosted, "HostedLogin"),
  "",
  sep("//", "From src/crossAppAccess.ts — Cross App Access: ID-JAG request/redeem/verify, DPoP binding"),
  read("touchque-node", "src", "crossAppAccess.ts").trimEnd(),
  "",
  sep("//", "From src/resources/Auth.ts — tq.auth: first-time QR (generateSecret/resetSecret with the browser's IP and User-Agent), setup context"),
  read("touchque-node", "src", "resources", "Auth.ts").trimEnd(),
  "",
  sep("//", "From src/resources/Identity.ts — tq.identity: Touchque Login admin: passkey domain, user store, custom domains"),
  read("touchque-node", "src", "resources", "Identity.ts").trimEnd(),
  "",
  sep("//", "From src/resources/ActionTypes.ts — tq.actionTypes: action types: define/list, the category (6.1)"),
  read("touchque-node", "src", "resources", "ActionTypes.ts").trimEnd(),
].join("\n"));

// python
const pyRelay = read("touchque-python", "touchque", "relay.py");
write("python", "sdk-documentation.md", read("touchque-python", "README.md"));
write("python", "types.py", [
  "# Touchque Python SDK — bundled type/API reference for AI assistants.",
  "# Concatenation of touchque-python/touchque/{__init__.py,config.py,client.py,steps.py,approval_proof.py,",
  "# resources/login.py,resources/offline.py,contrib/flask.py,contrib/fastapi.py,contrib/django.py}",
  "# plus the public part of touchque/relay.py (RelayHandler).",
  "# Regenerate with `node scripts/sync-bundled.js` whenever the SDK's public API changes.",
  "",
  sep("#", "From touchque/__init__.py — everything importable from `touchque`"),
  read("touchque-python", "touchque", "__init__.py").trimEnd(),
  "",
  sep("#", "From touchque/config.py"),
  read("touchque-python", "touchque", "config.py").trimEnd(),
  "",
  sep("#", "From touchque/client.py — the Touchque client class"),
  read("touchque-python", "touchque", "client.py").trimEnd(),
  "",
  sep("#", "From touchque/steps.py — the headless step-up flow"),
  read("touchque-python", "touchque", "steps.py").trimEnd(),
  "",
  sep("#", 'From touchque/approval_proof.py — verify_approval_proof (pip install "touchque-authenticator[proof]")'),
  read("touchque-python", "touchque", "approval_proof.py").trimEnd(),
  "",
  sep("#", "From touchque/resources/login.py — tq.login (request/status/verify/report_fraud)"),
  read("touchque-python", "touchque", "resources", "login.py").trimEnd(),
  "",
  sep("#", "From touchque/resources/offline.py — Offline Sign (QR + code)"),
  read("touchque-python", "touchque", "resources", "offline.py").trimEnd(),
  "",
  sep("#", "From touchque/relay.py — RelayHandler, the relay routes @touchque/web calls (public part)"),
  excerpt("python relay.py", pyRelay, null, /^class _Done\b/m),
  "",
  excerpt("python relay.py", pyRelay, /^class RelayHandler\b/m, /^def _norm_path\b/m),
  "",
  "# ... private route handlers omitted",
  "",
  sep("#", "From touchque/contrib/flask.py — @require_touchque + touchque_relay_blueprint"),
  read("touchque-python", "touchque", "contrib", "flask.py").trimEnd(),
  "",
  sep("#", "From touchque/contrib/fastapi.py — RequireTouchque + touchque_relay_router"),
  read("touchque-python", "touchque", "contrib", "fastapi.py").trimEnd(),
  "",
  sep("#", "From touchque/contrib/django.py — @require_touchque + touchque_relay_view / touchque_relay_urls"),
  read("touchque-python", "touchque", "contrib", "django.py").trimEnd(),
  "",
  sep("#", "From touchque/cross_app_access.py — Cross App Access: ID-JAG request/redeem/verify, DPoP binding"),
  read("touchque-python", "touchque", "cross_app_access.py").trimEnd(),
  "",
  sep("#", "From touchque/resources/auth.py — tq.auth: first-time QR with the browser's IP and User-Agent, setup context"),
  read("touchque-python", "touchque", "resources", "auth.py").trimEnd(),
  "",
  sep("#", "From touchque/resources/identity.py — tq.identity: Touchque Login admin: passkey domain, user store, custom domains"),
  read("touchque-python", "touchque", "resources", "identity.py").trimEnd(),
  "",
  sep("#", "From touchque/resources/action_types.py — tq.action_types: action types: define/list, the category (6.1)"),
  read("touchque-python", "touchque", "resources", "action_types.py").trimEnd(),
].join("\n"));

// php
const phpRelay = stripPhpOpen(read("touchque-php", "src", "Relay", "RelayHandler.php"));
write("php", "sdk-documentation.md", read("touchque-php", "README.md"));
write("php", "types.php", [
  "<?php",
  "// Touchque PHP SDK — bundled type/API reference for AI assistants.",
  "// Concatenation of touchque-php/src/{Config.php,Touchque.php,Steps.php,ApprovalProof.php,Resources/Login.php,",
  "// Resources/Offline.php,Relay/RelayResponse.php,Relay/RateLimitStore.php,Laravel/TouchqueMiddleware.php,",
  "// Laravel/TouchqueRelay.php} plus the public parts of src/Guard.php and src/Relay/RelayHandler.php.",
  "// Regenerate with `node scripts/sync-bundled.js` whenever the SDK's public API changes.",
  "",
  stripPhpOpen(read("touchque-php", "src", "Config.php")).trimEnd(),
  "",
  sep("//", "From src/Touchque.php — the Touchque client class"),
  stripPhpOpen(read("touchque-php", "src", "Touchque.php")).trimEnd(),
  "",
  sep("//", "From src/Steps.php — the headless step-up flow"),
  stripPhpOpen(read("touchque-php", "src", "Steps.php")).trimEnd(),
  "",
  sep("//", "From src/ApprovalProof.php — ApprovalProof::verify (device proof, pin the key)"),
  stripPhpOpen(read("touchque-php", "src", "ApprovalProof.php")).trimEnd(),
  "",
  sep("//", "From src/Resources/Login.php — $tq->login (request/status/verify/reportFraud)"),
  stripPhpOpen(read("touchque-php", "src", "Resources", "Login.php")).trimEnd(),
  "",
  sep("//", "From src/Resources/Offline.php — Offline Sign (QR + code)"),
  stripPhpOpen(read("touchque-php", "src", "Resources", "Offline.php")).trimEnd(),
  "",
  sep("//", "From src/Guard.php — Guard::run, the guard inside your handler, and its helpers (public part)"),
  phpPublic("php Guard.php", read("touchque-php", "src", "Guard.php"), "Guard"),
  "",
  sep("//", "From src/Relay/RelayHandler.php — the relay routes @touchque/web calls (public part)"),
  excerpt("php RelayHandler.php", phpRelay, null, /^ {4}\/\/ ── Classic push 2FA: enrollment/m),
  "",
  "    // ... private route handlers omitted",
  "}",
  "",
  sep("//", "From src/Relay/RelayResponse.php"),
  stripPhpOpen(read("touchque-php", "src", "Relay", "RelayResponse.php")).trimEnd(),
  "",
  sep("//", "From src/Relay/RateLimitStore.php — implement over APCu/Redis under PHP-FPM"),
  stripPhpOpen(read("touchque-php", "src", "Relay", "RateLimitStore.php")).trimEnd(),
  "",
  sep("//", "From src/Laravel/TouchqueMiddleware.php — ->middleware('touchque:ACTION')"),
  stripPhpOpen(read("touchque-php", "src", "Laravel", "TouchqueMiddleware.php")).trimEnd(),
  "",
  sep("//", "From src/Laravel/TouchqueRelay.php — TouchqueRelay::routes($router, 'touchque')"),
  stripPhpOpen(read("touchque-php", "src", "Laravel", "TouchqueRelay.php")).trimEnd(),
  "",
  sep("//", "From src/CrossAppAccess.php, src/IdJagVerifier.php — Cross App Access: ID-JAG, DPoP binding"),
  stripPhpOpen(read("touchque-php", "src", "CrossAppAccess.php")).trimEnd(),
  "",
  stripPhpOpen(read("touchque-php", "src", "IdJagVerifier.php")).trimEnd(),
  "",
  stripPhpOpen(read("touchque-php", "src", "Exceptions", "TouchqueIdJagException.php")).trimEnd(),
  "",
  sep("//", "From src/Resources/Auth.php — $tq->auth: first-time QR with the browser's IP and User-Agent, setup context"),
  stripPhpOpen(read("touchque-php", "src", "Resources", "Auth.php")).trimEnd(),
  "",
  sep("//", "From src/Resources/Identity.php, Identity/IdentityCustomDomains.php — $tq->identity: Touchque Login admin: passkey domain, user store, custom domains"),
  stripPhpOpen(read("touchque-php", "src", "Resources", "Identity.php")).trimEnd(),
  "",
  stripPhpOpen(read("touchque-php", "src", "Resources", "Identity", "IdentityCustomDomains.php")).trimEnd(),
  "",
  sep("//", "From src/Resources/ActionTypes.php — $tq->actionTypes: action types: define/list, the category (6.1)"),
  stripPhpOpen(read("touchque-php", "src", "Resources", "ActionTypes.php")).trimEnd(),
].join("\n"));

// go
const goRelay = read("touchque-go", "touchque", "relay.go");
write("go", "sdk-documentation.md", read("touchque-go", "README.md"));
write("go", "types.go", [
  "// Touchque Go SDK — bundled type/API reference for AI assistants.",
  "// Concatenation of touchque-go/touchque/{config.go,types.go,client.go,steps.go,offline.go,login.go,",
  "// http_middleware.go,approval_proof.go} plus the public part of relay.go (NewRelayHandler).",
  "// Regenerate with `node scripts/sync-bundled.js` whenever the SDK's public API changes.",
  "",
  read("touchque-go", "touchque", "config.go").trimEnd(),
  "",
  read("touchque-go", "touchque", "types.go").trimEnd(),
  "",
  sep("//", "From touchque/client.go"),
  read("touchque-go", "touchque", "client.go").trimEnd(),
  "",
  sep("//", "From touchque/steps.go — the headless step-up flow"),
  read("touchque-go", "touchque", "steps.go").trimEnd(),
  "",
  sep("//", "From touchque/offline.go — Offline Sign (QR + code)"),
  read("touchque-go", "touchque", "offline.go").trimEnd(),
  "",
  sep("//", "From touchque/login.go — tq.Login (Request/Status/Verify/ReportFraud)"),
  read("touchque-go", "touchque", "login.go").trimEnd(),
  "",
  sep("//", "From touchque/http_middleware.go — touchque.Require (RequireOptions.User is REQUIRED)"),
  read("touchque-go", "touchque", "http_middleware.go").trimEnd(),
  "",
  sep("//", "From touchque/approval_proof.go — VerifyApprovalProof (device proof, pin the key)"),
  read("touchque-go", "touchque", "approval_proof.go").trimEnd(),
  "",
  sep("//", "From touchque/relay.go — NewRelayHandler, the relay routes @touchque/web calls (public part)"),
  excerpt("go relay.go", goRelay, null, /^type relayHandler struct/m),
  "",
  "// ... private route handlers omitted",
  "",
  sep("//", "From touchque/cross_app_access.go — Cross App Access: ID-JAG request/redeem/verify, DPoP binding"),
  read("touchque-go", "touchque", "cross_app_access.go").trimEnd(),
  "",
  sep("//", "From touchque/auth.go — client.Auth: first-time QR with the browser's IP and User-Agent, setup context"),
  read("touchque-go", "touchque", "auth.go").trimEnd(),
  "",
  sep("//", "From touchque/identity.go — client.Identity: Touchque Login admin: passkey domain, user store, custom domains"),
  read("touchque-go", "touchque", "identity.go").trimEnd(),
  "",
  sep("//", "From touchque/action_types.go — client.ActionTypes: action types: define/list, the category (6.1)"),
  read("touchque-go", "touchque", "action_types.go").trimEnd(),
].join("\n"));

// dotnet
const csRelay = read("touchque-dotnet", "src", "Touchque", "Relay", "RelayHandler.cs");
write("dotnet", "sdk-documentation.md", read("touchque-dotnet", "README.md"));
write("dotnet", "types.cs", [
  "// Touchque .NET SDK — bundled type/API reference for AI assistants.",
  "// Concatenation of touchque-dotnet/src/Touchque/{TouchqueOptions.cs,TouchqueClient.cs,Flow/Steps.cs,Flow/Guard.cs,",
  "// Crypto/ApprovalProof.cs,Resources/Login.cs} plus the public part of Relay/RelayHandler.cs, and",
  "// src/Touchque.AspNetCore/{ServiceCollectionExtensions.cs,RequireTouchque.cs,TouchqueRelayEndpoints.cs}.",
  "// Regenerate with `node scripts/sync-bundled.js` whenever the SDK's public API changes.",
  "",
  read("touchque-dotnet", "src", "Touchque", "TouchqueOptions.cs").trimEnd(),
  "",
  sep("//", "From TouchqueClient.cs — the client (StartAsync/CheckAsync/CompleteAsync and the resources)"),
  read("touchque-dotnet", "src", "Touchque", "TouchqueClient.cs").trimEnd(),
  "",
  sep("//", "From Flow/Steps.cs — the headless step-up flow and the Step record"),
  read("touchque-dotnet", "src", "Touchque", "Flow", "Steps.cs").trimEnd(),
  "",
  sep("//", "From Flow/Guard.cs — Guard.RunAsync, the two-phase contract for any framework"),
  read("touchque-dotnet", "src", "Touchque", "Flow", "Guard.cs").trimEnd(),
  "",
  sep("//", "From Crypto/ApprovalProof.cs — ApprovalProof.Verify (device proof, pin the key)"),
  read("touchque-dotnet", "src", "Touchque", "Crypto", "ApprovalProof.cs").trimEnd(),
  "",
  sep("//", "From Resources/Login.cs — tq.Login (RequestAsync/StatusAsync/VerifyAsync/ReportFraudAsync)"),
  read("touchque-dotnet", "src", "Touchque", "Resources", "Login.cs").trimEnd(),
  "",
  sep("//", "From Relay/RelayHandler.cs — the relay routes @touchque/web calls (public part)"),
  excerpt("dotnet RelayHandler.cs", csRelay, null, /^ {4}\/\/ ── push 2FA: enrollment/m),
  "",
  "    // ... private route handlers omitted",
  "}",
  "",
  sep("//", "From Touchque.AspNetCore/ServiceCollectionExtensions.cs — services.AddTouchque()"),
  read("touchque-dotnet", "src", "Touchque.AspNetCore", "ServiceCollectionExtensions.cs").trimEnd(),
  "",
  sep("//", "From Touchque.AspNetCore/RequireTouchque.cs — .RequireTouchque(\"ACTION\") / [RequireTouchque(\"ACTION\")]"),
  read("touchque-dotnet", "src", "Touchque.AspNetCore", "RequireTouchque.cs").trimEnd(),
  "",
  sep("//", "From Touchque.AspNetCore/TouchqueRelayEndpoints.cs — app.MapTouchqueRelay(\"/touchque\", options)"),
  read("touchque-dotnet", "src", "Touchque.AspNetCore", "TouchqueRelayEndpoints.cs").trimEnd(),
  "",
  sep("//", "From src/Touchque/Agents/CrossAppAccess.cs — Cross App Access: ID-JAG, DPoP binding"),
  read("touchque-dotnet", "src", "Touchque", "Agents", "CrossAppAccess.cs").trimEnd(),
  "",
  sep("//", "From src/Touchque/Resources/Auth.cs — client.Auth: first-time QR with the browser's IP and User-Agent, setup context"),
  read("touchque-dotnet", "src", "Touchque", "Resources", "Auth.cs").trimEnd(),
  "",
  sep("//", "From src/Touchque/Resources/Identity.cs — client.Identity: Touchque Login admin: passkey domain, user store, custom domains"),
  read("touchque-dotnet", "src", "Touchque", "Resources", "Identity.cs").trimEnd(),
  "",
  sep("//", "From src/Touchque/Resources/ActionTypes.cs — client.ActionTypes: action types: define/list, the category (6.1)"),
  read("touchque-dotnet", "src", "Touchque", "Resources", "ActionTypes.cs").trimEnd(),
].join("\n"));

// ruby
const rbRelay = read("touchque-ruby", "lib", "touchque", "relay.rb");
write("ruby", "sdk-documentation.md", read("touchque-ruby", "README.md"));
write("ruby", "types.rb", [
  "# Touchque Ruby SDK — bundled type/API reference for AI assistants.",
  "# Concatenation of touchque-ruby/lib/touchque/{client.rb,errors.rb,flow.rb,approvals.rb,resources/login.rb,",
  "# rails/guard.rb,rack/relay.rb} plus the public part of relay.rb (RelayHandler).",
  "# Regenerate with `node scripts/sync-bundled.js` whenever the SDK's public API changes.",
  "",
  read("touchque-ruby", "lib", "touchque", "client.rb").trimEnd(),
  "",
  sep("#", "From lib/touchque/errors.rb — the exceptions"),
  read("touchque-ruby", "lib", "touchque", "errors.rb").trimEnd(),
  "",
  sep("#", "From lib/touchque/flow.rb — the headless step-up flow and Touchque::Guard.run"),
  read("touchque-ruby", "lib", "touchque", "flow.rb").trimEnd(),
  "",
  sep("#", "From lib/touchque/approvals.rb — details digest, Touchque::ApprovalProof.verify (pin the key)"),
  read("touchque-ruby", "lib", "touchque", "approvals.rb").trimEnd(),
  "",
  sep("#", "From lib/touchque/resources/login.rb — tq.login (request/status/verify/report_fraud) and tq.offline"),
  read("touchque-ruby", "lib", "touchque", "resources", "login.rb").trimEnd(),
  "",
  sep("#", "From lib/touchque/rails/guard.rb — require_touchque \"ACTION\" in a Rails controller"),
  read("touchque-ruby", "lib", "touchque", "rails", "guard.rb").trimEnd(),
  "",
  sep("#", "From lib/touchque/relay.rb — the relay routes @touchque/web calls (public part)"),
  excerpt("ruby relay.rb", rbRelay, null, /^ {4}private$/m),
  "",
  "    # ... private route handlers omitted",
  "  end",
  "end",
  "",
  sep("#", "From lib/touchque/rack/relay.rb — mount Touchque::Rack::Relay.new(...) => \"/touchque\""),
  read("touchque-ruby", "lib", "touchque", "rack", "relay.rb").trimEnd(),
  "",
  sep("#", "From lib/touchque/cross_app_access.rb — Cross App Access: ID-JAG, DPoP binding"),
  read("touchque-ruby", "lib", "touchque", "cross_app_access.rb").trimEnd(),
  "",
  sep("#", "From lib/touchque/setup_context.rb — the setup context the phone shows before linking"),
  read("touchque-ruby", "lib", "touchque", "setup_context.rb").trimEnd(),
  "",
  sep("#", "From lib/touchque/resources/identity.rb — client.identity: Touchque Login admin: passkey domain, user store, custom domains"),
  read("touchque-ruby", "lib", "touchque", "resources", "identity.rb").trimEnd(),
  "",
  sep("#", "From lib/touchque/resources/actions.rb — client.action_types (and Touchque Actions): action types: define/list, the category (6.1)"),
  read("touchque-ruby", "lib", "touchque", "resources", "actions.rb").trimEnd(),
].join("\n"));

// java
const J = ["touchque-java", "touchque-java", "src", "main", "java", "com", "touchque"];
const S = ["touchque-java", "touchque-spring-boot-starter", "src", "main", "java", "com", "touchque", "spring"];
const javaGuard = read(...J, "flow", "Guard.java");
const javaRelay = read(...J, "relay", "RelayHandler.java");
const noImports = (s) => s.replace(/^package [^\n]*\n+/, "").replace(/^(import [^\n]*\n)+\n*/m, "");
write("java", "sdk-documentation.md", read("touchque-java", "README.md"));
write("java", "types.java", [
  "// Touchque Java SDK and Spring Boot starter — bundled type/API reference for AI assistants.",
  "// Concatenation of touchque-java/src/main/java/com/touchque/{TouchqueOptions,TouchqueClient,flow/Step,",
  "// flow/StartOptions,flow/CompleteExpectations,flow/Approval,crypto/ApprovalProof,resources/Login,",
  "// resources/LoginRequestOptions,relay/RelayOptions}.java, the public parts of flow/Guard.java and",
  "// relay/RelayHandler.java, and the starter's com/touchque/spring/{RequireTouchque,TouchqueGuardOptions,",
  "// TouchqueWebhookListener,TouchqueSpring}.java (package and import lines left out).",
  "// Regenerate with `node scripts/sync-bundled.js` whenever the SDK's public API changes.",
  "",
  sep("//", "package com.touchque — TouchqueOptions"),
  noImports(read(...J, "TouchqueOptions.java")).trimEnd(),
  "",
  sep("//", "package com.touchque — TouchqueClient (start/check/complete/protect and the resources)"),
  noImports(read(...J, "TouchqueClient.java")).trimEnd(),
  "",
  sep("//", "package com.touchque.flow — Step, StartOptions, CompleteExpectations, Approval"),
  noImports(read(...J, "flow", "Step.java")).trimEnd(),
  "",
  noImports(read(...J, "flow", "StartOptions.java")).trimEnd(),
  "",
  noImports(read(...J, "flow", "CompleteExpectations.java")).trimEnd(),
  "",
  noImports(read(...J, "flow", "Approval.java")).trimEnd(),
  "",
  sep("//", "package com.touchque.flow — Guard.run, the two-phase contract for any framework (public part)"),
  excerpt("java Guard.java", noImports(javaGuard), null, /^ {4}private static boolean bound/m),
  "",
  signature("java Guard.java", javaGuard, /^ {4}public static Result run\([^\n]*\{$/m),
  "    // ... private helpers omitted",
  "}",
  "",
  sep("//", "package com.touchque.crypto — ApprovalProof.verify (device proof, pin the key)"),
  noImports(read(...J, "crypto", "ApprovalProof.java")).trimEnd(),
  "",
  sep("//", "package com.touchque.resources — tq.login() (request/status/verify/reportFraud) and its options"),
  noImports(read(...J, "resources", "Login.java")).trimEnd(),
  "",
  noImports(read(...J, "resources", "LoginRequestOptions.java")).trimEnd(),
  "",
  sep("//", "package com.touchque.relay — RelayOptions and RelayHandler, the relay routes @touchque/web calls (public part)"),
  noImports(read(...J, "relay", "RelayOptions.java")).trimEnd(),
  "",
  excerpt("java RelayHandler.java", noImports(javaRelay), null, /^ {4}\/\/ ── push 2FA: enrollment/m),
  "",
  "    // ... private route handlers omitted",
  "}",
  "",
  sep("//", "package com.touchque.spring (touchque-spring-boot-starter) — @RequireTouchque and its options"),
  noImports(read(...S, "RequireTouchque.java")).trimEnd(),
  "",
  noImports(read(...S, "TouchqueGuardOptions.java")).trimEnd(),
  "",
  sep("//", "package com.touchque.spring — verified webhooks and request helpers"),
  noImports(read(...S, "TouchqueWebhookListener.java")).trimEnd(),
  "",
  noImports(read(...S, "TouchqueSpring.java")).trimEnd(),
  "",
  sep("//", "From touchque-java .../agents/CrossAppAccess.java, IdJagVerifier.java — Cross App Access: ID-JAG, DPoP binding"),
  read("touchque-java", "touchque-java", "src", "main", "java", "com", "touchque", "agents", "CrossAppAccess.java").trimEnd(),
  "",
  read("touchque-java", "touchque-java", "src", "main", "java", "com", "touchque", "agents", "IdJagVerifier.java").trimEnd(),
  "",
  read("touchque-java", "touchque-java", "src", "main", "java", "com", "touchque", "TouchqueIdJagException.java").trimEnd(),
  "",
  sep("//", "From touchque-java .../resources/Auth.java — tq.auth(): first-time QR with the browser's IP and User-Agent, setup context"),
  read("touchque-java", "touchque-java", "src", "main", "java", "com", "touchque", "resources", "Auth.java").trimEnd(),
  "",
  sep("//", "From touchque-java .../resources/Identity.java — tq.identity(): Touchque Login admin: passkey domain, user store, custom domains"),
  read("touchque-java", "touchque-java", "src", "main", "java", "com", "touchque", "resources", "Identity.java").trimEnd(),
  "",
  sep("//", "From touchque-java .../resources/ActionTypes.java — tq.actionTypes(): action types: define/list, the category (6.1)"),
  read("touchque-java", "touchque-java", "src", "main", "java", "com", "touchque", "resources", "ActionTypes.java").trimEnd(),
].join("\n"));

// The browser SDKs (remote server: get_touchque_docs language "web" / "react", and the docs search).
write("web", "sdk-documentation.md", read("touchque-web", "README.md"));

// mobile: the 2FA Mobile SDK (the company's own app approves) and Touchque Device Risk for apps; READMEs only.
const readMobile = (...p) => {
  const file = path.join(MOBILE_SDKS, ...p);
  if (!fs.existsSync(file)) throw new Error(`missing mobile SDK source: ${file}`);
  return fs.readFileSync(file, "utf8");
};
if (!MOBILE_SDKS) console.log("mobile bundles left as they are (pass the mobile release checkout as a second argument to update them)");
for (const [dir, repo] of !MOBILE_SDKS ? [] : [["ios", "touchque-ios"], ["android", "touchque-android"], ["react-native", "touchque-react-native"], ["flutter", "touchque-flutter"], ["device-risk-ios", "touchque-device-risk-ios"], ["device-risk-android", "touchque-device-risk-android"]]) {
  write(dir, "sdk-documentation.md", readMobile(repo, "README.md"));
}
write("react", "sdk-documentation.md", read("touchque-react", "README.md"));

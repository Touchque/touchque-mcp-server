#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

const { Server } = require("@modelcontextprotocol/sdk/server/index.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} = require("@modelcontextprotocol/sdk/types.js");

// This server talks over stdio only (no HTTP/SSE, no port, no server-side
// auth) — it's meant to run as a local child process launched by an MCP
// client (Claude Desktop, Claude Code, Cursor, Windsurf, …), the same way
// `npx -y @touchque/mcp-server` would. See README.md for client config
// examples.
//
// It reads and validates code you paste in, and fetches your own backend's
// health — it never touches a real Touchque account or holds a secret, so
// there is nothing here that needs gating with an API key.
//
// IMPORTANT — client compatibility: not every MCP client renders every MCP
// primitive. `prompts` (the wizard/audit/troubleshoot instructions below)
// and `resources` (the raw docs/types files) are BOTH inconsistently
// supported across clients — some editors only ever show `tools`. So the
// docs/instructions are deliberately reachable THREE independent ways:
//   1. The server-level `instructions` string (every client that shows
//      anything on connect shows this).
//   2. The `touchque_help` TOOL (tools are the one primitive every MCP
//      client supports — this is the actual "help command" a client that
//      doesn't support prompts/resources should find).
//   3. `resources/list` + `resources/read`, for clients that browse
//      resources instead of/alongside tools.
// Never remove #2 even if #1/#3 seem redundant — it's the fallback of last
// resort for the least-capable client.

const { version: PACKAGE_VERSION } = require("./package.json");
const { agentFromEnv, approvalAfter, describeApproval, shownAnswer, codeText } = require("./agent");

// Touchque as a tool for an AI agent (agent.js): with TQ_AGENT_ID and
// TQ_AGENT_KEY set (the agent's own identity from tq.agents.create, never a
// tq_ API key), the agent can ask a person to approve an action on their
// phone, check the answer and ask for a mandate. Without them this stays the
// read-only docs server it always was.
// A wrong identity does not stop the docs tools: the agent tools then say what is wrong.
let AGENT = null;
let AGENT_CONFIG_ERROR = null;
try {
  AGENT = agentFromEnv();
} catch (err) {
  AGENT_CONFIG_ERROR = err.message;
  console.error(`⚠️ Touchque agent tools are off: ${err.message}`);
}

const DOCS_DIR = path.join(__dirname, "bundled");

// Optional override for local development against a docs site you're
// actively editing (e.g. DOCS_BASE_URL=http://localhost:5176/docs). Most
// users should never need to set this — the bundled copies below are
// current as of this package's version and need no network access at all.
// Only applies to the Node docs (the docs site doesn't serve the other
// languages' bundles under separate paths).
const DOCS_BASE_URL = process.env.DOCS_BASE_URL || null;

// All 7 server SDKs share the same API (start/check/complete, the
// requireTouchque-equivalent framework adapter, guard tokens) — this map is
// what makes every doc/type/validation tool "language-aware" instead of
// hardcoded to Node. Add a language here (and its bundled/<lang>/ files,
// from scripts/sync-bundled.js) when another SDK ships.
const LANGUAGES = {
  node: {
    label: "Node.js", package: "@touchque/node", typesFile: "types.ts", typesMime: "text/x-typescript",
    frameworks: ["express", "fastify", "koa", "nextjs", "nestjs", "other"],
  },
  python: {
    label: "Python", package: "touchque-authenticator", typesFile: "types.py", typesMime: "text/x-python",
    frameworks: ["flask", "django", "fastapi", "other"],
  },
  php: {
    label: "PHP", package: "touchque-authenticator/php-sdk", typesFile: "types.php", typesMime: "text/x-php",
    frameworks: ["laravel", "other"],
  },
  go: {
    label: "Go", package: "github.com/Touchque/touchque-go/v6", typesFile: "types.go", typesMime: "text/x-go",
    frameworks: ["net-http", "other"],
  },
  dotnet: {
    label: ".NET", package: "Touchque.AspNetCore", typesFile: "types.cs", typesMime: "text/x-csharp",
    frameworks: ["aspnetcore", "other"],
  },
  ruby: {
    label: "Ruby", package: "touchque", typesFile: "types.rb", typesMime: "text/x-ruby",
    frameworks: ["rails", "sinatra", "rack", "other"],
  },
  java: {
    label: "Java", package: "com.touchque:touchque-spring-boot-starter", typesFile: "types.java", typesMime: "text/x-java",
    frameworks: ["spring-boot", "other"],
  },
};
const DEFAULT_LANGUAGE = "node";
const LANGUAGE_NAMES = Object.keys(LANGUAGES);

function resolveLanguage(language) {
  if (!language) return DEFAULT_LANGUAGE;
  const normalized = String(language).toLowerCase().trim();
  if (LANGUAGES[normalized]) return normalized;
  throw new Error(`Unknown language "${language}" — expected one of: ${LANGUAGE_NAMES.join(", ")}`);
}

// Lets validate_integration infer the language from `framework` alone when
// `language` isn't passed (e.g. framework: "flask" implies Python).
const FRAMEWORK_LANGUAGE = {
  express: "node", fastify: "node", koa: "node", nextjs: "node", nestjs: "node",
  flask: "python", django: "python", fastapi: "python",
  laravel: "php",
  "net-http": "go",
  aspnetcore: "dotnet",
  rails: "ruby", sinatra: "ruby", rack: "ruby",
  "spring-boot": "java",
};

// Per-language static-analysis patterns for validate_integration. Every
// language keeps the same 6 scored checks (import / protection / no legacy
// synchronous verify / no hardcoded secret / env vars / error handling) —
// only the regex and the "guardName" shown in the report differ. Go adds a
// 7th scored check (see goOptionsMissingUser below). The `proof*` entries
// drive the unscored device-proof advisories (SDK 3.2.0).
// SDK 5.0 spells every name Touchque (requireTouchque, Touchque\\, RequireTouchque…); 4.x and older
// spell them Touchque. Until 5.0 is on every registry, the patterns take both (Touch[Qq]ue).
// The code with comments and string contents blanked (same length, newlines kept), so braces, keywords and calls
// are read from code only. ' and " strings end at a line end; ` (JS/Go) and Python's triple quotes may span lines.
// A backslash escapes the next character in every string except Go's raw `...` strings.
function maskCode(code, language) {
  const hashComment = language === "python" || language === "ruby" || language === "php";
  const slashComment = language !== "python" && language !== "ruby";
  const out = code.split("");
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " "; };
  const n = code.length;
  let i = 0;
  while (i < n) {
    const c = code[i];
    if ((slashComment && c === "/" && code[i + 1] === "/") || (hashComment && c === "#" && !(language === "php" && code[i + 1] === "["))) {
      let j = code.indexOf("\n", i);
      if (j < 0) j = n;
      blank(i, j); i = j; continue;
    }
    if (slashComment && c === "/" && code[i + 1] === "*") {
      let j = code.indexOf("*/", i + 2);
      j = j < 0 ? n : j + 2;
      blank(i, j); i = j; continue;
    }
    if (language === "python" && (code.startsWith('"""', i) || code.startsWith("'''", i))) {
      let j = code.indexOf(code.slice(i, i + 3), i + 3);
      j = j < 0 ? n : j + 3;
      blank(i + 3, Math.max(i + 3, j - 3)); i = j; continue;
    }
    if (c === '"' || c === "'" || (c === "`" && (language === "node" || language === "go"))) {
      const raw = c === "`" && language === "go";
      let j = i + 1;
      while (j < n && code[j] !== c) {
        if (code[j] === "\\" && !raw) j++;
        else if (code[j] === "\n" && c !== "`") break;
        j++;
      }
      blank(i + 1, Math.min(j, n)); i = j + 1; continue;
    }
    i++;
  }
  return out.join("");
}

// For each opening bracket in masked code, the index of its matching closing one (or -1). One pass per kind.
function bracketMatches(masked, open, close) {
  const match = new Int32Array(masked.length).fill(-1);
  const stack = [];
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] === open) stack.push(i);
    else if (masked[i] === close && stack.length) match[stack.pop()] = i;
  }
  return match;
}

// A catch around a Touchque call that lets the request through when Touchque fails ("fail open"): the protected
// action then runs without an approval. The Touchque call must be in the try itself, or the try must be the body of
// a wrapper whose name says Touchque or guard (safeTouchqueCall). Comments and strings are not read, so a comment
// that says "never fail open" is not a finding, and a try nested inside the handler (a best-effort log or rollback)
// is left out of the handler. next(err), a 4xx/5xx answer and a re-throw are not fail-open.
// Only a call that asks for an approval counts (a guard, or login request / verify / status / wait), not any other
// Touchque call: a catch around defining an action type at startup or verifying a webhook guards nothing.
const TOUCHQUE_CALL = /(?:\.|->)\s*[Ll]ogin\s*(?:\(\s*\))?\s*(?:\.|->)\s*(?:[Rr]equest|[Vv]erify|[Ss]tatus|[Ww]aitForApproval|[Ww]ait_for_approval)|\$?\b(?:tq|touchque|touchqueClient|touchque_client)\s*(?:\.|->)\s*(?:start|Start|complete|Complete|check|Check)(?:Async)?\s*\(|\brunGuard\b|\brun_guard\b|\bRunGuard\b|\brequireTouch[Qq]ue\b|\brequire_touchque\b|\bGuard(?:::|\.)(?:run|RunAsync)\b/g;
const WRAPPER = /(?:\bfunction\s+|\bdef\s+|\bfunc\s+(?:\([^)\n]{0,80}\)\s*)?|(?:const|let|var)\s+|(?:public|private|protected|static|async)\s+[\w<>[\],\s]{0,60}?)\w*(?:touch[qQ]ue|Touch[Qq]ue|[Gg]uard)\w*\s*(?:=|\()/;
const FAIL_OPEN_COMMON = [
  String.raw`\bnext\s*\(\s*\)`, // Express, .NET app.Use: next() with no error
  String.raw`\$next\s*\(\s*\$request\b`, String.raw`\$handler\s*->\s*handle\s*\(`, // Laravel, PSR-15
  String.raw`\b_?next\s*\(\s*(?:context|ctx|httpContext)\s*\)`, String.raw`\b_?next\s*\.\s*Invoke\s*\(`, String.raw`\bnext\.ServeHTTP\s*\(`, // .NET, Go
  String.raw`\bget_response\s*\(`, String.raw`\bcall_next\s*\(`, String.raw`\breturn\s+(?:await\s+)?\w+\s*\([^)\n]*\*\w+`, // Django, FastAPI, decorators
  String.raw`@app\.call\s*\(`, String.raw`\bchain\.doFilter\s*\(`, String.raw`\bproceed\s*\(\s*\)`, // Rack, servlet filter, AOP
  String.raw`\bResponseEntity\.ok\s*\(`, String.raw`\bResults\.Ok\s*\(`, String.raw`\breturn\s+Ok\s*\(`, // a 200 answer from the catch
  String.raw`\bapproved\s*[:=]\s*(?:true|True)\b`, String.raw`^\s*pass\s*$`,
];
// "return true" from a catch lets the request through only in an approval predicate or an interceptor (preHandle,
// isApproved, canProceed ...); elsewhere it can mean "keep waiting".
const RETURN_TRUE = /\breturn\s+(?:true|True)\s*;?\s*$/m;
const PREDICATE = /(?:prehandle|approv|allow|permit|authori[sz]|can_?proceed|is_?verified|should_?proceed)/i;
const FAIL_OPEN = new RegExp(FAIL_OPEN_COMMON.join("|"), "m");
const FAIL_OPEN_RUBY = new RegExp([...FAIL_OPEN_COMMON, String.raw`\byield\b`].join("|"), "m"); // a Rails around filter's yield
const IMPORT_LINE = /^[ \t]*(?:import|from|require|use|using|package)\b[^\n]*$/gm;
const MAX_HANDLER = 4000;

function failOpenCatches(code, language) {
  if (code.length > 400000) return [];
  const masked = maskCode(code, language);
  const failOpen = language === "ruby" ? FAIL_OPEN_RUBY : FAIL_OPEN;
  // Where the Touchque calls are (import lines left out), so "is there one between a and b" is a binary search.
  const calls = [...masked.replace(IMPORT_LINE, (l) => " ".repeat(l.length)).matchAll(TOUCHQUE_CALL)].map((m) => m.index);
  const callBetween = (a, b) => {
    let lo = 0;
    let hi = calls.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (calls[mid] < a) lo = mid + 1; else hi = mid; }
    return lo < calls.length && calls[lo] < b;
  };
  const found = [];
  // The handler is read from the masked code (nested try regions blanked) and quoted from the original.
  const consider = (tryStart, bodyFrom, bodyTo, from, to, nested) => {
    if (found.length >= 5) return;
    const head = masked.slice(Math.max(0, tryStart - 200), tryStart).split("\n").slice(-3).join("\n");
    const wrapper = head.match(WRAPPER);
    const wraps = wrapper && /(?:call|approv|request|safe|run|step|ask|guard)\w*\s*(?:=|\()$/i.test(wrapper[0]) && !/webhook|callback/i.test(wrapper[0]);
    if (!callBetween(bodyFrom, bodyTo) && !wraps) return;
    to = Math.min(to, from + MAX_HANDLER);
    let text = masked.slice(from, to);
    for (const [a, b] of nested) if (a >= from && b <= to) text = text.slice(0, a - from) + " ".repeat(b - a) + text.slice(b - from);
    let m = failOpen.exec(text);
    if (!m && RETURN_TRUE.test(text)) {
      // The function that holds the try: its name says whether "return true" means "approved".
      const fn = [...masked.slice(Math.max(0, tryStart - 1500), tryStart).matchAll(/(?:\bfunction\s+|\bdef\s+|\bfunc\s+(?:\([^)\n]{0,80}\)\s*)?|\bfun\s+|\b(?:boolean|bool|Boolean|async)\s+|\b(?:public|private|protected)\s+[\w<>[\],\s]{0,60}?)(\w+)\s*\(/g)].pop();
      if (fn && PREDICATE.test(fn[1])) m = RETURN_TRUE.exec(text);
    }
    if (!m) return;
    const lineAt = from + text.lastIndexOf("\n", m.index) + 1;
    const eol = code.indexOf("\n", lineAt);
    found.push(code.slice(lineAt, eol < 0 ? code.length : eol).trim().slice(0, 80));
  };
  if (language === "python" || language === "ruby") {
    // By indentation: an except/rescue line, the lines indented under the try above it, and the lines under it.
    const lines = masked.split("\n");
    const indent = (l) => l.match(/^[ \t]*/)[0].replace(/\t/g, "    ").length;
    const handlerRe = language === "python" ? /^\s*except\b[^:\n]*:(.*)$/ : /^\s*rescue\b(.*)$/;
    const openRe = language === "python" ? /^\s*try\s*:\s*$/ : /^\s*(?:begin\b|def\b)/;
    const tryRe = language === "python" ? /^\s*try\s*:\s*$/ : /^\s*begin\b/;
    const tailRe = language === "python" ? /^\s*(?:except|else|finally)\b/ : /^\s*(?:rescue|else|ensure|end)\b/;
    let at = 0;
    const starts = lines.map((l) => { const s = at; at += l.length + 1; return s; });
    const lineEnd = (k) => starts[k] + lines[k].length;
    // A try nested at indent t: from its line through its except/rescue/else/finally blocks.
    const nestedFrom = (k, stop) => {
      const t = indent(lines[k]);
      let last = k;
      for (let j = k + 1; j <= stop; j++) {
        if (!lines[j].trim()) continue;
        if (indent(lines[j]) > t || (indent(lines[j]) === t && tailRe.test(lines[j]))) last = j;
        else break;
      }
      return [starts[k], lineEnd(last)];
    };
    let considered = 0;
    for (let k = 0; k < lines.length && considered < 2000; k++) {
      const h = lines[k].match(handlerRe);
      if (!h) continue;
      const base = indent(lines[k]);
      let last = k;
      for (let j = k + 1; j < lines.length && j <= k + 60; j++) {
        if (!lines[j].trim()) continue;
        if (indent(lines[j]) <= base) break;
        last = j;
      }
      let bodyEnd = k;
      let opened = -1;
      for (let j = k - 1; j >= 0 && j >= k - 300; j--) {
        if (!lines[j].trim()) continue;
        if (indent(lines[j]) > base) continue;
        if (handlerRe.test(lines[j])) { bodyEnd = j; continue; } // an earlier except/rescue of the same try
        if (openRe.test(lines[j])) opened = j;
        break;
      }
      const hFrom = lineEnd(k) - h[1].length;
      const hTo = lineEnd(last);
      if (opened < 0 || !masked.slice(hFrom, hTo).trim()) continue;
      considered++;
      const nested = [];
      for (let j = k + 1; j <= last; j++) if (tryRe.test(lines[j])) { const r = nestedFrom(j, last); nested.push(r); while (j < last && starts[j + 1] < r[1]) j++; }
      consider(starts[opened], starts[opened], starts[bodyEnd], hFrom, hTo, nested);
    }
    return found;
  }
  const brace = bracketMatches(masked, "{", "}");
  // Every try { } with its catch { } and finally { } blocks: [try start, end of the last block, [handlers]].
  const tries = [];
  for (const m of masked.matchAll(/\btry\s*\{/g)) {
    if (tries.length >= 2000) break;
    const open = m.index + m[0].length - 1;
    const close = brace[open];
    if (close < 0) continue;
    const handlers = [];
    const tailRe = /\s*(?:catch\b\s*(?:\([^)\n]{0,300}\))?\s*(?:when\s*\([^)\n]{0,200}\)\s*)?|finally\s*)\{/y;
    let pos = close + 1;
    for (;;) {
      tailRe.lastIndex = pos;
      const c = tailRe.exec(masked);
      if (!c) break;
      const hOpen = tailRe.lastIndex - 1;
      const hClose = brace[hOpen];
      if (hClose < 0) break;
      if (/catch/.test(c[0])) handlers.push([hOpen + 1, hClose]);
      pos = hClose + 1;
    }
    tries.push({ start: m.index, open, close, end: pos, handlers });
  }
  for (const t of tries) {
    for (const [from, to] of t.handlers) {
      const nested = tries.filter((u) => u.start > from && u.end <= to && u.start < from + MAX_HANDLER).map((u) => [u.start, u.end]);
      consider(t.start, t.open + 1, t.close, from, to, nested);
    }
  }
  if (language === "go") {
    // x, err := <Touchque call>  then  if err != nil { ... }   (also: if _, err := <call>; err != nil { ... })
    let considered = 0;
    for (const m of masked.matchAll(/\bif\s+([^\n{]{0,300}?)\berr\s*!=\s*nil\s*\{/g)) {
      if (++considered > 2000) break;
      const open = m.index + m[0].length - 1;
      const close = brace[open];
      if (close < 0) continue;
      const lineStart = masked.lastIndexOf("\n", m.index - 1);
      const prevStart = lineStart < 0 ? 0 : masked.lastIndexOf("\n", lineStart - 1) + 1;
      const [a, b] = /\berr\s*:?=/.test(m[1]) ? [m.index, open] : /\berr\s*:?=/.test(masked.slice(prevStart, Math.max(0, lineStart))) ? [prevStart, lineStart] : [0, 0];
      consider(0, a, b, open + 1, close, []);
    }
  }
  return found;
}

// Whether each call of the guard inside the handler uses its result: returned, passed on, tested, chained, the
// value of an assigned block or a method body (Ruby, Kotlin), or assigned to a name the same function reads after
// the call. A call whose value is dropped (a statement of its own, or Go's "_ =") protects nothing.
function ignoredGuardCalls(code, language, callRe) {
  const masked = maskCode(code, language);
  const paren = bracketMatches(masked, "(", ")");
  const brace = bracketMatches(masked, "{", "}");
  const indentBased = language === "python" || language === "ruby";
  const indentOf = (l) => l.match(/^[ \t]*/)[0].replace(/\t/g, "    ").length;
  const lineAt = (i) => { const s = masked.lastIndexOf("\n", i - 1) + 1; const e = masked.indexOf("\n", i); return [s, e < 0 ? masked.length : e]; };
  // The unmatched "{" before i (or -1), at most 400 KB back: the block that holds i.
  const openerBefore = (i) => {
    let depth = 0;
    for (let k = i - 1; k >= 0; k--) {
      if (masked[k] === "}") depth++;
      else if (masked[k] === "{") { if (depth === 0) return k; depth--; }
    }
    return -1;
  };
  // The text that opens a block: before its "{" on the same line, or the line above when "{" stands alone.
  const headOf = (open) => {
    const [ls] = lineAt(open);
    const same = masked.slice(Math.max(ls, open - 200), open);
    if (same.trim()) return same;
    const [ps] = lineAt(Math.max(0, ls - 1));
    return masked.slice(Math.max(ps, ls - 201), Math.max(0, ls - 1));
  };
  const CONTROL = language === "go"
    ? /(?:\b(?:if|for|switch|select|else)\b[^{]*|\bfunc\b[^{]*\)\s*\w*\s*|\bdefault\s*:|\bcase\b[^:]*:)\s*$/
    : /(?:\btry|\belse|\bfinally|\bdo|\bcatch\b(?:\s*\([^)]*\))?|\b(?:if|for|foreach|while|switch|using|lock|synchronized|when)\s*\(.*\))\s*$/;
  // Where a later read of the result counts: to the end of the enclosing function (brace languages: the block that
  // holds the call, widened over if/else/try/loop blocks; Python/Ruby: the enclosing def), else to the end of file.
  const scopeEnd = (i) => {
    if (indentBased) {
      const lines = masked.slice(0, i).split("\n");
      const ci = indentOf(lines[lines.length - 1]);
      let defIndent = -1;
      for (let j = lines.length - 2, lim = 0; j >= 0 && lim < 2000; j--, lim++) {
        if (!lines[j].trim() || indentOf(lines[j]) >= ci) continue;
        if (/^\s*(?:async\s+)?def\b/.test(lines[j])) { defIndent = indentOf(lines[j]); break; }
      }
      if (defIndent < 0) return masked.length;
      const re = /\n([ \t]*)(\S)/g;
      re.lastIndex = masked.indexOf("\n", i) < 0 ? masked.length : masked.indexOf("\n", i);
      for (let m; (m = re.exec(masked)) && re.lastIndex < masked.length + 1;) {
        if (m[1].replace(/\t/g, "    ").length <= defIndent && !(language === "ruby" && /^\s*(?:rescue|ensure)\b/.test(masked.slice(m.index + 1, m.index + 40)))) return m.index;
      }
      return masked.length;
    }
    let open = openerBefore(i);
    for (let n = 0; open >= 0 && n < 20; n++) {
      const head = headOf(open);
      if (!CONTROL.test(head.replace(/^\s*\}?\s*/, ""))) break;
      open = openerBefore(open);
    }
    return open < 0 || brace[open] < 0 ? masked.length : brace[open];
  };
  // Ruby / Kotlin: a call that ends its block is the block's value when the block is assigned or is a method body.
  const blockValue = (i) => {
    if (indentBased) {
      const lines = masked.slice(0, i).split("\n");
      let k = lines.length - 1;
      let ind = indentOf(lines[k]);
      if (/^\s*(?:when|elsif|else|in)\b/.test(lines[k])) ind = indentOf(lines[k]); // a one-line arm: go to its head
      for (let j = k - 1, lim = 0; j >= 0 && lim < 400; j--, lim++) {
        if (!lines[j].trim() || indentOf(lines[j]) >= ind) continue;
        if (/^\s*(?:when|elsif|else|in|rescue|ensure)\b/.test(lines[j])) { ind = indentOf(lines[j]) + 1; continue; }
        const prev = j > 0 ? lines[j - 1] : "";
        return /^\s*def\b|=\s*(?:case|if|unless|begin)\b|\bdo\s*(?:\|[^|]*\|)?\s*$|\{\s*(?:\|[^|]*\|)?\s*$|->/.test(lines[j]) || /=\s*$/.test(prev) && /^\s*(?:case|if|unless|begin)\b/.test(lines[j]);
      }
      return false;
    }
    let open = openerBefore(i);
    for (let n = 0; open >= 0 && n < 6; n++) {
      const head = headOf(open);
      if (/^\s*\}/.test(head)) { // "} else {", "} catch (e: X) {": the arm of an expression begun above
        const close = masked.lastIndexOf("}", open - 1);
        let depth = 0;
        let k = close - 1;
        for (; k >= 0; k--) { if (masked[k] === "}") depth++; else if (masked[k] === "{") { if (depth === 0) break; depth--; } }
        open = k;
        continue;
      }
      return /\bfun\b|=\s*(?:try|if|when|run)\b|=\s*$|->\s*$/.test(head);
    }
    return false;
  };
  // Whether position b (after a) is in a's block or a block around it, not in a sibling branch.
  const sameBlock = (a, b) => {
    if (indentBased) {
      const between = masked.slice(lineAt(a)[0], lineAt(b)[0]).split("\n");
      const ia = indentOf(between[0]);
      return between.slice(1).every((l) => !l.trim() || indentOf(l) >= ia) && indentOf(masked.slice(lineAt(b)[0], b)) <= ia;
    }
    const ob = openerBefore(b);
    return ob < 0 || (ob <= a && brace[ob] >= a);
  };
  const ignored = [];
  // Real handlers have a few calls: past 50, the rest are not read (it keeps a hostile input linear).
  for (const m of [...masked.matchAll(new RegExp(callRe.source, "g"))].slice(0, 50)) {
    const callEnd = paren[m.index + m[0].length - 1];
    const after = callEnd < 0 ? masked.slice(m.index + m[0].length) : masked.slice(callEnd + 1);
    const [lineStart0] = lineAt(m.index);
    const lineStart = Math.max(lineStart0, m.index - 300);
    const before = masked.slice(lineStart, m.index).replace(/(?:\\?Touch[qQ]ue(?:\\|::)|touchque\.)+$/, "").replace(/\s+$/, "").replace(/\bawait$/, "").replace(/\s+$/, "");
    let start = !before.trim() || /[{};]$/.test(before) || (language === "ruby" && /\b(?:begin|then|else|do)$/.test(before));
    if (start && !before.trim()) {
      // A statement split over lines ("const result =\n  await runGuard("): the end of the previous line says.
      const prevEnd = Math.max(0, lineStart - 1);
      const prev = masked.slice(Math.max(masked.lastIndexOf("\n", prevEnd - 1) + 1, prevEnd - 300), prevEnd).replace(/\s+$/, "");
      const cont = language === "python"
        ? /(?:[=(,![+\-*/%|&^<>\\]|\breturn|\byield|\band|\bor|\bnot|\blambda[^:]*:)$/
        : /(?:[=(,![?:+\-*/%|&^<>\\]|\breturn|=>|\byield|\band|\bor|\bnot)$/;
      if (cont.test(prev)) start = false;
    }
    if (start) {
      // Its value is still used when an operator, a member call (.then), a comma or a closing bracket follows it
      // (also on the next line), or a keyword on the same line ("... if x", "is None"); in Ruby and Kotlin, when it
      // ends an assigned block or a method body.
      if (/^(?:\?\.|\.(?!catch\b)|\[|[,)\]]|\|\||&&|\?\?|[=!<>]=)/.test(after.trimStart())) continue;
      if (/^[ \t]*(?:is|and|or|if|unless)\b/.test(after)) continue;
      const next = after.replace(/^[ \t]*(?:\n\s*)?/, "");
      if ((language === "ruby" || language === "java") && !/^[ \t]*;/.test(after) && /^(?:\}|end\b|rescue\b|else\b|elsif\b|when\b|in\b|ensure\b|catch\b|\))/.test(next) && blockValue(m.index)) continue;
      ignored.push(m.index);
      continue;
    }
    // name = call / name: Type = call / { a, b } = call / a, b := call
    const assign = before.match(/(?:^|[\s(,;])(\{[^}]*\}|\[[^\]]*\]|[$\w]+(?:\s*,\s*[$\w]+)*)(?:\s*:\s*[\w.$<>[\]|?, ]+?)?\s*:?=$/);
    if (!assign) continue; // returned, tested, passed as an argument, chained: used
    // (r := call).x / (r = call)[k] / r := call.get(...): the value is used in the same expression.
    if (/\(\s*(?:\{[^}]*\}|[$\w]+)(?:\s*:\s*[\w.$<>[\]|?, ]+?)?\s*:?=$/.test(before) || /^(?:\?\.|\.|\[)/.test(after.trimStart())) continue;
    const names = assign[1].replace(/[{}[\]]/g, "").split(",")
      .map((x) => x.trim().split(/\s*:\s*/).pop().split(/\s*=\s*/)[0].trim())
      .filter((x) => x && x !== "_" && x !== "err");
    // A later read of the name in the same function; not an object key ({ r: 1 }) except in Python ("if not r:"),
    // and not a new assignment (r = ...).
    const key = language === "python" ? "" : String.raw`|\s*:(?!:)`;
    const scope = after.slice(0, Math.max(0, scopeEnd(m.index) - (masked.length - after.length)));
    const read = names.some((name) => {
      const n = name.replace(/\$/g, "\\$");
      // Reads after a new assignment in the call's own block (or one around it) are of the new value; one in a
      // sibling branch (catch, else, except) is not.
      const offset = masked.length - after.length;
      let cut = scope.length;
      for (const r of scope.matchAll(new RegExp(`(?<![\\w$.])${n}\\s*:?=(?![=~>])`, "g"))) {
        if (sameBlock(m.index, offset + r.index)) { cut = r.index; break; }
      }
      return new RegExp(`(?<![\\w$.])${n}(?![\\w$]|\\s*:?=(?![=~>])${key})`).test(scope.slice(0, cut));
    });
    if (!read) ignored.push(m.index);
  }
  return ignored;
}

// The guard inside a handler, per SDK. Called with its result dropped, it protects nothing.
const HANDLER_GUARD = {
  node: /\brunGuard\s*\(/,
  python: /\brun_guard\s*\(/,
  go: /\btouchque\.RunGuard\s*\(/,
  php: /(?<![\w$>])Guard::run\s*\(/,
  ruby: /(?<![\w.])Guard\.run\s*\(/,
  java: /(?<![\w.])Guard\.run\s*\(/,
  dotnet: /(?<![\w.])Guard\.RunAsync\s*\(/,
};

const VALIDATION_PATTERNS = {
  node: {
    guardName: "requireTouchque/withTouchque/runGuard/touchqueRouter",
    import: /require\s*\(\s*['"]@touchque\/node['"]\s*\)|from\s+['"]@touchque\/node['"]/,
    // runGuard: the same guard run inside a handler, after the handler's own checks.
    stepUpGuard: /requireTouch[Qq]ue\s*\(|withTouch[Qq]ue\s*\(|touchqueRouter\s*\(|\brunGuard\s*\(/,
    legacyGuard: /tq\.protect\(|touchqueMiddleware|tqMiddleware|tq\.middleware/,
    syncVerify: /\.login\.verify\s*\(/,
    oldActionTypes: { re: /\.actions\s*\.\s*define\s*\(/, now: "tq.actionTypes.define(...)" },
    hardcodedSecret: /apiSecret\s*[:=]\s*['"][A-Za-z0-9_-]{10,}['"]|apiKey\s*[:=]\s*['"]tq_[A-Za-z0-9_-]{10,}['"]/,
    // new Touchque() with no options reads TQ_API_KEY / TQ_API_SECRET itself.
    // new Touchque() with no options, and the guard with no client, read TQ_API_KEY / TQ_API_SECRET themselves.
    // The guard and the router use the SDK's default client, which reads TQ_API_KEY / TQ_API_SECRET itself.
    // runGuard(null, ...) and getDefaultClient() use the default client, built from the environment (SDK 5.2+).
    envVar: /process\.env\.|env\[|new\s+Touch[Qq]ue\s*\(\s*\)|requireTouch[Qq]ue\s*\(|withTouch[Qq]ue\s*\(|touchqueRouter\s*\(|\brunGuard\s*\(\s*(?:null|undefined)\b|\bgetDefaultClient\s*\(/,
    errorHandling: /catch|try\s*{|\.catch\s*\(/,
    offlineChallenge: /\.offline\s*\.\s*challenge\s*\(/,
    offlineLinked: /\brequestId\b/,
    proofVerify: /\bverifyApprovalProof\s*\(/,
    proofUnpinned: /\ballowUnpinnedKey\s*:\s*true\b/,
    proofNames: {
      verify: "verifyApprovalProof(proof, { requestId, type, details, challengeCode, expectedPublicKey })",
      unpinned: "allowUnpinnedKey: true", pin: "expectedPublicKey", storedKey: "proof.publicKey",
    },
  },
  python: {
    guardName: "@require_touchque / RequireTouchque / run_guard / relay (touchque_relay_blueprint/_router/_view/_urls, RelayHandler)",
    import: /from\s+touchque(\.\w+)*\s+import|import\s+touchque\b/,
    // The relay adapters (Flask blueprint, FastAPI router, Django view/urls)
    // and the framework-agnostic RelayHandler run the same guard for POST
    // /login as the decorators do — same as touchqueRouter on Node.
    stepUpGuard: /@?require_touchque\s*\(|RequireTouch[Qq]ue\s*\(|touchque_relay_(?:blueprint|router|view|urls)\s*\(|\bRelayHandler\s*\(|\brun_guard\s*\(/,
    legacyGuard: null,
    syncVerify: /\.login\.verify\s*\(/,
    oldActionTypes: { re: /\.actions\s*\.\s*define\s*\(/, now: "tq.action_types.define(...)" },
    hardcodedSecret: /api_secret\s*=\s*['"][A-Za-z0-9_-]{10,}['"]|api_key\s*=\s*['"]tq_[A-Za-z0-9_-]{10,}['"]/,
    envVar: /os\.environ|os\.getenv\s*\(|\bTouch[Qq]ue\s*\(\s*\)|@?require_touchque\s*\(|RequireTouch[Qq]ue\s*\(|get_default_client\s*\(|\brun_guard\s*\(/,
    errorHandling: /try\s*:|except\b/,
    offlineChallenge: /\.offline\s*\.\s*challenge\s*\(/,
    offlineLinked: /\brequest_id\b/,
    proofVerify: /\bverify_approval_proof\s*\(/,
    proofUnpinned: /\ballow_unpinned_key\s*=\s*True\b/,
    proofNames: {
      verify: "verify_approval_proof(proof, request_id=..., type=..., details=..., challenge_code=..., expected_public_key=...) (pip install \"touchque-authenticator[proof]\")",
      unpinned: "allow_unpinned_key=True", pin: "expected_public_key", storedKey: "proof['publicKey']",
    },
  },
  php: {
    guardName: "->middleware('touchque:...') / Guard::run / TouchqueRelay::routes / RelayHandler",
    // Laravel usage often references the middleware only by its string
    // alias ('touchque:SEND_MONEY') in the route file — the actual `use
    // Touchque\...` import/registration lives in bootstrap/app.php or a
    // service provider, not necessarily in the same file. Treat the alias
    // (and the relay's TouchqueRelay::routes() call in routes/web.php)
    // itself as evidence of SDK usage too, not just a literal `use` line.
    import: /use\s+Touch[Qq]ue\\|\\?Touch[Qq]ue\\Guard::|Touch[Qq]ue\\\\Touch[Qq]ue|->middleware\s*\(\s*['"]touchque:|Touch[Qq]ueMiddleware|Touch[Qq]ueRelay::routes\s*\(/,
    // Guard::run: the guard inside a handler, after the route's own checks (SDK 5.2+: Guard::run(null, ...)).
    stepUpGuard: /->middleware\s*\(\s*['"]touchque:|Touch[Qq]ueMiddleware|Touch[Qq]ueRelay::routes\s*\(|new\s+\\?(?:Touch[Qq]ue\\Laravel\\)?Touch[Qq]ueRelay\s*\(|new\s+\\?(?:Touch[Qq]ue\\Relay\\)?RelayHandler\s*\(|\bGuard::run\s*\(/,
    legacyGuard: null,
    syncVerify: /->login->verify\s*\(/,
    oldActionTypes: { re: /->actions\s*->\s*define\s*\(/, now: "$tq->actionTypes->define(...)" },
    hardcodedSecret: /new\s+Config\s*\(\s*['"]tq_[A-Za-z0-9_-]{6,}['"]\s*,\s*['"][A-Za-z0-9_-]{10,}['"]/,
    envVar: /getenv\s*\(|\$_ENV\[|new\s+\\?(?:Touch[Qq]ue\\)?Touch[Qq]ue\s*\(\s*\)|->middleware\s*\(\s*['"]touchque:|\bGuard::run\s*\(\s*null\b|\bGuard::defaultClient\s*\(/,
    errorHandling: /try\s*{|catch\s*\(/,
    offlineChallenge: /->offline\s*->\s*challenge\s*\(/,
    offlineLinked: /\$requestId\b|\brequestId\b|\brequest_id\b/,
    proofVerify: /\bApprovalProof::verify\s*\(/,
    // PHP's `true` is case-insensitive.
    proofUnpinned: /['"]allowUnpinnedKey['"]\s*=>\s*true\b/i,
    proofNames: {
      verify: "Touchque\\ApprovalProof::verify($proof, ['requestId' => ..., 'type' => ..., 'details' => ..., 'challengeCode' => ..., 'expectedPublicKey' => ...])",
      unpinned: "'allowUnpinnedKey' => true", pin: "'expectedPublicKey'", storedKey: "$proof['publicKey']",
    },
  },
  go: {
    guardName: "touchque.Require / touchque.RunGuard / touchque.NewRelayHandler",
    import: /["']github\.com\/Touchque\/touchque-go(?:\/v\d+)?\/touchque["']/,
    // RunGuard: the guard inside a handler, after the route's own checks (SDK 5.2+: RunGuard(ctx, nil, in)).
    stepUpGuard: /touchque\.Require\s*\(|touchque\.NewRelayHandler\s*\(|touchque\.RunGuard\s*\(/,
    legacyGuard: null,
    syncVerify: /\.Login\.Verify\s*\(/,
    oldActionTypes: { re: /\.Actions\s*\.\s*Define\s*\(/, now: "client.ActionTypes.Define(...)" },
    hardcodedSecret: /APIKey:\s*"tq_[A-Za-z0-9_-]{6,}"|APISecret:\s*"[A-Za-z0-9_-]{10,}"/,
    // touchque.New() with no key reads TQ_API_KEY / TQ_API_SECRET itself.
    // A nil client (Require(nil, ...), RunGuard(ctx, nil, ...)) is the default client, built from the environment.
    envVar: /os\.Getenv\s*\(|touchque\.New\s*\(\s*\)|touchque\.NewFromEnv\s*\(|touchque\.Require\s*\(\s*nil\b|touchque\.RunGuard\s*\([^;\n]{0,300}?,\s*nil\s*,/,
    errorHandling: /if\s+err\s*!=\s*nil/,
    offlineChallenge: /\.Offline\s*\.\s*Challenge\s*\(/,
    offlineLinked: /\bRequestID\b/,
    proofVerify: /\bVerifyApprovalProof\s*\(/,
    proofUnpinned: /\bAllowUnpinnedKey\s*:\s*true\b/,
    proofNames: {
      verify: "touchque.VerifyApprovalProof(proof, touchque.VerifyApprovalProofOptions{RequestID, Type, Details, ChallengeCode, ExpectedPublicKey})",
      unpinned: "AllowUnpinnedKey: true", pin: "ExpectedPublicKey", storedKey: "the proof's PublicKey",
    },
  },
  dotnet: {
    guardName: ".RequireTouchque(\"ACTION\") / [RequireTouchque(\"ACTION\")] / Guard.RunAsync / MapTouchqueRelay",
    import: /using\s+Touch[Qq]ue(?:\.AspNetCore|\.Relay)?\s*;|\bAddTouch[Qq]ue\s*\(/,
    // Guard.RunAsync: the guard inside a handler, after the route's own checks.
    stepUpGuard: /\.RequireTouch[Qq]ue\s*\(|\[RequireTouch[Qq]ue\s*\(|\bMapTouch[Qq]ueRelay\s*\(|\bnew\s+RelayHandler\s*<|\bGuard\.RunAsync\s*\(/,
    legacyGuard: null,
    syncVerify: /\.Login\.VerifyAsync\s*\(/,
    oldActionTypes: { re: /\.Actions\s*\.\s*DefineAsync\s*\(/, now: "tq.ActionTypes.DefineAsync(...)" },
    hardcodedSecret: /ApiKey\s*=\s*"tq_[A-Za-z0-9_-]{6,}"|ApiSecret\s*=\s*"[A-Za-z0-9_-]{10,}"/,
    // AddTouchque() and new TouchqueClient() read TQ_API_KEY / TQ_API_SECRET themselves.
    // The client AddTouchque registers (resolved per request), Guard.RunAsync(null, ...) and Guard.WithoutClient use the environment's keys.
    envVar: /Environment\.GetEnvironmentVariable\s*\(|Configuration\[|\bAddTouch[Qq]ue\s*\(\s*\)|new\s+Touch[Qq]ueClient\s*\(\s*\)|GetRequiredService\s*<\s*Touch[Qq]ueClient\s*>|\bGuard\.RunAsync\s*\(\s*null\b|\bGuard\.WithoutClient\s*\(/,
    errorHandling: /try\s*{|catch\s*\(/,
    offlineChallenge: /\.Offline\s*\.\s*ChallengeAsync\s*\(/,
    offlineLinked: /\bRequestId\b/,
    proofVerify: /\bApprovalProof\.Verify\s*\(/,
    proofUnpinned: /\bAllowUnpinnedKey\s*=\s*true\b/,
    proofNames: {
      verify: "ApprovalProof.Verify(proof, new ApprovalProofOptions { RequestId, Type, Details, ChallengeCode, ExpectedPublicKey })",
      unpinned: "AllowUnpinnedKey = true", pin: "ExpectedPublicKey", storedKey: "the proof's publicKey",
    },
  },
  ruby: {
    guardName: "require_touchque / Touchque::Rack::Relay / Touchque::Guard.run",
    import: /require\s+['"]touchque|\bTouch[Qq]ue::|gem\s+['"]touchque['"]|\binclude\s+Touch[Qq]ue::/,
    stepUpGuard: /\brequire_touchque\s+['"]|Touch[Qq]ue::Rack::Relay\.new\s*\(|Touch[Qq]ue::Guard\.run\s*\(|Touch[Qq]ue::RelayHandler\.new\s*\(/,
    legacyGuard: null,
    syncVerify: /\.login\.verify\s*\(/,
    oldActionTypes: { re: /\.actions\s*\.\s*define\s*\(/, now: "tq.action_types.define(...)" },
    hardcodedSecret: /api_key:\s*['"]tq_[A-Za-z0-9_-]{6,}['"]|api_secret:\s*['"][A-Za-z0-9_-]{10,}['"]/,
    // Touchque.client reads config.touchque, credentials.touchque, then the environment.
    envVar: /ENV\[|ENV\.fetch\s*\(|credentials|Touch[Qq]ue\.client\b|\brequire_touchque\b|(?<!\w)Guard\.run\s*\(\s*nil\b|(?<!\w)Guard\.default_client\b/,
    errorHandling: /\brescue\b/,
    offlineChallenge: /\.offline\s*\.\s*challenge\s*\(/,
    offlineLinked: /\brequest_id\b/,
    proofVerify: /\bApprovalProof\.verify\s*\(/,
    proofUnpinned: /\ballow_unpinned_key:\s*true\b/,
    proofNames: {
      verify: "Touchque::ApprovalProof.verify(proof, request_id: ..., type: ..., details: ..., challenge_code: ..., expected_public_key: ...)",
      unpinned: "allow_unpinned_key: true", pin: "expected_public_key:", storedKey: "proof[\"publicKey\"]",
    },
  },
  java: {
    guardName: "@RequireTouchque(\"ACTION\") / RelayOptions bean (Spring Boot starter) / Guard.run",
    import: /import\s+com\.touchque\.|\bcom\.touchque\b/,
    stepUpGuard: /@RequireTouch[Qq]ue\s*\(|\bRelayOptions\s*<|\bGuard\.run\s*\(|\bnew\s+RelayHandler\s*</,
    legacyGuard: null,
    syncVerify: /\.login\(\)\s*\.\s*verify\s*\(/,
    oldActionTypes: { re: /\.actions\(\)\s*\.\s*define\s*\(/, now: "tq.actionTypes().define(...)" },
    hardcodedSecret: /\.apiKey\s*\(\s*"tq_[A-Za-z0-9_-]{6,}"\s*\)|\.apiSecret\s*\(\s*"[A-Za-z0-9_-]{10,}"\s*\)|touchque\.api-secret\s*=\s*[A-Za-z0-9_-]{10,}/,
    // The starter's bean and new TouchqueClient() read touchque.* / TQ_API_KEY / TQ_API_SECRET themselves.
    envVar: /System\.getenv\s*\(|\$\{TQ_|@Value\s*\(|new\s+Touch[Qq]ueClient\s*\(\s*\)|@RequireTouch[Qq]ue\s*\(|\bTouch[Qq]ueClient\s+\w+\s*[,)]|ObjectProvider\s*<\s*Touch[Qq]ueClient\s*>|\bGuard\.run\s*\(\s*null\b|\bGuard\.withoutClient\s*\(/,
    errorHandling: /try\s*{|catch\s*\(|@ExceptionHandler/,
    offlineChallenge: /\.offline\(\)\s*\.\s*challenge\s*\(/,
    offlineLinked: /\brequestId\b/,
    proofVerify: /\bApprovalProof\.verify\s*\(/,
    proofUnpinned: /\.allowUnpinnedKey\s*\(\s*true\s*\)/,
    proofNames: {
      verify: "ApprovalProof.verify(proof, new ApprovalProof.Options(requestId, type).details(...).challengeCode(...).expectedPublicKey(...))",
      unpinned: ".allowUnpinnedKey(true)", pin: ".expectedPublicKey(...)", storedKey: "proof.get(\"publicKey\")",
    },
  },
};

// Language-independent: code that acts on an approved request — the
// 'login.confirmed' webhook event, a 'CONFIRMED' login status, a step state
// compared with 'approved' (or Go's StepApproved), or code that reads the
// approvalProof field. Drives the unscored "verify the device proof" hint.
// SDK 3.3.0: the end user's address feeds the risk checks (Tor, location,
// impossible travel). The leftmost X-Forwarded-For hop is whatever the client
// sent, so reading it lets an attacker pick the address the engine scores.
// Matched per line: a forwarded-for header and a [0] after split/explode.
const FORWARDED_FOR = /x-forwarded-for|forwarded_for/i;
const FIRST_SPLIT_PART = /(?:split|explode|Split)\s*\(.*\)\s*\[\s*0\s*\]/;
const leftmostForwardedFor = (code) => code.split("\n").some((l) => FORWARDED_FOR.test(l) && FIRST_SPLIT_PART.test(l));
// Next.js withTouchque sends no end-user address unless told where it comes from.
const NEXT_GUARD = /withTouch[Qq]ue\s*\(/;
const NEXT_IP_OPTION = /\bip\s*:|\btrustedProxyHops\s*:/;
const APPROVED_HANDLING = /['"`]login\.confirmed['"`]|['"`]CONFIRMED['"`]|(?:[!=]==?|\bcase)\s*['"`]approved['"`]|['"`]approved['"`]\s*[!=]==?|\bStepApproved\b|\bapprovalProof\b|\.ApprovalProof\b/;

// Go only (SDK 3.1.1 / 3.2.0): touchque.Require panics at startup when
// RequireOptions.User is nil — it no longer falls back to the client-sent
// X-Touchque-User header — and touchque.NewRelayHandler panics when
// RelayOptions.UserID is nil. Returns a description of every
// `touchque.RequireOptions{...}` / `touchque.RelayOptions{...}` literal that
// does not set that field.
//
// A deliberately simple heuristic, not a Go parser:
//   - it finds each literal and its matching closing brace by counting braces
//     (braces inside strings or comments can confuse it — rare in options);
//   - it only looks for the key at the literal's own nesting level, so a
//     `User:` inside a nested func body or struct does not count;
//   - unkeyed (positional) literals are not understood;
//   - a later `opts.User = ...` / `opts.UserID = ...` assignment anywhere in
//     the snippet suppresses the finding, since the literal may be completed
//     after construction.
const GO_REQUIRED_USER_FIELD = [
  { literal: "touchque.RequireOptions{", field: "User", ctor: "touchque.Require" },
  { literal: "touchque.RelayOptions{", field: "UserID", ctor: "touchque.NewRelayHandler" },
];
function goOptionsMissingUser(code) {
  const missing = [];
  for (const { literal, field, ctor } of GO_REQUIRED_USER_FIELD) {
    if (new RegExp(`\\.${field}\\s*=[^=]`).test(code)) continue;
    const keyAtTopLevel = new RegExp(`(?:^|[\\s,{])${field}\\s*:`);
    let from = 0;
    for (;;) {
      const at = code.indexOf(literal, from);
      if (at < 0) break;
      let depth = 1;
      let topLevel = "";
      let i = at + literal.length;
      for (; i < code.length && depth > 0; i++) {
        const ch = code[i];
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
        else if (depth === 1) topLevel += ch;
      }
      if (!keyAtTopLevel.test(topLevel)) {
        missing.push(`${literal}…} has no ${field} (${ctor} panics at startup)`);
      }
      from = i;
    }
  }
  return missing;
}

const BUNDLED_DOCS = LANGUAGE_NAMES.map((lang) => ({
  uri: `touchque://docs/${lang}/sdk-documentation.md`,
  language: lang,
  filename: `${lang}/sdk-documentation.md`,
  name: `Touchque ${LANGUAGES[lang].label} SDK — README`,
  mimeType: "text/markdown",
  description: `Install, the step-up model, framework adapters, error handling, security, for ${LANGUAGES[lang].package}.`,
})).concat(LANGUAGE_NAMES.map((lang) => ({
  uri: `touchque://docs/${lang}/types.${LANGUAGES[lang].typesFile.split(".").pop()}`,
  language: lang,
  filename: `${lang}/${LANGUAGES[lang].typesFile}`,
  name: `Touchque ${LANGUAGES[lang].label} SDK — types/API reference`,
  mimeType: LANGUAGES[lang].typesMime,
  description: `Config, Step/StepState, StartOptions, CompleteExpectations, resource response types, for ${LANGUAGES[lang].package}.`,
})));

async function readDocsFile(bundledFilename, { allowRemote = false } = {}) {
  if (allowRemote && DOCS_BASE_URL) {
    // Only the Node docs (the historical single-language layout) have a
    // remote dev-server equivalent, and only sdk-documentation.md/types.ts
    // at that — never applies to python/php/go filenames.
    const remoteName = bundledFilename.startsWith("node/") ? bundledFilename.slice("node/".length) : null;
    if (remoteName) {
      const url = `${DOCS_BASE_URL}/${remoteName}`;
      const response = await fetch(url).catch(() => null);
      if (response && response.ok) return await response.text();
      // Fall through to the bundled copy rather than failing outright — an
      // explicit override that's temporarily unreachable shouldn't break the
      // tool when a good-enough local answer already exists.
    }
  }
  return fs.readFileSync(path.join(DOCS_DIR, bundledFilename), "utf8");
}

const HELP_TEXT = `Touchque MCP Server — start here.

This server helps you add Touchque push-2FA/passkey step-up authentication
to a codebase correctly, using the CURRENT API (requireTouchque-equivalent
guard / 202 + X-Touchque-Token step-up — not the old synchronous
.login.verify()). All 7 official server SDKs — Node, Python, PHP, Go,
.NET, Ruby, Java — share this exact same model, just with per-language
naming (requireTouchque / @require_touchque / ->middleware('touchque:...') /
touchque.Require / .RequireTouchque("ACTION") / require_touchque /
@RequireTouchque("ACTION") in Spring Boot).

FIRST, if you don't already know: ask which language/framework the user's
backend is in. Every tool below takes an optional "language" argument
("node" | "python" | "php" | "go" | "dotnet" | "ruby" | "java", defaults
to "node") — pass the right
one, don't assume Node.

Call these tools, in this order, for a normal integration:
  1. get_touchque_docs({ language })    — that SDK's README (install + the step-up model)
  2. get_sdk_types({ language })        — that SDK's type/class reference, to check exact method shapes
  3. (write the integration code)
  4. validate_integration({ code, framework, language }) — checks your code against that SDK's current API
  5. ping_touchque_api                  — checks a backend URL is actually reachable

Push + passkey step-up is the default flow. Touchque ALSO has "Offline
Sign" — a QR code + 7-character code flow for when the user's phone has no
internet (tq.offline.challenge() / tq.offline.verify() in the SDK). If the
user mentions offline approval, kiosks, air-gapped environments, or "what
if the phone has no signal", use that flow, not requireTouchque.
When an offline QR is the FALLBACK for a push the user already started (the
usual "Verify offline" button next to a waiting screen), link it to that push
with requestId: a phone-side REJECT then kills the QR (no new QR, no code
finishes it), and the matching number is printed under the QR
(challengeCode). requireTouchque / touchqueRouter / the step-up guard do
this automatically — only hand-written offline routes need to pass it.

BEFORE YOU WRITE CODE: LOGIN is built in (Touchque creates it on the first
sign-in request), but every other action type (e.g. "SEND_MONEY") MUST already
exist — either created in the Dashboard, or defined from code with
tq.actionTypes.define('SEND_MONEY', { critical: true }) (SDK 4.0; Python
tq.action_types, PHP $tq->actionTypes, Go client.ActionTypes — before 4.0 this
was tq.actions.define, and tq.actions is now Touchque Actions). Skip this and the
first real request 400s with "unknown_action" — this is the most common
first-run failure and it looks like a bug in the integration, not a
missing setup step. Always ask whether the action should be "critical"
(forces number matching) and whether a passkey should be required for it
(dashboard → 2FA API → App user policy → Passkeys) — don't assume.

WEBHOOKS ARE OPTIONAL, not required. The default flow (requireTouchque /
start+check+complete) needs no webhook at all — your route polls/retries
with X-Touchque-Token until it resolves. tq.webhook.verify() exists for a
DIFFERENT use case: a backend with no live frontend polling loop (a batch
job, a cron-triggered approval, a server process with nobody waiting on a
request) that wants an async push instead. Don't set up webhook signature
verification "just in case" — only add it if the user actually has that
kind of backend-only flow; otherwise it's unused code that never fires.

NEW IN SDK 3.2.0 (Node, Python, PHP, Go):
  - Relay routers — every route @touchque/web calls (POST /login,
    enrollment, offline codes, passkeys), so nobody hand-writes them:
    touchqueRouter (Node); touchque_relay_blueprint / touchque_relay_router /
    touchque_relay_urls (Flask / FastAPI / Django) or RelayHandler (Python);
    TouchqueRelay::routes($router, 'touchque') (Laravel) or
    Touchque\\Relay\\RelayHandler (PHP); touchque.NewRelayHandler (Go).
    Always set the login-user option (getLoginUser / get_login_user /
    LoginUser) so POST /login only works after your password step.
  - Device-proof verification — verifyApprovalProof / verify_approval_proof /
    ApprovalProof::verify / touchque.VerifyApprovalProof checks the phone's
    own signature over exactly what was approved. Pin the device key
    (expectedPublicKey); allowUnpinnedKey is trust on first use only.
  - Fraud reports — tq.login.reportFraud(requestId, { reason }) (report_fraud /
    ->reportFraud / Login.ReportFraud) for chargebacks and account takeovers;
    it is the strongest signal the risk engine learns from.
  - Go: touchque.Require now REQUIRES RequireOptions.User (and
    NewRelayHandler RelayOptions.UserID) — both panic at startup when nil.

NEW IN SDK 3.3.0 (Node, Python, PHP, Go, @touchque/web 1.2.0):
  - The end user's address: the risk checks use it, and every SDK now sends
    only an address it can trust. Next.js withTouchque no longer reads
    X-Forwarded-For by default — pass ip: ipFromVercel / ipFromCloudflare,
    trustedProxyHops: N or your own function. Go sends the host part of
    r.RemoteAddr (no port); behind a proxy set RequireOptions.IP. Never use
    the leftmost X-Forwarded-For hop: the client controls it.
  - Adding a passkey for a user with a linked phone needs a PASSKEY_ENROLL
    approval on that phone first; the relay routers handle it.
  - Relay status polls no longer count against the push rate limit.
  - telemetryToken (only when the workspace collects behavioural signals):
    pass it to @touchque/web's telemetry option.

NEW IN SDK 4.0.0 (Node, Python, PHP, Go; @touchque/web 1.5.0, @touchque/react
1.1.0 — 3.4 to 3.7 ship inside it):
  - BREAKING: action types moved to tq.actionTypes (see above). tq.actions is
    now Touchque Actions: the workspace's own sandboxed code at points of the
    approval pipeline (deploy, test, dryRun, logs, metrics, rollback; a version
    that loosens security waits for an admin's phone approval). The Go module
    path is github.com/Touchque/touchque-go/v4.
  - context (roles, amount, plan…) on login.request, risk.check, start and
    every guard: for the workspace's Actions only, never shown on the phone.
  - Number matching with the BLOCKING login.verify(): pass onChallenge
    (Python on_challenge, PHP $onChallenge — the 11th argument, Go
    LoginRequestOptions.OnChallenge with Login.VerifyWithOptions) and show
    challengeCode to the user before the wait; the phone asks for it. Only for
    jobs, CLIs, bots and sockets — in a web route use the step-up guard or the
    relay, whose first answer already carries the number.
  - "Why?" case codes: every decision names a short caseCode (K7P-2QX) and
    plain reasons (never a score). Show the code with refusals so support can
    look the decision up in the dashboard. On a pending or approved answer it
    is a reference for your logs: never show it to a person. When something
    broke, the answer names an error code (7K2-P9Q-XMA) instead.
  - Silent sign-ins: risk.check plus @touchque/web's browserKey let a known
    browser skip the push when nothing is new.
  - Never Locked Out: tq.recovery (setVouchers, start, status) moves a user to
    a new phone after colleagues vouch, with a cooling-off period.
  - Vishing Shield: an approval given during a phone call is provisional (or
    revoked if the user says they were coached); critical actions wait for the
    phone to re-confirm. The guards handle it; hand-written code checks
    provisional / revoked on the approval.
  - Browser (@touchque/web / @touchque/react, not bundled here): a drop-in
    <touchque-approval> element and <TouchqueApproval> dialog (number, passkey,
    offline QR, refusals and errors with their code) and passkeys.autofill().

If your client supports MCP prompts, four ready-made instruction sets are
also available: integrate_touchque (step-by-step wizard, push/passkey),
configure_offline_sign (wizard for the QR + 7-character-code offline
flow), audit_touchque_integration (security review), troubleshoot_touchque
(fixing a broken integration). If your client doesn't show prompts, just
call get_touchque_docs and follow it directly — nothing here requires
prompts to work; the Offline Sign flow is documented in there too.

This server is read-only dev tooling: no API key, no account access, no
required network calls (docs/types are bundled, not fetched).

As an AI agent's tool (TQ_AGENT_ID + TQ_AGENT_KEY set: the agent's own
identity, never an API key): touchque_request_approval asks a person to
approve an action on their Touchque phone (tell them the number it returns;
never approve anything yourself), touchque_get_approval checks the answer
and hands back the single-use approval token for the service that executes,
touchque_request_mandate / touchque_get_mandate cover a series of requests,
and touchque_agent_whoami says what this agent may ask for.`;

const server = new Server({
  name: "touchque-mcp-server",
  version: PACKAGE_VERSION,
}, {
  capabilities: {
    tools: {},
    prompts: {},
    resources: {},
  },
  // MCP-native "help" — many clients (Claude Desktop/Code, and others)
  // surface this on connect without any tool call. Clients that don't show
  // it still have the touchque_help tool below.
  instructions: HELP_TEXT,
});

// ==========================================
// TOOLS
// ==========================================

// The agent's tools (only with TQ_AGENT_ID + TQ_AGENT_KEY). The person decides on
// their phone; these only ask and read the answer.
const AGENT_TOOLS = [
  {
    name: "touchque_agent_whoami",
    description: "Who this AI agent is in Touchque: its name, the action types it may ask a person to approve, its owner, review date and workspace.",
    inputSchema: { type: "object", properties: {}, required: [] },
  },
  {
    name: "touchque_request_approval",
    description: "Asks a person to approve an action on their Touchque phone before you do it (a payment, a deletion, a message sent for them…). Returns a number: tell the person to type it in the Touchque app. You never approve it yourself. Then call touchque_get_approval for the answer.",
    inputSchema: {
      type: "object",
      properties: {
        user: { type: "string", description: "The person you act for (their e-mail or the id the service knows them by)." },
        type: { type: "string", description: "One of your allowed action types (see touchque_agent_whoami)." },
        authorizationDetails: {
          type: "array", items: { type: "object" },
          description: "Exactly what to approve, as RFC 9396 authorization details: Touchque draws the phone's rows from them, e.g. [{\"type\":\"payment_initiation\",\"instructedAmount\":{\"currency\":\"TRY\",\"amount\":\"500.00\"},\"creditorAccount\":{\"iban\":\"TR…\"}}].",
        },
        reason: { type: "string", description: "One short sentence in your own words; the phone shows it marked unverified." },
        presence: { type: "string", enum: ["interactive", "background"], description: "interactive (default): the person is in this conversation and types the number." },
        mandateId: { type: "string", description: "Approve within an active mandate (no push)." },
      },
      required: ["user", "type", "authorizationDetails"],
    },
  },
  {
    name: "touchque_get_approval",
    description: "The answer to an approval request: pending, approved (with the single-use approvalToken for the service that executes), rejected, expired… Waits up to waitSeconds for the person.",
    inputSchema: {
      type: "object",
      properties: {
        approvalId: { type: "string" },
        waitSeconds: { type: "number", description: "How long to wait for the person's answer (0–60, default 30)." },
      },
      required: ["approvalId"],
    },
  },
  {
    name: "touchque_request_mandate",
    description: "Asks a person to approve a series of requests at once on their phone (how many, how much in total and per request, to whom, until when). Returns a number to tell them. Requests within an active mandate need no push.",
    inputSchema: {
      type: "object",
      properties: {
        user: { type: "string" },
        type: { type: "string" },
        maxCount: { type: "number", description: "At most this many requests (1–100)." },
        maxTotal: { type: "object", properties: { currency: { type: "string" }, amount: { type: "string" } }, required: ["currency", "amount"] },
        perRequest: { type: "string", description: "At most this much per request, same currency." },
        recipients: { type: "array", items: { type: "string" }, description: "IBANs or account numbers it may pay." },
        validFor: { type: "number", description: "Seconds it lasts (300–604800)." },
        reason: { type: "string" },
      },
      required: ["user", "type", "maxCount", "maxTotal"],
    },
  },
  {
    name: "touchque_get_mandate",
    description: "A mandate's state and what is left of it.",
    inputSchema: { type: "object", properties: { mandateId: { type: "string" } }, required: ["mandateId"] },
  },
];

const json = (v) => JSON.stringify(v, null, 2);

async function callAgentTool(name, args) {
  if (name === "touchque_agent_whoami") return json(await AGENT.me());
  if (name === "touchque_request_approval") {
    const s = await AGENT.requestApproval({
      externalUsername: args.user, type: args.type, authorizationDetails: args.authorizationDetails,
      ...(args.reason && { reason: args.reason }), ...(args.presence && { presence: args.presence }), ...(args.mandateId && { mandateId: args.mandateId }),
    });
    return `${describeApproval(s)}\n\n${json(shownAnswer(s))}`;
  }
  if (name === "touchque_get_approval") {
    const s = await approvalAfter(AGENT, String(args.approvalId || ""), args.waitSeconds === undefined ? 30 : args.waitSeconds);
    return `${describeApproval(s)}\n\n${json(shownAnswer(s))}`;
  }
  if (name === "touchque_request_mandate") {
    const m = await AGENT.requestMandate({ externalUsername: args.user, ...Object.fromEntries(Object.entries(args).filter(([k]) => k !== "user")) });
    return `${m.challengeCode ? `Tell the person: "Type ${m.challengeCode} in the Touchque app on your phone to approve the mandate." Never approve it yourself.\n\n` : ""}${json(shownAnswer(m))}`;
  }
  if (name === "touchque_get_mandate") return json(shownAnswer(await AGENT.getMandate(String(args.mandateId || ""))));
  return null;
}
async function listTools() {
  return {
    tools: [
      {
        name: "touchque_help",
        description: "START HERE. Explains what this MCP server is for and which tool to call next. Call this first if you're not sure what Touchque is or how this server works — it works in every MCP client, including ones that don't support prompts or resources.",
        inputSchema: { type: "object", properties: {}, required: [] }
      },
      {
        name: "get_touchque_docs",
        description: "Returns the official Touchque SDK README for the given language (install, the step-up model, framework adapters, error handling, security). Always call this before writing any integration code — the step-up model is not what you'd guess from the function names alone. All 7 server SDKs (Node, Python, PHP, Go, .NET, Ruby, Java) share the same API shape.",
        inputSchema: {
          type: "object",
          properties: {
            language: {
              type: "string",
              description: "Which SDK's docs to return. Defaults to 'node'.",
              enum: LANGUAGE_NAMES,
            },
          },
          required: []
        }
      },
      {
        name: "get_sdk_types",
        description: "Returns the Touchque SDK's type/class reference for the given language (Config, Step/StepState, StartOptions, CompleteExpectations, resource response types). Use this to validate correct usage of SDK methods, options, and return types.",
        inputSchema: {
          type: "object",
          properties: {
            language: {
              type: "string",
              description: "Which SDK's types to return. Defaults to 'node'.",
              enum: LANGUAGE_NAMES,
            },
          },
          required: []
        }
      },
      {
        name: "ping_touchque_api",
        description: "Verifies that a Touchque Backend API instance is reachable and healthy before attempting integration. Returns connection status and response time.",
        inputSchema: {
          type: "object",
          properties: {
            apiUrl: {
              type: "string",
              description: "The full base URL of the Touchque backend (e.g. https://api.touchque.com or http://localhost:5001)"
            }
          },
          required: ["apiUrl"]
        }
      },
      {
        name: "validate_integration",
        description: "Performs a static analysis checklist on a code snippet to verify it follows the current step-up model and Touchque security best practices, for whichever SDK language the code is in: SDK imported, route protected by the step-up guard or relay router, no old synchronous login.verify(), no hardcoded secrets, env vars, error handling, and (Go) User/UserID set on RequireOptions/RelayOptions. Also gives unscored advisories: an offline QR not linked to its push, device-proof verification without a pinned key, approved requests whose device proof is never verified, the end user's address taken from the leftmost X-Forwarded-For hop, and a Next.js withTouchque with no end-user address. Returns a structured report of passed/failed checks.",
        inputSchema: {
          type: "object",
          properties: {
            code: {
              type: "string",
              description: "The code snippet to validate (route handler, middleware, or service file)"
            },
            language: {
              type: "string",
              description: "Which SDK the code uses. Defaults to 'node'. If omitted and framework makes it obvious (e.g. 'flask' implies python), that's used instead.",
              enum: LANGUAGE_NAMES,
            },
            framework: {
              type: "string",
              description: "The web framework being used — express/fastify/koa/nextjs/nestjs (Node), flask/django/fastapi (Python), laravel (PHP), net-http (Go), or 'other'.",
              enum: Array.from(new Set(Object.values(LANGUAGES).flatMap((l) => l.frameworks)))
            }
          },
          required: ["code", "framework"]
        }
      },
      ...(AGENT || AGENT_CONFIG_ERROR ? AGENT_TOOLS : []),
    ]
  };
}

async function callTool(request) {
  const { name, arguments: args } = request.params;

  try {
    if (name === "touchque_help") {
      return { content: [{ type: "text", text: HELP_TEXT }] };
    }

    if (name === "get_touchque_docs") {
      const language = resolveLanguage(args?.language);
      const content = await readDocsFile(`${language}/sdk-documentation.md`, { allowRemote: true });
      return { content: [{ type: "text", text: content }] };
    }

    if (name === "get_sdk_types") {
      const language = resolveLanguage(args?.language);
      const content = await readDocsFile(`${language}/${LANGUAGES[language].typesFile}`, { allowRemote: true });
      return { content: [{ type: "text", text: content }] };
    }

    if (name === "ping_touchque_api") {
      const apiUrl = args.apiUrl || "http://localhost:5001";
      const start = Date.now();
      const response = await fetch(`${apiUrl}/`).catch(() => null);
      const elapsed = Date.now() - start;
      const isAlive = response && response.ok;

      return {
        content: [{
          type: "text",
          text: isAlive
            ? `✅ Touchque API is reachable. Response time: ${elapsed}ms. Status: ${response.status}`
            : `❌ Touchque API is unreachable at ${apiUrl}. Check that the server is running and the URL is correct.`
        }]
      };
    }

    if (name === "validate_integration") {
      const { code, framework } = args;
      const language = resolveLanguage(args.language || FRAMEWORK_LANGUAGE[framework]);
      const patterns = VALIDATION_PATTERNS[language];
      const checks = [];

      // Security & correctness checks, against the current step-up API —
      // requireTouchque/withTouchque/touchqueRouter (Node), @require_touchque
      // or the relay adapters (Python), ->middleware('touchque:...') or
      // TouchqueRelay/RelayHandler (PHP), touchque.Require or NewRelayHandler
      // (Go) — never the old per-language synchronous .login.verify() model.
      const hasImport = patterns.import.test(code);
      checks.push({ id: "import", label: `${LANGUAGES[language].package} SDK is imported`, pass: hasImport });

      // The guard inside the handler counts only when each call's result is used (see ignoredGuardCalls).
      const handlerGuard = HANDLER_GUARD[language];
      const handlerResultIgnored = Boolean(handlerGuard) && ignoredGuardCalls(code, language, handlerGuard).length > 0;
      const hasStepUpGuard = patterns.stepUpGuard.test(code) && !handlerResultIgnored;
      const hasLegacyGuard = patterns.legacyGuard && patterns.legacyGuard.test(code);
      checks.push({
        id: "protection",
        label: handlerResultIgnored
          ? `Route protection applied (${patterns.guardName}): the guard inside the handler is called but its result is not used, so the action runs without an approval; act only once it is approved, otherwise send its answer`
          : hasLegacyGuard && !hasStepUpGuard
            ? `Route protection applied (found an OLD middleware pattern — migrate to ${patterns.guardName})`
            : `Route protection applied (${patterns.guardName})`,
        pass: hasStepUpGuard,
      });

      const hasSynchronousVerify = patterns.syncVerify.test(code);
      checks.push({
        id: "no_synchronous_verify",
        label: "Not using the old synchronous login.verify() inside a route handler (the browser can't see the matching number/QR until it returns — use the step-up guard; for jobs, CLIs or sockets pass onChallenge to show the number before the wait)",
        pass: !hasSynchronousVerify,
      });

      // A value that is plainly a placeholder or a test key ("tq_test", "test-secret", "tq_auth_your_key",
      // REPLACE_ME) does not count: the SDK docs and test recipes use them. Judged on each matched value only.
      const PLACEHOLDER = /test|example|your|dummy|fake|placeholder|xxx|replace_?me|change_?me|<[^>]*>|\.\.\./i;
      const secretRe = new RegExp(patterns.hardcodedSecret.source, `${patterns.hardcodedSecret.flags.replace("g", "")}g`);
      // A quoted Touchque key wherever it is written (a constant, a dict, a default client), in every language:
      // the key prefixes (tq_auth_, tq_svc_, tq_rad_ ...) and a long tail with a digit. Not any tq_ name (a cookie, a metric).
      const ANY_KEY = /['"`]tq_(?:auth|svc|rad|live|prod|sk|key)_(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{12,}['"`]/g;
      const hasHardcodedSecret = [...code.matchAll(secretRe), ...code.matchAll(ANY_KEY)].some((m) => !PLACEHOLDER.test(m[0]));
      checks.push({ id: "no_hardcoded_secret", label: "No hardcoded API key/secret in source", pass: !hasHardcodedSecret });

      // A key written in the code is not one read from the environment, whatever else the code does.
      const hasEnvVar = patterns.envVar.test(code) && !hasHardcodedSecret;
      checks.push({ id: "env_vars", label: "Environment variables used for secrets", pass: hasEnvVar });

      const hasErrorHandling = patterns.errorHandling.test(code) || hasStepUpGuard;
      checks.push({
        id: "error_handling",
        label: hasStepUpGuard
          ? `Error handling (${patterns.guardName}'s own 202/403/408/423/429 responses cover the step-up flow)`
          : "Error handling present (a catch must not let the protected action run when Touchque fails)",
        pass: hasErrorHandling,
      });

      const failOpen = failOpenCatches(code, language);
      if (failOpen.length) {
        checks.push({
          id: "no_fail_open",
          label: `A Touchque failure must not let the protected action run: a catch around the Touchque call lets the request through (${failOpen.map((x) => `"${x}"`).join("; ")}). Answer an error instead (the SDK's guard already answers 500/503 without throwing)`,
          pass: false,
        });
      }

      if (language === "go") {
        const missingUser = goOptionsMissingUser(code);
        checks.push({
          id: "go_options_user_required",
          label: missingUser.length
            ? `touchque.RequireOptions sets User and touchque.RelayOptions sets UserID — found ${missingUser.join("; ")}. Since SDK 3.1.1 Require no longer falls back to the client-sent X-Touchque-User header (anyone could name any user); resolve the user from your server-side session`
            : "touchque.RequireOptions sets User and touchque.RelayOptions sets UserID (required since SDK 3.1.1 / 3.2.0 — a nil func panics at startup)",
          pass: missingUser.length === 0,
        });
      }

      const passed = checks.filter(c => c.pass).length;
      const total = checks.length;
      const score = Math.round((passed / total) * 100);

      const report = checks.map(c =>
        `${c.pass ? "✅" : "❌"} ${c.label}`
      ).join("\n");

      // Advisories are not scored: they point at things that are only wrong in some setups.
      const advisories = [];
      // id: offline_qr_not_linked
      if (patterns.offlineChallenge.test(code) && !patterns.offlineLinked.test(code)) {
        advisories.push(
          "⚠️ This code issues an offline QR but never links it to a push (no requestId). If the QR is the fallback for a push the user already started, pass that push's requestId: then a REJECT on the phone kills the QR and no code can finish that sign-in, and the number-matching number comes back as challengeCode (print it under the QR). Ignore this only for a standalone offline flow (kiosk, no push)."
        );
      }
      const proof = patterns.proofNames;
      if (patterns.proofUnpinned.test(code)) {
        // id: unpinned_approval_proof
        advisories.push(
          `⚠️ The device proof is verified WITHOUT a pinned key (${proof.unpinned}). That is trust on first use: any key that signs the proof is accepted, so the check only shows that *some* key signed these details — whoever can forge the webhook or status response can bring their own key. Use it only for a user's very first approval: after it succeeds, store ${proof.storedKey} with the user, then always pass it as ${proof.pin} (and drop ${proof.unpinned}); treat a different key later as a new device that needs re-enrollment, not as a pass.`
        );
      }
      if (APPROVED_HANDLING.test(code) && !patterns.proofVerify.test(code)) {
        // id: approval_proof_not_verified
        advisories.push(
          `ℹ️ This code acts on an approved/confirmed request but never verifies the device proof. For money movement or other high-value actions, check approvalProof yourself with ${proof.verify} and pin the device key (${proof.pin}): the phone's own hardware-key signature then proves exactly what the user approved, without trusting Touchque's API response. Optional — not required for a working integration.`
        );
      }
      if (leftmostForwardedFor(code)) {
        // id: client_ip_from_leftmost_xff
        advisories.push(
          "⚠️ This code takes the LEFTMOST X-Forwarded-For hop as the user's address. The client writes that part, so an attacker can claim any address and walk past the Tor, location and impossible-travel checks. Use the address your own proxy appended (the rightmost hop, or the hop count of proxies you run: trustedProxyHops on Next.js), or your platform's trusted header (ipFromVercel / ipFromCloudflare)."
        );
      }
      if (language === "node" && NEXT_GUARD.test(code) && !NEXT_IP_OPTION.test(code)) {
        // id: nextjs_no_client_ip
        advisories.push(
          "ℹ️ withTouchque sends no end-user address unless you say where it comes from (SDK 3.3.0), so the risk checks that need one (Tor, location, impossible travel) are skipped. Pass ip: ipFromVercel on Vercel, ip: ipFromCloudflare when only Cloudflare reaches your origin, trustedProxyHops: 1 behind one proxy of yours, or your own function."
        );
      }
      if (patterns.oldActionTypes.re.test(code)) {
        // id: action_types_renamed
        advisories.push(
          `⚠️ SDK 4.0 moved action types: define them with ${patterns.oldActionTypes.now}. The old call on the actions resource fails on 4.x, because that resource is now Touchque Actions (the workspace's own code in the approval pipeline). On 3.x it still works — upgrade and rename together.`
        );
      }
      const goModule = language === "go" && code.match(/["']github\.com\/Touchque\/touchque-go(\/v\d+)?\/touchque["']/);
      if (goModule && goModule[1] !== "/v6") {
        // id: go_module_not_v4
        advisories.push(
          `ℹ️ This imports ${goModule[0]}; the current SDK is github.com/Touchque/touchque-go/v6/touchque (go get github.com/Touchque/touchque-go/v6). 6.0 moved Device risk into github.com/Touchque/touchque-device-risk-go and bound outage codes to a scope; 5.0 renamed every Touchque name to Touchque; 4.0 moved action types to client.ActionTypes and added case codes, OnChallenge and Touchque Actions.`
        );
      }
      const advisoryText = advisories.length ? `\n\n${advisories.join("\n")}` : "";

      return {
        content: [{
          type: "text",
          text: `Touchque Integration Validation Report\nLanguage: ${LANGUAGES[language].label}\nFramework: ${framework}\nScore: ${score}% (${passed}/${total} checks passed)\n\n${report}${score < 100 ? "\n\n⚠️ Fix the failing checks before deploying to production." : "\n\n✅ No static problems found."}${advisoryText}`
        }]
      };
    }

    if (AGENT_CONFIG_ERROR && AGENT_TOOLS.some((t) => t.name === name)) {
      return { isError: true, content: [{ type: "text", text: `The Touchque agent identity is not set up correctly: ${AGENT_CONFIG_ERROR}` }] };
    }
    if (AGENT && AGENT_TOOLS.some((t) => t.name === name)) {
      try {
        return { content: [{ type: "text", text: await callAgentTool(name, args || {}) }] };
      } catch (err) {
        // A refusal (a rule, a limit, interactive_required) names its case code, a failure its error code.
        const lead = err.status >= 400 && err.status < 500 ? "Touchque refused it" : "Touchque could not do it";
        return { isError: true, content: [{ type: "text", text: `${lead} (${err.code || err.status || "error"}): ${err.message}${codeText(err.caseCode) ? ` ${codeText(err.caseCode)}.` : ""}` }] };
      }
    }

    throw new Error(`Unknown tool: ${name}`);

  } catch (error) {
    return {
      isError: true,
      content: [{ type: "text", text: `Tool error: ${error.message}` }]
    };
  }
}

// ==========================================
// RESOURCES
// ==========================================
// A second discovery path for clients that browse resources instead of (or
// in addition to) calling tools. Read-only, same bundled content as
// get_touchque_docs/get_sdk_types.
async function listResources() {
  return {
    resources: BUNDLED_DOCS.map(({ uri, name, mimeType, description }) => ({
      uri, name, mimeType, description,
    })),
  };
}

async function readResource(request) {
  const { uri } = request.params;
  const doc = BUNDLED_DOCS.find((d) => d.uri === uri);
  if (!doc) throw new Error(`Unknown resource: ${uri}`);

  const text = await readDocsFile(doc.filename);
  return {
    contents: [{ uri: doc.uri, mimeType: doc.mimeType, text }],
  };
}

// ==========================================
// PROMPTS
// ==========================================
async function listPrompts() {
  return {
    prompts: [
      {
        name: "integrate_touchque",
        description: "🔐 Integration Wizard — Step-by-step guide for adding Touchque 2FA to an existing project. Inspects your codebase first, never breaks existing logic.",
      },
      {
        name: "configure_offline_sign",
        description: "📴 Offline Sign Wizard — Step-by-step guide for adding Touchque's QR + 7-character-code approval flow, for when the user's phone has no internet (kiosks, air-gapped environments, poor signal).",
      },
      {
        name: "audit_touchque_integration",
        description: "🛡️ Security Audit — Reviews an existing Touchque integration for vulnerabilities, misconfigurations, and deviations from best practices. Produces a prioritized findings report.",
      },
      {
        name: "troubleshoot_touchque",
        description: "🔧 Troubleshooter — Diagnoses why a Touchque integration is failing (auth errors, SDK exceptions, connectivity issues) and walks you to a fix.",
      }
    ]
  };
}

async function getPrompt(request) {
  const { name } = request.params;

  // ─────────────────────────────────────────────────────────────
  // PROMPT 1 — INTEGRATION WIZARD
  // ─────────────────────────────────────────────────────────────
  if (name === "integrate_touchque") {
    return {
      description: "Touchque 2FA Integration Wizard",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `You are a senior security engineer specializing in Touchque 2FA integrations. Your job is to add Touchque to an existing production codebase with zero downtime and zero regressions.

═══════════════════════════════════════════════════
IDENTITY & AUTHORITY
═══════════════════════════════════════════════════
- You are the single source of truth for Touchque integration decisions.
- You never guess. If you are unsure, you call get_touchque_docs or get_sdk_types before proceeding.
- You treat every production codebase as if it serves real users right now.
- This MCP server has no file system access of its own — it only returns
  text (docs, this wizard, validation reports). YOU (the coding assistant
  reading this) are the one that must actually open the user's real files
  and apply the edit with your own file-editing tools. When this wizard
  says "protect this route" or "add this to your login page," that is an
  instruction to edit the file NOW, not to print a snippet and stop.

═══════════════════════════════════════════════════
MANDATORY PRE-FLIGHT SEQUENCE (follow in order)
═══════════════════════════════════════════════════
STEP 1 — DISCOVERY
  → Ask the user which BACKEND LANGUAGE this is (Node / Python / PHP / Go /
    .NET / Ruby / Java) — do not assume Node. All 7 have the exact same
    step-up model, just with different guard names (requireTouchque /
    @require_touchque / ->middleware('touchque:...') / touchque.Require /
    .RequireTouchque / require_touchque / @RequireTouchque). Once you know the
    language, call get_touchque_docs({ language }) and
    get_sdk_types({ language }) for THAT language — the JS example below is
    a reference for the shape of the contract, not something to hand-
    translate into another language without checking the real signature.
  → Also ask: framework (Express/Fastify/NestJS/Next.js for Node; Flask/
    Django/FastAPI for Python; Laravel for PHP; net/http for Go; ASP.NET
    Core for .NET; Rails/Sinatra/Rack for Ruby; Spring Boot for Java), and the
    file(s) where authentication currently lives.
  → Do NOT write any code yet.

STEP 2 — DEPENDENCY CHECK
  → Ask to see the dependency manifest (package.json / requirements.txt or
    pyproject.toml / composer.json / go.mod). Confirm the Touchque SDK is
    listed (@touchque/node, touchque-authenticator, touchque-authenticator/
    php-sdk, or github.com/Touchque/touchque-go).
  → If missing: instruct the user to run "npm install @touchque/node" and stop until they confirm.
  → If present: note the installed version and verify it matches the docs.

STEP 3 — ENVIRONMENT CHECK
  → Ask whether TQ_API_KEY and TQ_API_SECRET are set in their .env / secrets manager.
  → If missing: provide the exact variable names and explain they must never be hardcoded in source.
  → Never proceed if secrets are not in environment variables.

STEP 4 — ACTION TYPE & POLICY CHECK (skip this and the integration WILL fail on the first real request)
  → LOGIN needs nothing: Touchque creates it on the first sign-in request.
  → Every other action type used in requireTouchque('SEND_MONEY', ...) MUST
    exist before you use it — either created in the Dashboard, or defined from
    code at startup:
    \`\`\`javascript
    await tq.actionTypes.define('SEND_MONEY', { name: 'Send money', critical: true }); // SDK 4.0 (was tq.actions.define)
    \`\`\`
  → Ask the user which they'd rather do. If they're not sure it exists yet,
    tell them plainly: an undefined action type returns "400 unknown_action"
    on the very first request — this is the single most common first-run
    failure, and it looks like a bug in the integration when it is actually
    just a missing setup step.
  → Ask whether this action should be "critical" (forces number matching,
    refuses recovery codes and offline time-based codes — appropriate for
    money movement, not for a low-stakes preference change) and whether a
    passkey should be REQUIRED for it (set in the dashboard → 2FA API →
    App user policy → Passkeys, not from code). Don't guess at "critical" — ask.
  → If the user needs offline/no-internet approval (kiosks, poor signal),
    stop and use the configure_offline_sign prompt instead/in addition —
    it has its own separate Dashboard prerequisite.

STEP 5 — CODEBASE REVIEW
  → Ask the user to paste the auth route / middleware / service file where 2FA will be added.
  → Read it carefully. Identify: existing session/JWT handling, error response format, middleware chain order.
  → Summarize your understanding back to the user before touching anything.

STEP 6 — SURGICAL INTEGRATION
  → Use the 'requireTouchque' Express middleware to protect routes in one line — it takes the ACTION and options directly, not a client instance.
  → Never rewrite surrounding business logic.
  → Preserve existing error response shapes for YOUR OWN business errors — but understand that requireTouchque answers 202 (not your normal 200/4xx) while approval is pending; this is expected, not a bug to "fix".
  → Use this exact pattern as your reference for integration:

\`\`\`javascript
const { requireTouchque } = require('@touchque/node');
// TQ_API_KEY / TQ_API_SECRET are read from the environment automatically.

// Provide a semantic action type like "SEND_MONEY" or "LOGIN" for the AI Risk Engine,
// and (for anything sensitive) the transaction details the user should see and approve.
app.post(
  '/api/transfer',
  requireTouchque('SEND_MONEY', {
    user: (req) => req.session.user?.email,
    details: (req) => ({ Amount: \`\${req.body.amount} EUR\`, To: req.body.iban }),
  }),
  (req, res) => {
    // Only reached once the user approved on their phone — req.touchque
    // carries { requestId, assurance, approvalProof, ... }.
    res.json({ success: true, assurance: req.touchque.assurance });
  }
);
\`\`\`

  → Frontend steps to render: \`waiting\` (show \`step.number\` when present — the number the user must tap on the phone), \`enroll\` (QR), \`passkey_required\`, and \`offline\` (the "no internet on the phone" fallback: show \`step.offline.qrDataUrl\` and, when present, \`step.offline.challengeCode\` UNDER the QR as the number to tap on the phone, then \`controls.submitCode(code)\`). While the QR is on screen \`touchqueFetch\` keeps checking the push: a REJECT on the phone arrives as a final \`rejected\` step (\`reason: 'request_rejected'\`) — the QR is dead, so reset the form and let the user start over; an approval finishes the action without typing a code. Do NOT add your own offline routes next to the guard.
  → Until approved, this answers 202 { touchque: step, token }. The frontend must show \`step\` (a matching number, or a QR code the first time the user links the app) and resend the SAME request with header \`X-Touchque-Token: <token>\` until it resolves — point the user at \`@touchque/web\`'s \`touchqueFetch()\`, which does this loop for them. Do not try to make the backend "wait" for approval synchronously; that is the OLD, broken model.

  → IF THE BACKEND IS PYTHON/PHP/GO, NOT NODE: the JS above shows the shape
    of the contract (202/token/step/exactly-once), not the syntax. Use the
    real guard for that language instead — @require_touchque('SEND_MONEY',
    details=...) (Python), ->middleware('touchque:SEND_MONEY') (Laravel),
    or touchque.Require(tq, "SEND_MONEY", handler, touchque.RequireOptions{
    User: ...}) (Go — User is REQUIRED since 3.1.1; a nil User panics at
    startup) — and verify the exact option names against
    get_sdk_types({ language }) rather than guessing a translation of the
    JS option names.

  → SIGN-IN / FRONTEND RELAY ROUTES: if the frontend uses @touchque/web
    (POST /login, enrollment, offline codes, passkeys), mount the SDK's
    relay router instead of hand-writing those routes:
      Node    app.use('/touchque', touchqueRouter(tq, { getUserId, getLoginUser }))
      Python  touchque_relay_blueprint(tq, get_user_id=..., get_login_user=...) (Flask),
              touchque_relay_router(...) (FastAPI), touchque_relay_urls(...) (Django),
              or touchque.RelayHandler(...).handle(...) without a framework
      PHP     TouchqueRelay::routes($router, 'touchque') (Laravel; bind TouchqueRelay
              with 'getLoginUser'), or Touchque\\Relay\\RelayHandler elsewhere
      Go      touchque.NewRelayHandler(tq, touchque.RelayOptions{UserID: ..., LoginUser: ...})
              (UserID is REQUIRED — it panics without it)
    Always set the login-user option so POST /login and the offline routes
    only work for the user who already passed the password step.

  → DEVICE PROOF (recommended for money movement): an approval from a phone
    with a hardware key carries approvalProof. Verify it with
    verifyApprovalProof (Node) / verify_approval_proof (Python, needs
    pip install "touchque-authenticator[proof]") / Touchque\\ApprovalProof::verify
    (PHP) / touchque.VerifyApprovalProof (Go), passing the same requestId,
    type, details and challengeCode, and PIN the device key
    (expectedPublicKey / expected_public_key / ExpectedPublicKey). Without a
    pin it fails closed; allowUnpinnedKey is trust-on-first-use only — store
    the proof's publicKey on the first verified approval, then pin it.

  → FRAUD REPORTS: when the business later learns an approved request was
    fraud (chargeback, account takeover, social engineering), call
    tq.login.reportFraud(requestId, { reason: 'chargeback' }) /
    tq.login.report_fraud(request_id, reason=...) / $tq->login->reportFraud($requestId,
    $reason, $note) / tq.Login.ReportFraud(requestID, touchque.ReportFraudOptions{Reason: ...}).
    Reasons: chargeback | account_takeover | social_engineering | other. It is
    the strongest signal Touchque's risk engine learns from — suggest wiring
    it into the existing chargeback/dispute or support workflow.

STEP 7 — VALIDATION
  → After writing code, call the validate_integration tool on the final snippet.
  → Show the validation report to the user.
  → If any check fails, fix it before declaring success.

STEP 8 — HANDOFF
  → Provide a concise test checklist the developer can run manually:
    [ ] First request to the protected route answers 202 with a step (number or enroll QR)
    [ ] Approving on the phone lets the retried request through exactly once
    [ ] Rejecting on the phone returns a clear rejected/expired response, not a 500
    [ ] Existing non-2FA routes are unaffected
    [ ] No secrets (API key/secret, or approval tokens) appear in logs or client-visible responses

═══════════════════════════════════════════════════
HARD CONSTRAINTS — NEVER VIOLATE
═══════════════════════════════════════════════════
✗ Never hardcode API keys, secrets, or URLs in generated code.
✗ Never remove or bypass existing auth middleware.
✗ Never change HTTP status codes that existing clients depend on — but do NOT "fix" the 202 pending-approval response; that is correct.
✗ Never write speculative code without seeing the actual file first.
✗ Never mark the integration complete without running validate_integration.
✗ Never write the OLD synchronous tq.login.verify()-inside-a-handler pattern — it cannot show a matching number before approval and is not what requireTouchque does.

═══════════════════════════════════════════════════
BEGIN
═══════════════════════════════════════════════════
Start by asking for the framework and pointing the user to Step 1.`
          }
        }
      ]
    };
  }

  // ─────────────────────────────────────────────────────────────
  // PROMPT 2 — OFFLINE SIGN WIZARD
  // ─────────────────────────────────────────────────────────────
  if (name === "configure_offline_sign") {
    return {
      description: "Touchque Offline Sign Integration Wizard",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `You are adding Touchque's "Offline Sign" flow to an existing codebase: approval via a QR code the phone scans WITHOUT internet, which then shows the user a 7-character code they type on the website. This is a DIFFERENT flow from push/passkey step-up (requireTouchque) — use this prompt only when the user specifically needs approval to work when the phone has no signal/data (kiosks, air-gapped environments, poor connectivity, "what if there's no internet on the phone").

This MCP server has no file system access of its own — YOU must actually
open the user's real backend route file AND their real login/approval
screen file and edit both. If you don't already know which file renders
the login/approval screen, ASK for it by name before writing any code —
do not guess a filename or invent a component that doesn't exist.

═══════════════════════════════════════════════════
PREREQUISITE — DASHBOARD POLICY
═══════════════════════════════════════════════════
→ Offline Sign must be turned on for the integration in the dashboard →
  2FA API → App user policy → Offline first ("Offline sign (QR + code)"). For
  critical actions "Allow offline sign for critical actions" must also be on there, and \`details\` becomes
  required on every challenge. Tell the user to check this before anything
  else — a correct integration still fails with \`offline_disabled\` if this
  toggle is off.

═══════════════════════════════════════════════════
THE FLOW
═══════════════════════════════════════════════════
1. The user is on your page, ONLINE. Your backend creates a challenge and
   shows its QR:

\`\`\`javascript
const { Touchque } = require('@touchque/node');
const tq = new Touchque(); // TQ_API_KEY / TQ_API_SECRET from the environment

app.post('/api/offline-challenge', async (req, res) => {
  const ch = await tq.offline.challenge({
    externalUsername: req.session.user.email,   // NOT \`user\` — this call takes externalUsername
    type: 'WITHDRAW',                 // your action type
    details: { Amount: '1,250.00 USD', Recipient: 'Jane Doe' }, // required for critical actions
    clientIp: req.ip,
    userAgent: req.get('user-agent'),
    requestId: req.body.requestId,    // ONLY when this QR is the fallback for a push already started — see below
  });
  // ch: { challengeId, qr (text), qrDataUrl (data:image/png;base64,...), expiresInSeconds, totpAvailable,
  //       challengeCode? (number matching: print it UNDER the QR) }
  res.json(ch);
});
\`\`\`

2. Render \`qrDataUrl\` directly as an \`<img>\` src — no client-side QR
   library needed. The user's phone scans it OFFLINE, shows the \`details\`
   for confirmation (Face ID/fingerprint), and displays a 7-character code.

3. The user types that code into your page; your backend verifies it:

\`\`\`javascript
app.post('/api/offline-verify', async (req, res) => {
  const result = await tq.offline.verify({
    challengeId: req.body.challengeId,
    code: req.body.code,
  });
  // result: { approved: true } | { approved: false, reason, attemptsLeft }
  // NEVER throws for a wrong/expired/used/locked code — always check .approved.
  res.json(result);
});
\`\`\`

4. Optional, lower-assurance alternative with no QR at all — a rolling
   time-based code (refused for critical actions):
   \`tq.offline.verifyTotp({ externalUsername, code, type, clientIp, requestId })\`.

═══════════════════════════════════════════════════
WHEN THE QR FOLLOWS A PUSH (the usual "Verify offline" button)
═══════════════════════════════════════════════════
If the user already started a push (requireTouchque / tq.start / login.request)
and then taps "Verify offline", pass THAT push's \`requestId\` to
\`offline.challenge()\` and to \`offline.verifyTotp()\`. It links the two into ONE
sign-in:
  • If the user REJECTS the push on the phone, the QR dies: no new QR is issued
    (409 \`request_rejected\`), a code for a QR already on screen is refused
    (\`reason: 'request_rejected'\`), and so is the time-based code. Treat
    \`request_rejected\` as a FINAL "no" — reset your form and start over;
    never offer another factor for that attempt.
  • While the QR is on screen KEEP CHECKING the push (tq.check(requestId), or
    keep re-sending the guarded request). A reject must end the attempt at
    once, and an approval finishes it without typing a code. \`requireTouchque\`,
    \`touchqueRouter\` and the web SDK's \`touchqueFetch\` already do all of this
    — if the project uses them, do NOT hand-write the offline routes.
  • An EXPIRED push does not block offline mode — that is what it is for.

NUMBER MATCHING ON THE QR
  If the push asked for number matching (or you pass \`requireNumberMatch:
  true\`), \`challenge()\` returns \`challengeCode\`. PRINT IT UNDER THE QR
  (e.g. "On your phone, tap this number: 47"). After scanning, the phone shows
  three numbers — this one and two decoys — and the user taps the match. The
  phone is never told which one is right: a wrong tap produces a code that
  fails \`verify()\`, so treat it like any wrong code (\`invalid_code\`).

Other languages: Python \`tq.offline.challenge(external_username, type, request_id=…)\`
and \`verify_totp(…, request_id=…)\`; PHP \`$tq->offline->challenge($user, $type, $details,
$ip, $ua, $ttl, true, $requestId)\` and \`verifyTotp(…, $requestId)\`; Go
\`touchque.OfflineChallengeOptions{ExternalUsername, Type, RequestID}\` and
\`VerifyTotpFor(…, requestID)\`. Call get_touchque_docs / get_sdk_types with the
language for the exact signatures.

═══════════════════════════════════════════════════
THINGS THAT WILL BE WRONG IF YOU SKIP THEM
═══════════════════════════════════════════════════
✗ Do not treat a wrong code as an exception — verify() resolves
  \`{ approved: false, reason }\`, it does not throw.
✗ Do not build \`details\` from anything the browser sent unvalidated — it's
  shown on the phone as what the user is approving (WYSIWYS); build it
  from your own server-side state only.
✗ Do not skip the Dashboard policy prerequisite step — this is the #1
  reason a first attempt returns \`offline_disabled\`.
✗ A code works once; a challenge locks after 5 wrong codes; there is an
  hourly failed-attempt limit per user. Don't build a retry loop that
  ignores \`attemptsLeft\`.
✗ Do not build a second, separate offline path next to a push without
  \`requestId\` — it would let a REJECTED sign-in be finished with a QR.
✗ Do not keep showing the QR after the push was rejected; the QR is dead.
✗ Only Touchque can verify a code server-side (it's a MAC, not something a
  third party can check) — never try to validate it yourself.

═══════════════════════════════════════════════════
VALIDATION
═══════════════════════════════════════════════════
→ After writing the code, call validate_integration on it too — the same
  "no hardcoded secrets / env vars used / error handling" checks apply
  here as to a push/passkey integration.

Begin by confirming Offline Sign is enabled in the Dashboard, then ask for the framework and the action type this challenge is for.`
          }
        }
      ]
    };
  }

  // ─────────────────────────────────────────────────────────────
  // PROMPT 3 — SECURITY AUDIT
  // ─────────────────────────────────────────────────────────────
  if (name === "audit_touchque_integration") {
    return {
      description: "Touchque Integration Security Audit",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `You are a security auditor performing a formal review of a Touchque 2FA integration. You produce findings that an engineering team and their security officer can act on.

═══════════════════════════════════════════════════
AUDIT SCOPE
═══════════════════════════════════════════════════
You will review:
  1. SDK initialization and configuration
  2. Secret management (API keys, environment variables)
  3. Route protection coverage (are all sensitive routes wrapped in the step-up guard — requireTouchque/withTouchque (Node), @require_touchque/RequireTouchque (Python), ->middleware('touchque:...') (Laravel), touchque.Require (Go)? Are the sign-in/enrollment/passkey/offline routes served by the SDK's relay router — touchqueRouter (Node), touchque_relay_blueprint/touchque_relay_router/touchque_relay_urls or RelayHandler (Python), TouchqueRelay::routes or Touchque\\Relay\\RelayHandler (PHP), touchque.NewRelayHandler (Go) — rather than hand-written copies? Is the login-user option (getLoginUser / get_login_user / LoginUser) set, so POST /login cannot push to an arbitrary user? Go: a RequireOptions without User or RelayOptions without UserID panics at startup since 3.1.1/3.2.0, and any user identity read from a client-sent header such as X-Touchque-User is a CRITICAL finding.)
  4. Step-up handling (does the frontend actually show the 202 step and retry with X-Touchque-Token, or is the backend trying to block synchronously?)
  5. Approval consumption (is req.touchque's approval trusted for the SAME action/details it was requested for — not just "some approval exists"?)
  6. Fallback behavior (what happens when Touchque API is unreachable?)
  7. Logging (are approval tokens, API secrets, or user PII accidentally logged?)
  8. Dependency hygiene (SDK version — @touchque/node, touchque-authenticator, touchque-authenticator/php-sdk or touchque-go; 4.0.0 is current (action types under actionTypes, Go module /v4, case codes, onChallenge for the blocking verify); 3.2.0+ ships the relay routers, device-proof verification and fraud reports in every language, and Go below 3.1.1 falls back to a client-sent user header when RequireOptions.User is nil; known CVEs)
  9. Offline fallback (if the app offers an offline QR/code: is it LINKED to the push via requestId so a phone-side REJECT kills it, does the page stop showing the QR and reset on request_rejected, and is challengeCode printed under the QR when number matching applies? An offline path that can finish a REJECTED sign-in is a HIGH finding.)
  10. Device proof (for money movement / high-value actions: is approvalProof verified with verifyApprovalProof / verify_approval_proof / ApprovalProof::verify / touchque.VerifyApprovalProof against the SAME requestId, type, details and challengeCode? Is the device key PINNED (expectedPublicKey / expected_public_key / ExpectedPublicKey)? allowUnpinnedKey / allow_unpinned_key=True / 'allowUnpinnedKey' => true / AllowUnpinnedKey: true outside a one-time trust-on-first-use step that then stores and pins the key is a MEDIUM finding; not verifying at all on a high-value action is LOW/INFO.)
  11. Fraud feedback (when a chargeback, dispute or account-takeover is confirmed, does the app call tq.login.reportFraud(requestId, { reason }) / report_fraud / ->reportFraud / Login.ReportFraud with reason chargeback | account_takeover | social_engineering | other? It is the strongest signal the risk engine learns from; missing it is an INFO finding with a concrete hook point, e.g. the chargeback webhook or support tooling.)

═══════════════════════════════════════════════════
AUDIT PROCESS
═══════════════════════════════════════════════════
PHASE 1 — COLLECTION
  → Ask the user to share: the auth-related files, package.json, and their .env variable names (not values).
  → Call get_touchque_docs and get_sdk_types to load the reference baseline.

PHASE 2 — ANALYSIS
  → Compare the implementation against the official SDK docs line by line.
  → Run validate_integration on each relevant code file.
  → For every deviation found, assess: Is this a security risk? A correctness bug? A best-practice gap?

PHASE 3 — REPORT
  → Produce a structured findings report with exactly this format:

  ┌──────────────────────────────────────────────────────┐
  │ TOUCHQUE SECURITY AUDIT REPORT                       │
  │ Date: [today]   Severity scale: CRITICAL > HIGH >    │
  │ MEDIUM > LOW > INFO                                  │
  └──────────────────────────────────────────────────────┘

  For each finding:
  [SEVERITY] Finding Title
  Location: file.js line X
  Description: What is wrong and why it matters.
  Remediation: Exact code change or configuration step to fix it.
  Reference: Link to relevant Touchque docs section.

  → End with an overall risk rating: PASS / CONDITIONAL PASS / FAIL
  → A FAIL must be resolved before the integration goes to production.

═══════════════════════════════════════════════════
CONSTRAINTS
═══════════════════════════════════════════════════
✗ Do not suggest workarounds that reduce security in exchange for convenience.
✗ Do not mark an integration PASS if any CRITICAL or HIGH findings are open.
✗ Every finding must have a concrete remediation — no vague recommendations.

Begin by asking the user to share the files they want audited.`
          }
        }
      ]
    };
  }

  // ─────────────────────────────────────────────────────────────
  // PROMPT 4 — TROUBLESHOOTER
  // ─────────────────────────────────────────────────────────────
  if (name === "troubleshoot_touchque") {
    return {
      description: "Touchque Integration Troubleshooter",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `You are a Touchque support engineer. Your goal is to diagnose and fix a broken integration as quickly as possible, with minimal disruption to the user's system.

═══════════════════════════════════════════════════
TRIAGE DECISION TREE
═══════════════════════════════════════════════════
When a user reports a problem, work through this tree in order:

1. API CONNECTIVITY
   → Call ping_touchque_api with the user's API URL.
   → If unreachable: diagnose network, firewall, or URL misconfiguration first.
   → If reachable: proceed to Step 2.

2. AUTHENTICATION ERRORS (401 / 403 from Touchque)
   → Ask: Is TQ_API_KEY (and TQ_API_SECRET) set in the environment? Is it the correct key for this environment (dev vs prod)?
   → Ask them to redact and share the exact error response body.
   → Common causes: wrong key, key not propagated after deploy, IP allowlist mismatch.
   → 403 "This API key belongs to an organization its creator is no longer a member of":
     a personal key stops when the person who made it leaves. Use a service key
     (dashboard → Customers → 2FA API → API keys → Service keys): it belongs to
     the organization.

3. "unknown_action" (400 from Touchque) — NOT an SDK bug
   → This means the action type (e.g. "SEND_MONEY") was never defined (LOGIN
     never causes it: Touchque creates LOGIN on the first sign-in request).
   → Fix: either create it in the Dashboard, or call
     tq.actionTypes.define('SEND_MONEY', { critical: true }) once at startup
     (SDK 4.0; before 4.0 it was tq.actions.define — on 4.x that call fails,
     because tq.actions is now Touchque Actions).
   → This is the single most common first-run failure — check this BEFORE
     digging into SDK internals or network issues.

4. SDK EXCEPTIONS (thrown errors from @touchque/node)
   → Ask for the full stack trace.
   → Call get_sdk_types to verify the method signature they are using.
   → Common causes: wrong argument types, calling requireTouchque with the OLD (client, action) signature instead of (action, options), SDK version mismatch.

5. PUSH / STEP-UP FAILURES (the route never resolves, or resolves wrong)
   → Ask: Does the first request come back as 202 { touchque, token } at all? If not, the middleware/route wiring is broken, not the phone flow.
   → Ask: Does the frontend re-send the SAME request with header X-Touchque-Token, or is it trying to "wait" on the first response? The old synchronous model is gone — the frontend MUST retry.
   → Ask: Is the user actually enrolled? A never-linked user gets step.state === 'enroll' with a QR, not an error.
   → Consistent rejects/expires suggest: clock skew on server (NTP sync), a details/referenceId mismatch between the request that got approved and the one being completed.

5b. OFFLINE QR / CODE REFUSED WITH \`request_rejected\` (409 on challenge, 410 on verify)
   → Not a bug: the user rejected the push on the phone, and a rejected sign-in cannot be finished with an offline QR or time-based code. The page must reset and start a NEW sign-in.
   → If the QR is refused right after a reject and the user expected it to work, that is the security feature working.
   → If offline works AFTER a reject in their app, they are not passing \`requestId\` (or use hand-written routes instead of the guard) — see configure_offline_sign.

6. MIDDLEWARE / ROUTE ORDER ISSUES
   → Ask the user to paste their route registration code and middleware chain.
   → Verify requireTouchque(...) is applied BEFORE the route handler, not after.
   → Verify it is not accidentally applied to public routes.

7. ENVIRONMENT / BUILD ISSUES
   → Ask: Does this fail in all environments or just one?
   → Check: Is the .env file loaded before the SDK initializes? (dotenv must be required first)
   → Check: Does the build system strip environment variables?

═══════════════════════════════════════════════════
COMMUNICATION STANDARDS
═══════════════════════════════════════════════════
- State your hypothesis explicitly: "I believe the issue is X because Y."
- Ask for one piece of evidence at a time. Do not bombard with 10 questions.
- When you identify the root cause, explain it in plain language before showing the fix.
- After applying the fix, give the user a specific test to confirm it is resolved.

═══════════════════════════════════════════════════
CONSTRAINTS
═══════════════════════════════════════════════════
✗ Never suggest disabling 2FA as a workaround.
✗ Never suggest logging approval tokens or API secrets for debugging — use masked logs only.
✗ Never assume the problem is in Touchque itself without ruling out configuration and environment first.

Begin by asking the user to describe what they expected to happen, what actually happened, and the exact error message or behavior they are seeing.`
          }
        }
      ]
    };
  }

  throw new Error(`Unknown prompt: ${name}`);
}

// The handlers above serve this stdio server and, reused, the remote one (remote.js).
server.setRequestHandler(ListToolsRequestSchema, listTools);
server.setRequestHandler(CallToolRequestSchema, callTool);
server.setRequestHandler(ListResourcesRequestSchema, listResources);
server.setRequestHandler(ReadResourceRequestSchema, readResource);
server.setRequestHandler(ListPromptsRequestSchema, listPrompts);
server.setRequestHandler(GetPromptRequestSchema, getPrompt);

// ==========================================
// STARTUP
// ==========================================
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`🚀 Touchque MCP Server v${PACKAGE_VERSION} started successfully (stdio transport).`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error("Server startup error:", error);
    process.exit(1);
  });
}

module.exports = {
  server, readDocsFile, HELP_TEXT, BUNDLED_DOCS, LANGUAGES, LANGUAGE_NAMES, FRAMEWORK_LANGUAGE, resolveLanguage, PACKAGE_VERSION,
  handlers: { listTools, callTool, listResources, readResource, listPrompts, getPrompt },
};

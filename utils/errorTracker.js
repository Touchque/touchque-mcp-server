'use strict';
// utils/errorTracker.js: Touchque's own error tracking, the client side.
//
// Every error gets an event code where it happens: 9 characters, shown
// 7K2-P9Q-XMA (stored 7K2P9QXMA), the same form for Touchque's own errors and
// for an organisation's. Whose error it is (Touchque itself or which
// organisation) and in which product it happened go on the event, not in the
// code. A code Touchque shows a person for a situation it handled (a sign-in
// request that cannot be used) is an event of its own too (reference()).
// The code is made here, so the person sees it at once; the event (the error,
// the HTTP request around it, who made it, the steps the request took) is
// masked and sent in batches to the collector (touchque-sso-backend/errors/),
// which runs apart from the product databases. Nothing here ever waits for the
// collector or throws into the caller.
//
// This file is byte-identical in touchque-sso-backend, touchque-authenticator-
// backend, touchque-dashboard-backend and touchque-mcp-server: change it in
// all four (utils/errorTracker.sync.test.js compares the hash).

const crypto = require('crypto');
const os = require('os');
const { AsyncLocalStorage } = require('async_hooks');

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// A stored event code (7K2P9QXMA) and how it is shown (7K2-P9Q-XMA).
const CODE_RE = /^[A-HJ-NP-Z2-9]{9}$/;
const SHOWN_RE = /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/;
// The older form, still read: stored TQ7K2P9QXM or OR7K2P9QXM, shown
// TQ-7K2P-9QXM or OR-7K2P-9QXM, and 7K2P-9QXM for TQ7K2P9QXM.
const LEGACY_RE = /^(TQ|OR)[A-HJ-NP-Z2-9]{8}$/;
const LEGACY_SHOWN_RE = /^(TQ|OR)-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
const LEGACY_BARE_RE = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/;
// A support request's reference (1A2B-3C4D) is 8 hex digits, never an event code.
const HEX_BODY_RE = /^[A-F2-9]{8}$/;
const CASE_CODE_RE = /^[A-HJ-NP-Z2-9]{3}-?[A-HJ-NP-Z2-9]{3}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const PRODUCT_RE = /^[a-z0-9][a-z0-9_]{1,39}$/;

const MAX_QUEUE = 500;
const BATCH = 50;
const FLUSH_MS = 2000;
const MAX_BACKOFF_MS = 60000;
const GIVE_UP_MS = 15 * 60 * 1000;
const MAX_EVENT_BYTES = 64 * 1024;
const MAX_STRING = 2000;
const MAX_BODY_STRING = 16 * 1024;
const MAX_RESPONSE_BYTES = 4096;
const MAX_DEPTH = 6;
const MAX_ITEMS = 50;
const MAX_STEPS = 40;
const PER_FINGERPRINT_PER_MINUTE = 30;
const SCOPES_PER_FINGERPRINT = 10;
const ENRICH_MS = 2000;
const TICKET_TTL_SEC = 12 * 60 * 60;

const als = new AsyncLocalStorage();
const nativeFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;

const cfg = {
  service: 'unknown',
  release: process.env.TQ_RELEASE || process.env.TQ_IMAGE_TAG || null,
  url: process.env.ERRORS_URL || null,
  secret: process.env.ERRORS_INGEST_SECRET || null,
  env: process.env.NODE_ENV || 'development',
  // resolveOwner(req) may say 'touchque' for a request made in an
  // organisation's name that is Touchque's own (its platform key); an event
  // that names an organisation or workspace is otherwise that organisation's.
  // resolveProduct(req), or product, names the product the error happened in
  // (sso, two_factor_api, touchque_login, device_risk, ...). enrich(events),
  // awaited before a batch is sent, may add what the request did not know.
  resolveOwner: null,
  resolveProduct: null,
  product: null,
  enrich: null,
  resolveActor: null,
  routeOf: null,
  log: null,
};

// ---------------------------------------------------------------- codes

function randomChars(n) {
  let out = '';
  for (let i = 0; i < n; i += 1) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

/** A fresh stored code: 9 characters of the alphabet (7K2P9QXMA). */
function newCode() {
  return randomChars(9);
}

/**
 * A stored code as shown: 7K2P9QXMA → 7K2-P9Q-XMA; an older TQ7K2P9QXM →
 * TQ-7K2P-9QXM, OR7K2P9QXM → OR-7K2P-9QXM, as they were given out; else null.
 */
function formatCode(code) {
  if (typeof code !== 'string') return null;
  if (CODE_RE.test(code)) return `${code.slice(0, 3)}-${code.slice(3, 6)}-${code.slice(6)}`;
  if (LEGACY_RE.test(code)) return `${code.slice(0, 2)}-${code.slice(2, 6)}-${code.slice(6)}`;
  return null;
}

/**
 * What someone typed or pasted → the stored code, or null. Case, spaces and
 * dashes do not matter: " 7k2 p9q xma ", "7K2P9QXMA" and "7K2-P9Q-XMA" give
 * 7K2P9QXMA. The older forms still resolve: TQ-7K2P-9QXM (or TQ7K2P9QXM) →
 * TQ7K2P9QXM, OR-7K2P-9QXM → OR7K2P9QXM (0R read as OR), and 7K2P-9QXM,
 * written with its dash and not all hex digits (1A2B-3C4D is a support
 * request's reference), → TQ7K2P9QXM. Use readCode for a value a server or a
 * program sent, where a word must not pass for a code.
 */
function parseCode(input) {
  if (typeof input !== 'string' || input.length > 40) return null;
  let text = input.trim().toUpperCase().replace(/[\s-]+/g, '-');
  if (text.startsWith('0R')) text = `OR${text.slice(2)}`;
  const code = text.replace(/-/g, '');
  if (CODE_RE.test(code)) return code;
  if (code.length === 10) return LEGACY_RE.test(code) ? code : null;
  if (LEGACY_BARE_RE.test(text) && !HEX_BODY_RE.test(code)) return `TQ${code}`;
  return null;
}

/**
 * A shown code in a field a program filled (an answer's caseCode) → the
 * stored code, or null. Only the exact shown forms count: 7K2-P9Q-XMA, and
 * the older TQ-7K2P-9QXM, OR-7K2P-9QXM, TQ7K2P9QXM and OR7K2P9QXM; never a
 * word ("UNHANDLED" has 9 letters of the alphabet) or a case code (K7P-2QX).
 */
function readCode(value) {
  if (typeof value !== 'string') return null;
  if (LEGACY_RE.test(value)) return value;
  if (SHOWN_RE.test(value) || LEGACY_SHOWN_RE.test(value)) return value.replace(/-/g, '');
  return null;
}

// ---------------------------------------------------------------- masking

// Field names never kept (lower-case, without - _ or spaces): the same rules
// as the request log snapshot (utils/requestSnapshot.js in the authenticator).
const SECRET_WORD = /(accountnumber|accountno|cardnumber|password|passwd|passphrase|passcode|secret|token|apikey|privatekey|signingkey|masterkey|encryptionkey|credential|signature|cookie|authorization|seed|assertion|attestation|hmac|otp|recoverycode|backupcode|clientdatajson|authenticatordata|userhandle|samlresponse|samlrequest|relaystate|magiclink|resetlink|invitelink|sessionid|nationalid)/;
const SECRET_END = /(code|codes|key|keys|pin|challenge|response|proof|nonce|sid|jwt|verifier|grant|sealed|magic|dpop|cvv|cvc|iban|ssn|tckn|tcno|rawid|sig|pass|pwd|link|ticket|invitation|invite|devicerisk)$/;
const PLAIN_CODE = /^(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|P\d{4}|[A-Z]{2,3}|[a-z]{2,3}(?:-[A-Z]{2})?|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)$/;
const CODE_LIKE = /(code|codes|response)$/;
// Keys whose value is a case or event code stay readable (codeValue).
const CASE_FIELD = /^(casecode|errorcode|code)$/;
const PHONE_NAME = /(phone|phonenumber|mobile|msisdn|tel|telephone|gsm|cell)$/;

const HEADER_KEEP = new Set(['user-agent', 'origin', 'referer', 'content-type', 'content-length', 'accept', 'accept-language',
  'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'x-real-ip', 'x-request-id', 'sec-ch-ua', 'sec-ch-ua-mobile',
  'sec-ch-ua-platform', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest', 'host']);
const HEADER_DROP = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-csrf-token|x-xsrf-token)$|signature|nonce|token|secret|session|key|auth/;

const BEARER = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g;
const TQ_KEY = /\btq_[A-Za-z0-9_]{8,}/g;
const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const QUERY_SECRET = /([?&#](?:[A-Za-z0-9_.-]*?(?:token|secret|password|passwd|code|key|sig|signature|ticket|assertion|otp|session)[A-Za-z0-9_.-]*)=)[^&#\s"']+/gi;
const LONG_OPAQUE = /\b[A-Za-z0-9+_-]{40,}={0,2}/g;
const PHONE = /(\+)(\d)[\d\s().-]{7,}(\d{2})\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g;
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;
const TCKN = /\b[1-9]\d{10}\b/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

const MASK = '[masked]';

function normName(key) {
  return String(key).toLowerCase().replace(/[-_\s]/g, '');
}

/**
 * Whether a casecode / errorcode / code value is a code people read out, kept
 * readable: an error name (server_error) under any of the three keys, and under
 * casecode and errorcode also an event code in any form or a case code
 * (K7P-2QX). Anything else under a key named just "code" stays masked:
 * one-time, pairing and recovery codes can look like event codes.
 */
function codeValue(norm, value) {
  if (PLAIN_CODE.test(value)) return true;
  if (norm === 'code') return false;
  const upper = value.toUpperCase();
  return Boolean(readCode(upper)) || LEGACY_BARE_RE.test(upper) || CASE_CODE_RE.test(upper);
}

function secretName(key, value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') return false;
  const norm = normName(key);
  if (CASE_FIELD.test(norm) && typeof value === 'string' && codeValue(norm, value)) return false;
  if (!SECRET_WORD.test(norm) && !SECRET_END.test(norm)) return false;
  if (CODE_LIKE.test(norm) && !SECRET_WORD.test(norm)) {
    if (typeof value === 'number') return !(Number.isInteger(value) && value >= 100 && value <= 599);
    if (typeof value === 'string' && PLAIN_CODE.test(value)) return false;
  }
  return true;
}

function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

function validTckn(d) {
  const n = d.split('').map(Number);
  const odd = n[0] + n[2] + n[4] + n[6] + n[8];
  const even = n[1] + n[3] + n[5] + n[7];
  const d10 = (((odd * 7) - even) % 10 + 10) % 10;
  const d11 = n.slice(0, 10).reduce((a, b) => a + b, 0) % 10;
  return d10 === n[9] && d11 === n[10];
}

function wellFormed(text) {
  return String(text).replace(LONE_SURROGATE, '�').replace(/\u0000/g, '�');
}

function cut(text, max) {
  const value = String(text);
  if (value.length <= max) return wellFormed(value);
  let end = max;
  const c = value.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1;
  return `${wellFormed(value.slice(0, end))}…`;
}

/**
 * One string as the tracker may keep it: tokens, keys and secret query values
 * masked; phone numbers, IBANs, card numbers and Turkish ID numbers masked;
 * e-mail addresses kept. `stack: true` keeps long path-like runs (a stack).
 */
function maskString(value, max = MAX_STRING, { stack = false } = {}) {
  let text = String(value);
  text = text.replace(PEM, MASK).replace(BEARER, (_m, kind) => `${kind} ${MASK}`).replace(JWT, MASK).replace(TQ_KEY, MASK)
    .replace(QUERY_SECRET, (_m, head) => `${head}${MASK}`);
  if (!stack) text = text.replace(LONG_OPAQUE, MASK);
  text = text
    .replace(PHONE, (m, plus, first, last) => {
      const digits = m.replace(/\D/g, '');
      return digits.length < 9 || digits.length > 15 ? m : `${plus}${first}${'•'.repeat(Math.max(3, digits.length - 3))}${last}`;
    })
    .replace(IBAN, (m) => { const c = m.replace(/ /g, ''); return `${c.slice(0, 4)}${'•'.repeat(Math.max(3, c.length - 8))}${c.slice(-4)}`; })
    .replace(CARD, (m) => { const d = m.replace(/\D/g, ''); return d.length < 13 || d.length > 19 || !luhn(d) ? m : `${'•'.repeat(d.length - 4)}${d.slice(-4)}`; })
    .replace(TCKN, (m) => (validTckn(m) ? `${m.slice(0, 2)}•••••••${m.slice(-2)}` : m));
  return cut(text, max);
}

/** A JSON-like value with secret fields masked and its size bounded. */
function maskValue(value, { depth = 0, key = null, maxString = MAX_STRING } = {}) {
  if (value === null || value === undefined) return value;
  if (key !== null && secretName(key, value)) return MASK;
  if (key !== null && PHONE_NAME.test(normName(key)) && (typeof value === 'string' || typeof value === 'number')) {
    const s = String(value);
    return s.length > 4 ? `${s.slice(0, 3)}${'•'.repeat(Math.max(3, s.length - 5))}${s.slice(-2)}` : MASK;
  }
  if (typeof value === 'string') return maskString(value, maxString);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return { _binary: true, bytes: value.length };
  if (depth >= MAX_DEPTH) return '[depth]';
  if (Array.isArray(value)) {
    const out = value.slice(0, MAX_ITEMS).map((v) => maskValue(v, { depth: depth + 1, maxString }));
    if (value.length > MAX_ITEMS) out.push(`[+${value.length - MAX_ITEMS} more]`);
    return out;
  }
  if (typeof value === 'object') {
    const out = {};
    let n = 0;
    for (const [k, v] of Object.entries(value)) {
      if (n >= MAX_ITEMS) { out['…'] = `[+${Object.keys(value).length - MAX_ITEMS} more]`; break; }
      if (typeof v === 'function') continue;
      out[cut(k, 100)] = maskValue(v, { depth: depth + 1, key: k, maxString });
      n += 1;
    }
    return out;
  }
  return cut(String(value), 100);
}

function maskHeaders(headers) {
  const out = {};
  if (!headers || typeof headers !== 'object') return out;
  for (const [rawName, raw] of Object.entries(headers)) {
    const name = String(rawName).toLowerCase();
    const keep = HEADER_KEEP.has(name) || (name.startsWith('x-') && !HEADER_DROP.test(name));
    if (!keep || HEADER_DROP.test(name) && !HEADER_KEEP.has(name)) continue;
    const value = Array.isArray(raw) ? raw.join(', ') : raw;
    if (value === undefined) continue;
    out[name] = maskString(value, 500);
  }
  return out;
}

function maskBody(body, contentType) {
  if (body === undefined || body === null) return undefined;
  if (Buffer.isBuffer(body)) return { _binary: true, bytes: body.length };
  if (/multipart\/|octet-stream|image\/|audio\/|video\//i.test(contentType || '')) return { _binary: true };
  if (typeof body === 'string') return maskString(body, MAX_BODY_STRING);
  if (typeof body === 'object' && Object.keys(body).length === 0) return undefined;
  return maskValue(body, { maxString: MAX_BODY_STRING });
}

function maskSmall(value, maxBytes) {
  const masked = maskValue(value);
  try {
    const text = JSON.stringify(masked);
    if (text && text.length > maxBytes) return { _truncated: true, text: cut(text, maxBytes) };
  } catch { return undefined; }
  return masked;
}

// ---------------------------------------------------------------- fingerprint

function frames(stack) {
  if (typeof stack !== 'string') return [];
  const out = [];
  for (const line of stack.split('\n').slice(1)) {
    const m = /^\s*at (?:(.+?) \()?(.+?):\d+:\d+\)?\s*$/.exec(line);
    if (!m) continue;
    const file = m[2];
    if (/node_modules|^node:|internal\//.test(file)) continue;
    const base = file.split(/[\\/]/).pop();
    out.push(`${base}:${(m[1] || '?').replace(/^async /, '')}`);
    if (out.length === 5) break;
  }
  return out;
}

function fingerprintOf(service, type, route, stack, message) {
  const f = frames(stack);
  const tail = f.length ? f.join('>') : String(message || '').replace(/\d+/g, '#').slice(0, 200);
  return crypto.createHash('sha256').update(`${service}|${type}|${route || ''}|${tail}`).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------- request context

/**
 * Express middleware: the request id (a valid incoming X-Request-Id or a new
 * rq_…), the X-Request-Id answer header, the start time, and a context the
 * automatic steps (database queries, outgoing calls) are written into. Mount it
 * after the body parsers.
 */
function requestId() {
  return function tqRequestId(req, res, next) {
    const incoming = req.headers && req.headers['x-request-id'];
    const id = typeof incoming === 'string' && REQUEST_ID_RE.test(incoming) ? incoming : `rq_${randomChars(16).toLowerCase()}`;
    req.id = id;
    req._tqStart = Date.now();
    const ctx = { req, steps: [] };
    req._tq = ctx;
    try { res.setHeader('X-Request-Id', id); } catch { /* headers already sent */ }
    als.run(ctx, next);
  };
}

function currentRequest() {
  const ctx = als.getStore();
  return ctx ? ctx.req : null;
}

function addStep(ctx, label, startedAt, ok) {
  if (!ctx) return;
  ctx.steps.push({ at: new Date(startedAt).toISOString(), label: cut(label, 160), ms: Date.now() - startedAt, ok: ok !== false });
  if (ctx.steps.length > MAX_STEPS) ctx.steps.shift();
}

/** A step of the current request, written by the code itself. */
function step(label, data) {
  const ctx = als.getStore();
  if (!ctx) return;
  addStep(ctx, data ? `${label} ${maskString(JSON.stringify(maskValue(data)), 120)}` : label, Date.now(), true);
}

/** Every Prisma query of a request becomes a step (model.action and time; never the arguments). */
function prismaSteps(prisma) {
  if (!prisma || typeof prisma.$use !== 'function' || prisma.__tqSteps) return prisma;
  prisma.$use(async (params, next) => {
    const ctx = als.getStore();
    if (!ctx) return next(params);
    const started = Date.now();
    const label = `db ${params.model || 'raw'}.${params.action}`;
    try {
      const result = await next(params);
      addStep(ctx, label, started, true);
      return result;
    } catch (err) {
      addStep(ctx, `${label} failed`, started, false);
      throw err;
    }
  });
  Object.defineProperty(prisma, '__tqSteps', { value: true });
  return prisma;
}

function urlLabel(method, url) {
  try {
    const u = new URL(String(url));
    return `http ${String(method || 'GET').toUpperCase()} ${u.host}${maskString(u.pathname, 100)}`;
  } catch {
    return `http ${String(method || 'GET').toUpperCase()} ?`;
  }
}

/** Every outgoing fetch of a request becomes a step (method, host, path, status, time). */
function wrapFetch() {
  if (typeof globalThis.fetch !== 'function' || globalThis.fetch.__tq) return;
  const original = globalThis.fetch;
  const wrapped = async function tqFetch(input, init) {
    const ctx = als.getStore();
    if (!ctx) return original(input, init);
    const started = Date.now();
    const method = (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';
    const label = urlLabel(method, typeof input === 'object' && input && input.url ? input.url : input);
    try {
      const res = await original(input, init);
      addStep(ctx, `${label} ${res.status}`, started, res.ok);
      return res;
    } catch (err) {
      addStep(ctx, `${label} failed`, started, false);
      throw err;
    }
  };
  wrapped.__tq = true;
  globalThis.fetch = wrapped;
}

/** Every call of an axios instance becomes a step. */
function axiosSteps(instance) {
  if (!instance || !instance.interceptors || instance.__tqSteps) return instance;
  instance.interceptors.request.use((config) => { config.__tqStart = Date.now(); return config; });
  const done = (config, status, ok) => {
    const ctx = als.getStore();
    if (!ctx || !config) return;
    let url = config.url || '';
    try { url = new URL(url, config.baseURL || undefined).toString(); } catch { /* relative */ }
    addStep(ctx, `${urlLabel(config.method, url)} ${status}`, config.__tqStart || Date.now(), ok);
  };
  instance.interceptors.response.use(
    (res) => { done(res.config, res.status, true); return res; },
    (err) => { done(err && err.config, (err && err.response && err.response.status) || 'failed', false); return Promise.reject(err); },
  );
  Object.defineProperty(instance, '__tqSteps', { value: true });
  return instance;
}

// ---------------------------------------------------------------- events

function safe(fn, fallback = null) {
  try { const v = fn(); return v === undefined ? fallback : v; } catch { return fallback; }
}

function defaultRoute(req) {
  if (req.route && req.route.path) return `${req.baseUrl || ''}${req.route.path}`;
  const p = String(req.originalUrl || req.url || '').split('?')[0];
  return p.replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}(?=\/|$)/gi, '/:id').replace(/\/\d+(?=\/|$)/g, '/:n')
    .replace(/\/[A-Za-z0-9_-]{20,}(?=\/|$)/g, '/:id');
}

function requestPart(req) {
  const headers = req.headers || {};
  const full = String(req.originalUrl || req.url || '');
  const [rawPath] = full.split('?');
  return {
    id: req.id || null,
    method: req.method || null,
    route: cut(safe(() => (cfg.routeOf ? cfg.routeOf(req) : null)) || defaultRoute(req), 200),
    path: maskString(rawPath, 500),
    query: req.query && Object.keys(req.query).length ? maskValue(req.query) : undefined,
    headers: maskHeaders(headers),
    body: maskBody(req.body, headers['content-type']),
    bodyBytes: Number(headers['content-length']) || undefined,
    ip: req.ip || (req.socket && req.socket.remoteAddress) || null,
    userAgent: headers['user-agent'] ? cut(headers['user-agent'], 400) : null,
    origin: headers.origin ? cut(headers.origin, 200) : null,
    referer: headers.referer ? maskString(headers.referer, 500) : null,
    lang: headers['accept-language'] ? cut(headers['accept-language'], 100) : null,
    durationMs: req._tqStart ? Date.now() - req._tqStart : undefined,
  };
}

function errorPart(err, extra) {
  const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : safe(() => JSON.stringify(err), 'Unknown error'));
  const cause = [];
  let c = e.cause;
  while (c && cause.length < 3) {
    cause.push({ type: (c && c.name) || typeof c, message: maskString((c && c.message) || String(c), 500) });
    c = c && c.cause;
  }
  const status = Number(extra.status || e.status || e.statusCode) || undefined;
  const errCode = extra.errorCode || (typeof e.code === 'string' || typeof e.code === 'number' ? String(e.code) : undefined);
  return {
    type: cut(e.name || (e.constructor && e.constructor.name) || 'Error', 100),
    message: maskString(e.message || '', MAX_STRING),
    stack: e.stack ? maskString(e.stack, 8000, { stack: true }) : undefined,
    cause: cause.length ? cause : undefined,
    status,
    code: errCode ? cut(errCode, 100) : undefined,
  };
}

function shrink(event) {
  let text = JSON.stringify(event);
  if (text.length <= MAX_EVENT_BYTES) return event;
  const drop = [['request', 'body'], ['response', 'body'], ['steps'], ['request', 'query'], ['error', 'stack']];
  for (const p of drop) {
    if (p.length === 1) delete event[p[0]]; else if (event[p[0]]) delete event[p[0]][p[1]];
    event.truncated = true;
    text = JSON.stringify(event);
    if (text.length <= MAX_EVENT_BYTES) return event;
  }
  return { v: 1, code: event.code, owner: event.owner, product: event.product, service: event.service, kind: event.kind, severity: event.severity,
    occurredAt: event.occurredAt, fingerprint: event.fingerprint, error: { type: event.error.type, message: cut(event.error.message, 500) },
    actor: event.actor, truncated: true };
}

const recent = new Map();
// At most PER_FINGERPRINT_PER_MINUTE events of one fingerprint a minute leave
// this process for each organisation or workspace the event names when it is
// captured (and as many for events that name none), so one organisation's
// burst does not drop another's. Past SCOPES_PER_FINGERPRINT organisations of
// one fingerprint in a minute, the next ones count with the events that name
// none, so requests naming made-up organisations cannot multiply the
// allowance. The rest still get a code, and the first event of the next
// minute says how many were left out.
function throttled(fingerprint, actor) {
  const minute = Math.floor(Date.now() / 60000);
  let scope = (actor && (actor.orgId || actor.workspaceId)) || '-';
  if (scope !== '-') {
    const own = recent.get(`${fingerprint}|${scope}`);
    if (!own || own.minute !== minute) {
      const tally = recent.get(`${fingerprint}#`);
      const count = tally && tally.minute === minute ? tally.count + 1 : 1;
      recent.set(`${fingerprint}#`, { minute, count });
      if (count > SCOPES_PER_FINGERPRINT) scope = '-';
    }
  }
  const key = `${fingerprint}|${scope}`;
  let entry = recent.get(key);
  if (!entry || entry.minute !== minute) {
    const carried = entry ? entry.suppressed : 0;
    if (recent.size >= 5000) recent.clear();
    entry = { minute, count: 1, suppressed: 0 };
    recent.set(key, entry);
    return { drop: false, suppressed: carried };
  }
  entry.count += 1;
  if (entry.count > PER_FINGERPRINT_PER_MINUTE) { entry.suppressed += 1; return { drop: true, suppressed: 0 }; }
  return { drop: false, suppressed: 0 };
}

/** 'touchque' when the caller or resolveOwner says so; the collector decides the rest. */
function ownerOf(given, r) {
  const owner = given !== undefined ? given : (r && cfg.resolveOwner ? safe(() => cfg.resolveOwner(r), null) : null);
  return owner === 'touchque' || owner === 'org' ? owner : undefined;
}

function productOf(given, r) {
  const product = given || (r && cfg.resolveProduct ? safe(() => cfg.resolveProduct(r), null) : null) || cfg.product;
  return typeof product === 'string' && PRODUCT_RE.test(product) ? product : undefined;
}

/**
 * Records an error and returns its shown code (7K2-P9Q-XMA). Never throws.
 * extra: { status, errorCode, severity: 'error'|'fatal'|'warning', kind, owner,
 *          product, responseBody, actor, data }
 */
function capture(err, req, extra = {}) {
  let code = null;
  try {
    const ctx = als.getStore();
    const r = req || (ctx && ctx.req) || null;
    const severity = extra.severity || 'error';
    if (r && r._tqCode && (r._tqSeverity !== 'warning' || severity === 'warning')) return formatCode(r._tqCode);
    code = newCode();
    if (r) { r._tqCode = code; r._tqSeverity = severity; }
    const error = errorPart(err, extra);
    const request = r ? requestPart(r) : undefined;
    const fingerprint = fingerprintOf(cfg.service, error.type, request && request.route, error.stack, error.message);
    const actor = extra.actor || (r && cfg.resolveActor ? safe(() => cfg.resolveActor(r)) : null) || undefined;
    const gate = throttled(fingerprint, actor);
    if (gate.drop) return formatCode(code);
    const steps = (r && r._tq && r._tq.steps) || (ctx && ctx.steps) || [];
    const event = shrink({
      v: 1,
      code,
      owner: ownerOf(extra.owner, r),
      product: productOf(extra.product, r),
      service: cfg.service,
      release: cfg.release,
      host: os.hostname(),
      env: cfg.env,
      kind: extra.kind || (severity === 'fatal' ? 'crash' : 'server'),
      severity,
      occurredAt: new Date().toISOString(),
      fingerprint,
      error,
      request,
      response: extra.responseBody !== undefined || extra.status ? { status: extra.status || error.status, body: extra.responseBody !== undefined ? maskSmall(extra.responseBody, MAX_RESPONSE_BYTES) : undefined } : undefined,
      actor,
      steps: steps.length ? steps.slice(-MAX_STEPS) : undefined,
      data: extra.data ? maskValue(extra.data) : undefined,
      suppressed: gate.suppressed || undefined,
    });
    enqueue(event);
  } catch (e) {
    try { if (cfg.log) cfg.log('errorTracker: capture failed', e && e.message); } catch { /* never throw */ }
  }
  return formatCode(code || newCode());
}

/**
 * A code Touchque shows a person for a situation it handled without an error
 * of its own (a sign-in request that cannot be used, a refusal no customer
 * organisation can look up): kept as a 'reference' event, Touchque's own
 * unless it names an organisation, so support finds it on the Errors page. Always a new code; the request keeps
 * any error code it has for its 5xx answer. The request goes without its body
 * (sign-in bodies hold addresses and secrets): what happened is in `data`.
 * Returns the shown code (7K2-P9Q-XMA). Never throws.
 * what: { type, message, errorCode, status, data, actor, owner, product }
 */
function reference(req, what = {}) {
  const code = newCode();
  try {
    const ctx = als.getStore();
    const r = req || (ctx && ctx.req) || null;
    const error = {
      type: cut(typeof what.type === 'string' && what.type ? what.type : 'Reference', 100),
      message: maskString(typeof what.message === 'string' ? what.message : '', MAX_STRING),
      status: Number(what.status) || undefined,
      code: what.errorCode ? cut(String(what.errorCode), 100) : undefined,
    };
    const request = r ? { ...requestPart(r), body: undefined, bodyBytes: undefined } : undefined;
    const fingerprint = fingerprintOf(cfg.service, error.type, request && request.route, null, error.code || error.message);
    const actor = what.actor || (r && cfg.resolveActor ? safe(() => cfg.resolveActor(r)) : null) || undefined;
    const gate = throttled(fingerprint, actor);
    if (gate.drop) return formatCode(code);
    const steps = (r && r._tq && r._tq.steps) || (ctx && ctx.steps) || [];
    enqueue(shrink({
      v: 1,
      code,
      owner: ownerOf(what.owner, r),
      product: productOf(what.product, r),
      service: cfg.service,
      release: cfg.release,
      host: os.hostname(),
      env: cfg.env,
      kind: 'reference',
      severity: 'warning',
      occurredAt: new Date().toISOString(),
      fingerprint,
      error,
      request,
      response: error.status ? { status: error.status } : undefined,
      actor,
      steps: steps.length ? steps.slice(-MAX_STEPS) : undefined,
      data: what.data ? maskValue(what.data) : undefined,
      suppressed: gate.suppressed || undefined,
    }));
  } catch (e) {
    try { if (cfg.log) cfg.log('errorTracker: reference failed', e && e.message); } catch { /* never throw */ }
  }
  return formatCode(code);
}

/**
 * Express middleware, mounted before the routes: any answer with status 500 or
 * more gets a code (caseCode) and the request id in its JSON body. An answer
 * the error handler already captured reuses that code; a controller's own
 * res.status(500).json(...) is captured here with the body it sent.
 */
function answer500() {
  return function tqAnswer500(req, res, next) {
    const json = res.json.bind(res);
    res.json = function tqJson(body) {
      try {
        if (res.statusCode >= 500 && body && typeof body === 'object' && !Array.isArray(body)) {
          let next = body;
          if (!body.caseCode) {
            const code = req._tqCode && req._tqSeverity !== 'warning'
              ? formatCode(req._tqCode)
              : capture(answeredError(body, res.statusCode), req, { status: res.statusCode, responseBody: body, errorCode: typeof body.error === 'string' ? body.error : undefined });
            next = { ...next, caseCode: code };
          }
          if (!next.requestId && req.id) next = { ...next, requestId: req.id };
          return json(next);
        }
      } catch { /* answer as asked */ }
      return json(body);
    };
    next();
  };
}

function answeredError(body, status) {
  const message = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : `HTTP ${status}`;
  const err = new Error(message);
  err.name = 'AnsweredWith5xx';
  return err;
}

/** Called by the logger for logger.error(…, err): a handled error, kept as a warning. */
function noteLogged(args) {
  try {
    const err = Array.isArray(args) ? args.find((a) => a instanceof Error) : null;
    if (!err || err.__tqNoted) return;
    Object.defineProperty(err, '__tqNoted', { value: true });
    const msg = args.find((a) => typeof a === 'string');
    capture(err, null, { severity: 'warning', data: msg ? { log: cut(msg, 300) } : undefined });
  } catch { /* never throw */ }
}

/** uncaughtException / unhandledRejection: a fatal event, also written to stdout at once. */
function installProcessHooks() {
  if (process.__tqHooks) return;
  Object.defineProperty(process, '__tqHooks', { value: true });
  const onFatal = (kind) => (reason) => {
    try {
      const err = reason instanceof Error ? reason : new Error(String(reason));
      // The process's own handlers log it next: that is not a second event.
      if (!err.__tqNoted) Object.defineProperty(err, '__tqNoted', { value: true });
      const code = capture(err, null, { severity: 'fatal', kind: 'crash', data: { kind } });
      const last = queue.length ? queue[queue.length - 1].event : null;
      if (last) process.stdout.write(`${JSON.stringify({ tq_error_event: last })}\n`);
      flush().catch(() => {});
      return code;
    } catch { return null; }
  };
  process.on('uncaughtException', onFatal('uncaughtException'));
  process.on('unhandledRejection', onFatal('unhandledRejection'));
}

// ---------------------------------------------------------------- sending

const queue = [];
let timer = null;
let sending = false;
let backoff = 0;
let refusedWarnedAt = 0;
const REFUSED_WARN_MS = 10 * 60 * 1000;

function spill(event) {
  try { process.stdout.write(`${JSON.stringify({ tq_error_event: event })}\n`); } catch { /* nothing left */ }
}

/**
 * The collector refused a batch (a 4xx: a bad signature, a clock too far off,
 * a body too large). Sending it again would not help, so its events go to
 * this process's log instead, and a warning says why at most every 10 minutes.
 */
function refused(res, batch) {
  for (const b of batch) spill(b.event);
  if (cfg.env === 'test' || Date.now() - refusedWarnedAt < REFUSED_WARN_MS) return;
  refusedWarnedAt = Date.now();
  res.text().then((text) => {
    const said = safe(() => JSON.parse(text).error, null) || String(text || '').slice(0, 100);
    console.warn(`errorTracker: the collector refused ${batch.length} event(s): ${res.status}${said ? ` ${said}` : ''}; they were written to this log`);
  }).catch(() => {});
}

function enqueue(event) {
  if (!cfg.url || !cfg.secret) {
    if (cfg.log && cfg.env !== 'test') cfg.log(`errorTracker: ${formatCode(event.code)} ${event.error && event.error.type}: ${event.error && event.error.message}`);
    return;
  }
  queue.push({ event, at: Date.now() });
  while (queue.length > MAX_QUEUE) spill(queue.shift().event);
  if (queue.length >= BATCH) flush().catch(() => {}); else schedule();
}

function schedule() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; flush().catch(() => {}); }, backoff || FLUSH_MS);
  if (timer.unref) timer.unref();
}

function sign(secret, method, pathWithQuery, rawBody, t = Math.floor(Date.now() / 1000)) {
  const s = crypto.createHmac('sha256', secret).update(`${t}.${String(method).toUpperCase()} ${pathWithQuery}.${rawBody || ''}`).digest('hex');
  return `t=${t},s=${s}`;
}

function verifySignature(secret, header, method, pathWithQuery, rawBody, skewSec = 300) {
  if (!secret || typeof header !== 'string') return false;
  const m = /^t=(\d{1,12}),s=([0-9a-f]{64})$/.exec(header.trim());
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(Math.floor(Date.now() / 1000) - t) > skewSec) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${String(method).toUpperCase()} ${pathWithQuery}.${rawBody || ''}`).digest();
  const got = Buffer.from(m[2], 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** A signed call to the collector (also used by the read routes in SSO and dash-be). */
async function collectorFetch(method, pathWithQuery, body, { timeoutMs = 5000 } = {}) {
  if (!cfg.url || !cfg.secret || !nativeFetch) { const e = new Error('error collector not configured'); e.code = 'errors_unconfigured'; throw e; }
  const raw = body === undefined ? '' : JSON.stringify(body);
  const res = await nativeFetch(`${cfg.url.replace(/\/$/, '')}${pathWithQuery}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-tq-errors-sig': sign(cfg.secret, method, pathWithQuery, raw) },
    body: raw || undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  return res;
}

/** Lets the service add to a batch (enrich) for at most ENRICH_MS; never fails the send. */
async function enriched(events) {
  if (!cfg.enrich) return;
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(() => cfg.enrich(events)),
      new Promise((resolve) => { timer = setTimeout(resolve, ENRICH_MS); if (timer.unref) timer.unref(); }),
    ]);
  } catch (e) {
    try { if (cfg.log) cfg.log('errorTracker: enrich failed', e && e.message); } catch { /* never throw */ }
  } finally {
    clearTimeout(timer);
  }
}

async function flush() {
  if (sending || !queue.length || !cfg.url || !cfg.secret) return;
  sending = true;
  const batch = queue.splice(0, BATCH);
  try {
    await enriched(batch.map((b) => b.event));
    const res = await collectorFetch('POST', '/v1/ingest', { events: batch.map((b) => b.event) });
    if (!res.ok && res.status >= 500) throw new Error(`collector answered ${res.status}`);
    if (!res.ok) refused(res, batch);
    backoff = 0;
  } catch {
    const now = Date.now();
    const keep = [];
    for (const b of batch) { if (now - b.at >= GIVE_UP_MS) spill(b.event); else keep.push(b); }
    queue.unshift(...keep);
    while (queue.length > MAX_QUEUE) spill(queue.shift().event);
    backoff = Math.min(MAX_BACKOFF_MS, backoff ? backoff * 2 : 1000);
  } finally {
    sending = false;
    if (queue.length) schedule();
  }
}

// ---------------------------------------------------------------- browser tickets

function ticketKey(secret) {
  return crypto.createHmac('sha256', secret).update('browser-ticket').digest();
}

/** A short-lived ticket naming who a browser's error events belong to. */
function issueTicket({ userId = null, orgId = null, workspaceId = null, role = null } = {}, ttlSec = TICKET_TTL_SEC) {
  if (!cfg.secret) return null;
  const payload = Buffer.from(JSON.stringify({ u: userId, o: orgId, w: workspaceId, r: role, exp: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url');
  const mac = crypto.createHmac('sha256', ticketKey(cfg.secret)).update(payload).digest('base64url');
  return { ticket: `v1.${payload}.${mac}`, expiresIn: ttlSec };
}

function verifyTicket(ticket, secret = cfg.secret) {
  if (!secret || typeof ticket !== 'string' || ticket.length > 2000) return null;
  const parts = ticket.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const want = crypto.createHmac('sha256', ticketKey(secret)).update(parts[1]).digest();
  const got = Buffer.from(parts[2], 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  const data = safe(() => JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')));
  if (!data || typeof data.exp !== 'number' || data.exp < Math.floor(Date.now() / 1000)) return null;
  return { userId: data.u || null, orgId: data.o || null, workspaceId: data.w || null, role: data.r || null };
}

// ---------------------------------------------------------------- setup

function configure(options = {}) {
  for (const k of ['service', 'release', 'url', 'secret', 'env', 'resolveOwner', 'resolveProduct', 'product', 'enrich', 'resolveActor', 'routeOf', 'log']) {
    if (options[k] !== undefined) cfg[k] = options[k];
  }
  return module.exports;
}

function _reset() {
  queue.length = 0;
  recent.clear();
  backoff = 0;
  if (timer) { clearTimeout(timer); timer = null; }
}

module.exports = {
  ALPHABET, CODE_RE, configure, newCode, formatCode, parseCode, readCode,
  requestId, answer500, capture, reference, step, prismaSteps, wrapFetch, axiosSteps, noteLogged, installProcessHooks, currentRequest,
  flush, collectorFetch, sign, verifySignature, issueTicket, verifyTicket,
  maskString, maskValue, maskHeaders, maskBody, fingerprintOf, frames,
  _internals: { queue, cfg, als, secretName, validTckn, shrink, _reset },
};

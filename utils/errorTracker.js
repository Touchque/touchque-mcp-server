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
// An event names an account only as resolveActor (or the caller) gives it;
// it never carries a session hash, and no Device risk request id or visitor
// id stays in any text it keeps. A request that sets req.tqNoBody (a
// device-check report, or another service's /internal call carrying an
// organisation's data) is sent without its body and its query, and with the
// route Express matched in place of its path.
//
// A request keeps the last Error given to console.error, to the logger or to
// logged() while it runs: when it then answers 500 or more, that error is
// filed under the request's code with its own stack, its causes and the place
// that answered, instead of a stand-in pointing at the answer.
//
// A burst of one error sends at most PER_FINGERPRINT_PER_MINUTE events a
// minute for each organisation or workspace. The codes of the rest still
// open: they go to the collector in one small 'stubs' event per error,
// organisation or workspace, and minute, soon after that minute ends (and at
// once on flush(), before the process stops).
//
// This file is byte-identical in touchque-sso-backend, touchque-authenticator-
// backend, touchque-dashboard-backend and touchque-mcp-server: change it in
// all four (utils/errorTracker.sync.test.js compares the hash).

const crypto = require('crypto');
const os = require('os');
const { AsyncLocalStorage } = require('async_hooks');
const { isNativeError } = require('util').types;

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
// A warning logged while a request runs waits this long at most for the
// answer, so a 500 that follows can take it over under the same code.
const HOLD_MS = 15000;
const MAX_CAUSES = 3;
const CAUSE_STACK = 2000;
// The codes a burst left without an event go out as one 'stubs' event per
// fingerprint, organisation or workspace, and minute: at most MAX_STUB_CODES
// codes listed in one (past them only the count), at most MAX_STUBS stubs and
// MAX_HELD_CODES codes held at once, and a stub leaves STUB_GRACE_MS after its
// minute is over. The same numbers as the engine's tracker.
const MAX_STUB_CODES = 1000;
const MAX_STUBS = 1000;
const MAX_HELD_CODES = 20000;
const STUB_GRACE_MS = 2000;
// One batch to the collector stays under its 512 KB body limit.
const MAX_BATCH_BYTES = 480 * 1024;
// flush() sends batch after batch for at most this long.
const FLUSH_ALL_MS = 4000;

const als = new AsyncLocalStorage();
const nativeFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null;

/**
 * The collector's address and keys, from the environment:
 *   ERRORS_URL                                the collector
 *   ERRORS_WRITE_KEY_ID + ERRORS_WRITE_KEY    this sender's key for POST /v1/ingest, named in x-tq-errors-key
 *   ERRORS_READ_KEY_ID + ERRORS_READ_KEY      the key for every other call (collectorFetch: reads and changes)
 *   ERRORS_TICKET_SECRET                      signs and checks browser tickets
 *   ERRORS_INGEST_SECRET                      the shared secret: signs, without a key header, what has no key
 *                                             of its own set (both id and secret), and the tickets without
 *                                             ERRORS_TICKET_SECRET
 */
function envKeys(env = process.env) {
  return {
    url: env.ERRORS_URL || null,
    secret: env.ERRORS_INGEST_SECRET || null,
    writeKeyId: env.ERRORS_WRITE_KEY_ID || null,
    writeKey: env.ERRORS_WRITE_KEY || null,
    readKeyId: env.ERRORS_READ_KEY_ID || null,
    readKey: env.ERRORS_READ_KEY || null,
    ticketSecret: env.ERRORS_TICKET_SECRET || null,
  };
}

const cfg = {
  service: 'unknown',
  release: process.env.TQ_RELEASE || process.env.TQ_IMAGE_TAG || null,
  ...envKeys(),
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

/**
 * The machine an event comes from: TQ_HOST_NAME (the VM's name, which a
 * container's own hostname does not say), else this host's name.
 */
function hostName() {
  return (String(process.env.TQ_HOST_NAME || '').trim() || os.hostname()).slice(0, 100);
}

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
const SECRET_WORD = /(accountnumber|accountno|cardnumber|password|passwd|passphrase|passcode|secret|token|apikey|privatekey|signingkey|masterkey|encryptionkey|credential|signature|cookie|authorization|seed|assertion|attestation|hmac|otp|recoverycode|backupcode|clientdatajson|authenticatordata|userhandle|samlresponse|samlrequest|relaystate|magiclink|resetlink|invitelink|sessionid|nationalid|biometrics|clientsignals|deviceriskrequestid|touchquerequestid|devicefingerprint)/;
const SECRET_END = /(code|codes|key|keys|pin|challenge|response|proof|nonce|sid|jwt|verifier|grant|sealed|magic|dpop|cvv|cvc|iban|ssn|tckn|tcno|rawid|sig|pass|pwd|link|ticket|invitation|invite|devicerisk|hash)$/;
const PLAIN_CODE = /^(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|P\d{4}|[A-Z]{2,3}|[a-z]{2,3}(?:-[A-Z]{2})?|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)$/;
const CODE_LIKE = /(code|codes|response)$/;
// Keys whose value is a case or event code stay readable (codeValue).
const CASE_FIELD = /^(casecode|errorcode|warningcode|code)$/;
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
// A Device risk request id (dre_ and 22 base64url characters; a page's form
// field adds a dot and 18 characters of how the pointer moved, then a dot and
// 17 of how the page was typed into) and a visitor id (tqv_ and 20): shorter
// than LONG_OPAQUE, so masked by this rule wherever they are written, a cut
// one too. The browser tracker (errors/errorTracker.js) has the same rule.
const DEVICE_RISK_ID = /(?<![A-Za-z0-9_-])(?:dre_[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+){0,2}|tqv_[A-Za-z0-9_-]{4,})/g;
const PHONE = /(\+)(\d)[\d\s().-]{7,}(\d{2})\b/g;
// A Turkish mobile number written without '+': 0532 123 45 67, 05321234567,
// 532-123-45-67, (0532) 123 45 67, 90 532…, 0090 532…; never part of a longer
// run of digits or letters (an id, a time, a version, an event code).
const PHONE_LOCAL = /(?<![\w.+])(?:00[ .-]?)?(?:90[ .-]?)?(?:\(0?5\d{2}\)|0?[ .-]?5\d{2})[ .-]?\d{3}[ .-]?\d{2}[ .-]?\d{2}(?!\w)/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g;
const CARD = /\b\d(?:[ -]?\d){12,18}\b/g;
const TCKN = /\b[1-9]\d{10}\b/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@]+):([^\s/@]+)@/gi;
// Password hashes in the crypt format ($2b$…, $argon2id$…) and hex digests.
const CRYPT_HASH = /\$(?:2[abxy]?|argon2(?:id|i|d)|scrypt|pbkdf2[\w-]*|[156])\$[^\s"'`;)}\]]{8,}/g;
const HEX_DIGEST = /(?<![\w.-])[0-9a-fA-F]{32,}(?!\w)/g;
// In a stack a hex run next to a / is a path, kept.
const HEX_DIGEST_STACK = /(?<![\w./\\-])[0-9a-fA-F]{32,}(?![\w/\\])/g;
// key: value, key=value and "key": "value" written inside a text.
const PAIR_KEY = /(?<![\w$\-/\\])(["'`]?)([A-Za-z_$][\w$-]{0,60})\1[ \t]*(?:=>|[:=])[ \t]*/g;
// A one-time, recovery or backup code written after its name in a sentence
// ("OTP 482913 expired", "kodunuz: 482913"): masked when it has a digit or is
// written in groups (ABCDE-FGHJK).
const SECRET_PHRASE = /(?<![A-Za-z0-9ğüşıöçĞÜŞİÖÇ])(otp|totp|one[- ]time (?:pass)?code|one[- ]time password|(?:recovery|backup|verification|security|sms|2fa|login|sign[- ]in) codes?|pin(?: code)?|passcode|kodunuz|(?:doğrulama|onay|giriş|kurtarma|yedek) kodu?|tek kullanımlık (?:şifre|kod)|şifre(?:niz|si)?|parola(?:nız|sı)?)(\s*[:=]\s*|\s+(?:is\s+|was\s+)?)(["'`]?)([A-Za-z0-9][A-Za-z0-9-]{3,63})\3(?![A-Za-z0-9])/gi;
// Postgres naming the values of a key: Key (phone)=(05321234567) already exists.
const PG_KEY = /\bKey \(([^()]{1,200})\)=\(((?:[^()]|\([^()]*\)){0,500})\)/g;
// A Node error code (ECONNRESET, EAI_AGAIN) under a key named code.
const NODE_CODE = /^E[A-Z]{2,}(?:_[A-Z]+)*$/;
// Prisma's "Invalid `prisma.user.create()` invocation" message echoes the
// call's arguments (an OTP, a recovery code, an address): only the call, where
// it was made and the reason are kept.
const PRISMA_CALL = /(?:Invalid|It occurred in the) `[^`\n]{1,200}` invocation/g;
const STACK_FRAME = /\n {4}at \S/;
const FRAME_START = /(?:^|\n) {4}at \S/;
const CONTEXT_LINE = /^\s*(?:→\s*)?\d+(?:\s|$)/;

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
 * A Prisma invocation message cut to the call, where it was made and the
 * reason: "Invalid `prisma.user.create()` invocation in /app/x.js:5:19:
 * Unique constraint failed on the fields: (`email`)". The source lines and
 * arguments Prisma echoes in between are dropped; a stack's frames after the
 * message stay.
 */
function trimPrisma(text) {
  if (text.indexOf(' invocation') === -1) return text;
  PRISMA_CALL.lastIndex = 0;
  let out = '';
  let from = 0;
  let m;
  for (let n = 0; n < 5 && (m = PRISMA_CALL.exec(text)); n += 1) {
    const headEnd = m.index + m[0].length;
    const framesAt = text.slice(headEnd).search(STACK_FRAME);
    const end = framesAt === -1 ? text.length : headEnd + framesAt;
    const lines = text.slice(headEnd, end).split('\n');
    let where = '';
    let first = 1;
    if (/^ in\s*$/.test(lines[0]) && lines.length > 1 && /:\d+(?::\d+)?\s*$/.test(lines[1])) {
      where = ` in ${lines[1].trim()}`;
      first = 2;
    } else if (!/^(?: in|:)?\s*$/.test(lines[0])) {
      lines[0] = lines[0].replace(/^:\s*/, '');
      first = 0;
    }
    // Skipped: the source lines around the call (numbered, the call's line
    // marked →) and the arguments, which run from the call's line or a line
    // opening with { or [ to the next empty line.
    const reason = [];
    let dump = false;
    for (const line of lines.slice(first)) {
      const t = line.trim();
      if (!t) { dump = false; continue; }
      if (dump) continue;
      if (CONTEXT_LINE.test(line)) { if (t[0] === '→') dump = true; continue; }
      if (t[0] === '{' || t[0] === '[') { dump = true; continue; }
      if (/^[\s{}[\]()+~?,;-]*$/.test(t)) continue;
      reason.push(t);
    }
    const before = text.slice(from, m.index);
    const said = reason.slice(0, 8).join(' ');
    out += `${from === 0 && !before.trim() ? '' : before}${m[0]}${where}${said ? `: ${said.slice(0, 1000)}` : ''}`;
    from = end;
    PRISMA_CALL.lastIndex = end;
  }
  return from ? out + text.slice(from) : text;
}

/** Where a value written after a key in a text ends: a quoted string, a bracketed list or object, or a bare word. */
function pairValueEnd(text, i) {
  const c = text[i];
  if (c === '"' || c === "'" || c === '`') {
    const limit = Math.min(text.length, i + 1001);
    for (let j = i + 1; j < limit; j += 1) {
      if (text[j] === '\\') { j += 1; continue; }
      if (text[j] === c) return j + 1;
      if (text[j] === '\n') return j;
    }
    return limit;
  }
  if (c === '[' || c === '{') {
    const close = c === '[' ? ']' : '}';
    const limit = Math.min(text.length, i + 2001);
    let depth = 0;
    for (let j = i; j < limit; j += 1) {
      if (text[j] === c) depth += 1;
      else if (text[j] === close && (depth -= 1) === 0) return j + 1;
    }
    const nl = text.indexOf('\n', i);
    return nl === -1 || nl > limit ? limit : nl;
  }
  let j = i;
  const limit = Math.min(text.length, i + 500);
  while (j < limit && !/[\s,;)}\]&"'`<>]/.test(text[j])) j += 1;
  return j;
}

/** A key's value as it may stay in a text, or null to leave it as written. */
function pairValue(key, value) {
  const q = value[0];
  const quoted = (q === '"' || q === "'" || q === '`') && value.length >= 2 && value[value.length - 1] === q;
  const inner = quoted ? value.slice(1, -1) : value;
  if (!inner || inner === MASK || /^(?:null|undefined|true|false|none)$/i.test(inner)) return null;
  if (PHONE_NAME.test(normName(key))) {
    if (!/\d{5}/.test(inner.replace(/[\s().-]/g, ''))) return null;
    const shown = inner.length > 4 ? `${inner.slice(0, 3)}${'•'.repeat(Math.max(3, inner.length - 5))}${inner.slice(-2)}` : MASK;
    return quoted ? `${q}${shown}${q}` : shown;
  }
  if (NODE_CODE.test(inner)) return null;
  if (!secretName(key, /^-?(?:0|[1-9]\d{0,14})$/.test(inner) ? Number(inner) : inner)) return null;
  return quoted ? `${q}${MASK}${q}` : MASK;
}

/** key: value, key=value and "key": "value" inside a text: a secret key's value masked, a phone key's shortened. */
function maskPairs(text) {
  PAIR_KEY.lastIndex = 0;
  let out = '';
  let from = 0;
  let m;
  while ((m = PAIR_KEY.exec(text))) {
    const norm = normName(m[2]);
    if (!SECRET_WORD.test(norm) && !SECRET_END.test(norm) && !PHONE_NAME.test(norm)) continue;
    const start = m.index + m[0].length;
    if (/[=:!<>]/.test(text[start] || '')) continue;
    const end = pairValueEnd(text, start);
    if (end <= start) continue;
    const shown = pairValue(m[2], text.slice(start, end));
    if (shown === null) continue;
    out += text.slice(from, start) + shown;
    from = end;
    PAIR_KEY.lastIndex = end;
  }
  return from ? out + text.slice(from) : text;
}

function maskPgKey(m, columns) {
  const named = columns.split(',').some((c) => {
    const col = c.trim().replace(/^"|"$/g, '');
    return secretName(col, 'x') || PHONE_NAME.test(normName(col));
  });
  return named ? `Key (${columns})=(${MASK})` : m;
}

function maskLocalPhone(m) {
  const digits = m.replace(/\D/g, '');
  return `${digits[0]}${'•'.repeat(digits.length - 3)}${digits.slice(-2)}`;
}

function maskPhrase(m, name, sep, q, value) {
  return /\d/.test(value) || /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(value) ? `${name}${sep}${q}${MASK}${q}` : m;
}

function maskText(text, stack) {
  let out = text.replace(PEM, MASK).replace(BEARER, (_m, kind) => `${kind} ${MASK}`).replace(JWT, MASK).replace(TQ_KEY, MASK)
    .replace(DEVICE_RISK_ID, MASK)
    .replace(QUERY_SECRET, (_m, head) => `${head}${MASK}`).replace(URL_CREDENTIALS, (_m, scheme, user) => `${scheme}${user}:${MASK}@`);
  out = maskPairs(out).replace(PG_KEY, maskPgKey).replace(SECRET_PHRASE, maskPhrase).replace(CRYPT_HASH, MASK)
    .replace(stack ? HEX_DIGEST_STACK : HEX_DIGEST, MASK);
  if (!stack) out = out.replace(LONG_OPAQUE, MASK);
  return out
    .replace(PHONE, (m, plus, first, last) => {
      const digits = m.replace(/\D/g, '');
      return digits.length < 9 || digits.length > 15 ? m : `${plus}${first}${'•'.repeat(Math.max(3, digits.length - 3))}${last}`;
    })
    .replace(PHONE_LOCAL, maskLocalPhone)
    .replace(IBAN, (m) => { const c = m.replace(/ /g, ''); return `${c.slice(0, 4)}${'•'.repeat(Math.max(3, c.length - 8))}${c.slice(-4)}`; })
    .replace(CARD, (m) => { const d = m.replace(/\D/g, ''); return d.length < 13 || d.length > 19 || !luhn(d) ? m : `${'•'.repeat(d.length - 4)}${d.slice(-4)}`; })
    .replace(TCKN, (m) => (validTckn(m) ? `${m.slice(0, 2)}•••••••${m.slice(-2)}` : m));
}

/**
 * One string as the tracker may keep it: tokens, keys, Device risk request and
 * visitor ids, secret query values and the values of secret-named keys written
 * in it (otp: 482913) masked, and one-time, recovery and backup codes named in
 * a sentence; password hashes and hex digests masked; a Prisma call's echoed
 * arguments dropped; phone numbers (with or without '+'), IBANs, card numbers
 * and Turkish ID numbers masked; e-mail addresses kept. `stack: true` is for a
 * stack: its message is masked like any text, and its frames keep their long
 * path-like runs.
 */
function maskString(value, max = MAX_STRING, { stack = false } = {}) {
  let text = String(value);
  if (text.indexOf('\u001b') !== -1) text = text.replace(ANSI, '');
  text = trimPrisma(text);
  if (stack) {
    const at = text.search(FRAME_START);
    text = at === -1 ? maskText(text, false) : maskText(text.slice(0, at), false) + maskText(text.slice(at), true);
  } else {
    text = maskText(text, false);
  }
  return cut(text, max);
}

/** A JSON-like value with secret fields masked, no Device risk id in its keys either, and its size bounded. */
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
      out[cut(k.replace(DEVICE_RISK_ID, MASK), 100)] = maskValue(v, { depth: depth + 1, key: k, maxString });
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

function isError(value) {
  return value instanceof Error || (value !== null && typeof value === 'object' && isNativeError(value));
}

/**
 * An Error logged while a request or a job runs becomes its last logged error
 * (the one a 5xx answer or a failed run files), with the line that logged it
 * when that is known; the ones before it are kept by name for that event.
 */
function remember(ctx, err, line) {
  if (!ctx || !isError(err)) return;
  if (ctx.logged !== err) {
    if (ctx.logged) {
      ctx.earlier = (ctx.earlier || []).filter((e) => e !== err && e !== ctx.logged);
      ctx.earlier.push(ctx.logged);
      if (ctx.earlier.length > MAX_CAUSES) ctx.earlier.shift();
    }
    ctx.logged = err;
    ctx.line = null;
  }
  if (typeof line === 'string' && line.trim()) ctx.line = cut(line, 300);
}

function noteConsole(args) {
  try {
    const ctx = als.getStore();
    if (!ctx) return;
    const err = args.find(isError);
    if (err) {
      remember(ctx, err, args.find((a) => typeof a === 'string'));
      return;
    }
    // console.error('Sweep failed:', logged(err)): the line around what logged() gave.
    const given = ctx.loggedText;
    if (given && given.err === ctx.logged && args.some((a) => typeof a === 'string' && a.includes(given.text))) {
      ctx.loggedText = null;
      const line = args.find((a) => typeof a === 'string' && a !== given.text);
      if (line) ctx.line = cut(line, 300);
    }
  } catch { /* the line is still written */ }
}

// console.error is wrapped (a Proxy, so a test's spy on it still reads as one)
// to see the Errors given to it; what it prints is unchanged.
const ownConsoles = new WeakSet();
function hookConsole() {
  try {
    const current = console.error;
    if (typeof current !== 'function' || ownConsoles.has(current)) return;
    const hooked = new Proxy(current, {
      apply(target, self, args) {
        noteConsole(args);
        return Reflect.apply(target, self, args);
      },
    });
    ownConsoles.add(hooked);
    console.error = hooked;
  } catch { /* the console stays as it is */ }
}
hookConsole();

/**
 * For a log line that prints only an error's message:
 * console.error('Sweep failed:', errorTracker.logged(err)). Keeps err as the
 * current request's or job's last logged error (a 500 or a failed run that
 * follows files its stack, and the line that printed it) and returns its
 * message on one masked line, never an HTTP client's config or the arguments
 * Prisma echoes. Never throws; a value that is not an Error gives its masked
 * String().
 */
function logged(err) {
  try {
    const ctx = als.getStore();
    const own = Boolean(ctx) && isError(err);
    if (own) remember(ctx, err);
    const text = maskString(isError(err) ? String(err.message || err.name || 'Error') : String(err), 1000).replace(/\s*[\r\n]+\s*/g, ' ');
    if (own) ctx.loggedText = { err, text };
    return text;
  } catch {
    return 'error';
  }
}

/** The response is done: a warning it held goes out. */
function ended(ctx) {
  if (ctx.finished) return;
  ctx.finished = true;
  if (ctx.held) {
    ctx.held.hold = false;
    ctx.held = null;
    schedule();
  }
}

/**
 * Express middleware: the request id (a valid incoming X-Request-Id or a new
 * rq_…), the X-Request-Id answer header, the start time, and a context the
 * automatic steps (database queries, outgoing calls) and logged errors are
 * written into. Mount it after the body parsers. A second one on the same
 * request keeps the first context.
 */
function requestId() {
  return function tqRequestId(req, res, next) {
    if (req._tq) return als.run(req._tq, next);
    hookConsole();
    const incoming = req.headers && req.headers['x-request-id'];
    const id = typeof incoming === 'string' && REQUEST_ID_RE.test(incoming) ? incoming : `rq_${randomChars(16).toLowerCase()}`;
    req.id = id;
    req._tqStart = Date.now();
    const ctx = { req, steps: [] };
    req._tq = ctx;
    try { res.setHeader('X-Request-Id', id); } catch { /* headers already sent */ }
    if (res && typeof res.once === 'function') {
      const done = () => ended(ctx);
      res.once('finish', done);
      res.once('close', done);
    }
    als.run(ctx, next);
  };
}

function currentRequest() {
  const ctx = als.getStore();
  return (ctx && ctx.req) || null;
}

function addStep(ctx, label, startedAt, ok) {
  if (!ctx) return;
  ctx.steps.push({ at: new Date(startedAt).toISOString(), label: cut(label, 160), ms: Date.now() - startedAt, ok: ok !== false });
  if (ctx.steps.length > MAX_STEPS) ctx.steps.shift();
}

/** A step of the current request, written by the code itself: its label masked as any text, its data as any value. */
function step(label, data) {
  const ctx = als.getStore();
  if (!ctx) return;
  const text = maskString(label, 160);
  addStep(ctx, data ? `${text} ${maskString(JSON.stringify(maskValue(data)), 120)}` : text, Date.now(), true);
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

/**
 * The route Express matched: req.baseUrl (the mount path of the route's
 * router; when the app's own error handler runs, Express has already set it
 * back to the app's, so there the pattern goes without it) and the route's
 * pattern; null when no route matched. An event's route (and so its
 * fingerprint) is this.
 */
function matchedRoute(req) {
  return req.route && req.route.path ? `${req.baseUrl || ''}${req.route.path}` : null;
}

/**
 * The route Express matched with its whole mount path, wherever the event is
 * filed: the request's own path up to what the pattern matched, then the
 * pattern, when each of the pattern's segments is a word or a :name and its
 * words are the path's own; else matchedRoute.
 */
function fullRoute(req) {
  const pattern = req.route && req.route.path;
  if (typeof pattern !== 'string' || pattern[0] !== '/') return matchedRoute(req);
  const want = pattern.replace(/\/+$/, '').split('/').slice(1);
  const have = String(req.originalUrl || req.url || '').split('?')[0].replace(/\/+$/, '').split('/').slice(1);
  const at = have.length - want.length;
  const fits = at >= 0 && want.every((s, i) => /^:[A-Za-z_$][\w$]*$/.test(s) || (/^[\w.~-]+$/.test(s) && s.toLowerCase() === have[at + i].toLowerCase()));
  return fits ? `${have.slice(0, at).map((s) => `/${s}`).join('')}${pattern}` : matchedRoute(req);
}

function defaultRoute(req) {
  const matched = matchedRoute(req);
  if (matched) return matched;
  const p = String(req.originalUrl || req.url || '').split('?')[0];
  return p.replace(/\/[0-9a-f]{8}-[0-9a-f-]{27,}(?=\/|$)/gi, '/:id').replace(/\/\d+(?=\/|$)/g, '/:n')
    .replace(/\/[A-Za-z0-9_-]{20,}(?=\/|$)/g, '/:id');
}

/**
 * The request as an event keeps it. Its route is the pattern Express matched,
 * else its path with ids as :id and numbers as :n; a Device risk id anywhere in
 * it is an id too. A request marked tqNoBody (its path and query can hold
 * Device risk ids, end users' names or an organisation's data) keeps the route
 * Express matched, with its mount path, as its path (fullRoute), or its masked
 * path when none matched, and no query and no body.
 */
function requestPart(req) {
  const headers = req.headers || {};
  const full = String(req.originalUrl || req.url || '');
  const [rawPath] = full.split('?');
  const route = String(safe(() => (cfg.routeOf ? cfg.routeOf(req) : null)) || defaultRoute(req)).replace(DEVICE_RISK_ID, ':id');
  return {
    id: req.id || null,
    method: req.method || null,
    route: cut(route, 200),
    path: maskString((req.tqNoBody && fullRoute(req)) || rawPath, 500),
    query: !req.tqNoBody && req.query && Object.keys(req.query).length ? maskValue(req.query) : undefined,
    headers: maskHeaders(headers),
    body: req.tqNoBody ? undefined : maskBody(req.body, headers['content-type']),
    bodyBytes: Number(headers['content-length']) || undefined,
    ip: req.ip || (req.socket && req.socket.remoteAddress) || null,
    userAgent: headers['user-agent'] ? cut(headers['user-agent'], 400) : null,
    origin: headers.origin ? cut(headers.origin, 200) : null,
    referer: headers.referer ? maskString(headers.referer, 500) : null,
    lang: headers['accept-language'] ? cut(headers['accept-language'], 100) : null,
    durationMs: req._tqStart ? Date.now() - req._tqStart : undefined,
  };
}

/** The actor an event names: the one given, else resolveActor's; never with a session hash. */
function actorFor(given, r) {
  const actor = given || (r && cfg.resolveActor ? safe(() => cfg.resolveActor(r)) : null) || undefined;
  return withoutSessionHash(actor);
}

function withoutSessionHash(actor) {
  if (!actor || typeof actor !== 'object' || !Object.prototype.hasOwnProperty.call(actor, 'sessionHash')) return actor;
  const out = {};
  for (const [k, v] of Object.entries(actor)) if (k !== 'sessionHash') out[k] = v;
  return out;
}

function errorPart(err, extra) {
  const e = isError(err) ? err : new Error(typeof err === 'string' ? err : safe(() => JSON.stringify(err), 'Unknown error'));
  const cause = [];
  let c = e.cause;
  while (c && cause.length < MAX_CAUSES) {
    cause.push({
      type: cut((c && c.name) || typeof c, 100),
      message: maskString((c && c.message) || safe(() => String(c), ''), 500),
      stack: typeof c.stack === 'string' ? maskString(c.stack, CAUSE_STACK, { stack: true }) : undefined,
    });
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

// What goes first when an event is over MAX_EVENT_BYTES, in order.
const SHRINK = [
  (e) => { if (e.request) delete e.request.body; },
  (e) => { if (e.response) delete e.response.body; },
  (e) => { delete e.steps; },
  (e) => { if (e.request) delete e.request.query; },
  (e) => { if (e.error && Array.isArray(e.error.cause)) e.error.cause = e.error.cause.map(({ stack, ...c }) => c); },
  (e) => { if (e.data) delete e.data.answeredAt; },
  (e) => { if (e.error) delete e.error.stack; },
];

function shrink(event) {
  let text = JSON.stringify(event);
  if (text.length <= MAX_EVENT_BYTES) return event;
  for (const drop of SHRINK) {
    drop(event);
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
// allowance. The rest still get a code, which that minute's 'stubs' event
// lists (holdDropped). → { drop, minute }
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
  const entry = recent.get(key);
  if (!entry || entry.minute !== minute) {
    if (recent.size >= 5000) recent.clear();
    recent.set(key, { minute, count: 1 });
    return { drop: false, minute };
  }
  entry.count += 1;
  return { drop: entry.count > PER_FINGERPRINT_PER_MINUTE, minute };
}

// ---------------------------------------------------------------- stubs

// The codes the throttle left without an event, by minute, fingerprint and
// the organisation or workspace the event named: its own, not the throttle's
// shared count, so an organisation past SCOPES_PER_FINGERPRINT still gets a
// stub that names it and can open those codes.
const stubs = new Map();
let heldCodes = 0;
let stubTimer = null;
const SEVERITY_RANK = { warning: 1, error: 2, fatal: 3 };

/** The organisation and workspace an event names, without the rest of its actor (never a user); null for none. */
function stubScope(actor) {
  if (!actor || typeof actor !== 'object') return null;
  const scope = {};
  for (const k of ['orgId', 'workspaceId']) {
    const v = actor[k];
    if ((typeof v === 'string' && v) || (typeof v === 'number' && Number.isSafeInteger(v))) scope[k] = cut(String(v), 128);
  }
  return Object.keys(scope).length ? scope : null;
}

/**
 * Keeps the code of an event the throttle left out, for its minute's stub:
 * one per fingerprint, organisation or workspace (the event's own) and
 * minute. describe() gives a new stub its owner, product and error. When
 * MAX_STUBS are held, the code counts with this error's stub of that minute
 * that names no one, if there is one. Only while events are sent; never throws.
 */
function holdDropped(code, fingerprint, minute, actor, severity, describe) {
  try {
    if (!active()) return;
    const scope = stubScope(actor);
    const key = `${minute}|${fingerprint}|${scope ? `${scope.orgId || ''}|${scope.workspaceId || ''}` : '-'}`;
    let stub = stubs.get(key);
    if (!stub) {
      if (stubs.size >= MAX_STUBS) releaseStubs(false);
      if (stubs.size >= MAX_STUBS) {
        stub = stubs.get(`${minute}|${fingerprint}|-`);
        if (!stub) return;
      } else {
        const d = describe();
        stub = { minute, fingerprint, scope, owner: d.owner, product: d.product, severity, error: d.error, codes: [], suppressed: 0 };
        stubs.set(key, stub);
        scheduleStubs();
      }
    }
    if ((SEVERITY_RANK[severity] || 0) > (SEVERITY_RANK[stub.severity] || 0)) stub.severity = severity;
    stub.suppressed += 1;
    if (stub.codes.length < MAX_STUB_CODES && heldCodes < MAX_HELD_CODES) {
      stub.codes.push(code);
      heldCodes += 1;
    }
  } catch { /* the code was still given */ }
}

/** A held stub as its 'stubs' event (under 16 KB: 1,000 codes, a 500-character message). */
function stubEvent(stub) {
  return {
    v: 1,
    kind: 'stubs',
    code: newCode(),
    owner: stub.owner,
    product: stub.product,
    service: cfg.service,
    release: cfg.release,
    host: hostName(),
    env: cfg.env,
    severity: stub.severity,
    occurredAt: new Date(stub.minute * 60000).toISOString(),
    fingerprint: stub.fingerprint,
    droppedCodes: stub.codes,
    suppressed: stub.suppressed,
    actor: stub.scope || undefined,
    error: stub.error,
  };
}

/**
 * Queues the stub of every minute that ended STUB_GRACE_MS ago or more, while
 * the queue has room (a stub waits rather than push an event out). all: every
 * stub now, the current minute's too, whatever the queue holds (flush()).
 */
function releaseStubs(all) {
  const now = Date.now();
  for (const [key, stub] of stubs) {
    if (!all && (stub.minute + 1) * 60000 + STUB_GRACE_MS > now) continue;
    if (!all && queue.length >= MAX_QUEUE) break;
    stubs.delete(key);
    heldCodes -= stub.codes.length;
    enqueue(stubEvent(stub));
  }
  if (!stubs.size && stubTimer) { clearTimeout(stubTimer); stubTimer = null; }
}

function scheduleStubs() {
  if (stubTimer || !stubs.size) return;
  stubTimer = setTimeout(() => {
    stubTimer = null;
    try { releaseStubs(false); } catch { /* the next minute tries again */ }
    scheduleStubs();
  }, 60000 - (Date.now() % 60000) + STUB_GRACE_MS);
  if (stubTimer.unref) stubTimer.unref();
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

/** The queued item of a code, while it has not been sent. */
function queued(code) {
  for (let i = queue.length - 1; i >= 0; i -= 1) if (queue[i].event.code === code) return queue[i];
  return null;
}

/**
 * Records an error and returns its shown code (7K2-P9Q-XMA). Never throws.
 * extra: { status, errorCode, severity: 'error'|'fatal'|'warning', kind, owner,
 *          product, responseBody, actor, data }
 * One request has one code: a later error of a request that already has one
 * gives that code back. A warning of the request that has not been sent yet
 * (a logged error) becomes the error, under the same code. A crash is always
 * its own event.
 */
function capture(err, req, extra = {}) {
  let code = null;
  try {
    const ctx = als.getStore();
    const r = req || (ctx && ctx.req) || null;
    const rctx = (r && r._tq) || null;
    const severity = extra.severity || 'error';
    if (severity === 'warning' && rctx) remember(rctx, err);
    let upgrade = null;
    let warned = null;
    if (r && r._tqCode && severity !== 'fatal') {
      if (r._tqSeverity !== 'warning' || severity === 'warning') return formatCode(r._tqCode);
      upgrade = queued(r._tqCode);
      if (!upgrade) warned = r._tqCode;
    }
    code = upgrade ? upgrade.event.code : newCode();
    if (r && !(severity === 'fatal' && r._tqCode)) { r._tqCode = code; r._tqSeverity = severity; }
    if (ctx && ctx.job && !r && severity !== 'warning') ctx.captured = { err, code };
    const error = errorPart(err, extra);
    const request = r ? requestPart(r) : undefined;
    const fingerprint = fingerprintOf(cfg.service, error.type, request && request.route, error.stack, error.message);
    const actor = actorFor(extra.actor, r);
    const gate = upgrade ? { drop: false } : throttled(fingerprint, actor);
    if (gate.drop) {
      holdDropped(code, fingerprint, gate.minute, actor, severity, () => ({
        owner: ownerOf(extra.owner, r), product: productOf(extra.product, r), error: { type: error.type, message: cut(error.message, 500) },
      }));
      return formatCode(code);
    }
    const steps = (rctx && rctx.steps) || (ctx && ctx.steps) || [];
    const data = { ...(upgrade && upgrade.event.data), ...(warned ? { warningCode: formatCode(warned) } : {}), ...extra.data };
    const event = shrink({
      v: 1,
      code,
      owner: ownerOf(extra.owner, r),
      product: productOf(extra.product, r),
      service: cfg.service,
      release: cfg.release,
      host: hostName(),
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
      data: Object.keys(data).length ? maskValue(data) : undefined,
    });
    if (upgrade) {
      upgrade.event = event;
      upgrade.hold = false;
      if (rctx && rctx.held === upgrade) rctx.held = null;
      schedule();
    } else {
      enqueue(event, severity === 'warning' && rctx && !rctx.finished ? rctx : null);
    }
  } catch (e) {
    try { if (cfg.log) cfg.log('errorTracker: capture failed', e && e.message); } catch { /* never throw */ }
  }
  return formatCode(code || newCode());
}

/**
 * An error code Touchque shows a person where something did not work without an
 * error of its own being thrown (a sign-in request that cannot be used, a
 * decision whose record could not be written): kept as a 'reference' event,
 * Touchque's own unless it names an organisation, so support finds it on the
 * Errors page. A decision itself is no error: its record has a case code.
 * Always a new code; the request keeps any error code it has for its 5xx
 * answer. The request goes without its body (sign-in bodies hold addresses and
 * secrets): what happened is in `data`.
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
    const actor = actorFor(what.actor, r);
    const gate = throttled(fingerprint, actor);
    if (gate.drop) {
      holdDropped(code, fingerprint, gate.minute, actor, 'warning', () => ({
        owner: ownerOf(what.owner, r), product: productOf(what.product, r), error: { type: error.type, message: cut(error.message, 500) },
      }));
      return formatCode(code);
    }
    const steps = (r && r._tq && r._tq.steps) || (ctx && ctx.steps) || [];
    enqueue(shrink({
      v: 1,
      code,
      owner: ownerOf(what.owner, r),
      product: productOf(what.product, r),
      service: cfg.service,
      release: cfg.release,
      host: hostName(),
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
    }));
  } catch (e) {
    try { if (cfg.log) cfg.log('errorTracker: reference failed', e && e.message); } catch { /* never throw */ }
  }
  return formatCode(code);
}

/**
 * Express middleware, mounted before the routes: any answer with status 500 or
 * more gets a code. A JSON body (res.json, or a JSON object sent as text with
 * res.send) carries it as caseCode with the request id; a JSON-RPC answer
 * carries them in error.data, since nothing may be added at its top. An answer
 * the error handler already captured reuses that code. Otherwise the error the
 * request logged last is filed under the code, else a stand-in naming the
 * answer. Any other 5xx (text, res.end) is filed when the answer is done.
 */
function answer500() {
  return function tqAnswer500(req, res, next) {
    if (res._tqAnswer500) return next();
    res._tqAnswer500 = true;
    if (typeof res.json === 'function') {
      const json = res.json.bind(res);
      res.json = function tqJson(body, ...rest) {
        try {
          if (res.statusCode >= 500 && body && typeof body === 'object' && !Array.isArray(body)) {
            res._tqAnswered = true;
            return json(codedBody(req, res, body), ...rest);
          }
        } catch { /* answer as asked */ }
        return json(body, ...rest);
      };
    }
    if (typeof res.send === 'function') {
      const send = res.send.bind(res);
      res.send = function tqSend(body, ...rest) {
        try {
          if (res.statusCode >= 500 && !res._tqAnswered && (body === undefined || typeof body !== 'object' || Buffer.isBuffer(body))) {
            const parsed = typeof body === 'string' ? jsonObjectIn(body) : null;
            if (parsed) {
              res._tqAnswered = true;
              const coded = codedBody(req, res, parsed);
              if (coded !== parsed) return send(JSON.stringify(coded), ...rest);
            } else if (!res._tqSite) {
              res._tqSite = answeredError(null, res.statusCode);
              res._tqBody = body;
            }
          }
        } catch { /* answer as asked */ }
        return send(body, ...rest);
      };
    }
    if (typeof res.once === 'function') res.once('finish', () => answeredUncoded(req, res));
    next();
  };
}

/**
 * The stand-in for a 5xx answer no logged error explains: AnsweredWith5xx,
 * the answer's message, and the stack of the code that sent it (this file's
 * own frames left out).
 */
function answeredError(body, status) {
  const message = body && typeof body.message === 'string' ? body.message : body && typeof body.error === 'string' ? body.error : `HTTP ${status}`;
  const err = new Error(message);
  err.name = 'AnsweredWith5xx';
  const lines = String(err.stack || '').split('\n').filter((l) => /^\s+at /.test(l) && !l.includes(__filename));
  err.stack = [`${err.name}: ${message}`, ...lines].join('\n');
  return err;
}

/** A JSON object sent as text, or null. */
function jsonObjectIn(text) {
  if (text.length > 1024 * 1024 || !/^\s*\{/.test(text)) return null;
  const value = safe(() => JSON.parse(text));
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** A 5xx JSON body with its code and request id: at its top, or in error.data for JSON-RPC. */
function codedBody(req, res, body) {
  if (body.jsonrpc !== undefined) {
    const err = body.error;
    const fits = err && typeof err === 'object' && !Array.isArray(err);
    const data = fits ? err.data : undefined;
    if (data && typeof data === 'object' && data.caseCode) return body;
    const caseCode = answerCode(req, res, body);
    if (!fits || (data !== undefined && (data === null || typeof data !== 'object' || Array.isArray(data)))) return body;
    const own = { ...(data || {}), caseCode };
    if (!own.requestId && req.id) own.requestId = req.id;
    return { ...body, error: { ...err, data: own } };
  }
  let out = body;
  if (!body.caseCode) out = { ...out, caseCode: answerCode(req, res, body) };
  if (!out.requestId && req.id) out = { ...out, requestId: req.id };
  return out;
}

/** The code of a 5xx answer: the request's error code, else a new event (answeredWith). */
function answerCode(req, res, body) {
  if (req._tqCode && req._tqSeverity !== 'warning') return formatCode(req._tqCode);
  const status = res.statusCode;
  const errorCode = typeof body.error === 'string' ? body.error : undefined;
  return answeredWith(req, answeredError(body, status), { status, responseBody: body, errorCode });
}

/** A 5xx that went out without a code (text, res.end): its event, filed when the answer is done. */
function answeredUncoded(req, res) {
  try {
    if (res.statusCode < 500 || res._tqAnswered) return;
    if (req._tqCode && req._tqSeverity !== 'warning') return;
    const status = res.statusCode;
    let site = res._tqSite;
    if (!site) {
      site = new Error(`HTTP ${status}`);
      site.name = 'AnsweredWith5xx';
      site.stack = `${site.name}: ${site.message}`;
    }
    answeredWith(req, site, { status, responseBody: res._tqBody });
  } catch { /* never throw */ }
}

/**
 * Files a 5xx answer: the error this request logged last, with its own stack,
 * data.answered (the status) and data.answeredAt (where the answer was sent),
 * so both places are there if the logged error was not the one; else the
 * stand-in `site`.
 */
function answeredWith(req, site, extra) {
  const ctx = req._tq;
  const err = ctx && ctx.logged;
  if (!err) return capture(site, req, extra);
  const data = { answered: extra.status };
  if (ctx.line) data.log = ctx.line;
  const at = siteOf(site);
  if (at) data.answeredAt = at;
  const earlier = (ctx.earlier || []).filter((e) => e !== err);
  if (earlier.length) data.alsoLogged = earlier.map((e) => ({ type: cut(e.name || 'Error', 100), message: maskString(e.message || '', 300) }));
  return capture(err, req, { ...extra, errorCode: err.code ? undefined : extra.errorCode, data });
}

/** The app frames of where an answer was sent (packages and Node's own left out). */
function siteOf(err) {
  const lines = String((err && err.stack) || '').split('\n')
    .filter((l) => /^\s+at /.test(l) && !l.includes(__filename) && !/node_modules|\(node:|\(internal\/|at node:/.test(l));
  return lines.length ? maskString(lines.slice(0, 6).map((l) => `    ${l.trim()}`).join('\n'), CAUSE_STACK, { stack: true }) : undefined;
}

/**
 * Called by the logger for logger.error(…, err): a handled error, kept as a
 * warning, and the request's last logged error. While the request runs the
 * warning waits for its answer (HOLD_MS at most): a 5xx answer turns it into
 * that error under the same code. In a job's run it is no warning of its own:
 * the run is failed and files it once when it ends (trackJob).
 */
function noteLogged(args) {
  try {
    const err = Array.isArray(args) ? args.find(isError) : null;
    if (!err) return;
    const msg = args.find((a) => typeof a === 'string');
    const ctx = als.getStore();
    if (ctx) remember(ctx, err, msg);
    if (ctx && ctx.job) return;
    if (err.__tqNoted) return;
    Object.defineProperty(err, '__tqNoted', { value: true });
    capture(err, null, { severity: 'warning', data: msg ? { log: cut(msg, 300) } : undefined });
  } catch { /* never throw */ }
}

// ---------------------------------------------------------------- jobs

/** A job's name as the collector takes it: a-z, 0-9 and . _ : -, 80 characters at most. */
function jobName(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9._:-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'job';
}

/** This process's role (TQ_ROLE: all, web, worker) as the collector takes it; null when it is not set. */
function workerRole() {
  return String(process.env.TQ_ROLE || '').trim().toLowerCase().replace(/[^a-z0-9._:-]+/g, '-').slice(0, 40) || null;
}

/**
 * A scheduled job, tracked: trackJob('sso:invite-email-sweep', { schedule:
 * '17 * * * *' } or { everySec: 60 }, fn) → an async function for node-cron
 * or a timer that runs fn and never throws. Each run has a context of its own
 * (its steps: database queries, outgoing calls). An Error given to
 * console.error, the logger or logged() during the run, or thrown by fn, makes
 * the run a failure, filed once: the thrown error, else the last one logged,
 * with the line that logged it, the others by name and data.job (an error fn
 * captured itself is that failure). Then one 'jobrun' event says when the run
 * started, how long it took, whether it worked and its failure's code.
 */
function trackJob(name, options, fn) {
  if (typeof options === 'function' && fn === undefined) { fn = options; options = {}; }
  const { schedule = null, everySec = null } = options || {};
  const every = Number(everySec);
  const job = {
    name: jobName(name),
    schedule: typeof schedule === 'string' && schedule.trim() && schedule.trim().length <= 40 ? schedule.trim() : null,
    everySec: Number.isFinite(every) && every >= 1 && every <= 400 * 86400 ? Math.round(every) : null,
  };
  return async function trackedJob(...args) {
    const ctx = { job: job.name, steps: [] };
    const startedAt = Date.now();
    let threw = false;
    let thrown;
    try {
      hookConsole();
      await als.run(ctx, () => fn(...args));
    } catch (err) {
      threw = true;
      thrown = err;
    }
    try {
      als.run(ctx, () => jobRun(job, ctx, startedAt, threw, thrown));
    } catch { /* a run never throws */ }
  };
}

/** A run that ended: its failure filed once (trackJob), then its 'jobrun' event. */
function jobRun(job, ctx, startedAt, threw, thrown) {
  const failed = threw || Boolean(ctx.logged) || Boolean(ctx.captured);
  let errorCode = null;
  if (failed) {
    const err = threw ? thrown : ctx.logged;
    if (ctx.captured && (!err || ctx.captured.err === err)) {
      errorCode = ctx.captured.code;
    } else {
      const data = { job: job.name };
      if (err === ctx.logged && ctx.line) data.log = ctx.line;
      const others = [...(ctx.earlier || []), ctx.logged].filter((e) => e && e !== err).slice(-MAX_CAUSES);
      if (others.length) data.alsoLogged = others.map((e) => ({ type: cut(e.name || 'Error', 100), message: maskString(e.message || '', 300) }));
      errorCode = parseCode(capture(err, null, { severity: 'error', kind: 'server', owner: 'touchque', data }));
    }
  }
  const finishedAt = Date.now();
  enqueue({
    v: 1,
    kind: 'jobrun',
    code: newCode(),
    owner: 'touchque',
    service: cfg.service,
    release: cfg.release,
    host: hostName(),
    env: cfg.env,
    occurredAt: new Date(finishedAt).toISOString(),
    job: {
      name: job.name,
      schedule: job.schedule,
      everySec: job.everySec,
      startedAt: new Date(startedAt).toISOString(),
      ms: Math.max(0, finishedAt - startedAt),
      ok: !failed,
      errorCode,
      worker: workerRole(),
    },
  });
}

// ---------------------------------------------------------------- crashes

// After a crash, a process that exits once the event is sent waits this long at most.
const EXIT_AFTER_MS = 6000;
let exitOnFatal = false;
// Crash events neither delivered nor written to the log yet. Each leaves by
// the end of the flush its crash started; one still here when the process
// exits first (its own crash handler's exit, or EXIT_AFTER_MS) is written then.
const crashes = new Set();
let exitHooked = false;

/**
 * The line a crash writes to stdout at once: its shown code, kind, service,
 * release, fingerprint, error name and time; never its message, stack,
 * request, actor or data. The engine's tracker writes the same line.
 */
function fatalLine(event) {
  const line = {
    code: formatCode(event.code),
    kind: event.kind ?? null,
    service: event.service ?? null,
    release: event.release ?? null,
    fingerprint: event.fingerprint ?? null,
    error: (event.error && event.error.type) ?? null,
    occurredAt: event.occurredAt ?? null,
  };
  try { process.stdout.write(`${JSON.stringify({ tq_error_fatal: line })}\n`); } catch { /* nothing left */ }
}

/** The process is exiting: every crash not delivered or written yet goes to the log now. */
function spillCrashes() {
  for (const event of [...crashes]) spill(event);
}

/**
 * The flush a crash started has ended: if the crash has not left, it is taken
 * off the queue and written whole to the log, as an event that is not delivered.
 */
function settleCrash(event) {
  if (!crashes.has(event)) return;
  const i = queue.findIndex((item) => item.event === event);
  if (i >= 0) queue.splice(i, 1);
  spill(event);
}

/**
 * An exception nothing caught: a fatal event. Only its short line goes to
 * stdout at once (fatalLine), then everything is sent (flush()). The event
 * itself is written to stdout only if that flush does not deliver it (it then
 * leaves the queue), or when the process exits before the flush ends: the
 * rule for every event that is not delivered. exit: the process then ends
 * with code 1, once that is done or after EXIT_AFTER_MS. → the shown code.
 */
function fatal(kind, reason, { exit = false } = {}) {
  let code = null;
  let event = null;
  try {
    const err = isError(reason) ? reason : new Error(String(reason));
    // The process's own handlers log it next: that is not a second event.
    try { if (!err.__tqNoted) Object.defineProperty(err, '__tqNoted', { value: true }); } catch { /* a frozen error */ }
    code = capture(err, null, { severity: 'fatal', kind: 'crash', data: { kind } });
    const item = queued(parseCode(code));
    if (item) {
      event = item.event;
      fatalLine(event);
      crashes.add(event);
      if (!exitHooked) {
        exitHooked = true;
        process.once('exit', spillCrashes);
      }
    }
  } catch { /* the process goes on to its own handling */ }
  const sent = flush().then(() => { if (event) settleCrash(event); });
  if (exit) {
    const stop = () => { try { process.exit(1); } catch { /* already exiting */ } };
    const timer = setTimeout(stop, EXIT_AFTER_MS);
    sent.then(() => { clearTimeout(timer); stop(); });
  }
  return code;
}

/**
 * uncaughtException / unhandledRejection: a fatal event with its code, sent
 * at once (fatal()). { exit: true } is for a process with no crash handler of
 * its own (the MCP server): it then ends with code 1 once the event is sent,
 * as Node ends it without these hooks. Otherwise the process's own handlers
 * decide what follows; they may await flush() before they exit.
 */
function installProcessHooks({ exit = false } = {}) {
  if (exit) exitOnFatal = true;
  if (process.__tqHooks) return;
  Object.defineProperty(process, '__tqHooks', { value: true });
  process.on('uncaughtException', (reason) => fatal('uncaughtException', reason, { exit: exitOnFatal }));
  process.on('unhandledRejection', (reason) => fatal('unhandledRejection', reason, { exit: exitOnFatal }));
}

// ---------------------------------------------------------------- sending

const queue = [];
let timer = null;
let draining = null;
// _reset() starts a new generation: a send still going from before puts nothing back.
let generation = 0;
let backoff = 0;
let refusedWarnedAt = 0;
const REFUSED_WARN_MS = 10 * 60 * 1000;

/** Whether events are sent: a collector address and a way to sign them. */
function active() {
  return Boolean(cfg.url && keyFor('POST', '/v1/ingest'));
}

// Events already written to this process's log.
const written = new WeakSet();

/** An event that is not delivered goes to this process's log, once. */
function spill(event) {
  crashes.delete(event);
  if (written.has(event)) return;
  written.add(event);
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

/** Queues an event; one a running request holds (holdFor, its context) waits for the answer. */
function enqueue(event, holdFor = null) {
  if (!active()) {
    if (cfg.log && cfg.env !== 'test' && event.kind !== 'stubs' && event.kind !== 'jobrun') cfg.log(`errorTracker: ${formatCode(event.code)} ${event.error && event.error.type}: ${event.error && event.error.message}`);
    return;
  }
  const item = { event, at: Date.now() };
  if (holdFor) {
    item.hold = true;
    item.holdUntil = item.at + HOLD_MS;
    holdFor.held = item;
  }
  queue.push(item);
  while (queue.length > MAX_QUEUE) spill(queue.shift().event);
  if (queue.length >= BATCH) drain().catch(() => {}); else schedule();
}

/**
 * The queued items that may leave now (not held by a running request), in
 * order: BATCH at most, and MAX_BATCH_BYTES at most unless one alone is more.
 */
function takeBatch() {
  const now = Date.now();
  const batch = [];
  let bytes = 0;
  for (let i = 0; i < queue.length && batch.length < BATCH;) {
    const item = queue[i];
    if (item.hold && now < item.holdUntil) { i += 1; continue; }
    const size = Buffer.byteLength(safe(() => JSON.stringify(item.event), '') || '') + 1;
    if (batch.length && bytes + size > MAX_BATCH_BYTES) break;
    queue.splice(i, 1);
    batch.push(item);
    bytes += size;
  }
  return batch;
}

function schedule() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; drain().catch(() => {}); }, backoff || FLUSH_MS);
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

// A key id as it may go in a header: printable ASCII without spaces.
const KEY_ID_RE = /^[\x21-\x7e]{1,200}$/;

/**
 * The key a call to the collector is signed with: POST /v1/ingest with the
 * write key, any other call with the read key, each when both its id and its
 * secret are set ({ id, secret }); else the shared ERRORS_INGEST_SECRET
 * without a key header ({ id: null, secret }); null when there is none.
 */
function keyFor(method, pathWithQuery) {
  const ingest = String(method).toUpperCase() === 'POST' && String(pathWithQuery).split('?')[0] === '/v1/ingest';
  const id = ingest ? cfg.writeKeyId : cfg.readKeyId;
  const secret = ingest ? cfg.writeKey : cfg.readKey;
  if (typeof id === 'string' && KEY_ID_RE.test(id) && secret) return { id, secret };
  return cfg.secret ? { id: null, secret: cfg.secret } : null;
}

/**
 * A signed call to the collector: the batches of events, and the read and
 * change routes in SSO and dash-be. Throws errors_unconfigured without an
 * address or a key for it.
 */
async function collectorFetch(method, pathWithQuery, body, { timeoutMs = 5000 } = {}) {
  const key = cfg.url ? keyFor(method, pathWithQuery) : null;
  if (!key || !nativeFetch) { const e = new Error('error collector not configured'); e.code = 'errors_unconfigured'; throw e; }
  const raw = body === undefined ? '' : JSON.stringify(body);
  const headers = { 'content-type': 'application/json', 'x-tq-errors-sig': sign(key.secret, method, pathWithQuery, raw) };
  if (key.id) headers['x-tq-errors-key'] = key.id;
  const res = await nativeFetch(`${cfg.url.replace(/\/$/, '')}${pathWithQuery}`, {
    method,
    headers,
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

/** One batch to the collector. → true when it left (stored or refused), false when it waits for a later try. */
async function sendBatch(batch) {
  const gen = generation;
  try {
    await enriched(batch.map((b) => b.event));
    for (const b of batch) if (b.event.actor) b.event.actor = withoutSessionHash(b.event.actor);
    const res = await collectorFetch('POST', '/v1/ingest', { events: batch.map((b) => b.event) });
    if (!res.ok && res.status >= 500) throw new Error(`collector answered ${res.status}`);
    if (!res.ok) refused(res, batch); else for (const b of batch) crashes.delete(b.event);
    backoff = 0;
    return true;
  } catch {
    if (gen !== generation) return false;
    const now = Date.now();
    const keep = [];
    for (const b of batch) { if (now - b.at >= GIVE_UP_MS) spill(b.event); else keep.push(b); }
    queue.unshift(...keep);
    while (queue.length > MAX_QUEUE) spill(queue.shift().event);
    backoff = Math.min(MAX_BACKOFF_MS, backoff ? backoff * 2 : 1000);
    return false;
  }
}

async function drainLoop(until) {
  const gen = generation;
  try {
    while (gen === generation && active() && Date.now() < until) {
      releaseStubs(false);
      const batch = queue.length ? takeBatch() : [];
      if (!batch.length || !(await sendBatch(batch))) break;
    }
  } finally {
    draining = null;
    if (queue.length && active()) schedule();
  }
}

/**
 * Sends what may leave now, batch after batch, until the queue is empty, a
 * send fails or `until` has passed; one drain at a time (a call while one
 * runs gets that one).
 */
function drain(until = Date.now() + FLUSH_ALL_MS) {
  if (!draining) draining = Promise.resolve().then(() => drainLoop(until));
  return draining;
}

/**
 * Sends everything now: every held stub (the current minute's too) and the
 * queue, batch after batch, after a send already going. For a process that
 * stops (it may exit once this resolves) and for tests. Resolves within about
 * FLUSH_ALL_MS plus one call to the collector; never rejects.
 */
async function flush() {
  try {
    const until = Date.now() + FLUSH_ALL_MS;
    releaseStubs(true);
    while (draining && Date.now() < until) await draining;
    await drain(until);
  } catch { /* never throws */ }
}

// ---------------------------------------------------------------- browser tickets

function ticketKey(secret) {
  return crypto.createHmac('sha256', secret).update('browser-ticket').digest();
}

/** What browser tickets are signed and checked with: ERRORS_TICKET_SECRET, else ERRORS_INGEST_SECRET. */
function ticketSecret() {
  return cfg.ticketSecret || cfg.secret || null;
}

/** A short-lived ticket naming who a browser's error events belong to. */
function issueTicket({ userId = null, orgId = null, workspaceId = null, role = null } = {}, ttlSec = TICKET_TTL_SEC) {
  const secret = ticketSecret();
  if (!secret) return null;
  const payload = Buffer.from(JSON.stringify({ u: userId, o: orgId, w: workspaceId, r: role, exp: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url');
  const mac = crypto.createHmac('sha256', ticketKey(secret)).update(payload).digest('base64url');
  return { ticket: `v1.${payload}.${mac}`, expiresIn: ttlSec };
}

function verifyTicket(ticket, secret = ticketSecret()) {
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
  for (const k of ['service', 'release', 'url', 'secret', 'writeKeyId', 'writeKey', 'readKeyId', 'readKey', 'ticketSecret', 'env',
    'resolveOwner', 'resolveProduct', 'product', 'enrich', 'resolveActor', 'routeOf', 'log']) {
    if (options[k] !== undefined) cfg[k] = options[k];
  }
  return module.exports;
}

function _reset() {
  generation += 1;
  queue.length = 0;
  crashes.clear();
  recent.clear();
  stubs.clear();
  heldCodes = 0;
  backoff = 0;
  if (timer) { clearTimeout(timer); timer = null; }
  if (stubTimer) { clearTimeout(stubTimer); stubTimer = null; }
}

module.exports = {
  ALPHABET, CODE_RE, configure, newCode, formatCode, parseCode, readCode,
  requestId, answer500, capture, reference, logged, step, prismaSteps, wrapFetch, axiosSteps, noteLogged, installProcessHooks, currentRequest,
  trackJob,
  flush, collectorFetch, sign, verifySignature, issueTicket, verifyTicket,
  maskString, maskValue, maskHeaders, maskBody, fingerprintOf, frames,
  _internals: { queue, stubs, cfg, als, secretName, validTckn, shrink, trimPrisma, takeBatch, releaseStubs, fatal, spillCrashes, envKeys, keyFor, _reset },
};

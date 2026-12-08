const { describe, test, afterEach } = require('node:test');
const assert = require('node:assert/strict');

// The few jest matchers these tests use, on node:test (this repo runs node --test).
function matches(actual, expected) {
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    return actual && typeof actual === 'object' && Object.entries(expected).every(([k, v]) => matches(actual[k], v));
  }
  try { assert.deepStrictEqual(actual, expected); return true; } catch { return false; }
}
function expect(actual) {
  const m = {
    toBe: (v) => assert.strictEqual(actual, v),
    toEqual: (v) => assert.deepStrictEqual(JSON.parse(JSON.stringify(actual)), v),
    toMatch: (re) => assert.match(String(actual), re),
    toContain: (v) => assert.ok(actual.includes(v), `expected to contain ${v}`),
    toBeNull: () => assert.strictEqual(actual, null),
    toBeUndefined: () => assert.strictEqual(actual, undefined),
    toBeTruthy: () => assert.ok(actual),
    toHaveLength: (n) => assert.strictEqual(actual.length, n),
    toBeLessThanOrEqual: (n) => assert.ok(actual <= n, `${actual} > ${n}`),
    toMatchObject: (v) => assert.ok(matches(actual, v), `${JSON.stringify(actual)} does not match ${JSON.stringify(v)}`),
  };
  m.not = {
    toBe: (v) => assert.notStrictEqual(actual, v),
    toMatch: (re) => assert.doesNotMatch(String(actual), re),
    toContain: (v) => assert.ok(!actual.includes(v), `expected not to contain ${v}`),
  };
  return m;
}

const http = require('http');
const express = require('express');
const tracker = require('./errorTracker');

// A small stand-in for supertest (not a dependency here): the app on a free
// port, one call, the answer as { status, headers, body }.
function request(app) {
  const call = (method, path) => {
    const headers = {};
    let body;
    const run = async () => {
      const server = http.createServer(app);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers, body });
        const text = await res.text();
        let parsed = text;
        try { parsed = JSON.parse(text); } catch { /* text */ }
        return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: parsed };
      } finally {
        server.close();
      }
    };
    const chain = {
      set(name, value) { headers[name] = value; return chain; },
      send(json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); return chain; },
      then(ok, fail) { return run().then(ok, fail); },
    };
    return chain;
  };
  return { get: (p) => call('GET', p), post: (p) => call('POST', p) };
}

const SECRET = 'x'.repeat(40);

function collector() {
  const received = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      received.push({ path: req.url, sig: req.headers['x-tq-errors-sig'], raw, body: JSON.parse(raw || '{}') });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"stored":1}');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, received, url: `http://127.0.0.1:${server.address().port}` })));
}

afterEach(() => {
  tracker._internals._reset();
  tracker.configure({ url: null, secret: null, resolveSpace: null, resolveActor: null, routeOf: null, service: 'test' });
});

describe('codes', () => {
  test('new codes use the space and the alphabet, and format and parse back', () => {
    for (let i = 0; i < 200; i += 1) {
      const tq = tracker.newCode('TQ');
      expect(tq).toMatch(/^TQ[A-HJ-NP-Z2-9]{8}$/);
      expect(tracker.parseCode(tracker.formatCode(tq))).toBe(tq);
    }
    expect(tracker.newCode('OR')).toMatch(/^OR/);
    expect(tracker.newCode('nope')).toMatch(/^TQ/);
  });

  test('parse accepts what people type and refuses decision codes', () => {
    expect(tracker.parseCode(' tq-7k2p-9qxm ')).toBe('TQ7K2P9QXM');
    expect(tracker.parseCode('0R-7K2P-9QXM')).toBe('OR7K2P9QXM');
    expect(tracker.parseCode('K7P-2QX')).toBeNull();
    expect(tracker.parseCode('TQ-7K2P-9QX0')).toBeNull();
    expect(tracker.formatCode('TQ7K2P9QXM')).toBe('TQ-7K2P-9QXM');
  });
});

describe('masking', () => {
  test('secret fields are masked, plain values and e-mail addresses kept', () => {
    const out = tracker.maskValue({
      email: 'ada@example.com', password: 'hunter2', otpCode: '123456', error: 'INVALID_GRANT', country: 'TR',
      nested: { refreshToken: 'abc', amount: 12 }, caseCode: 'TQ-7K2P-9QXM', code: 'server_error', phone: '+905321234567',
    });
    expect(out.email).toBe('ada@example.com');
    expect(out.password).toBe('[masked]');
    expect(out.otpCode).toBe('[masked]');
    expect(out.error).toBe('INVALID_GRANT');
    expect(out.country).toBe('TR');
    expect(out.nested).toEqual({ refreshToken: '[masked]', amount: 12 });
    expect(out.caseCode).toBe('TQ-7K2P-9QXM');
    expect(out.code).toBe('server_error');
    expect(out.phone).not.toContain('1234');
  });

  test('tokens, keys, query secrets, cards and ID numbers inside text are masked', () => {
    const text = tracker.maskString('Authorization: Bearer abcdef123456 jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig tq_live_abcdefghijk '
      + 'https://x.test/cb?code=secretvalue&state=1 card 4111 1111 1111 1111 tckn 10000000146');
    expect(text).not.toMatch(/abcdef123456|eyJzdWIi|tq_live_abcdefghijk|secretvalue|4111 1111 1111 1111|10000000146/);
    expect(text).toContain('1111');
  });

  test('a stack keeps its paths', () => {
    const stack = 'Error: boom\n    at handler (/app/controllers/sso/averyveryverylongcontrollernamethatgoesonandon.js:10:5)';
    expect(tracker.maskString(stack, 8000, { stack: true })).toContain('averyveryverylong');
  });

  test('headers keep context and drop credentials', () => {
    const h = tracker.maskHeaders({ authorization: 'Bearer x', cookie: 'sid=1', 'user-agent': 'UA', 'x-api-key': 'k', 'x-request-id': 'rq_1', 'x-touchque-sdk': 'node/1', 'x-session-token': 't' });
    expect(h).toEqual({ 'user-agent': 'UA', 'x-request-id': 'rq_1', 'x-touchque-sdk': 'node/1' });
  });

  test('binary bodies keep only their size', () => {
    expect(tracker.maskBody(Buffer.from('abc'))).toEqual({ _binary: true, bytes: 3 });
    expect(tracker.maskBody({ a: 1 }, 'multipart/form-data')).toEqual({ _binary: true });
  });
});

describe('fingerprint', () => {
  test('the same error in another line or another request groups together', () => {
    const a = 'Error: x\n    at run (/app/a.js:10:5)\n    at go (/app/node_modules/lib/b.js:1:1)';
    const b = 'Error: x\n    at run (/app/a.js:99:1)';
    expect(tracker.fingerprintOf('sso', 'Error', '/r', a, 'x')).toBe(tracker.fingerprintOf('sso', 'Error', '/r', b, 'y'));
    expect(tracker.fingerprintOf('sso', 'Error', '/r', a, 'x')).not.toBe(tracker.fingerprintOf('auth', 'Error', '/r', a, 'x'));
    expect(tracker.fingerprintOf('sso', 'Error', '/r', a, 'x')).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('express', () => {
  function app() {
    const a = express();
    a.use(express.json());
    a.use(tracker.requestId());
    a.use(tracker.answer500());
    a.post('/orgs/:orgId/thing', (req, res) => {
      tracker.step('loaded org');
      throw new Error('boom');
    });
    a.get('/own500', (req, res) => res.status(500).json({ error: 'server_error', message: 'Could not do it' }));
    a.get('/ok', (req, res) => res.json({ ok: true }));
    a.get('/decision', (req, res) => res.status(503).json({ error: 'risk_unavailable', caseCode: 'K7P-2QX' }));
    // eslint-disable-next-line no-unused-vars
    a.use((err, req, res, next) => {
      tracker.capture(err, req, { status: 500 });
      res.status(500).json({ error: 'Internal Server Error' });
    });
    return a;
  }

  test('a thrown error answers with its code and request id, and the event holds the request', async () => {
    const c = await collector();
    try {
      tracker.configure({ service: 'sso', url: c.url, secret: SECRET, resolveActor: (req) => ({ type: 'member', orgId: req.headers['x-test-org'] }) });
      const res = await request(app()).post('/orgs/o1/thing?x=1&token=abc').set('X-Request-Id', 'rq_test_1').set('Authorization', 'Bearer zzz').set('x-test-org', 'o1')
        .send({ name: 'A', password: 'p' });
      expect(res.status).toBe(500);
      expect(res.body.caseCode).toMatch(/^TQ-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      expect(res.body.requestId).toBe('rq_test_1');
      expect(res.headers['x-request-id']).toBe('rq_test_1');
      await tracker.flush();
      expect(c.received).toHaveLength(1);
      const { path, sig, raw, body } = c.received[0];
      expect(path).toBe('/v1/ingest');
      expect(tracker.verifySignature(SECRET, sig, 'POST', '/v1/ingest', raw)).toBe(true);
      const ev = body.events[0];
      expect(tracker.formatCode(ev.code)).toBe(res.body.caseCode);
      expect(ev.service).toBe('sso');
      expect(ev.error.type).toBe('Error');
      expect(ev.error.message).toBe('boom');
      expect(ev.request.method).toBe('POST');
      expect(ev.request.route).toBe('/orgs/:orgId/thing');
      expect(ev.request.query).toEqual({ x: '1', token: '[masked]' });
      expect(ev.request.body).toEqual({ name: 'A', password: '[masked]' });
      expect(ev.request.headers.authorization).toBeUndefined();
      expect(ev.actor).toEqual({ type: 'member', orgId: 'o1' });
      expect(ev.steps.map((s) => s.label)).toEqual(['loaded org']);
      expect(ev.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    } finally {
      c.server.close();
    }
  });

  test("a controller's own 500 gets a code with the body it sent", async () => {
    const c = await collector();
    try {
      tracker.configure({ service: 'sso', url: c.url, secret: SECRET });
      const res = await request(app()).get('/own500');
      expect(res.body).toMatchObject({ error: 'server_error', message: 'Could not do it' });
      expect(res.body.caseCode).toMatch(/^TQ-/);
      expect(res.body.requestId).toMatch(/^rq_/);
      await tracker.flush();
      const ev = c.received[0].body.events[0];
      expect(ev.error.type).toBe('AnsweredWith5xx');
      expect(ev.response.body).toEqual({ error: 'server_error', message: 'Could not do it' });
    } finally {
      c.server.close();
    }
  });

  test('answers below 500 and answers that carry a decision code are left alone', async () => {
    const ok = await request(app()).get('/ok');
    expect(ok.body).toEqual({ ok: true });
    const decision = await request(app()).get('/decision');
    expect(decision.body.caseCode).toBe('K7P-2QX');
    expect(tracker._internals.queue).toHaveLength(0);
  });

  test('the space comes from the app: an API key request is OR', async () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET, resolveSpace: (req) => (req.headers['x-api-key'] ? 'OR' : 'TQ') });
    const res = await request(app()).get('/own500').set('x-api-key', 'k');
    expect(res.body.caseCode).toMatch(/^OR-/);
  });
});

describe('queue', () => {
  test('without a collector a code is still made and nothing is queued', () => {
    const code = tracker.capture(new Error('x'));
    expect(tracker.parseCode(code)).toBeTruthy();
    expect(tracker._internals.queue).toHaveLength(0);
  });

  test('an unreachable collector keeps the events for a later try', async () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    tracker.capture(new Error('x'));
    await tracker.flush();
    expect(tracker._internals.queue).toHaveLength(1);
  });

  test('a burst of one error is cut per minute but every call gets a code', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    const codes = new Set();
    for (let i = 0; i < 100; i += 1) codes.add(tracker.capture(new Error('same')));
    expect(codes.size).toBe(100);
    expect(tracker._internals.queue.length).toBeLessThanOrEqual(30);
  });

  test('a logged error is kept as a warning once', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    const err = new Error('handled');
    tracker.noteLogged(['something failed', err]);
    tracker.noteLogged(['again', err]);
    expect(tracker._internals.queue).toHaveLength(1);
    expect(tracker._internals.queue[0].event.severity).toBe('warning');
  });
});

describe('tickets and signatures', () => {
  test('a ticket round-trips and a changed one is refused', () => {
    tracker.configure({ secret: SECRET });
    const { ticket } = tracker.issueTicket({ userId: 'u1', orgId: 'o1', role: 'admin' });
    expect(tracker.verifyTicket(ticket)).toEqual({ userId: 'u1', orgId: 'o1', workspaceId: null, role: 'admin' });
    const parts = ticket.split('.');
    const forged = `v1.${Buffer.from(JSON.stringify({ u: 'u2', exp: 9e9 })).toString('base64url')}.${parts[2]}`;
    expect(tracker.verifyTicket(forged)).toBeNull();
    expect(tracker.verifyTicket(tracker.issueTicket({ userId: 'u' }, -1).ticket)).toBeNull();
  });

  test('a signature is bound to the method, the path and the body', () => {
    const sig = tracker.sign(SECRET, 'GET', '/v1/events?a=1', '');
    expect(tracker.verifySignature(SECRET, sig, 'GET', '/v1/events?a=1', '')).toBe(true);
    expect(tracker.verifySignature(SECRET, sig, 'GET', '/v1/events?a=2', '')).toBe(false);
    expect(tracker.verifySignature('y'.repeat(40), sig, 'GET', '/v1/events?a=1', '')).toBe(false);
  });
});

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

function collector(status = 200) {
  const received = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      received.push({ method: req.method, path: req.url, key: req.headers['x-tq-errors-key'], sig: req.headers['x-tq-errors-sig'], raw, body: JSON.parse(raw || '{}') });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(status === 200 ? '{"stored":1}' : '{"error":"bad_signature"}');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, received, url: `http://127.0.0.1:${server.address().port}` })));
}

afterEach(() => {
  tracker._internals._reset();
  tracker.configure({
    url: null, secret: null, writeKeyId: null, writeKey: null, readKeyId: null, readKey: null, ticketSecret: null,
    resolveOwner: null, resolveProduct: null, product: null, enrich: null, resolveActor: null, routeOf: null, service: 'test',
  });
});

describe('codes', () => {
  test('a new code is 9 characters of the alphabet, shown XXX-XXX-XXX, and parses back', () => {
    for (let i = 0; i < 2000; i += 1) {
      const code = tracker.newCode();
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{9}$/);
      const shown = tracker.formatCode(code);
      expect(shown).toMatch(/^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);
      expect(tracker.parseCode(shown)).toBe(code);
      expect(tracker.readCode(shown)).toBe(code);
    }
  });

  test('parse takes any case, spaces and missing dashes, and the older forms', () => {
    for (const typed of ['7K2-P9Q-XMA', ' 7k2-p9q-xma ', '7K2P9QXMA', '7k2 p9q xma', '7K2P9Q-XMA', '7K2 - P9Q - XMA']) {
      expect(tracker.parseCode(typed)).toBe('7K2P9QXMA');
    }
    expect(tracker.parseCode(' tq-7k2p-9qxm ')).toBe('TQ7K2P9QXM');
    expect(tracker.parseCode('TQ7K2P9QXM')).toBe('TQ7K2P9QXM');
    expect(tracker.parseCode('0R-7K2P-9QXM')).toBe('OR7K2P9QXM');
    expect(tracker.parseCode('OR7K2P9QXM')).toBe('OR7K2P9QXM');
    expect(tracker.parseCode('7K2P-9QXM')).toBe('TQ7K2P9QXM');
    expect(tracker.formatCode('TQ7K2P9QXM')).toBe('TQ-7K2P-9QXM');
    expect(tracker.formatCode('OR7K2P9QXM')).toBe('OR-7K2P-9QXM');
    expect(tracker.formatCode('7K2P9QXMA')).toBe('7K2-P9Q-XMA');
  });

  test('decision codes, ticket numbers, support references and odd lengths are not codes', () => {
    for (const notACode of ['K7P-2QX', 'K7P2QX', 'TQ-7K2P-9QX0', '7K2P9QXM', 'canceled', 'TQ-7K3P9Q', 'TQ7K3P9Q',
      '1A2B-3C4D', '2A3B-4C5D', '7K2-P9Q-XM1', '7K2-P9Q-XMAB', 'OR-7K2P-9QX', '', null, 42]) {
      expect(tracker.parseCode(notACode)).toBeNull();
    }
    expect(tracker.formatCode('7K2-P9Q-XMA')).toBeNull();
    expect(tracker.formatCode('K7P2QX')).toBeNull();
  });

  test('readCode takes only the exact forms a program sends: never a word or a case code', () => {
    expect(tracker.readCode('7K2-P9Q-XMA')).toBe('7K2P9QXMA');
    expect(tracker.readCode('TQ-7K2P-9QXM')).toBe('TQ7K2P9QXM');
    expect(tracker.readCode('OR7K2P9QXM')).toBe('OR7K2P9QXM');
    for (const notACode of ['UNHANDLED', 'unhandled', 'REQUESTED', '7K2P9QXMA', '7k2-p9q-xma', '7K2 P9Q XMA', 'K7P-2QX', '7K2P-9QXM', null]) {
      expect(tracker.readCode(notACode)).toBeNull();
    }
  });
});

describe('masking', () => {
  test('secret fields are masked, plain values and e-mail addresses kept', () => {
    const out = tracker.maskValue({
      email: 'ada@example.com', password: 'hunter2', otpCode: '123456', error: 'INVALID_GRANT', country: 'TR',
      nested: { refreshToken: 'abc', amount: 12 }, caseCode: '7K2-P9Q-XMA', code: 'server_error', phone: '+905321234567',
    });
    expect(out.email).toBe('ada@example.com');
    expect(out.password).toBe('[masked]');
    expect(out.otpCode).toBe('[masked]');
    expect(out.error).toBe('INVALID_GRANT');
    expect(out.country).toBe('TR');
    expect(out.nested).toEqual({ refreshToken: '[masked]', amount: 12 });
    expect(out.caseCode).toBe('7K2-P9Q-XMA');
    expect(out.code).toBe('server_error');
    expect(out.phone).not.toContain('1234');
  });

  test('codes people read out stay, one-time codes are masked', () => {
    const out = tracker.maskValue({
      caseCode: '7K2-P9Q-XMA', errorCode: 'K7P-2QX', older: { caseCode: 'TQ-7K2P-9QXM' },
      a: { code: '4829-3576' }, b: { code: '482935' }, c: { code: 'ABCD2345' }, d: { code: 'WDJB-MJHT' },
      e: { code: 'TQ-7K2P-9QXM' }, f: { code: 'TQ7K2P9QXM' }, g: { code: 'server_error' }, h: { code: '7K2-P9Q-XMA' },
    });
    expect(out.caseCode).toBe('7K2-P9Q-XMA');
    expect(out.errorCode).toBe('K7P-2QX');
    expect(out.older).toEqual({ caseCode: 'TQ-7K2P-9QXM' });
    for (const key of ['a', 'b', 'c', 'd', 'e', 'f', 'h']) expect(out[key]).toEqual({ code: '[masked]' });
    expect(out.g).toEqual({ code: 'server_error' });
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

  test('device-check fields are never kept: Device risk request ids, client signals, biometrics and device fingerprints', () => {
    const body = tracker.maskBody({
      email: 'ada@example.com', password: 'p', deviceRiskRequestId: 'drr_01HZY3', device_risk_request_id: 'drr_2',
      clientSignals: { webdriver: false, plugins: 3 }, 'client-signals': 'x', biometrics: { keys: 41, mouse: 120 },
      deviceFingerprint: 'c4f1e2', device_fingerprint: 'abc', biometricsEnabled: true,
    }, 'application/json');
    expect(body.email).toBe('ada@example.com');
    for (const k of ['password', 'deviceRiskRequestId', 'device_risk_request_id', 'clientSignals', 'client-signals', 'biometrics', 'deviceFingerprint', 'device_fingerprint']) {
      expect(body[k]).toBe('[masked]');
    }
    expect(body.biometricsEnabled).toBe(true);
    const text = tracker.maskString('identify failed deviceRiskRequestId=drr_01HZY3ABC clientSignals: "bot-ish" deviceFingerprint="c4f1e2d3" biometrics: keys41');
    expect(text).toBe('identify failed deviceRiskRequestId=[masked] clientSignals: "[masked]" deviceFingerprint="[masked]" biometrics: [masked]');
    expect(tracker.maskBody('{"deviceRiskRequestId":"drr_9","clientSignals":{"a":1}}', 'text/plain')).not.toMatch(/drr_9|"a":1/);
  });

  test("Touchque Login's form field touchque_request_id is masked by its name, as deviceRiskRequestId is", () => {
    const form = { email: 'ada@example.com', touchque_request_id: 'not-yet-an-id', touchqueRequestId: 'x1', 'touchque-request-id': 'y2' };
    expect(tracker.maskBody(form, 'application/x-www-form-urlencoded')).toEqual({
      email: 'ada@example.com', touchque_request_id: '[masked]', touchqueRequestId: '[masked]', 'touchque-request-id': '[masked]',
    });
    expect(tracker.maskString('sign-in form touchque_request_id=not-yet-an-id refused')).toBe('sign-in form touchque_request_id=[masked] refused');
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET });
    tracker.capture(new Error('sign-in failed'), { method: 'POST', originalUrl: '/t/acme/sign-in?touchque_request_id=not-yet-an-id', query: { touchque_request_id: 'not-yet-an-id' }, headers: {} });
    expect(tracker._internals.queue[0].event.request.query).toEqual({ touchque_request_id: '[masked]' });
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

describe('host', () => {
  test('an event names the VM from TQ_HOST_NAME, else the machine it ran on', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    const was = process.env.TQ_HOST_NAME;
    try {
      process.env.TQ_HOST_NAME = ' app-b ';
      tracker.capture(new Error('one'));
      tracker.reference(null, { type: 'SignInError' });
      delete process.env.TQ_HOST_NAME;
      tracker.capture(new Error('two'));
    } finally {
      if (was === undefined) delete process.env.TQ_HOST_NAME; else process.env.TQ_HOST_NAME = was;
    }
    expect(tracker._internals.queue.map((q) => q.event.host)).toEqual(['app-b', 'app-b', require('os').hostname()]);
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
      expect(res.body.caseCode).toMatch(/^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);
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
      expect(res.body.caseCode).toMatch(/^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);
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

  test('the owner and the product come from the app, never from the code', async () => {
    tracker.configure({
      service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET,
      resolveOwner: (req) => (req.headers['x-platform'] ? 'touchque' : null),
      resolveProduct: (req) => (req.headers['x-api-key'] ? 'two_factor_api' : null),
      product: 'sso',
    });
    const res = await request(app()).get('/own500').set('x-api-key', 'k');
    expect(res.body.caseCode).toMatch(/^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);
    const event = tracker._internals.queue.at(-1).event;
    expect(event.product).toBe('two_factor_api');
    expect(event.owner).toBeUndefined();
    expect(event.space).toBeUndefined();
    await request(app()).get('/own500').set('x-platform', '1');
    expect(tracker._internals.queue.at(-1).event).toMatchObject({ owner: 'touchque', product: 'sso' });
  });

  test('an owner or product that is not one of ours is left out', async () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET, resolveOwner: () => 'OR', resolveProduct: () => 'Two Factor!' });
    await request(app()).get('/own500');
    const event = tracker._internals.queue.at(-1).event;
    expect(event.owner).toBeUndefined();
    expect(event.product).toBeUndefined();
  });
});

describe('reference', () => {
  test('a situation Touchque handled gets its own event code, and the event carries its masked details', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    const shown = tracker.reference(null, {
      type: 'SignInError', message: 'This sign-in request cannot be used', errorCode: 'app_request_invalid', status: 400,
      data: { clientId: 'dashboard-client', token: 'abc' },
    });
    expect(shown).toMatch(/^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);
    expect(tracker._internals.queue).toHaveLength(1);
    const { event } = tracker._internals.queue[0];
    expect(event.code).toBe(tracker.parseCode(shown));
    expect(event.space).toBeUndefined();
    expect(event.owner).toBeUndefined();
    expect(event.kind).toBe('reference');
    expect(event.severity).toBe('warning');
    expect(event.error).toEqual({ type: 'SignInError', message: 'This sign-in request cannot be used', status: 400, code: 'app_request_invalid' });
    expect(event.response).toEqual({ status: 400 });
    expect(event.data).toEqual({ clientId: 'dashboard-client', token: '[masked]' });
  });

  test('the request goes along without its body', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    const req = {
      method: 'POST', originalUrl: '/sso/authenticate?x=1', query: { x: '1' }, ip: '203.0.113.5',
      headers: { 'content-type': 'application/json', 'user-agent': 'UA' }, body: { email: 'ada@example.com', password: 'p' },
    };
    tracker.reference(req, { type: 'SignInError', errorCode: 'app_request_invalid', status: 400 });
    const { event } = tracker._internals.queue[0];
    expect(event.request.method).toBe('POST');
    expect(event.request.query).toEqual({ x: '1' });
    expect(event.request.body).toBeUndefined();
  });

  test('without a collector a reference code is still made and nothing is queued', () => {
    expect(tracker.reference(null, { type: 'SignInError' })).toMatch(/^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/);
    expect(tracker._internals.queue).toHaveLength(0);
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

  test('a batch the collector refuses goes to the log and is not sent again', async () => {
    const c = await collector(401);
    const written = [];
    const write = process.stdout.write;
    process.stdout.write = (chunk, ...rest) => {
      if (String(chunk).includes('tq_error_event')) { written.push(String(chunk)); return true; }
      return write.call(process.stdout, chunk, ...rest);
    };
    try {
      tracker.configure({ service: 'sso', url: c.url, secret: SECRET });
      const shown = tracker.capture(new Error('refused'));
      await tracker.flush();
      expect(c.received).toHaveLength(1);
      expect(tracker._internals.queue).toHaveLength(0);
      expect(written).toHaveLength(1);
      expect(JSON.parse(written[0]).tq_error_event.code).toBe(tracker.parseCode(shown));
    } finally {
      process.stdout.write = write;
      c.server.close();
    }
  });

  test('enrich may add to a batch before it is sent, and a failing enrich still sends it', async () => {
    const c = await collector();
    try {
      tracker.configure({
        service: 'auth', url: c.url, secret: SECRET,
        enrich: async (events) => { for (const e of events) e.actor = { ...(e.actor || {}), orgId: 'org-1' }; },
      });
      tracker.capture(new Error('one'), null, { actor: { type: 'api_key', workspaceId: 'int-1' } });
      await tracker.flush();
      expect(c.received[0].body.events[0].actor).toEqual({ type: 'api_key', workspaceId: 'int-1', orgId: 'org-1' });
      tracker.configure({ enrich: () => { throw new Error('lookup down'); } });
      tracker.capture(new Error('two'));
      await tracker.flush();
      expect(c.received).toHaveLength(2);
      expect(c.received[1].body.events[0].error.message).toBe('two');
    } finally {
      c.server.close();
    }
  });

  test('a burst of one error is cut per minute but every call gets a code', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    const codes = new Set();
    for (let i = 0; i < 100; i += 1) codes.add(tracker.capture(new Error('same')));
    expect(codes.size).toBe(100);
    expect(tracker._internals.queue.length).toBeLessThanOrEqual(30);
  });

  test("one organisation's burst does not cut another organisation's events of the same error", () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET });
    const realNow = Date.now;
    Date.now = () => 1800000000000; // one minute throughout
    try {
      for (let i = 0; i < 40; i += 1) tracker.capture(new Error('same'), null, { actor: { type: 'api_key', workspaceId: 'int-a' } });
      const fromA = tracker._internals.queue.length;
      expect(fromA).toBeLessThanOrEqual(30);
      tracker.capture(new Error('same'), null, { actor: { type: 'api_key', workspaceId: 'int-b' } });
      tracker.capture(new Error('same'), null, { actor: { type: 'member', orgId: 'org-c' } });
      expect(tracker._internals.queue).toHaveLength(fromA + 2);
    } finally {
      Date.now = realNow;
    }
  });

  test('requests naming many organisations cannot multiply the allowance: past 10 a minute they count with the rest', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    const realNow = Date.now;
    Date.now = () => 1800000000000; // one minute throughout
    try {
      for (let i = 0; i < 200; i += 1) tracker.capture(new Error('made up'), null, { actor: { type: 'anonymous', orgId: `org-${i}` } });
    } finally {
      Date.now = realNow;
    }
    const orgs = tracker._internals.queue.map((q) => q.event.actor.orgId);
    expect(orgs).toHaveLength(10 + 30);
    expect(orgs.slice(0, 10)).toEqual(Array.from({ length: 10 }, (_, i) => `org-${i}`));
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

describe('bursts and stubs', () => {
  const T = 1800000000000; // the start of a minute
  const at = (ms, fn) => {
    const realNow = Date.now;
    Date.now = () => ms;
    try { return fn(); } finally { Date.now = realNow; }
  };
  const queued = () => tracker._internals.queue.map((q) => q.event);
  const stubsQueued = () => queued().filter((e) => e.kind === 'stubs');

  test("a burst's left-out codes go in one stub per error, organisation and minute, once that minute is over", () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET });
    const actor = { type: 'member', userId: 'u1', orgId: 'org-a', role: 'admin' };
    const shown = at(T + 1000, () => Array.from({ length: 40 }, () => tracker.capture(new Error('same 42'), null, { actor })));
    expect(new Set(shown).size).toBe(40);
    const events = queued();
    expect(events).toHaveLength(30);
    for (const e of events) expect(e.suppressed).toBeUndefined();
    at(T + 59000, () => tracker._internals.releaseStubs(false));
    at(T + 61999, () => tracker._internals.releaseStubs(false));
    expect(stubsQueued()).toHaveLength(0);
    at(T + 62000, () => tracker._internals.releaseStubs(false));
    const stubs = stubsQueued();
    expect(stubs).toHaveLength(1);
    const [stub] = stubs;
    expect(stub).toMatchObject({
      v: 1, kind: 'stubs', service: 'auth', severity: 'error', fingerprint: events[0].fingerprint, occurredAt: new Date(T).toISOString(),
      suppressed: 10, actor: { orgId: 'org-a' }, error: { type: 'Error', message: 'same 42' },
    });
    expect(Object.keys(stub.actor)).toEqual(['orgId']);
    expect(stub.droppedCodes).toEqual(shown.slice(30).map((c) => tracker.parseCode(c)));
    expect(stub.code).toMatch(/^[A-HJ-NP-Z2-9]{9}$/);
    expect(stub.droppedCodes).not.toContain(stub.code);
    expect(stub.host).toBeTruthy();
    expect(tracker._internals.stubs.size).toBe(0);
  });

  test('an organisation past the allowance of organisations still gets a stub that names it, and only it', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    at(T, () => {
      for (let i = 0; i < 10; i += 1) tracker.capture(new Error('made up'), null, { actor: { type: 'anonymous', orgId: `org-${i}` } });
      for (let i = 0; i < 31; i += 1) tracker.capture(new Error('made up'), null, { actor: { type: 'member', userId: 'u9', orgId: 'org-late' } });
      tracker.capture(new Error('made up'), null, { actor: { type: 'api_key', workspaceId: 'ws-1', apiKeyId: 'k1' } });
      tracker.capture(new Error('made up'), null, { actor: { type: 'api_key', orgId: 'org-both', workspaceId: 'ws-2' } });
      tracker.capture(new Error('made up'));
    });
    at(T + 62000, () => tracker._internals.releaseStubs(false));
    const byScope = Object.fromEntries(stubsQueued().map((s) => [JSON.stringify(s.actor || null), s.suppressed]));
    expect(byScope).toEqual({ '{"orgId":"org-late"}': 1, '{"workspaceId":"ws-1"}': 1, '{"orgId":"org-both","workspaceId":"ws-2"}': 1, null: 1 });
  });

  test('a stub lists 1,000 codes at most, then only counts them, and stays far under the event cap', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    at(T, () => { for (let i = 0; i < 1035; i += 1) tracker.capture(new Error('loop')); });
    at(T + 62000, () => tracker._internals.releaseStubs(false));
    const [stub] = stubsQueued();
    expect(stub.droppedCodes).toHaveLength(1000);
    expect(stub.suppressed).toBe(1005);
    expect(JSON.stringify(stub).length).toBeLessThanOrEqual(16 * 1024);
  });

  test('past 1,000 stubs held at once, a code counts with the stub of its error that names no one', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    at(T, () => {
      for (let i = 0; i < 31; i += 1) tracker.capture(new Error('flood'));
      for (let i = 0; i < 1010; i += 1) tracker.capture(new Error('flood'), null, { actor: { type: 'anonymous', orgId: `org-${i}` } });
    });
    expect(tracker._internals.stubs.size).toBe(1000);
    at(T + 62000, () => tracker._internals.releaseStubs(false));
    expect(stubsQueued().find((s) => !s.actor).suppressed).toBe(2);
  });

  test('a stub waits for room in the queue rather than push an event out', () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    at(T, () => { for (let i = 0; i < 31; i += 1) tracker.capture(new Error('busy')); });
    const queue = tracker._internals.queue;
    const filler = queue[0];
    while (queue.length < 500) queue.push({ ...filler, event: { ...filler.event, code: tracker.newCode() } });
    at(T + 62000, () => tracker._internals.releaseStubs(false));
    expect(stubsQueued()).toHaveLength(0);
    expect(queue).toHaveLength(500);
    queue.splice(0, 100);
    at(T + 62000, () => tracker._internals.releaseStubs(false));
    expect(stubsQueued()).toHaveLength(1);
  });

  test("flush sends the current minute's stub with the events, which carry no count of their own", async () => {
    const c = await collector();
    try {
      tracker.configure({ service: 'sso', url: c.url, secret: SECRET });
      at(Date.now(), () => { for (let i = 0; i < 35; i += 1) tracker.capture(new Error('shutting down')); });
      await tracker.flush();
      const sent = c.received.flatMap((r) => r.body.events);
      expect(sent.filter((e) => e.kind === 'server')).toHaveLength(30);
      expect(sent.filter((e) => e.kind === 'stubs').map((e) => e.suppressed)).toEqual([5]);
      expect(sent.filter((e) => e.suppressed !== undefined && e.kind !== 'stubs')).toHaveLength(0);
      expect(tracker._internals.stubs.size).toBe(0);
      expect(tracker._internals.queue).toHaveLength(0);
    } finally {
      c.server.close();
    }
  });

  test("a batch stays under the collector's body limit, and one larger event still goes alone", () => {
    const queue = tracker._internals.queue;
    for (let i = 0; i < 50; i += 1) queue.push({ event: { v: 1, code: tracker.newCode(), pad: 'a'.repeat(20000) }, at: Date.now() });
    expect(tracker._internals.takeBatch()).toHaveLength(24);
    expect(queue).toHaveLength(26);
    queue.length = 0;
    queue.push({ event: { v: 1, code: tracker.newCode(), pad: 'a'.repeat(600000) }, at: Date.now() });
    queue.push({ event: { v: 1, code: tracker.newCode() }, at: Date.now() });
    expect(tracker._internals.takeBatch()).toHaveLength(1);
    expect(queue).toHaveLength(1);
  });
});

describe('logged errors and 5xx answers', () => {
  const CODE = /^[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}-[A-HJ-NP-Z2-9]{3}$/;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  let printed;
  let quiet;

  function app() {
    const a = express();
    a.use(express.json());
    a.use(tracker.requestId());
    a.use(tracker.answer500());
    a.get('/logged500', (req, res) => {
      const err = new Error('save failed', { cause: new Error('db down') });
      console.error('Saving failed:', err);
      res.status(500).json({ error: 'server_error' });
    });
    a.get('/warned500', (req, res) => {
      tracker.noteLogged(['Lookup failed', new Error('lookup')]);
      res.status(500).json({ error: 'server_error' });
    });
    a.get('/warned-ok', (req, res) => {
      tracker.noteLogged(['Lookup failed', new Error('lookup')]);
      res.json({ ok: true });
    });
    a.get('/logged-message', (req, res) => {
      res.status(502).json({ error: tracker.logged(new Error('upstream otp: 482913 refused')) });
    });
    a.get('/text503', (req, res) => res.status(503).send('Service down'));
    a.get('/end500', (req, res) => { res.statusCode = 500; res.end(); });
    a.get('/send500', (req, res) => res.status(500).type('application/json').send(JSON.stringify({ error: 'server_error' })));
    a.get('/rpc500', (req, res) => res.status(500).type('application/json')
      .send(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: 1 })));
    a.get('/rpc500-json', (req, res) => res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: 2 }));
    a.get('/rpc500-coded', (req, res) => {
      const caseCode = tracker.capture(new Error('tool broke'), req, { status: 500 });
      res.status(500).type('application/json')
        .send(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error', data: { caseCode, requestId: req.id } }, id: null }));
    });
    return a;
  }

  // console.error is quiet here: the tracker wraps whatever console.error is
  // when a request starts, so what it sees is still checked.
  const quietConsole = () => {
    printed = [];
    quiet = console.error;
    console.error = (...args) => { printed.push(args); };
  };
  const restoreConsole = () => { console.error = quiet; };

  test('a 500 after a logged error files that error: its stack, its cause with its stack, and where the answer was sent', async () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    quietConsole();
    try {
      const res = await request(app()).get('/logged500');
      await settle();
      expect(res.status).toBe(500);
      expect(res.body.caseCode).toMatch(CODE);
      expect(printed).toHaveLength(1);
      expect(tracker._internals.queue).toHaveLength(1);
      const { event } = tracker._internals.queue[0];
      expect(tracker.formatCode(event.code)).toBe(res.body.caseCode);
      expect(event.severity).toBe('error');
      expect(event.error.type).toBe('Error');
      expect(event.error.message).toBe('save failed');
      expect(event.error.stack).toMatch(/errorTracker\.test\.js/);
      expect(event.error.cause[0].message).toBe('db down');
      expect(event.error.cause[0].stack).toMatch(/errorTracker\.test\.js/);
      expect(event.data.answered).toBe(500);
      expect(event.data.log).toBe('Saving failed:');
      expect(event.data.answeredAt).toMatch(/errorTracker\.test\.js/);
      expect(event.response).toMatchObject({ status: 500, body: { error: 'server_error' } });
    } finally {
      restoreConsole();
    }
  });

  test('a logged warning that ends in a 500 keeps its one code and becomes the error', async () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    const res = await request(app()).get('/warned500');
    await settle();
    expect(tracker._internals.queue).toHaveLength(1);
    const item = tracker._internals.queue[0];
    expect(tracker.formatCode(item.event.code)).toBe(res.body.caseCode);
    expect(item.event.severity).toBe('error');
    expect(item.event.error.message).toBe('lookup');
    expect(item.event.data).toMatchObject({ log: 'Lookup failed', answered: 500 });
    expect(item.hold).toBe(false);
  });

  test('a warning of a request that answers 200 waits for the answer, then goes out once', async () => {
    const c = await collector();
    try {
      tracker.configure({ service: 'sso', url: c.url, secret: SECRET });
      const res = await request(app()).get('/warned-ok');
      await settle();
      expect(res.body).toEqual({ ok: true });
      expect(tracker._internals.queue).toHaveLength(1);
      expect(tracker._internals.queue[0].hold).toBe(false);
      await tracker.flush();
      expect(c.received).toHaveLength(1);
      expect(c.received[0].body.events[0].severity).toBe('warning');
    } finally {
      c.server.close();
    }
  });

  test('logged() keeps the error for the request and gives its masked message on one line', async () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    expect(tracker.logged(new Error('otp: 482913\n  failed'))).toBe('otp: [masked] failed');
    expect(tracker.logged('sent to 05321234567')).toBe('sent to 0••••••••67');
    expect(tracker.logged(undefined)).toBe('undefined');
    expect(tracker.logged({ toString() { throw new Error('no'); } })).toBe('error');
    const res = await request(app()).get('/logged-message');
    await settle();
    expect(res.body.error).toBe('upstream otp: [masked] refused');
    expect(tracker._internals.queue).toHaveLength(1);
    const { event } = tracker._internals.queue[0];
    expect(event.error.type).toBe('Error');
    expect(event.error.message).toBe('upstream otp: [masked] refused');
    expect(event.data.answered).toBe(502);
  });

  test('a 5xx sent as text or with res.end gets an event when the answer is done', async () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    expect((await request(app()).get('/text503')).status).toBe(503);
    expect((await request(app()).get('/end500')).status).toBe(500);
    await settle();
    const events = tracker._internals.queue.map((q) => q.event);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ error: { type: 'AnsweredWith5xx', message: 'HTTP 503' }, response: { status: 503, body: 'Service down' } });
    expect(events[0].error.stack).toMatch(/errorTracker\.test\.js/);
    expect(events[0].error.stack).not.toMatch(/errorTracker\.js/);
    expect(events[1]).toMatchObject({ error: { type: 'AnsweredWith5xx', message: 'HTTP 500' }, response: { status: 500 } });
  });

  test('a JSON body sent with res.send gets its code; a JSON-RPC answer carries it in error.data only', async () => {
    tracker.configure({ service: 'mcp', url: 'http://127.0.0.1:9', secret: SECRET });
    const sent = await request(app()).get('/send500');
    expect(sent.body.caseCode).toMatch(CODE);
    expect(sent.body.requestId).toMatch(/^rq_/);
    for (const path of ['/rpc500', '/rpc500-json']) {
      const rpc = await request(app()).get(path);
      expect(Object.keys(rpc.body).sort().join(',')).toBe('error,id,jsonrpc');
      expect(rpc.body.error.data.caseCode).toMatch(CODE);
      expect(rpc.body.error.data.requestId).toMatch(/^rq_/);
      expect(rpc.body.error.code).toBe(-32603);
    }
    const coded = await request(app()).get('/rpc500-coded');
    await settle();
    const events = tracker._internals.queue.map((q) => q.event);
    expect(events).toHaveLength(4);
    expect(tracker.formatCode(events[3].code)).toBe(coded.body.error.data.caseCode);
    expect(events[3].error.message).toBe('tool broke');
  });

  test('two requestId and answer500 on one request keep one context and file once', async () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    const a = express();
    a.use(tracker.requestId());
    a.use(tracker.answer500());
    a.use(tracker.requestId());
    a.use(tracker.answer500());
    a.get('/x', (req, res) => { tracker.logged(new Error('inner')); res.status(500).json({ error: 'server_error' }); });
    const res = await request(a).get('/x');
    await settle();
    expect(res.body.caseCode).toMatch(CODE);
    expect(tracker._internals.queue).toHaveLength(1);
    expect(tracker._internals.queue[0].event.error.message).toBe('inner');
  });
});

describe('jobs', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  const queued = () => tracker._internals.queue.map((q) => q.event);
  let printed;
  let quiet;
  // console.error is quiet here: trackJob wraps whatever console.error is when a run starts.
  const quietConsole = () => {
    printed = [];
    quiet = console.error;
    console.error = (...args) => { printed.push(args); };
  };
  const restoreConsole = () => { console.error = quiet; };

  test('a run that works sends one jobrun event: its name, schedule, start, time taken and ok', async () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    let given;
    const run = tracker.trackJob('sso:invite-email-sweep', { schedule: '17 * * * *', everySec: 3600 }, async (arg) => {
      given = arg;
      await settle();
    });
    expect(await run('manual')).toBeUndefined();
    expect(given).toBe('manual');
    const events = queued();
    expect(events).toHaveLength(1);
    const [e] = events;
    expect(e).toMatchObject({
      v: 1, kind: 'jobrun', owner: 'touchque', service: 'sso',
      job: { name: 'sso:invite-email-sweep', schedule: '17 * * * *', everySec: 3600, ok: true, errorCode: null, worker: null },
    });
    expect(e.code).toMatch(/^[A-HJ-NP-Z2-9]{9}$/);
    expect(e.host).toBeTruthy();
    expect(Date.parse(e.job.startedAt) <= Date.parse(e.occurredAt)).toBe(true);
    expect(e.job.ms >= 0 && e.job.ms === Date.parse(e.occurredAt) - Date.parse(e.job.startedAt)).toBe(true);
  });

  test('an error logged during a run fails it: filed once with its stack and the line that logged it, and the run names its code', async () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET });
    quietConsole();
    try {
      const run = tracker.trackJob('auth:retention', { schedule: '30 3 * * *' }, async () => {
        try {
          await Promise.reject(new Error('cleanup failed', { cause: new Error('ECONNRESET') }));
        } catch (err) {
          console.error('Retention failed:', tracker.logged(err));
        }
      });
      await run();
    } finally {
      restoreConsole();
    }
    expect(printed).toEqual([['Retention failed:', 'cleanup failed']]);
    const events = queued();
    expect(events.map((e) => e.kind)).toEqual(['server', 'jobrun']);
    const [failure, jobrun] = events;
    expect(failure).toMatchObject({
      severity: 'error', owner: 'touchque', error: { type: 'Error', message: 'cleanup failed' }, data: { job: 'auth:retention', log: 'Retention failed:' },
    });
    expect(failure.error.stack).toMatch(/errorTracker\.test\.js/);
    expect(failure.error.cause[0].message).toBe('ECONNRESET');
    expect(failure.request).toBeUndefined();
    expect(jobrun.job).toMatchObject({ name: 'auth:retention', schedule: '30 3 * * *', everySec: null, ok: false, errorCode: failure.code });
  });

  test('an error logged and then thrown is filed once; the logger makes no warning of its own in a job', async () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    const first = new Error('first try failed');
    const err = new Error('sweep broke');
    const run = tracker.trackJob('sso:directory-sync', { everySec: 60 }, async () => {
      tracker.noteLogged(['Directory sync retry', first]);
      tracker.noteLogged(['Directory sync failed', err]);
      throw err;
    });
    await run();
    const events = queued();
    expect(events.map((e) => `${e.kind}/${e.severity || ''}`)).toEqual(['server/error', 'jobrun/']);
    expect(events[0].error.message).toBe('sweep broke');
    expect(events[0].data).toEqual({ job: 'sso:directory-sync', log: 'Directory sync failed', alsoLogged: [{ type: 'Error', message: 'first try failed' }] });
    expect(events[1].job).toMatchObject({ everySec: 60, ok: false, errorCode: events[0].code });
  });

  test('an error the job captured itself is the failure; a thrown value that is no Error still fails the run', async () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    let own;
    await tracker.trackJob('sso:module-lifecycle', {}, () => { own = tracker.capture(new Error('own capture')); })();
    // eslint-disable-next-line no-throw-literal
    await tracker.trackJob('SSO Mail Sweep!', () => { throw 'plain text'; })();
    const events = queued();
    expect(events.map((e) => e.kind)).toEqual(['server', 'jobrun', 'server', 'jobrun']);
    expect(events[1].job).toMatchObject({ name: 'sso:module-lifecycle', ok: false, errorCode: tracker.parseCode(own) });
    expect(events[2].error.message).toBe('plain text');
    expect(events[3].job).toMatchObject({ name: 'sso-mail-sweep', schedule: null, everySec: null, ok: false, errorCode: events[2].code });
  });

  test('two runs at once keep their own errors, and a run started inside a request is not that request', async () => {
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const run = tracker.trackJob('sso:overlap', {}, async (which) => {
      if (which === 'a') await gate;
      else tracker.logged(new Error(`run ${which} failed`));
    });
    const a = run('a');
    const req = { method: 'POST', originalUrl: '/staff/jobs/run', headers: {} };
    await tracker._internals.als.run({ req, steps: [] }, () => run('b'));
    release();
    await a;
    const runs = queued().filter((e) => e.kind === 'jobrun');
    expect(runs.map((e) => e.job.ok)).toEqual([false, true]);
    const failure = queued().find((e) => e.kind === 'server');
    expect(failure.error.message).toBe('run b failed');
    expect(failure.request).toBeUndefined();
    expect(req._tqCode).toBeUndefined();
  });

  test('the run names the role of the process that ran it', async () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET });
    const was = process.env.TQ_ROLE;
    try {
      process.env.TQ_ROLE = 'worker';
      await tracker.trackJob('auth:a', {}, () => {})();
      process.env.TQ_ROLE = 'api,ciam';
      await tracker.trackJob('auth:b', {}, () => {})();
    } finally {
      if (was === undefined) delete process.env.TQ_ROLE; else process.env.TQ_ROLE = was;
    }
    expect(queued().map((e) => e.job.worker)).toEqual(['worker', 'api-ciam']);
  });

  test('without a collector a run still works and nothing is queued', async () => {
    let ran = false;
    await tracker.trackJob('sso:quiet', {}, () => { ran = true; })();
    expect(ran).toBe(true);
    expect(tracker._internals.queue).toHaveLength(0);
  });
});

describe('crashes', () => {
  // The tracker's own stdout lines ({"tq_error_fatal": ...} and {"tq_error_event": ...}), taken out of the output.
  function trackerLines() {
    const lines = [];
    const write = process.stdout.write;
    process.stdout.write = (chunk, ...rest) => {
      if (/^\{"tq_error_(event|fatal)":/.test(String(chunk))) { lines.push(JSON.parse(String(chunk))); return true; }
      return write.call(process.stdout, chunk, ...rest);
    };
    return { lines, restore: () => { process.stdout.write = write; } };
  }
  const kinds = (lines) => lines.map((line) => Object.keys(line)[0]);

  test('a crash is sent before a process that exits on it may exit; stdout gets only its short line', async () => {
    const c = await collector();
    const exits = [];
    const realExit = process.exit;
    const release = tracker._internals.cfg.release;
    const out = trackerLines();
    process.exit = (n) => { exits.push({ n, received: c.received.length }); };
    try {
      tracker.configure({ service: 'mcp', release: 'r-crash', url: c.url, secret: SECRET, resolveActor: () => ({ type: 'member', userId: 'user-7', orgId: 'org-7' }) });
      const req = { method: 'POST', originalUrl: '/mcp', ip: '203.0.113.5', headers: { 'content-type': 'application/json', 'user-agent': 'UA' }, body: { note: 'for jane@example.com' } };
      const shown = tracker._internals.als.run({ req, steps: [] }, () => tracker._internals.fatal('uncaughtException', new Error('crashed for jane@example.com'), { exit: true }));
      for (let i = 0; i < 100 && !exits.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(exits).toEqual([{ n: 1, received: 1 }]);
      const ev = c.received[0].body.events[0];
      expect(ev).toMatchObject({ code: tracker.parseCode(shown), severity: 'fatal', kind: 'crash', data: { kind: 'uncaughtException' }, error: { message: 'crashed for jane@example.com' }, request: { path: '/mcp' }, actor: { userId: 'user-7' } });
      expect(out.lines).toEqual([{ tq_error_fatal: { code: shown, kind: 'crash', service: 'mcp', release: 'r-crash', fingerprint: ev.fingerprint, error: 'Error', occurredAt: ev.occurredAt } }]);
      // A process that goes on after a crash is not ended; delivered, the crash again leaves only its short line.
      const again = tracker._internals.fatal('unhandledRejection', 'not an Error');
      await tracker.flush();
      expect(exits).toHaveLength(1);
      expect(c.received).toHaveLength(2);
      expect(kinds(out.lines)).toEqual(['tq_error_fatal', 'tq_error_fatal']);
      expect(out.lines[1].tq_error_fatal.code).toBe(again);
      expect(JSON.stringify(out.lines)).not.toMatch(/jane|crashed|not an Error|user-7|\/mcp/);
    } finally {
      process.exit = realExit;
      out.restore();
      tracker.configure({ release });
      c.server.close();
    }
  });

  test('a crash the collector does not get follows its short line in full, once, and leaves the queue', async () => {
    // The collector answers 500.
    const c = await collector(500);
    let out = trackerLines();
    try {
      tracker.configure({ service: 'auth', url: c.url, secret: SECRET });
      const shown = tracker._internals.fatal('unhandledRejection', new Error('crashed while the collector fails'));
      await tracker.flush();
      expect(c.received).toHaveLength(1);
      expect(kinds(out.lines)).toEqual(['tq_error_fatal', 'tq_error_event']);
      expect(out.lines[0].tq_error_fatal.code).toBe(shown);
      expect(out.lines[1].tq_error_event).toMatchObject({ code: tracker.parseCode(shown), severity: 'fatal', error: { message: 'crashed while the collector fails' } });
      expect(tracker._internals.queue).toHaveLength(0);
      await tracker.flush();
      tracker._internals.spillCrashes();
      expect(out.lines).toHaveLength(2);
    } finally {
      out.restore();
      c.server.close();
    }
    // Nobody listens, and the process exits on the crash: the event is written before the exit.
    tracker._internals._reset();
    const exits = [];
    const realExit = process.exit;
    out = trackerLines();
    process.exit = (n) => { exits.push({ n, lines: out.lines.length }); };
    try {
      tracker.configure({ service: 'mcp', url: 'http://127.0.0.1:9', secret: SECRET });
      const shown = tracker._internals.fatal('uncaughtException', new Error('crashed again'), { exit: true });
      for (let i = 0; i < 300 && !exits.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(exits).toEqual([{ n: 1, lines: 2 }]);
      expect(kinds(out.lines)).toEqual(['tq_error_fatal', 'tq_error_event']);
      expect(out.lines[1].tq_error_event).toMatchObject({ code: tracker.parseCode(shown), error: { message: 'crashed again' } });
      expect(tracker._internals.queue).toHaveLength(0);
    } finally {
      process.exit = realExit;
      out.restore();
    }
  });

  test('a crash the collector refuses is written in full once, as any refused event', async () => {
    const c = await collector(401);
    const out = trackerLines();
    try {
      tracker.configure({ service: 'dashbe', url: c.url, secret: SECRET });
      const shown = tracker._internals.fatal('unhandledRejection', new Error('refused crash'));
      await tracker.flush();
      expect(c.received).toHaveLength(1);
      expect(kinds(out.lines)).toEqual(['tq_error_fatal', 'tq_error_event']);
      expect(out.lines[1].tq_error_event.code).toBe(tracker.parseCode(shown));
      expect(tracker._internals.queue).toHaveLength(0);
      tracker._internals.spillCrashes();
      expect(out.lines).toHaveLength(2);
    } finally {
      out.restore();
      c.server.close();
    }
  });

  test('a crash still on its way when the process exits is written in full then, once; one exit listener for any number of crashes', async () => {
    const asked = [];
    const held = [];
    const server = http.createServer((req, res) => { asked.push(req.url); held.push(res); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const out = trackerLines();
    try {
      tracker.configure({ service: 'sso', url: `http://127.0.0.1:${server.address().port}`, secret: SECRET });
      const first = tracker._internals.fatal('uncaughtException', new Error('crashed while the collector hangs'));
      const second = tracker._internals.fatal('unhandledRejection', new Error('and again'));
      for (let i = 0; i < 100 && !asked.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(asked).toEqual(['/v1/ingest']);
      expect(kinds(out.lines)).toEqual(['tq_error_fatal', 'tq_error_fatal']);
      expect(process.listeners('exit').filter((fn) => fn === tracker._internals.spillCrashes)).toHaveLength(1);
      // What the process's 'exit' runs.
      tracker._internals.spillCrashes();
      tracker._internals.spillCrashes();
      expect(kinds(out.lines)).toEqual(['tq_error_fatal', 'tq_error_fatal', 'tq_error_event', 'tq_error_event']);
      expect(out.lines.slice(2).map((line) => line.tq_error_event.code)).toEqual([tracker.parseCode(first), tracker.parseCode(second)]);
    } finally {
      // The collector answers at last: the send ends, and nothing more is written.
      tracker._internals._reset();
      for (const res of held) { res.writeHead(500); res.end(); }
      await tracker.flush();
      server.close();
      out.restore();
    }
    expect(out.lines).toHaveLength(4);
  });
});

describe('people and device checks', () => {
  test('a request that sets tqNoBody (a device-check report) is sent without its body; others keep theirs', () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET });
    const report = '{"v":1,"signals":{"canvas":"c4f1e2d3","fonts":41}}';
    const req = (extra) => ({
      method: 'POST', originalUrl: '/device-risk/identify', ip: '203.0.113.5',
      headers: { 'content-type': 'text/plain', 'content-length': String(report.length), 'user-agent': 'UA' }, body: report, ...extra,
    });
    tracker.capture(new Error('identify failed'), req({ tqNoBody: true }), { status: 500 });
    tracker._internals.als.run({ req: req({ tqNoBody: true }), steps: [] }, () => tracker.noteLogged(['Identify relay failed', new Error('relay failed')]));
    tracker.capture(new Error('identify failed'), req({}), { status: 500 });
    const events = tracker._internals.queue.map((q) => q.event);
    expect(events.map((e) => `${e.severity} ${e.error.message}`)).toEqual(['error identify failed', 'warning relay failed', 'error identify failed']);
    const [left, warned, kept] = events;
    expect(left.request.method).toBe('POST');
    expect(left.request.route).toBe('/device-risk/identify');
    expect(left.request.body).toBeUndefined();
    expect(JSON.stringify(left)).not.toContain('signals');
    expect(warned.request.body).toBeUndefined();
    expect(kept.request.body).toBe(report);
  });

  test('an event never carries a session hash, whoever names the actor; the signing-in actor goes as it is', async () => {
    const c = await collector();
    try {
      tracker.configure({
        service: 'sso', url: c.url, secret: SECRET,
        resolveActor: (req) => (req.headers['x-signing-in']
          ? { type: 'member', userId: 'u1', orgId: 'o1', role: 'signing_in' }
          : { type: 'member', userId: 'u2', orgId: 'o2', sessionHash: 'h1' }),
        enrich: (events) => { for (const e of events) if (e.actor && e.actor.userId === 'u3') e.actor.sessionHash = 'h2'; },
      });
      const req = (headers) => ({ method: 'GET', originalUrl: '/sso/authorize', headers });
      tracker.capture(new Error('one'), req({ 'x-signing-in': '1' }));
      tracker.capture(new Error('two'), req({}));
      tracker.reference(req({}), { type: 'SignInError', errorCode: 'app_request_invalid' });
      tracker.capture(new Error('three'), null, { actor: { type: 'member', userId: 'u3', sessionHash: 'h3' } });
      await tracker.flush();
      const events = c.received.flatMap((r) => r.body.events);
      expect(events.map((e) => e.actor)).toEqual([
        { type: 'member', userId: 'u1', orgId: 'o1', role: 'signing_in' },
        { type: 'member', userId: 'u2', orgId: 'o2' },
        { type: 'member', userId: 'u2', orgId: 'o2' },
        { type: 'member', userId: 'u3' },
      ]);
      expect(c.received.map((r) => r.raw).join('')).not.toContain('sessionHash');
    } finally {
      c.server.close();
    }
  });

  test('a request marked tqNoBody keeps the route Express matched as its path and no query; its route and fingerprint stay as they were', () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET });
    const req = (extra) => ({
      method: 'GET', originalUrl: '/device-risk/accounts/ada%40example.com?visitorId=tqv_Vb5Nc1Wd7Xe3Yf9Zg2Ah&from=2026-12-01',
      baseUrl: '/device-risk', route: { path: '/accounts/:externalUsername' }, query: { visitorId: 'tqv_Vb5Nc1Wd7Xe3Yf9Zg2Ah', from: '2026-12-01' },
      headers: { 'user-agent': 'UA' }, ...extra,
    });
    const err = new Error('store unavailable');
    tracker.capture(err, req({ tqNoBody: true }), { status: 500 });
    tracker.capture(err, req({}), { status: 500 });
    tracker.capture(err, req({ tqNoBody: true, baseUrl: '', route: undefined }), { status: 500 });
    const [marked, plain, unmatched] = tracker._internals.queue.map((q) => q.event);
    expect(marked.request.path).toBe('/device-risk/accounts/:externalUsername');
    expect(marked.request.query).toBeUndefined();
    expect(JSON.stringify(marked)).not.toContain('example.com');
    expect(plain.request.path).toBe('/device-risk/accounts/ada%40example.com');
    expect(plain.request.query).toEqual({ visitorId: '[masked]', from: '2026-12-01' });
    expect(marked.request.route).toBe('/device-risk/accounts/:externalUsername');
    expect(marked.request.route).toBe(plain.request.route);
    expect(marked.fingerprint).toBe(plain.fingerprint);
    // No route matched: the raw path, masked, and still no query.
    expect(unmatched.request.path).toBe('/device-risk/accounts/ada%40example.com');
    expect(unmatched.request.query).toBeUndefined();
  });

  test("at the app's error handler a tqNoBody request's path gets its mount path back from the request's own path, only where the pattern fits it word for word", () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET });
    const cases = [
      ['/device-risk/accounts/ada%40example.com?q=1', '/accounts/:externalUsername', '/device-risk/accounts/:externalUsername'],
      ['/Device-Risk/Accounts/ada%40example.com/', '/accounts/:externalUsername', '/Device-Risk/accounts/:externalUsername'],
      ['/device-risk/events', '/events', '/device-risk/events'],
      // Not the path's own words, or more than words and :names: the pattern alone.
      ['/device-risk/lookup/ada%40example.com', '/accounts/:externalUsername', '/accounts/:externalUsername'],
      ['/device-risk/accounts/ada%40example.com', '/accounts/*', '/accounts/*'],
      ['/x', '/accounts/:externalUsername', '/accounts/:externalUsername'],
    ];
    for (const [originalUrl, pattern] of cases) {
      tracker.capture(new Error('store unavailable'), { method: 'GET', originalUrl, baseUrl: '', route: { path: pattern }, headers: {}, tqNoBody: true }, { status: 500 });
    }
    expect(tracker._internals.queue.map((q) => q.event.request.path)).toEqual(cases.map((c) => c[2]));
  });

  test('in an Express app a tqNoBody request keeps the route it matched, with its mount path, as its path wherever its event is filed; its route is as before', async () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET });
    const a = express();
    a.use(tracker.requestId());
    a.use(tracker.answer500());
    a.use((req, res, next) => { req.tqNoBody = true; next(); });
    const r = express.Router();
    r.get('/accounts/:externalUsername', (req, res) => res.status(500).json({ error: 'server_error' }));
    r.get('/events/:requestId', () => { throw new Error('store unavailable'); });
    a.use('/device-risk', r);
    a.use((req, res) => res.status(503).json({ error: 'unavailable' }));
    // eslint-disable-next-line no-unused-vars
    a.use((err, req, res, next) => {
      tracker.capture(err, req, { status: 500 });
      res.status(500).json({ error: 'server_error' });
    });
    await request(a).get('/device-risk/accounts/ada%40example.com?q=ada%40example.com');
    await request(a).get('/device-risk/events/dre_7f3KQ9xLm2Pa0Zb8Ys4TqA?visitorId=tqv_Vb5Nc1Wd7Xe3Yf9Zg2Ah');
    await request(a).get('/device-risk/elsewhere/dre_7f3KQ9xLm2Pa0Zb8Ys4TqA?externalUsername=ada%40example.com');
    const events = tracker._internals.queue.map((q) => q.event);
    expect(events.map((e) => e.request.path)).toEqual(['/device-risk/accounts/:externalUsername', '/device-risk/events/:requestId', '/device-risk/elsewhere/[masked]']);
    // The route, and so the fingerprint, is as before: at the app's error handler Express has set req.baseUrl back.
    expect(events.map((e) => e.request.route)).toEqual(['/device-risk/accounts/:externalUsername', '/events/:requestId', '/device-risk/elsewhere/:id']);
    expect(events.every((e) => e.request.query === undefined)).toBe(true);
    const text = JSON.stringify(events);
    for (const kept of ['example.com', '7f3KQ9xLm2Pa0Zb8Ys4TqA', 'Vb5Nc1Wd7Xe3Yf9Zg2Ah']) expect(text).not.toContain(kept);
  });
});

describe('Device risk ids', () => {
  // A request id, a visitor id, and a page's form field as it came: the request
  // id, a dot and 18 characters of how the pointer moved, a dot and 17 of how
  // the page was typed into.
  const REQ = 'dre_7f3KQ9xLm2Pa0Zb8Ys4TqA';
  const VIS = 'tqv_Vb5Nc1Wd7Xe3Yf9Zg2Ah';
  const FIELD = `${REQ}.1AbCdEfGhIjKlMnOpQ.rStUvWxYz01234567`;
  const PARTS = [REQ.slice(4), VIS.slice(4), '1AbCdEfGhIjKlMnOpQ', 'rStUvWxYz01234567'];

  test('a request id (with what a form field adds after it), a visitor id and a cut one are masked in any text and key; look-alikes stay', () => {
    expect([REQ.length, VIS.length, FIELD.length]).toEqual([26, 24, 63]);
    expect(tracker.maskString(`identify ${REQ} for ${VIS} failed`)).toBe('identify [masked] for [masked] failed');
    expect(tracker.maskString(`field "${FIELD}" refused`)).toBe('field "[masked]" refused');
    expect(tracker.maskString(`https://shop.example/login?next=%2F&touchque_request_id=${FIELD}#${VIS}`))
      .toBe('https://shop.example/login?next=%2F&touchque_request_id=[masked]#[masked]');
    expect(tracker.maskString('a log line cut at dre_7f3KQ9x…')).toBe('a log line cut at [masked]…');
    expect(tracker.maskString(`Error: no event ${REQ}\n    at getEvent (/app/controllers/deviceRisk.controller.js:10:5)`, 2000, { stack: true }))
      .toBe('Error: no event [masked]\n    at getEvent (/app/controllers/deviceRisk.controller.js:10:5)');
    const kept = 'drr_01HZY3 dre_ab tqv_x undre_abcdefgh tq_v';
    expect(tracker.maskString(kept)).toBe(kept);
    expect(tracker.maskValue({ [REQ]: { score: 1 }, visitors: [VIS], requestId: FIELD, data: { visitorId: VIS } }))
      .toEqual({ '[masked]': { score: 1 }, visitors: ['[masked]'], requestId: '[masked]', data: { visitorId: '[masked]' } });
  });

  test("an event keeps none: not in its request's path, query, headers, referer or route, nor in its message, cause, steps, data or answer", () => {
    tracker.configure({ service: 'auth', url: 'http://127.0.0.1:9', secret: SECRET });
    const req = {
      method: 'GET', originalUrl: `/device-risk/lookup/${FIELD}?visitorId=${VIS}&${REQ}=1&page=2`, query: { visitorId: VIS, [REQ]: '1', page: '2' },
      headers: { referer: `https://shop.example/login?touchque_request_id=${FIELD}`, 'x-touchque-device': FIELD, 'user-agent': 'UA' },
    };
    tracker._internals.als.run({ req, steps: [] }, () => {
      tracker.step(`read ${REQ}`, { visitorId: VIS });
      const err = new Error(`no event ${REQ} for ${VIS}`, { cause: new Error(`store miss ${FIELD}`) });
      tracker.capture(err, req, { status: 500, data: { requestId: REQ }, responseBody: { error: 'server_error', requestId: REQ } });
    });
    const { event } = tracker._internals.queue[0];
    const text = JSON.stringify(event);
    for (const part of PARTS) expect(text).not.toContain(part);
    expect(event.request.path).toBe('/device-risk/lookup/[masked]');
    expect(event.request.query).toEqual({ visitorId: '[masked]', '[masked]': '1', page: '2' });
    expect(event.request.route).toBe('/device-risk/lookup/:id');
    expect(event.request.referer).toBe('https://shop.example/login?touchque_request_id=[masked]');
    expect(event.request.headers['x-touchque-device']).toBe('[masked]');
    expect(event.error.message).toBe('no event [masked] for [masked]');
    expect(event.error.cause[0].message).toBe('store miss [masked]');
    expect(event.steps.map((s) => s.label)).toEqual(['read [masked] {"visitorId":"[masked]"}']);
    expect(event.data).toEqual({ requestId: '[masked]' });
    expect(event.response.body).toEqual({ error: 'server_error', requestId: '[masked]' });
  });
});

describe('masking inside messages and stacks', () => {
  const prismaDev = '\nInvalid `prisma.user.create()` invocation in\n/app/controllers/x.js:42:31\n\n  39 \n  40 async function f() {\n'
    + '→ 42   await prisma.user.create({\n         data: {\n           otp: "482913",\n           recoveryCodes: ["ABCDE-12345"],\n'
    + '           phone: "05321234567"\n         }\n       })\n\nUnique constraint failed on the fields: (`phone`)';
  const prismaProd = '\nInvalid `prisma.user.update()` invocation:\n\n{\n  where: { id: "u1" },\n  data: {\n    otpp: "482913"\n    ~~~~\n  }\n}\n\n'
    + 'Unknown argument `otpp`. Did you mean `otp`? Available options are marked with ?.';

  test("Prisma's echoed arguments are dropped: the call, where it was made and the reason stay", () => {
    expect(tracker.maskString(prismaDev)).toBe('Invalid `prisma.user.create()` invocation in /app/controllers/x.js:42:31: Unique constraint failed on the fields: (`phone`)');
    expect(tracker.maskString(prismaProd)).toBe('Invalid `prisma.user.update()` invocation: Unknown argument `otpp`. Did you mean `otp`? Available options are marked with ?.');
    const err = new Error(prismaDev);
    err.name = 'PrismaClientKnownRequestError';
    err.code = 'P2002';
    tracker.configure({ service: 'sso', url: 'http://127.0.0.1:9', secret: SECRET });
    tracker.capture(err);
    const { event } = tracker._internals.queue[0];
    const text = JSON.stringify(event);
    for (const leak of ['482913', 'ABCDE-12345', '05321234567', '1234567']) expect(text).not.toContain(leak);
    expect(event.error.code).toBe('P2002');
    expect(event.error.stack).toMatch(/^PrismaClientKnownRequestError: /);
    expect(event.error.stack).toMatch(/Unique constraint failed on the fields: \(`phone`\)\n {4}at /);
  });

  test('one-time, recovery and backup codes and hashes written in a message are masked', () => {
    const cases = [
      ['otp: 482913 did not match', 'otp: [masked] did not match'],
      ['{"otp":"482913","code":"P2002","status":500}', '{"otp":"[masked]","code":"P2002","status":500}'],
      ["{ recoveryCode: 'ABCDE-12345', phone: '05321234567' }", "{ recoveryCode: '[masked]', phone: '053••••••67' }"],
      ['OTP 482913 expired', 'OTP [masked] expired'],
      ['Recovery code ABCDE-FGHJK did not match', 'Recovery code [masked] did not match'],
      ['backup codes: ABCDE-12345', 'backup codes: [masked]'],
      ['Touchque kodunuz: 482913', 'Touchque kodunuz: [masked]'],
      ['hash $2b$10$abcdefghijklmnopqrstuv kept as v2:' + 'ab'.repeat(32), 'hash [masked] kept as v2:[masked]'],
      ['passwordHash: "$argon2id$v=19$m=65536"', 'passwordHash: "[masked]"'],
      ['Key (phone)=(05321234567) already exists.', 'Key (phone)=([masked]) already exists.'],
      ['postgres://app:hunter2@db:5432/app', 'postgres://app:[masked]@db:5432/app'],
    ];
    for (const [given, want] of cases) expect(tracker.maskString(given)).toBe(want);
    for (const kept of ['OTP expired for user', 'recovery code mismatch', 'code: 500', 'code: ECONNRESET', 'token === undefined',
      'Key (email)=(a@b.com) already exists.']) {
      expect(tracker.maskString(kept)).toBe(kept);
    }
  });

  test("phone numbers written without '+' are masked; codes, ids and times are not", () => {
    expect(tracker.maskString('call 0532 123 45 67 now')).toBe('call 0••••••••67 now');
    expect(tracker.maskString('to 05321234567')).toBe('to 0••••••••67');
    expect(tracker.maskString('to 5321234567.')).toBe('to 5•••••••67.');
    expect(tracker.maskString('to 905321234567')).toBe('to 9•••••••••67');
    expect(tracker.maskString('to (0532) 123-45-67')).toBe('to 0••••••••67');
    const kept = 'code 7K2-P9Q-XMA case K7P-2QX at 2026-12-10T08:18:00.000Z ms 1800000000000 id user_05321234567 rq_5321234567ab v5.19.0 port 5432 P2002';
    expect(tracker.maskString(kept)).toBe(kept);
  });

  test("a stack's message is masked like any message, and its frames keep their paths", () => {
    const stack = `Error: token ${'A'.repeat(44)} refused for 05321234567\n    at fn (/app/${'b'.repeat(45)}/x.js:1:2)\n    at /app/${'e'.repeat(32)}/y.js:3:4`;
    expect(tracker.maskString(stack, 2000, { stack: true }))
      .toBe(`Error: token [masked] refused for 0••••••••67\n    at fn (/app/${'b'.repeat(45)}/x.js:1:2)\n    at /app/${'e'.repeat(32)}/y.js:3:4`);
  });

  test("a cause's stack goes along, and an event too large drops cause stacks before its own stack", () => {
    const big = `Error: x\n${'    at f (/app/a.js:1:1)\n'.repeat(1500)}`;
    const event = {
      v: 1, code: 'AAAAAAAAA', error: { type: 'Error', message: 'x', stack: big.slice(0, 8000), cause: [{ type: 'Error', message: 'y', stack: big }, { type: 'Error', message: 'z', stack: big }] },
      data: { answered: 500, answeredAt: big },
    };
    const out = tracker._internals.shrink(JSON.parse(JSON.stringify(event)));
    expect(out.truncated).toBe(true);
    expect(out.error.stack).toBe(event.error.stack);
    expect(out.error.cause).toEqual([{ type: 'Error', message: 'y' }, { type: 'Error', message: 'z' }]);
    expect(out.data.answered).toBe(500);
  });
});

describe('keys', () => {
  const WRITE = 'w'.repeat(40);
  const READ = 'r'.repeat(40);
  const TICKETS = 't'.repeat(40);

  test('the environment names each key', () => {
    expect(tracker._internals.envKeys({
      ERRORS_URL: 'http://errors:7000', ERRORS_INGEST_SECRET: 's', ERRORS_WRITE_KEY_ID: 'auth-1', ERRORS_WRITE_KEY: 'w',
      ERRORS_READ_KEY_ID: 'read-1', ERRORS_READ_KEY: 'r', ERRORS_TICKET_SECRET: 't',
    })).toEqual({ url: 'http://errors:7000', secret: 's', writeKeyId: 'auth-1', writeKey: 'w', readKeyId: 'read-1', readKey: 'r', ticketSecret: 't' });
    expect(tracker._internals.envKeys({})).toEqual({ url: null, secret: null, writeKeyId: null, writeKey: null, readKeyId: null, readKey: null, ticketSecret: null });
  });

  test('events are signed with the write key it names in x-tq-errors-key; reads and changes with the read key', async () => {
    const c = await collector();
    try {
      tracker.configure({ service: 'auth', url: c.url, secret: SECRET, writeKeyId: 'auth-write-1', writeKey: WRITE, readKeyId: 'sso-read-1', readKey: READ });
      tracker.capture(new Error('signed'));
      await tracker.flush();
      await tracker.collectorFetch('GET', '/v1/jobs');
      await tracker.collectorFetch('POST', '/v1/erase', { userId: 'u1' });
      const [ingest, read, change] = c.received;
      expect(ingest).toMatchObject({ path: '/v1/ingest', key: 'auth-write-1' });
      expect(tracker.verifySignature(WRITE, ingest.sig, 'POST', '/v1/ingest', ingest.raw)).toBe(true);
      expect(tracker.verifySignature(SECRET, ingest.sig, 'POST', '/v1/ingest', ingest.raw)).toBe(false);
      expect(read).toMatchObject({ path: '/v1/jobs', key: 'sso-read-1' });
      expect(tracker.verifySignature(READ, read.sig, 'GET', '/v1/jobs', '')).toBe(true);
      expect(change).toMatchObject({ path: '/v1/erase', key: 'sso-read-1' });
      expect(tracker.verifySignature(READ, change.sig, 'POST', '/v1/erase', change.raw)).toBe(true);
    } finally {
      c.server.close();
    }
  });

  test('without both its id and its secret a key is not used: ERRORS_INGEST_SECRET signs without a key header, as before', async () => {
    const c = await collector();
    try {
      tracker.configure({ service: 'sso', url: c.url, secret: SECRET, writeKeyId: 'sso-write-1', readKey: READ });
      tracker.capture(new Error('shared secret'));
      await tracker.flush();
      await tracker.collectorFetch('GET', '/v1/stats?alerts=1');
      tracker.configure({ writeKeyId: 'bad id\r\nx-other: 1', writeKey: WRITE });
      tracker.capture(new Error('a key id no header can carry'));
      await tracker.flush();
      expect(c.received.map((r) => r.path)).toEqual(['/v1/ingest', '/v1/stats?alerts=1', '/v1/ingest']);
      for (const r of c.received) {
        expect(r.key).toBeUndefined();
        expect(tracker.verifySignature(SECRET, r.sig, r.method, r.path, r.raw)).toBe(true);
      }
    } finally {
      c.server.close();
    }
  });

  test('a sender with only its write key sends its events and cannot read', async () => {
    const c = await collector();
    try {
      tracker.configure({ service: 'mcp', url: c.url, writeKeyId: 'mcp-write-1', writeKey: WRITE });
      tracker.capture(new Error('write only'));
      await tracker.flush();
      expect(c.received).toHaveLength(1);
      expect(c.received[0].key).toBe('mcp-write-1');
      let refused = null;
      try { await tracker.collectorFetch('GET', '/v1/jobs'); } catch (e) { refused = e.code; }
      expect(refused).toBe('errors_unconfigured');
      expect(c.received).toHaveLength(1);
    } finally {
      c.server.close();
    }
  });

  test('browser tickets are signed and checked with ERRORS_TICKET_SECRET when it is set, else ERRORS_INGEST_SECRET', () => {
    tracker.configure({ secret: SECRET, ticketSecret: TICKETS });
    const { ticket } = tracker.issueTicket({ userId: 'u1', orgId: 'o1' });
    expect(tracker.verifyTicket(ticket)).toMatchObject({ userId: 'u1', orgId: 'o1' });
    expect(tracker.verifyTicket(ticket, TICKETS)).toMatchObject({ userId: 'u1' });
    expect(tracker.verifyTicket(ticket, SECRET)).toBeNull();
    tracker.configure({ ticketSecret: null });
    const before = tracker.issueTicket({ userId: 'u2' }).ticket;
    expect(tracker.verifyTicket(before)).toMatchObject({ userId: 'u2' });
    expect(tracker.verifyTicket(before, SECRET)).toMatchObject({ userId: 'u2' });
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

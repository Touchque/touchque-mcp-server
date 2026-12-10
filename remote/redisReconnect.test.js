// A real ioredis client against a small in-process Redis that can reset its
// connections: a command sent while the client reconnects waits and is sent
// once, and still fails closed when Redis does not come back.
const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const Redis = require("ioredis");
const { rideOutReconnects, waitsForReconnect } = require("./redisReconnect");
const { createReplayCache } = require("./replay");

/** Enough of the Redis protocol for these tests; `seen` lists every command it ran. */
function fakeRedis() {
  const data = new Map();
  const seen = [];
  const sockets = new Set();
  const bulk = (v) => (v === null || v === undefined ? "$-1\r\n" : `$${Buffer.byteLength(String(v))}\r\n${v}\r\n`);
  const run = ([name, ...args]) => {
    const cmd = name.toLowerCase();
    seen.push([cmd, ...args]);
    if (cmd === "info") return bulk("# Server\r\nloading:0\r\n");
    if (cmd === "ping") return "+PONG\r\n";
    if (cmd === "get") return bulk(data.has(args[0]) ? data.get(args[0]) : null);
    if (cmd === "set") {
      if (args.some((a) => a.toUpperCase() === "NX") && data.has(args[0])) return "$-1\r\n";
      data.set(args[0], args[1]);
      return "+OK\r\n";
    }
    return "+OK\r\n"; // client setinfo, select, ...
  };
  const parse = (buf) => {
    let pos = 0;
    const line = () => {
      const end = buf.indexOf("\r\n", pos);
      if (end < 0) return null;
      const text = buf.toString("utf8", pos, end);
      pos = end + 2;
      return text;
    };
    const head = line();
    if (head === null) return null;
    const args = [];
    for (let i = Number(head.slice(1)); i > 0; i--) {
      const len = line();
      if (len === null) return null;
      const n = Number(len.slice(1));
      if (buf.length < pos + n + 2) return null;
      args.push(buf.toString("utf8", pos, pos + n));
      pos += n + 2;
    }
    return { args, used: pos };
  };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (let cmd = parse(buf); cmd; cmd = parse(buf)) {
        buf = buf.subarray(cmd.used);
        socket.write(run(cmd.args));
      }
    });
  });
  return {
    count: (cmd) => seen.filter((c) => c[0] === cmd).length,
    listen: () => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port))),
    /** Every open connection gets a TCP reset (the client reads ECONNRESET). */
    reset: () => { for (const s of sockets) s.resetAndDestroy(); },
    stop: () => new Promise((resolve) => {
      for (const s of sockets) s.resetAndDestroy();
      server.close(() => resolve());
    }),
  };
}

const once = (emitter, event) => new Promise((resolve) => emitter.once(event, resolve));

/** Set up like the replay cache's client: no offline queue, reconnects 100 ms apart. */
async function connect(port, { rideOut = true, ...opts } = {}) {
  // disconnectTimeout: a stopped test server never closes the client's last socket, so its timer would outlive the test.
  const client = new Redis({ port, host: "127.0.0.1", retryStrategy: () => 100, maxRetriesPerRequest: 1, enableOfflineQueue: false, disconnectTimeout: 50 });
  if (rideOut) rideOutReconnects(client, opts);
  client.on("error", () => {});
  await once(client, "ready");
  return client;
}

async function withRedis(fn) {
  const redis = fakeRedis();
  const clients = [];
  try {
    await fn(redis, await redis.listen(), clients);
  } finally {
    for (const c of clients) c.disconnect();
    await redis.stop();
  }
}

test("without it, a command sent during a reconnect is refused before it reaches Redis", () => withRedis(async (redis, port, clients) => {
  const client = await connect(port, { rideOut: false });
  clients.push(client);
  redis.reset();
  await once(client, "close");
  await assert.rejects(client.get("k"), /Stream isn't writeable/);
  assert.equal(redis.count("get"), 0);
}));

test("a SET NX sent right after a connection reset waits for the reconnect and reaches Redis once", () => withRedis(async (redis, port, clients) => {
  const client = await connect(port);
  clients.push(client);
  redis.reset();
  await once(client, "close");
  assert.equal(waitsForReconnect(client), true);
  const started = Date.now();
  assert.equal(await client.set("k", "1", "EX", 60, "NX"), "OK");
  assert.ok(Date.now() - started < 1000);
  assert.equal(await client.set("k", "1", "EX", 60, "NX"), null);
  assert.equal(redis.count("set"), 2);
}));

test("the DPoP replay cache answers a proof checked during a reconnect instead of 503", () => withRedis(async (redis, port, clients) => {
  const replay = createReplayCache({ redisUrl: `redis://127.0.0.1:${port}` }, { log: { error: () => {} } });
  clients.push(replay.client);
  await once(replay.client, "ready");
  redis.reset();
  await once(replay.client, "close");
  assert.equal(await replay.firstUse("jti-1", 120), true);
  assert.equal(await replay.firstUse("jti-1", 120), false);
}));

test("Redis that stays down: the command fails closed after the wait and is never sent", () => withRedis(async (redis, port, clients) => {
  const client = await connect(port, { waitMs: 300 });
  clients.push(client);
  await redis.stop();
  await once(client, "close");
  const started = Date.now();
  await assert.rejects(client.set("k", "1", "EX", 60, "NX"), /Stream isn't writeable/);
  const waited = Date.now() - started;
  assert.ok(waited >= 250 && waited < 1500, `waited ${waited} ms`);
  assert.equal(redis.count("set"), 0);
}));

test("past the grace period of an outage, a command is refused at once again", () => withRedis(async (redis, port, clients) => {
  let clock = Date.now();
  const client = await connect(port, { now: () => clock });
  clients.push(client);
  await redis.stop();
  await once(client, "close");
  clock += 6000;
  assert.equal(waitsForReconnect(client), false);
  const started = Date.now();
  await assert.rejects(client.get("k"), /Stream isn't writeable/);
  assert.ok(Date.now() - started < 200);
}));

test("a client that was never ready does not wait", () => {
  const fresh = rideOutReconnects({ status: "connecting", options: {}, on() { return this; } });
  assert.equal(waitsForReconnect(fresh), false);
});

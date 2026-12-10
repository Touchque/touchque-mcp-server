// A request rides out a dropped Redis connection.
//
// The replay cache's client has no offline queue, so a command sent while it
// reconnects is refused before it reaches Redis ("Stream isn't writeable ...")
// and the proof is refused with 503. A reset connection is back in about
// 200 ms, so such a command now waits for the client to be ready again (at
// most WAIT_MS) and is then sent, once. Nothing is sent twice: the wait comes
// before the only send, and commands already in flight when the connection
// dropped are left to ioredis, which resends them after the reconnect. A
// command still refused after the wait fails closed as before, and past
// GRACE_MS into an outage commands are refused at once again.
// The same logic as shared/redisReconnect.js in the Touchque backends.

const WAIT_MS = 1000;
const GRACE_MS = 5000;
/** Client-side TCP keepalive (ioredis `keepAlive`): an idle connection is probed after this long. */
const KEEPALIVE_MS = 60000;

// From a dropped connection to the next handshake. ioredis sends its own
// handshake (AUTH, SELECT, INFO) in "connect": holding it would stall the reconnect.
const BETWEEN = new Set(["close", "reconnecting", "connecting"]);
const STATE = Symbol.for("touchque.redisReconnect");

/** Would a command sent to `client` now wait for the reconnect (instead of being refused at once)? */
function waitsForReconnect(client) {
  const s = client && client[STATE];
  if (!s || !s.wasReady || !BETWEEN.has(client.status)) return false;
  // With its offline queue on, ioredis holds the command itself.
  if (client.options && client.options.enableOfflineQueue) return false;
  if (s.downSince === null) s.downSince = s.now();
  return s.now() - s.downSince < s.graceMs;
}

function untilReady(s) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      s.waiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, s.waitMs);
    s.waiters.add(done);
  });
}

/**
 * Makes `client` (ioredis) hold a command, a pipeline or a transaction sent
 * during a reconnect until the client is ready again, for at most `waitMs`.
 * Call it right after creating the client. Returns the client.
 */
function rideOutReconnects(client, { waitMs = WAIT_MS, graceMs = GRACE_MS, now = Date.now } = {}) {
  if (!client || client[STATE] || typeof client.on !== "function") return client;
  const s = { wasReady: client.status === "ready", downSince: null, waiters: new Set(), waitMs, graceMs, now };
  client[STATE] = s;
  const release = () => {
    for (const done of [...s.waiters]) done();
  };
  client.on("ready", () => {
    s.wasReady = true;
    s.downSince = null;
    release();
  });
  client.on("close", () => {
    if (s.downSince === null) s.downSince = now();
  });
  client.on("end", release);

  // Every single command goes through sendCommand. A pipeline's commands pass
  // a stream and are held as one batch at exec() below.
  if (typeof client.sendCommand === "function") {
    const send = client.sendCommand;
    client.sendCommand = function sendCommand(command, stream) {
      if (stream || !waitsForReconnect(client)) return send.call(this, command, stream);
      // The caller holds command.promise; the send's own return value is not passed on.
      untilReady(s).then(() => {
        send.call(this, command);
      });
      return command.promise;
    };
  }
  for (const name of ["pipeline", "multi"]) {
    if (typeof client[name] !== "function") continue;
    const make = client[name];
    client[name] = function batch(...args) {
      const b = make.apply(this, args);
      if (!b || typeof b.exec !== "function") return b;
      const exec = b.exec;
      let held = false;
      b.exec = function execAfterReconnect(...execArgs) {
        if (held || !waitsForReconnect(client)) return exec.apply(this, execArgs);
        held = true;
        return untilReady(s).then(() => exec.apply(this, execArgs));
      };
      return b;
    };
  }
  return client;
}

module.exports = { rideOutReconnects, waitsForReconnect, WAIT_MS, GRACE_MS, KEEPALIVE_MS };

// The DPoP proofs this server has seen (RFC 9449 §11.1), so a proof is accepted once.
//
// With REDIS_URL (multi-server contract 2026-12-03) the cache is Redis, shared by
// every copy of the server: SET mcp:dpop:<sha256(jti)> 1 EX <ttl> NX. The client
// reconnects forever (at most 5 s apart); a check sent while a dropped
// connection reconnects waits for it (at most 1 s, remote/redisReconnect.js),
// and while Redis cannot answer, a proof is refused with 503 and never checked
// against this process's memory.
// Without REDIS_URL (local development, one process): a Map in memory, as before.

const crypto = require("crypto");
const { rideOutReconnects, KEEPALIVE_MS } = require("./redisReconnect");
const errorTracker = require("../utils/errorTracker");

const PREFIX = "mcp:dpop:";

class ReplayUnavailable extends Error {
  constructor() {
    super("The replay check is unavailable: try again shortly");
    this.code = "temporarily_unavailable";
    this.status = 503;
  }
}

const retryDelay = (times) => Math.min(Math.max(1, times) * 200, 5000);

function memoryCache() {
  const seen = new Map(); // jti → expiry (ms)
  return {
    kind: "memory",
    /** True the first time a jti is offered within ttlSec, false after. */
    async firstUse(jti, ttlSec) {
      const now = Date.now();
      for (const [k, until] of seen) if (until < now) seen.delete(k);
      if (seen.has(jti)) return false;
      seen.set(jti, now + ttlSec * 1000);
      return true;
    },
    async ping() { return "memory"; },
    async close() {},
  };
}

function redisCache(url, { Redis = require("ioredis"), log = console } = {}) {
  const client = rideOutReconnects(new Redis(url, {
    retryStrategy: retryDelay,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    keepAlive: KEEPALIVE_MS,
  }));
  let lastError = 0;
  client.on("error", (err) => {
    // At most one line every 30 s while it stays down.
    if (Date.now() - lastError > 30000) log.error(`Redis (DPoP replay cache): ${errorTracker.logged(err)}`);
    lastError = Date.now();
  });
  return {
    kind: "redis",
    client,
    async firstUse(jti, ttlSec) {
      const key = PREFIX + crypto.createHash("sha256").update(String(jti)).digest("base64url");
      let answer;
      try {
        answer = await client.set(key, "1", "EX", ttlSec, "NX");
      } catch (err) {
        log.error(`DPoP replay check refused, Redis unavailable: ${errorTracker.logged(err)}`);
        throw new ReplayUnavailable();
      }
      return answer === "OK";
    },
    async ping() {
      if (client.status !== "ready") throw new Error(`redis ${client.status}`);
      return client.ping();
    },
    async close() {
      await client.quit().catch(() => client.disconnect());
    },
  };
}

function createReplayCache(config, deps) {
  return config.redisUrl ? redisCache(config.redisUrl, deps) : memoryCache();
}

module.exports = { createReplayCache, ReplayUnavailable, retryDelay, PREFIX };

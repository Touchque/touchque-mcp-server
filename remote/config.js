// Settings of the remote (Streamable HTTP) Touchque MCP server, from the environment.

const trim = (v) => String(v || "").trim().replace(/\/+$/, "");

/** TRUST_PROXY as Express takes it (multi-server contract 2026-12-03): default loopback; "true"/"false" read as it. */
function trustProxyOf(raw) {
  const value = String(raw || "").trim();
  if (!value || ["true", "false"].includes(value.toLowerCase())) return "loopback";
  const list = value.split(",").map((s) => s.trim()).filter(Boolean);
  return list.length === 1 ? list[0] : list;
}

function graceOf(raw) {
  const n = Number(raw);
  return raw !== undefined && String(raw).trim() !== "" && Number.isFinite(n) && n >= 0 ? n : 20000;
}

function loadConfig(env = process.env) {
  const production = env.NODE_ENV === "production";
  // An upstream left unset in production falls back to its public address; the start logs each one.
  const publicFallbacks = [];
  const upstream = (name, prodDefault, devDefault) => {
    const set = trim(env[name]);
    if (set) return set;
    if (production) publicFallbacks.push(name);
    return production ? prodDefault : devDefault;
  };
  const resource = trim(env.TOUCHQUE_MCP_RESOURCE) || (production ? "https://api.touchque.com/mcp" : "http://localhost:5010/mcp");
  const sso = upstream("TOUCHQUE_SSO_URL", "https://sso.touchque.com", "http://localhost:5002");
  // Tokens name the public issuer: an internal SSO address cannot stand for it.
  if (production && !trim(env.TOUCHQUE_MCP_ISSUER) && !sso.startsWith("https://")) {
    throw new Error("TOUCHQUE_MCP_ISSUER (the public issuer, e.g. https://sso.touchque.com/mcp) is required when TOUCHQUE_SSO_URL is an internal address");
  }
  const config = {
    port: Number(env.PORT || 5010),
    host: env.HOST || "127.0.0.1",
    trustProxy: trustProxyOf(env.TRUST_PROXY),
    resource,
    // The authorization server: Touchque SSO's MCP issuer (touchque-sso-backend utils/mcp/oauth.js).
    sso,
    issuer: trim(env.TOUCHQUE_MCP_ISSUER) || `${sso}/mcp`,
    jwksUri: trim(env.TOUCHQUE_JWKS_URI) || `${sso}/.well-known/jwks.json`,
    // The dashboard backend (/v1): the member's workspace, read with an exchanged token.
    dashboardApi: upstream("TOUCHQUE_DASHBOARD_API", "https://dashboard.touchque.com", "http://localhost:5003"),
    docsUrl: trim(env.TOUCHQUE_DOCS_URL) || "https://support.touchque.com",
    dashboardUrl: trim(env.TOUCHQUE_DASHBOARD_URL) || "https://dashboard.touchque.com",
    // Shared with the SSO (TOUCHQUE_MCP_SECRET there): only this server may exchange members' tokens.
    secret: env.TOUCHQUE_MCP_SECRET || "",
    // Sent as X-TQ-Internal-Token to the SSO and the dashboard backend (multi-server contract 2026-12-03).
    internalToken: env.TQ_INTERNAL_TOKEN || "",
    // The DPoP proofs seen: in Redis when set (remote/replay.js), else in this process.
    redisUrl: trim(env.REDIS_URL),
    // On SIGTERM / SIGINT, requests in flight get this long (ms).
    shutdownGraceMs: graceOf(env.SHUTDOWN_GRACE_MS),
    publicFallbacks,
    production,
  };
  config.resourceMetadataUrl = `${new URL(resource).origin}/.well-known/oauth-protected-resource${new URL(resource).pathname}`;
  return config;
}

/** The headers of a call to another Touchque service: the internal token, when set. */
const internalHeaders = (config) => (config.internalToken ? { "x-tq-internal-token": config.internalToken } : {});

module.exports = { loadConfig, internalHeaders };

# Running the remote MCP server in a container

This follows the multi-server contract of 2026-12-03 (`raporlar/gcp-tasima-2026-12-03/CONTRACT.md`).
When none of the new variables is set, the server behaves as before.

## One replica

Run exactly **one** copy. Its conversation state lives in this process's memory, and stays there for this move:
- each connection's active organization (`remote/workspace.js` `activeOrg`);
- the confirm tokens and pending changes (`remote/tools.js` `confirmTokens`, `changes`);
- short caches (`contexts`, `setups`).

A restart drops these. A client asks again: a change confirmation starts over, and the organization falls back to the token's own.

Moving that state to Redis, or making confirm tokens HMAC-signed, is the follow-up before a second copy.

The DPoP replay cache is already shared in Redis when `REDIS_URL` is set.

## Image

- `docker build -t touchque-mcp .`
- Base image: `node:20.20.2-bookworm-slim`, with production dependencies only.
- The process runs as `node`.
- The command is `node remote/server.js`. Compose should set `init: true`.
- Port: `PORT` 5010. Compose must set `HOST=0.0.0.0`, because the default `127.0.0.1` is unreachable from the network.
- `HEALTHCHECK` calls `GET /health`.
- There are no migrations and no scheduled jobs. `TQ_ROLE` is not read.

## Probes and stopping

| Path | Meaning |
|---|---|
| `GET /health` | Liveness. Always 200 while the process runs. |
| `GET /ready`, `GET /mcp-health` | The SSO's signing keys were read in the last 10 minutes (or are read now, within 2 s), and the replay cache answers. Returns 503 otherwise, and 503 from the first SIGTERM on. |

On SIGTERM or SIGINT:
1. `/ready` turns 503.
2. Requests in flight get `SHUTDOWN_GRACE_MS`.
3. The server closes, and Redis closes.
4. The process exits 0.

A second signal exits 1. Set the compose `stop_grace_period` to 45s.

Keep-alive is 620 s and headers time out at 625 s.

## Environment

| Var | Default | Prod |
|---|---|---|
| `NODE_ENV` | | `production` |
| `HOST` | `127.0.0.1` | `0.0.0.0` |
| `PORT` | `5010` | `5010` |
| `TOUCHQUE_MCP_SECRET` | required | as today (the SSO's `TOUCHQUE_MCP_SECRET`) |
| `TOUCHQUE_MCP_RESOURCE` | `https://api.touchque.com/mcp` in production | `https://api.touchque.com/mcp` |
| `TOUCHQUE_SSO_URL` | `https://sso.touchque.com` in production, which is logged as a public fallback | the internal SSO, e.g. `http://sso:5002` |
| `TOUCHQUE_MCP_ISSUER` | `<TOUCHQUE_SSO_URL>/mcp` | `https://sso.touchque.com/mcp`. Required when `TOUCHQUE_SSO_URL` is not https. |
| `TOUCHQUE_JWKS_URI` | `<TOUCHQUE_SSO_URL>/.well-known/jwks.json` | leave unset (internal, derived) |
| `TOUCHQUE_DASHBOARD_API` | `https://dashboard.touchque.com` in production, which is logged as a public fallback | the internal dashboard backend, e.g. `http://dashboard:5003` |
| `TOUCHQUE_DOCS_URL`, `TOUCHQUE_DASHBOARD_URL` | public sites | unchanged (public links and docs) |
| `REDIS_URL` | unset: replay cache in memory | `redis://:<pw>@db.tq.internal:6379/<n>` |
| `TQ_INTERNAL_TOKEN` | unset | the shared secret. It is sent as `X-TQ-Internal-Token` to the SSO (exchange, JWKS) and the dashboard backend. |
| `TRUST_PROXY` | `loopback` | `loopback,uniquelocal` |
| `SHUTDOWN_GRACE_MS` | `20000` | `25000` |
| `DOCS_BASE_URL` | unset | unset |

Notes:
- **While Redis is down** (with `REDIS_URL` set), a DPoP-bound token is refused with 503 and is never checked against memory. The client reconnects forever, with the delay capped at 5 s.
- **Internal SSO address.** The SSO must answer the internal address with the same issuer and keys as the public one. The token's `iss` is checked against `TOUCHQUE_MCP_ISSUER`.

## What nginx must do

- Route `api.touchque.com/mcp` and `/.well-known/oauth-protected-resource/mcp` to this container. These are the same paths as today.
- Set `X-Forwarded-For` and `X-Forwarded-Proto` as the contract says.
- Use a backend read timeout of at least 60 s.

# Touchque's remote MCP server (https://api.touchque.com/mcp), multi-server contract
# 2026-12-03. One copy only: see DEPLOY-CONTAINERS.md.
FROM node:24.23.0-bookworm-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
# Our own packages, installed from files (package.json: file:vendor/…).
COPY vendor ./vendor
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

# The code stays root-owned and read-only to the process.
USER node

# Compose sets HOST=0.0.0.0 (the default 127.0.0.1 keeps a bare start local only).
ENV PORT=5010
EXPOSE 5010

HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=3 \
  CMD ["node", "-e", "require('http').get({host:'127.0.0.1',port:process.env.PORT||5010,path:'/health',timeout:2000},(r)=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"]

CMD ["node", "remote/server.js"]

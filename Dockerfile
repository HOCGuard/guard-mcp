# Modo HTTP do guard-mcp (MCP remoto). O stdio continua sendo o uso do pacote npm.
# Build: docker build -t guard-mcp-http .
# Base fixada por digest (índice multi-arquitetura do node:20-slim em 08/12/2026).
# Para atualizar: docker buildx imagetools inspect node:20-slim (linha Digest).
FROM node:20-slim@sha256:2cf067cfed83d5ea958367df9f966191a942351a2df77d6f0193e162b5febfc0 AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npx tsc

FROM node:20-slim@sha256:2cf067cfed83d5ea958367df9f966191a942351a2df77d6f0193e162b5febfc0
ENV NODE_ENV=production \
    GUARD_MCP_TRANSPORT=http \
    GUARD_MCP_BIND=0.0.0.0
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
# A porta vem de GUARD_MCP_PORT (obrigatória, sem padrão).
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.GUARD_MCP_PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/index.js", "serve-http"]

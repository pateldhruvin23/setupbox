# SetupBox backend container (v10.3 AWS-ready).
# Runs on AWS ECS Fargate / ECS Express Mode / Lightsail Containers /
# App Runner (existing customers) / any Docker host.
# Build context is this server/ folder:
#   docker build -t setupbox-server ./server
#   docker run --rm -p 4000:4000 --env-file server/.env setupbox-server
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=4000 \
    HOSTING=aws
WORKDIR /app
# Non-root runtime user.
RUN addgroup -S setupbox && adduser -S setupbox -G setupbox
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
COPY schema.sql ./
USER setupbox
EXPOSE 4000
# /api/ping needs no DB, so the container reports healthy even while the
# database is quota-suspended (v10.2 graceful degradation).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/ping').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "src/index.js"]

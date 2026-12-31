FROM node:22-slim AS frontend-build
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY webui/frontend/package.json webui/frontend/package-lock.json ./webui/frontend/
RUN npm --prefix webui/frontend ci

COPY package.json ./
COPY webui/frontend ./webui/frontend
RUN NODE_OPTIONS=--max-old-space-size=2048 npm --prefix webui/frontend run build:cloud

FROM node:22-slim AS cloud
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-rus \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    CLOUD_HOST=0.0.0.0 \
    CLOUD_PORT=8001 \
    CLOUD_DATA_DIR=/data \
    CLOUD_STATIC_DIR=/app/webui/frontend/dist-cloud \
    CLOUD_TRUST_PROXY=1

COPY cloud/api/package.json cloud/api/package-lock.json ./cloud/api/
RUN npm --prefix cloud/api ci --omit=dev

COPY package.json ./package.json
COPY shared ./shared
COPY cloud/api/src ./cloud/api/src
COPY webui/frontend/package.json ./webui/frontend/package.json
COPY webui/frontend/src/lib/frontmatter.js ./webui/frontend/src/lib/frontmatter.js
COPY webui/frontend/src/lib/card-excerpt.js ./webui/frontend/src/lib/card-excerpt.js
COPY --from=frontend-build /app/webui/frontend/dist-cloud ./webui/frontend/dist-cloud

RUN mkdir -p /data && chown -R node:node /data /app
USER node

VOLUME ["/data"]
EXPOSE 8001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.CLOUD_PORT || 8001) + '/api/cloud/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "cloud/api/src/server.js"]

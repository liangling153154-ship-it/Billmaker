# Connector MCP cho Sen's Billmaker.
# Build từ GỐC repo (cần billing.js ở gốc):  docker build -f mcp/Dockerfile .
# Railway: RAILWAY_DOCKERFILE_PATH=mcp/Dockerfile, root directory để trống.
#
# Bản image phải trùng bản gói playwright trong mcp/package-lock.json (1.66.0),
# nếu không Chromium trong image sẽ không khớp và render lỗi.
FROM mcr.microsoft.com/playwright:v1.66.0-noble

ENV NODE_ENV=production \
    TZ=Asia/Ho_Chi_Minh \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# Font emoji (📌, 🗓 trên hóa đơn) và font tiếng Việt dự phòng
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-noto-color-emoji fonts-noto-core tzdata \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY billing.js ./billing.js
COPY mcp/package.json mcp/package-lock.json ./mcp/
WORKDIR /app/mcp
RUN npm ci --include=dev
COPY mcp/tsconfig.json ./
COPY mcp/src ./src
RUN npm run build && npm prune --omit=dev

USER pwuser
EXPOSE 8080
CMD ["node", "dist/server.js"]

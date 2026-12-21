# 档期记录工作台 · 自建服务器版（backend + 静态前端）
# 零第三方依赖：只用 Node 内置模块（http / node:sqlite / crypto / fetch）
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DB_PATH=/data/dangqi.db

COPY package.json ./
COPY backend ./backend
COPY shared ./shared
COPY frontend ./frontend

RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "backend/server.js"]

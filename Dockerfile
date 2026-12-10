FROM node:20-slim AS build
WORKDIR /app
COPY package.json ./
COPY backend/package*.json backend/
COPY web/package*.json web/
RUN (npm --prefix backend ci || npm --prefix backend install --no-audit --no-fund) && (npm --prefix web ci || npm --prefix web install)
COPY . .
RUN npm run build

FROM node:20-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 WEB_DIST=/app/web/dist
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/backend/package*.json backend/
RUN (npm --prefix backend ci --omit=dev || npm --prefix backend install --omit=dev --no-audit --no-fund)
COPY --from=build /app/backend/dist backend/dist
COPY --from=build /app/backend/drizzle backend/drizzle
COPY --from=build /app/backend/src backend/src
COPY --from=build /app/web/dist web/dist
WORKDIR /app/backend
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]

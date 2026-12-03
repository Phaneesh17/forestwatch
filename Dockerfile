# ---- Stage 1: build the React website ----
FROM node:20-alpine AS web
WORKDIR /web
COPY frontend/package.json ./
RUN npm install --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- Stage 2: API + built site in one container ----
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./
COPY --from=web /web/dist /app/backend/static
ENV FRONTEND_DIST=/app/backend/static \
    DATABASE_URL=sqlite:////data/forestwatch.db \
    IMAGE_DIR=/data/images
RUN mkdir -p /data
EXPOSE 8000
# Single worker on purpose: the rate limiter and monitoring scheduler run in-process.
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]

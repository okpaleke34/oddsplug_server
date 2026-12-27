# ============================
# 1. Build Stage
# ============================
FROM node:24.24.0-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm install

COPY . .
RUN npm run type-check

# Compile TypeScript to JS
RUN npx tsc

# ============================
# 2. Production Stage
# ============================
FROM node:24.24.0-alpine

# The payment re-check job runs only in production (the UK main API starts from this image)
ENV NODE_ENV=production

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

# Copy compiled JS
COPY --from=builder /app/build ./build

# Copy compiled JS and runtime assets from builder
COPY --from=builder /app/assets ./assets
COPY --from=builder /app/protos ./protos

EXPOSE 4001

CMD ["node", "build/app.js"]

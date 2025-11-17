# ============================
# 1. Build Stage
# ============================
# FROM node:20-alpine AS builder

# WORKDIR /app

# COPY package*.json ./
# RUN npm install

# COPY . .
# RUN npm run type-check

# # Compile TypeScript to JS
# RUN npx tsc

# ============================
# 2. Production Stage
# ============================
FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

# Copy compiled JS
COPY --from=builder /app/build ./build

EXPOSE 3000

CMD ["node", "build/app.js"]

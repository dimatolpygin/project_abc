FROM mwader/static-ffmpeg:8.1 AS ffmpeg

FROM node:24-bookworm-slim AS deps

WORKDIR /app

COPY package.json package-lock.json* ./
COPY src/scripts ./src/scripts
RUN npm ci

FROM deps AS build

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production

WORKDIR /app

COPY package.json package-lock.json* ./
COPY src/scripts ./src/scripts
RUN npm ci --omit=dev

COPY --from=ffmpeg /ffmpeg /usr/local/bin/ffmpeg
COPY --from=build /app/dist ./dist
COPY --from=build /app/src ./src

CMD ["node", "dist/bot/index.js"]

# One container: the Node server, the built web app and Stockfish.
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends stockfish && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
ENV NODE_ENV=production PORT=3000 DB_FILE=/data/stakemate.db STOCKFISH_PATH=/usr/games/stockfish
VOLUME /data
EXPOSE 3000
CMD ["npx", "tsx", "server/index.ts"]

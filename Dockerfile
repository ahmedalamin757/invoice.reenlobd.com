FROM node:24-slim
WORKDIR /app
# git is needed to install the WhatsApp QR module (Baileys pulls one dependency from GitHub)
# imagemagick + webp make the small fast copies of pictures (WebP, 200–1400 px)
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates imagemagick webp && rm -rf /var/lib/apt/lists/*
COPY package.json ./
# Optional modules (WhatsApp QR). If the install fails, the shop still runs and the QR card says so.
RUN npm install --omit=dev --no-audit --no-fund || echo "Optional modules could not be installed"
COPY server.js catalog-import.json woo-plugin.php ./
COPY public ./public
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 NODE_NO_WARNINGS=1
RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 3000
CMD ["node", "server.js"]

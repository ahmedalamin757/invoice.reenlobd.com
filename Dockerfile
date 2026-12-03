FROM node:24-slim
WORKDIR /app
COPY server.js package.json catalog-import.json ./
COPY public ./public
ENV NODE_ENV=production DATA_DIR=/data PORT=3000 NODE_NO_WARNINGS=1
RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 3000
CMD ["node", "server.js"]

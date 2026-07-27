FROM docker.io/library/node:22-bookworm-slim

WORKDIR /app
COPY package.json ./
COPY server.mjs ./

ENV PORT=8443
EXPOSE 8443

USER node
CMD ["node", "server.mjs"]

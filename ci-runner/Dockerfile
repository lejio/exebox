FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY --from=build /app/dist ./dist
RUN install -d -o 10090 -g 10090 /var/lib/exebox-ci
USER 10090:10090
CMD ["node", "dist/index.js"]

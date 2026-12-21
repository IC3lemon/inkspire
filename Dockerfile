# The app and its room server in one small image.
#   docker build -t inkspire . && docker run -p 3000:3000 -v inkspire-rooms:/data inkspire
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 ROOMS_DIR=/data
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/src ./src
RUN mkdir /data && chown node /data
VOLUME /data
USER node
EXPOSE 3000
CMD ["node", "server/index.ts"]

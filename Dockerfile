FROM node:22-bookworm-slim AS dependencies

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM dependencies AS build

ARG INTELLIGENCE_API_URL=http://127.0.0.1:4010
ARG ARIA_API_URL=http://host.docker.internal:8000
ARG CODEX_USAGE_URL=http://host.docker.internal:4327/usage
ENV INTELLIGENCE_API_URL=$INTELLIGENCE_API_URL
ENV ARIA_API_URL=$ARIA_API_URL
ENV CODEX_USAGE_URL=$CODEX_USAGE_URL

COPY . .
RUN NODE_OPTIONS=--max-old-space-size=768 npm run build

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
COPY --from=build /app/scripts/start-web.mjs ./scripts/start-web.mjs

EXPOSE 3000

CMD ["node", "scripts/start-web.mjs"]

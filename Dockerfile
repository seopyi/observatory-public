FROM node:22-bookworm-slim AS dependencies

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM dependencies AS build

ARG INTELLIGENCE_API_URL=http://127.0.0.1:4010
ENV INTELLIGENCE_API_URL=$INTELLIGENCE_API_URL

COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public

EXPOSE 3000

CMD ["npm", "run", "start", "--", "--ip", "0.0.0.0", "--port", "3000"]

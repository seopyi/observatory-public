FROM node:22-alpine AS production

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY schema.sql server.mjs worker.mjs backfill.mjs backtest.mjs regime-history.mjs      krx-backfill.mjs krx-gap.mjs disclosure-eval.mjs kis-preflight.mjs      kis-paper-rehearsal.mjs dart-backfill.mjs disclosure-event-study.mjs allocation-prices.mjs allocation-backtest.mjs allocation-paper-rebalance.mjs ./
COPY src ./src
COPY event-import.mjs ./
COPY intraday-validation.mjs ./
COPY data ./data

USER node
EXPOSE 4010

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4010/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]

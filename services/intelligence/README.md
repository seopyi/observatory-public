# Intelligence service

This is a standalone Node 22 service that collects **metadata only** from
keyless official feeds and exposes a small read API. It deliberately does not
store article bodies, images, cookies, or raw responses.

## Run locally

1. Create a PostgreSQL database and set `DATABASE_URL`.
2. Run `npm ci` in this directory.
3. Run `npm run worker:once` for an initial collection.
4. Run `npm run worker` for scheduled collection and `npm run server` for the API.

`GET /health` reports database readiness. `GET /v1/snapshot` always uses this
shape: `{ generatedAt, items, events, metrics, sources, stats }`. Query limits
can be set with `?items=100&events=100&metrics=100` (maximum 500 each).

The default sources use BBC, KISA, CISA, U.S. Treasury, ECB, GitHub, AWS,
OpenAI, COEX, and SETEC public endpoints. OpenDART and KRX are
registered but remain in `missing_configuration` state until their server-side
keys are configured. KRX also requires an explicit dataset endpoint because
its authorization key is tied to an approved dataset.

Run `npm test` for adapter, retry, secret-redaction, and source-registry tests.

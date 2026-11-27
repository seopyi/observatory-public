# Intelligence service

This is a standalone Node 22 service that collects **metadata only** from
keyless official feeds and exposes a small read API. It deliberately does not
store article bodies, images, cookies, or raw responses.

## Run locally

1. Create a PostgreSQL database and set `DATABASE_URL`.
2. Run `npm ci` in this directory.
3. Run `npm run worker:once` for an initial collection.
4. Run `npm run worker` for scheduled collection and `npm run server` for the API.

`GET /health` reports database readiness and market collection receipt freshness.
After a three-minute startup grace period, a receipt older than five minutes
returns HTTP 503 even if the API and database still respond. This measures the
collection cycle, not whether a delayed public quote can authorize a trade.
Market requests have a 12-second deadline covering response headers and JSON;
the read/collection phase has a two-minute deadline. An expired cycle aborts
requests, releases its advisory lock, and backs off for 5–60 seconds before
retrying. Late responses cannot commit abandoned frames. Commits remain atomic.
Docker marks a stale service unhealthy; its restart policy alone does not
restart an unhealthy running process. The bounded collection handles retries.

`GET /v1/snapshot` always uses this
shape: `{ generatedAt, items, events, metrics, sources, stats }`. Query limits
can be set with `?items=100&events=100&metrics=100` (maximum 500 each).

The default sources use BBC, KISA, CISA, U.S. Treasury, ECB, GitHub, AWS,
OpenAI, COEX, and SETEC public endpoints. OpenDART and KRX are
registered but remain in `missing_configuration` state until their server-side
keys are configured. KRX also requires an explicit dataset endpoint because
its authorization key is tied to an approved dataset.

Trading event policy `event-risk-v3` reserves hard blocks for recent official
OpenDART risk filings. A stock-related item from the explicit BBC publisher
allowlist can only mark the setup `caution`, which prevents automatic paper
entry and sends it to human review. It expires after 24 hours, requires valid
published and first-observed timestamps, and is deduplicated by canonical URL
or normalized title. Unlisted publishers remain display-only, and no news or
positive filing can add buy weight. A publisher item can reach caution only
after an exact stock-code link, a boundary-safe company-name match, or an
explicit ticker tag such as `$NVDA` or `(NVDA)`; the match basis is exposed in
the dashboard evidence.

Run `npm test` for the full default suite. With `PAPER_POSTGRES_TEST=1` and an
isolated test database/schema available, run `npm run test:postgres` for the
three durable-ledger, concurrency, restart, and broker-paper integration tests.

## Forward validation

Hybrid recommendations use the frozen `hybrid-forward-v5` policy. Evidence is
isolated by strategy and market (`KR` or `US`), and its month is assigned from
the exchange session in `Asia/Seoul` or `America/New_York`, never from the
server's UTC month. When a policy or configuration cohort starts during a
month, that partial month is retained for inspection but excluded from
promotion; only the following full local calendar month can qualify.

v5 revalidates a signal on newly completed minute data and records its entry
at the current observed price and actual revalidation time. It never uses a
past minute's open after seeing that minute's result. Outcomes watch only bars
starting at or after the recorded fill. An uncertain stop/target ordering takes the
conservative stop-first result rather than dropping a possible loss. Cost
stress doubles entry and exit slippage, both fees, and sell tax. Every filled
outcome in a completed eligible cohort must be resolved and measurable before
that cohort can promote a strategy. Prior policies remain historical evidence
and cannot promote v5. See [the logic audit](../../docs/trading-logic-audit-2026-09-30.md).

Weekly analysis is now stored on the first accepted market frame after Monday
00:00 Asia/Seoul. The trading dashboard shows frozen reports, account equity
changes by currency, signal costs and missing outcomes. Strategy proposals own
empty independent candidate and control ledgers; both observe only new frames.
No settings change automatically. All four strategy/market scopes must pass
the forward and control-comparison gates before an idle, empty baseline account
can apply a proposal. Use `strategy_propose`, `strategy_cancel`, and
`strategy_apply` commands with unique request IDs. See
[the weekly workflow](../../docs/weekly-strategy-review-2026-09-30.md) for details.

v3 adds two gates. The average R must clear zero at its 95% lower bound, with
the standard error clustered by entry session, because signals that fire on
the same day share that day's market. And an outcome counts only if its minute
record was continuous: any hole of more than 15 minutes, the unseen end or
start of a session, or a whole missed trading day is written down on the
outcome and settled against that session's confirmed daily high and low. If
the daily range never reached the stop or target the hole is harmless;
otherwise the result stays out of every statistic (`coverageExcluded`). Live
management does not wait on this - the outcome still closes on its own stop,
target or clock, and broker paper exits follow it unchanged.

The two-month, 200-trade promotion gate is not a monthly-return estimate. The
API withholds monthly R ranges until one strategy-market cohort has at least
six completed months, 400 closed trades, and two observed regimes. It reports
a Wilson 95% interval for win rate and a Student-t 95% interval for monthly R.
These are research risk units, not account return percentages or guaranteed
income. Twelve completed months and 800 trades are required before the result
is labelled mature.

## KIS paper connection

The API service contains a Korea Investment & Securities paper-only adapter
for Korean and U.S. stocks. Copy the `KIS_PAPER_*` names from `.env.example`
into the repository's local `.env` and use paper credentials only. Secrets and
the account number stay server-side and are omitted from `/health` and the
trading response.

The paper REST contract is frozen in `KIS_PAPER_API_CONTRACT` and was last
audited on 2026-09-28 against the current KIS Open Trading API examples. One
regression test exercises the literal endpoint and paper TR ID for Korean and
U.S. quotes, open orders, executions, and balances; order and cancellation
tests cover both submission paths. The audit follows the current official
[domestic order](https://github.com/koreainvestment/open-trading-api/blob/main/examples_llm/domestic_stock/order_cash/order_cash.py),
[domestic cancellation](https://github.com/koreainvestment/open-trading-api/blob/main/examples_llm/domestic_stock/order_rvsecncl/order_rvsecncl.py),
[domestic execution](https://github.com/koreainvestment/open-trading-api/blob/main/examples_llm/domestic_stock/inquire_daily_ccld/inquire_daily_ccld.py),
[domestic balance](https://github.com/koreainvestment/open-trading-api/blob/main/examples_llm/domestic_stock/inquire_balance/inquire_balance.py),
and [overseas stock](https://github.com/koreainvestment/open-trading-api/blob/main/examples_user/overseas_stock/overseas_stock_functions.py)
files rather than mixing older example constants into the adapter. A future
vendor change must update this snapshot and the literal call test together.
KIS paper rejects the real-only domestic amend/cancel-eligible query with
`OPSQ0002`, so domestic open orders are read through the paper-supported daily
order endpoint with its explicit unfilled filter (`CCLD_DVSN=02`). The same
endpoint is used separately with the filled filter for execution recovery.

With credentials present, the server checks the paper token, read-only Korean
and U.S. account access, and one quote from each market at startup. It then
rechecks both quotes every 60 seconds. Order submission remains disabled unless
`KIS_PAPER_SUBMISSION_ENABLED=true`; connection, account, and quote checks alone
never place an order. A fresh KIS quote and a matched account reconciliation
are additional mandatory gates.
The durable ledger and HTTP API start before that external KIS probe. A slow or
unavailable broker therefore cannot hide the saved dashboard, recommendations,
or reconciliation history during a restart. It only leaves the broker readiness
and submission gates closed until the probe and account refresh finish.

Readiness is recorded by stage: configuration, authentication/connection,
Korean and U.S. quote validation, and read-only account access. The dashboard
shows the contract verification date, latest check time, and a bounded error
code for the failing stage. It never stores the upstream response body,
credentials, or account number. Losing account-read readiness once closes a
separate submission gate for that cycle. Two consecutive independent account
read failures engage a durable system kill switch; a later successful read
resets the failure streak but does not release an already engaged switch
automatically. Quote/connection loss, reconciliation mismatch, and ambiguous
orders still engage a durable switch immediately without this two-read grace.
Read-only KIS calls retry bounded quota (`EGW00201`) and transient transport
failures with increasing delay. Mutating order and cancellation POST calls are
never retried automatically: a lost response remains ambiguous and must be
resolved from broker-side observations before any further action.

Before starting the server with new credentials, run the read-only preflight:

```sh
docker compose run --rm --no-deps intelligence-api npm run kis:preflight
```

It constructs an adapter with submission forcibly disabled and checks the paper
token, one Korean and one U.S. quote, then Korean and U.S. balances, open orders,
and same-day executions. The JSON report contains only stage status, bounded
error codes, timestamps, and position/order/execution counts. It never prints
credentials or the account number. A nonzero exit is expected until read-only
access succeeds; `readyForBaselineApproval` additionally requires both paper
accounts to have zero positions, open orders, and same-day executions.

The owner-approved one-share rehearsal is intentionally a separate command:

```sh
docker compose run --rm --no-deps intelligence-api npm run kis:rehearsal -- --confirm-one-share-paper-order
```

Run it only during a Korean regular-session safety window (09:05-15:20 KST).
It requires a KIS minute no older than three minutes, matching reconciliation,
and either an empty rehearsal account or the exactly identified one-share
rehearsal position. It refuses any unrelated holding or open order. When the
identified share already exists, it resumes the exit path instead of placing a
second buy; after a completed round trip it cannot start another buy. An
unfilled exit is cancelled before a bounded reprice, and ambiguous results stop
without another POST.

The dashboard only offers the baseline approval when both paper accounts have
zero holdings, zero same-day executions, and zero external open orders. After
approval, the server reconciles cash, positions, open orders, and cumulative
broker executions every 60 seconds. A mismatch engages a durable kill switch;
reconnection does not clear it automatically.
The KIS paper USD balance is read across NASD, NYSE, and AMEX before it is
reconciled, so non-Nasdaq US holdings cannot disappear from the safety view.
Kill-switch release is also enforced by the server: broker and approved quote
connectivity, an account observation no older than two minutes, matching
reconciliation, and no unknown orders are required. A response-lost order with
a confirmed KIS order number can recover its state and domestic cancellation
metadata from read-only open-order polling, but that never releases the switch.
Strategy-level switches require the same recovery checks across every observed
paper account before the dashboard can release them.

Validated `AUTO_PAPER` trades are mapped to one broker-paper entry and exit
chain. A signal older than five minutes cannot open a broker position. Entry
size is the smallest whole-share quantity allowed by the signal, the dedicated
account's cash, the configured allocation, the per-trade risk budget, and the
remaining account-wide portfolio risk budget. Filled exposure and live entry
remainders both reserve portfolio risk; only an actual exit fill releases it.
Per-share risk is repriced from the actual KIS limit price to the frozen stop,
including configured costs, and can only increase from the signal-time risk.
An entry never chases above its planned price. A quote below the stop or more
than 25 basis points below the pre-slippage signal reference invalidates the
old entry and waits for a fresh strategy evaluation.
The adapter binds each submission to the exact price and timestamp of one KIS
quote, then consumes that quote before the POST so it cannot authorize a retry.
Unknown legacy risk blocks new entries without blocking an exit. A partially
filled entry is cancelled before its filled quantity is exited.
An unfilled exit is cancelled after 60 seconds and can be repriced twice using
only the remaining attributed position. A third unfilled attempt, an ambiguous
cancel, or a rejected exit locks the account for operator reconciliation.
Kill switches block new risk, not a reconciled risk-reducing exit. Repricing is
allowed only with a fresh account observation and matching reconciliation; on
a mismatch, an already-live exit is left in place while the account stays
locked.
Actual entry and exit fills, including reported fees, produce the daily
realized P&L in the account market's local day. The KIS REST history exposes an
order time rather than a reliable fill time, so a cumulative fill increase is
assigned to the first observation that sees it instead of pretending the order
time was the fill time. Reaching `dailyLossPct` returns an account kill operation
before any new entry, while existing exits remain first priority.
Before every KIS order or cancellation POST, the pending state is committed to
PostgreSQL; a restart or lost response therefore locks the account instead of
retrying. A lost cancellation response can be resolved from the dashboard only
when a fresh KIS snapshot shows that order absent and it is the sole remaining
reconciliation difference.

Cash and positions reconcile against the full durable ledger. Broker execution
history is re-read with a seven-day overlapping window aligned to the account
market calendar (Seoul for KRW and New York for USD), which bounds the API date
range during long-running rehearsals while still catching delayed or cumulative
fill updates.

### News and announcement decisions

The event-intelligence layer connects monitored stocks to DART originals, SEC
filings/XBRL and official economic calendars. New entries and pending buys
recheck current source coverage, disclosure risk and announcement windows.
Actual results are compared only with matching estimates received before the
announcement. A separate paired forward study records technical signals with
and without the additional event filter; it cannot change account balances or
promote a strategy automatically. Existing ledgers remain intact.

The research dashboard accepts reviewed facts and confirmed company schedules.
`node event-import.mjs /absolute/evidence.json --validate` checks a file before
import. A licensed JSON feed and AI extraction proposals are optional and off
until configured. See [the implementation and evidence schema](../../docs/event-intelligence.md).

## Intraday loss audit and paired validation

`GET /v1/trading/validation` joins closed broker fills to frozen signal evidence
and reports exit causes, assumed costs and observed submission/fill latency.
`GET /v1/trading/strategies/review` includes the same `intradayValidation` data.
`npm run intraday:review` prints a read-only JSON report.

New observations retain a registered relaxed/conservative admission comparison
and a separate research exit trial: original stop/target/time versus raising the
stop to the entry price after a completed minute reaches 1R, effective from the
following minute. Both arms share the entry plan and costs. Missing data stays
excluded; historical comparisons stay exploratory. These are signal-level
research outcomes, not broker fills or portfolio returns, and cannot promote
the candidate automatically. See [the audit and operating evidence](../../docs/kis-order-recovery-and-validation-2026-11-09.md).

import {
  KIS_PAPER_ADAPTER_ID,
  KIS_PAPER_API_CONTRACT,
  createKisPaperAdapter,
  inspectKisPaperConfiguration,
  kisPaperFailureCode,
} from './kis-paper-adapter.mjs';
import { BROKER_PAPER_ACCOUNTS } from './broker-paper-runtime.mjs';

const iso = (at) => new Date(at).toISOString();

const failedStage = (code = null) => ({ ok: false, code });

/**
 * Exercise only the read-only KIS boundary. The adapter is always constructed
 * with submission disabled, and this routine never receives or calls its
 * submit/cancel methods.
 */
export async function runKisPaperPreflight(options = {}) {
  const now = options.now ?? Date.now;
  const checkedAt = now();
  const configuration = inspectKisPaperConfiguration(options);
  const report = {
    adapterId: KIS_PAPER_ADAPTER_ID,
    environment: 'paper',
    liveExecution: false,
    paperSubmissionEnabled: false,
    contractVerifiedAt: KIS_PAPER_API_CONTRACT.verifiedAt,
    checkedAt: iso(checkedAt),
    readOnlyReady: false,
    readyForBaselineApproval: false,
    stages: {
      configuration: {
        ok:
          configuration.configurationValid &&
          configuration.credentialsConfigured,
        valid: configuration.configurationValid,
        credentialsConfigured: configuration.credentialsConfigured,
        code: !configuration.configurationValid
          ? 'KIS_CONFIGURATION_INVALID'
          : configuration.credentialsConfigured
            ? null
            : 'KIS_CREDENTIALS_MISSING',
      },
      connection: failedStage(),
      marketData: { ...failedStage(), markets: [] },
      accounts: { ...failedStage(), items: [] },
    },
  };
  if (!report.stages.configuration.ok) return report;

  const adapter =
    options.adapter ??
    createKisPaperAdapter({
      ...options,
      submissionEnabled: false,
    });
  const readOnly = {
    health: adapter.health.bind(adapter),
    getQuote: adapter.getQuote.bind(adapter),
    getAccount: adapter.getAccount.bind(adapter),
    listOpenOrders: adapter.listOpenOrders.bind(adapter),
    listExecutions: adapter.listExecutions.bind(adapter),
  };

  try {
    await readOnly.health();
    report.stages.connection = { ok: true, code: null };
  } catch (error) {
    report.stages.connection = failedStage(kisPaperFailureCode(error));
    return report;
  }

  const quoteTargets = [
    { market: 'KR', symbol: '005930.KS' },
    { market: 'US', symbol: 'AAPL', exchange: 'NASD' },
  ];
  for (const target of quoteTargets) {
    try {
      const quote = await readOnly.getQuote(target);
      report.stages.marketData.markets.push({
        market: target.market,
        ok: true,
        code: null,
        observedAt: quote.at,
      });
    } catch (error) {
      report.stages.marketData.markets.push({
        market: target.market,
        ok: false,
        code: kisPaperFailureCode(error),
        observedAt: null,
      });
    }
  }
  report.stages.marketData.ok = report.stages.marketData.markets.every(
    (item) => item.ok,
  );
  report.stages.marketData.code = report.stages.marketData.ok
    ? null
    : (report.stages.marketData.markets.find((item) => !item.ok)?.code ??
      'KIS_MARKET_DATA_FAILED');

  for (const target of BROKER_PAPER_ACCOUNTS) {
    const query = {
      market: target.market,
      exchange: target.exchange,
      from: checkedAt,
      at: checkedAt,
    };
    try {
      const account = await readOnly.getAccount(query);
      const openOrders = await readOnly.listOpenOrders(query);
      const executions = await readOnly.listExecutions(query);
      const item = {
        accountId: target.accountId,
        market: target.market,
        currency: target.currency,
        ok: true,
        code: null,
        cashAvailable: Number(account.cash) > 0,
        positions: account.positions.length,
        openOrders: openOrders.length,
        executions: executions.length,
        cleanForBaseline:
          account.positions.length === 0 &&
          openOrders.length === 0 &&
          executions.length === 0,
      };
      report.stages.accounts.items.push(item);
    } catch (error) {
      report.stages.accounts.items.push({
        accountId: target.accountId,
        market: target.market,
        currency: target.currency,
        ok: false,
        code: kisPaperFailureCode(error),
        cashAvailable: false,
        positions: null,
        openOrders: null,
        executions: null,
        cleanForBaseline: false,
      });
    }
  }
  report.stages.accounts.ok = report.stages.accounts.items.every(
    (item) => item.ok,
  );
  report.stages.accounts.code = report.stages.accounts.ok
    ? null
    : (report.stages.accounts.items.find((item) => !item.ok)?.code ??
      'KIS_ACCOUNT_READ_FAILED');
  report.readOnlyReady =
    report.stages.connection.ok &&
    report.stages.marketData.ok &&
    report.stages.accounts.ok;
  report.readyForBaselineApproval =
    report.readOnlyReady &&
    report.stages.accounts.items.every((item) => item.cleanForBaseline);
  return report;
}

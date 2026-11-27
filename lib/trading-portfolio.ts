import type { TradingPosition, TradingSnapshot } from './trading';

export type PortfolioFill = {
  id: string;
  symbol: string;
  name: string;
  currency: 'KRW' | 'USD';
  side: 'buy' | 'sell' | 'unknown';
  quantity: number;
  price: number;
  fee: number | null;
  reason: string;
  filledAt: string;
  realizedPnl: number | null;
  origin?: 'strategy' | 'rehearsal' | 'external';
  timeBasis?: 'observed';
  orderAt?: string | null;
  pnlBasis?: 'before-costs';
};
export type PortfolioSymbol = {
  symbol: string;
  name: string;
  currency: 'KRW' | 'USD';
  realizedPnl: number | null;
  unrealizedPnl: number | null;
  totalPnl: number | null;
  realizedProfit: number;
  realizedLoss: number;
  fees: number | null;
  boughtQuantity: number;
  soldQuantity: number;
  heldQuantity: number;
  lastTradeAt: string | null;
  coverage: 'complete' | 'incomplete';
};
export type PaperCashReview = {
  amount: number;
  confirmed: boolean;
  confirmations: number;
  reason: string;
};
export type PortfolioBook = {
  executionReady?: boolean;
  cashReview?: PaperCashReview | null;
  budgetPnl?: number | null;
  currency: 'KRW' | 'USD';
  initialCash: number | null;
  cash: number | null;
  cashBasis?: string;
  buyingPower?: number | null;
  equity: number | null;
  pnl: number | null;
  realizedPnl: number | null;
  unrealizedPnl: number | null;
  fees: number | null;
  blocked: boolean;
  historyComplete: boolean;
  realizedProfit: number | null;
  realizedLoss: number | null;
  pnlBasis?: 'before-costs';
  totalPnlBasis?: 'baseline-equity';
  available?: boolean;
  observedAt?: string | null;
  baselineAt?: string | null;
  reconciliationStatus?: string;
  unknownOrders?: number;
};
export type PortfolioPosition = Omit<
  TradingPosition,
  'entryPrice' | 'lastPrice' | 'pnl' | 'openedAt'
> & {
  entryPrice: number | null;
  lastPrice: number | null;
  pnl: number | null;
  openedAt: string | null;
  marketValue: number | null;
  quoteState: string;
  pnlBasis?: 'before-costs';
};
export type PortfolioAccount = {
  id: string;
  name: string;
  source: 'virtual' | 'kis-paper';
  positionStrategies?: {
    enabled: boolean;
    policyVersion: string;
    startedAt: string;
    sleeves: Array<{
      horizon: 'swing' | 'longterm';
      name: string;
      capital: number;
      maxPositions: number;
      maxHoldingDays: number;
      haltedAt: string | null;
      active: number;
      closed: number;
      pending: number;
      budget: {
        availableCash: number;
        pnl: number | null;
        unknownMark: boolean;
      } | null;
      lastDecision: {
        at: string;
        symbol: string;
        stage: string;
        reasons: string[];
        checks?: Array<{
          label: string;
          passed: boolean;
          details?: Array<{ passed: boolean; value?: string; label?: string }>;
        }>;
      } | null;
      trades: Array<{
        id: string;
        symbol: string;
        name: string;
        status: string;
        entryPrice: number | null;
        signalAt: string;
        filledAt: string | null;
        exitReason: string | null;
      }>;
    }>;
  } | null;
  featured?: boolean;
  status: string;
  executionStatus?: 'disabled' | 'blocked' | 'ready';
  experiment?: {
    entriesEnabled?: boolean;
    cashReview?: PaperCashReview | null;
    enabled: boolean;
    startedAt: string;
    pnl: number | null;
    completedTrades: number;
    filledEntries: number;
    maximumSharesPerOrder: number;
    haltedAt: string | null;
    lastDecision: {
      at: string;
      status: string;
      symbol?: string;
      reason: string;
    };
  } | null;
  experiments?: Partial<
    Record<'KRW' | 'USD', NonNullable<PortfolioAccount['experiment']> | null>
  >;
  orderCount: number;
  historyComplete: boolean;
  books: PortfolioBook[];
  positions: PortfolioPosition[];
  pendingOrders: Array<{
    id: string;
    symbol: string;
    currency?: 'KRW' | 'USD';
    side: 'buy' | 'sell' | 'unknown';
    reason: string;
    createdAt: string;
  }>;
  orders: PortfolioFill[];
  intradayTrades?: Array<{
    id: string;
    symbol: string;
    name: string;
    currency: 'KRW' | 'USD';
    sessionDate: string | null;
    strategyId: string;
    policyVersion: string;
    configurationKey: string;
    status: 'closed' | 'open' | 'rejected' | 'pending' | 'unknown' | 'unfilled';
    boughtQuantity: number;
    soldQuantity: number;
    entryPrice: number | null;
    exitPrice: number | null;
    entryObservedAt: string | null;
    exitObservedAt: string | null;
    grossRealizedPnl: number | null;
    exitReason: string | null;
    submittedOrders: number;
    fills: number;
  }>;
  symbols: PortfolioSymbol[];
};
export type PortfolioSnapshot = {
  intradayExperiment?: TradingSnapshot['intradayExperiment'];
  mode: 'market-paper';
  updatedAt: string;
  marketData: TradingSnapshot['marketData'];
  realOrders: false;
  brokerOrdersEnabled: boolean;
  accounts: PortfolioAccount[];
};

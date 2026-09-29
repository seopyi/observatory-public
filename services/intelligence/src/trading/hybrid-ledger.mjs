export const HYBRID_LEDGER_VERSION = 3;

const freshLedger = (state) => ({
  id: `${state.id ?? 'market'}:hybrid-shadow`,
  version: HYBRID_LEDGER_VERSION,
  mode: 'shadow',
  recommendations: [],
  autoPaperTrades: [],
  actions: [],
  audit: [],
  validationCohorts: {},
});

/**
 * The hybrid experiment owns no cash, positions, pending orders or fills. Old
 * top-level recommendation arrays are migrated once so an existing persisted
 * market ledger is preserved while the price-strategy account and experiment
 * become structurally independent.
 */
export function ensureHybridLedger(state) {
  if (!state.hybridExperiment) {
    const ledger = freshLedger(state);
    ledger.recommendations = state.recommendations ?? [];
    ledger.actions = state.recommendationActions ?? [];
    state.hybridExperiment = ledger;
  }
  state.hybridExperiment.version = HYBRID_LEDGER_VERSION;
  state.hybridExperiment.mode = 'shadow';
  state.hybridExperiment.recommendations ??= [];
  state.hybridExperiment.autoPaperTrades ??= [];
  state.hybridExperiment.actions ??= [];
  state.hybridExperiment.audit ??= [];
  state.hybridExperiment.validationCohorts ??= {};
  delete state.recommendations;
  delete state.recommendationActions;
  return state.hybridExperiment;
}

export function readHybridLedger(state) {
  if (state.hybridExperiment)
    return {
      ...freshLedger(state),
      ...state.hybridExperiment,
      version: HYBRID_LEDGER_VERSION,
      recommendations: state.hybridExperiment.recommendations ?? [],
      autoPaperTrades: state.hybridExperiment.autoPaperTrades ?? [],
      actions: state.hybridExperiment.actions ?? [],
      audit: state.hybridExperiment.audit ?? [],
      validationCohorts: state.hybridExperiment.validationCohorts ?? {},
    };
  return {
    ...freshLedger(state),
    recommendations: state.recommendations ?? [],
    actions: state.recommendationActions ?? [],
  };
}

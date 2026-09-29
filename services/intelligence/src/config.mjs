const integer = (value, fallback, { min, max }) => {
  const parsed = Number.parseInt(value ?? '', 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};

const boolean = (value, fallback = false) => {
  if (value == null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
};

export function loadConfig(env = process.env) {
  const kisPaperRequired = [
    env.KIS_PAPER_APP_KEY,
    env.KIS_PAPER_APP_SECRET,
    env.KIS_PAPER_ACCOUNT,
  ].map((value) => String(value ?? '').trim());
  const kisPaperProductCode = String(
    env.KIS_PAPER_ACCOUNT_PRODUCT_CODE ?? '01',
  ).trim();
  const kisPaperConfigured = kisPaperRequired.filter(Boolean).length;
  const kisPaperConfigurationValid =
    kisPaperConfigured === 0 ||
    (kisPaperConfigured === kisPaperRequired.length &&
      /^\d{8}$/.test(kisPaperRequired[2]) &&
      /^\d{2}$/.test(kisPaperProductCode));
  return Object.freeze({
    databaseUrl:
      env.DATABASE_URL ??
      'postgresql://observatory:observatory@127.0.0.1:5432/observatory',
    // Loopback by default: the API takes trading commands and has no login, so
    // exposing it to a network has to be a deliberate choice. Compose sets this
    // to 0.0.0.0 because Docker publishes the port on 127.0.0.1 itself.
    host: env.INTELLIGENCE_HOST ?? '127.0.0.1',
    port: integer(env.INTELLIGENCE_PORT, 4010, { min: 1, max: 65535 }),
    timezone: env.INTELLIGENCE_TIMEZONE ?? 'Asia/Seoul',
    pollTickMs: integer(env.INTELLIGENCE_POLL_TICK_MS, 30_000, {
      min: 5_000,
      max: 3_600_000,
    }),
    fetchTimeoutMs: integer(env.INTELLIGENCE_FETCH_TIMEOUT_MS, 12_000, {
      min: 1_000,
      max: 60_000,
    }),
    fetchRetries: integer(env.INTELLIGENCE_FETCH_RETRIES, 2, {
      min: 0,
      max: 5,
    }),
    workerConcurrency: integer(env.INTELLIGENCE_WORKER_CONCURRENCY, 3, {
      min: 1,
      max: 8,
    }),
    userAgent:
      env.INTELLIGENCE_USER_AGENT ??
      'PersonalWorldObservatory/0.1 (+local-metadata-collector)',
    allowedOrigin: env.INTELLIGENCE_ALLOWED_ORIGIN ?? 'http://localhost:3000',
    runOnce: boolean(env.INTELLIGENCE_RUN_ONCE),
    kisPaper: Object.freeze({
      provider: 'Korea Investment & Securities',
      adapterId: 'kis-paper-v1',
      environment: 'paper',
      appKey: kisPaperRequired[0],
      appSecret: kisPaperRequired[1],
      account: kisPaperRequired[2],
      accountProductCode: kisPaperProductCode,
      credentialsConfigured:
        kisPaperConfigurationValid &&
        kisPaperConfigured === kisPaperRequired.length,
      configurationValid: kisPaperConfigurationValid,
      submissionEnabled:
        kisPaperConfigurationValid &&
        kisPaperConfigured === kisPaperRequired.length &&
        boolean(env.KIS_PAPER_SUBMISSION_ENABLED),
    }),
  });
}

export function publicConfig(config) {
  return {
    host: config.host,
    port: config.port,
    timezone: config.timezone,
    pollTickMs: config.pollTickMs,
    fetchTimeoutMs: config.fetchTimeoutMs,
    fetchRetries: config.fetchRetries,
    workerConcurrency: config.workerConcurrency,
    brokerPaper: {
      provider: config.kisPaper.provider,
      environment: 'paper',
      credentialsConfigured: config.kisPaper.credentialsConfigured,
      configurationValid: config.kisPaper.configurationValid,
      submissionEnabled: config.kisPaper.submissionEnabled,
      liveExecution: false,
    },
  };
}

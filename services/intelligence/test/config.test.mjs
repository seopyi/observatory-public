import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, publicConfig } from '../src/config.mjs';

void test('KIS paper credentials are server-only and submission is opt-in', () => {
  const config = loadConfig({
    KIS_PAPER_APP_KEY: 'app-key',
    KIS_PAPER_APP_SECRET: 'app-secret',
    KIS_PAPER_ACCOUNT: '12345678',
    KIS_PAPER_ACCOUNT_PRODUCT_CODE: '01',
  });
  assert.equal(config.kisPaper.credentialsConfigured, true);
  assert.equal(config.kisPaper.submissionEnabled, false);
  const visible = JSON.stringify(publicConfig(config));
  assert.doesNotMatch(visible, /app-key|app-secret|12345678/);
  assert.equal(publicConfig(config).brokerPaper.liveExecution, false);
});

void test('partial KIS configuration fails closed even if the submit flag is true', () => {
  const config = loadConfig({
    KIS_PAPER_APP_KEY: 'partial',
    KIS_PAPER_SUBMISSION_ENABLED: 'true',
  });
  assert.equal(config.kisPaper.configurationValid, false);
  assert.equal(config.kisPaper.credentialsConfigured, false);
  assert.equal(config.kisPaper.submissionEnabled, false);
});

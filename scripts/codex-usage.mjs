import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const profiles = [
  {
    id: 'primary',
    home: process.env.WORLD_LENS_CODEX_PROFILE_1 ?? join(homedir(), '.codex'),
  },
  {
    id: 'secondary',
    home:
      process.env.WORLD_LENS_CODEX_PROFILE_2 ??
      join(homedir(), '.config/world-lens/codex-2'),
  },
];

function quotaWindow(window) {
  if (!Number.isFinite(window?.usedPercent)) return null;
  return {
    remaining: Math.max(0, Math.min(100, 100 - window.usedPercent)),
    minutes: Number.isFinite(window.windowDurationMins)
      ? window.windowDurationMins
      : null,
    resetsAt: Number.isFinite(window.resetsAt) ? window.resetsAt : null,
  };
}

async function readProfile(profile) {
  const optional = (status) => ({
    view: { id: profile.id, status, windows: [] },
    identity: null,
  });
  const {
    CODEX_HOME: _codexHome,
    OPENAI_API_KEY: _apiKey,
    CODEX_API_KEY: _codexKey,
    ...environment
  } = process.env;
  const child = spawn(
    process.env.WORLD_LENS_CODEX_BIN ?? 'codex',
    ['app-server', '--listen', 'stdio://'],
    {
      cwd: profile.home,
      env: { ...environment, CODEX_HOME: profile.home },
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  );
  const lines = createInterface({ input: child.stdout });
  const timer = setTimeout(() => child.kill('SIGKILL'), 7_000);
  const send = (method, id, params) =>
    child.stdin.write(JSON.stringify({ method, id, params }) + '\n');
  child.stdin.on('error', () => {});
  child.on('error', () => lines.close());
  let identity = null;

  try {
    send('initialize', 1, {
      clientInfo: { name: 'world-lens-usage', version: '1.0.0' },
    });
    for await (const line of lines) {
      const message = JSON.parse(line);
      if (message.id === 1) {
        if (message.error) return optional('unavailable');
        send('initialized');
        send('account/read', 2, { refreshToken: false });
      } else if (message.id === 2) {
        if (message.error) return optional('unavailable');
        const account = message.result?.account;
        if (account?.type !== 'chatgpt') return optional('login-required');
        identity = account.email?.toLowerCase() ?? null;
        send('account/rateLimits/read', 3);
      } else if (message.id === 3) {
        const limits =
          message.result?.rateLimitsByLimitId?.codex ??
          message.result?.rateLimits;
        const windows = [
          quotaWindow(limits?.primary),
          quotaWindow(limits?.secondary),
        ].filter(Boolean);
        return windows.length
          ? { view: { id: profile.id, status: 'ready', windows }, identity }
          : optional('unavailable');
      }
    }
    return optional('unavailable');
  } catch {
    return optional('unavailable');
  } finally {
    clearTimeout(timer);
    lines.close();
    child.kill();
  }
}

let cached;
let pending;
async function getUsage() {
  if (cached && Date.now() - Date.parse(cached.checkedAt) < 120_000)
    return cached;
  pending ??= Promise.all(profiles.map(readProfile))
    .then(([primary, secondary]) => {
      const duplicate =
        primary.identity && primary.identity === secondary.identity;
      cached = {
        checkedAt: new Date().toISOString(),
        accounts: [
          primary.view,
          duplicate
            ? { id: 'secondary', status: 'duplicate', windows: [] }
            : secondary.view,
        ],
      };
      return cached;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

createServer(async (request, response) => {
  const host = request.headers.host?.split(':')[0];
  const localHost = ['127.0.0.1', 'localhost', 'host.docker.internal'].includes(
    host,
  );
  if (
    request.method !== 'GET' ||
    request.url !== '/usage' ||
    !localHost ||
    request.headers.origin ||
    request.headers['sec-fetch-site'] === 'cross-site'
  ) {
    response.writeHead(404).end();
    return;
  }
  const payload = await getUsage();
  response
    .writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    .end(JSON.stringify(payload));
}).listen(4327, '127.0.0.1');

import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';

export async function readContainerMemory({
  readText = (path) => readFile(path, 'utf8'),
} = {}) {
  for (const paths of [
    [
      '/sys/fs/cgroup/memory.current',
      '/sys/fs/cgroup/memory.max',
      '/sys/fs/cgroup/memory.stat',
      'inactive_file',
    ],
    [
      '/sys/fs/cgroup/memory/memory.usage_in_bytes',
      '/sys/fs/cgroup/memory/memory.limit_in_bytes',
      '/sys/fs/cgroup/memory/memory.stat',
      'total_inactive_file',
    ],
  ]) {
    try {
      const [usage, limit, stats] = await Promise.all(
        paths.slice(0, 3).map(readText),
      );
      if (
        !/^\d+$/.test(String(limit).trim()) ||
        !/^\d+$/.test(String(usage).trim())
      )
        continue;
      const limitBytes = Number(limit),
        usedBytes = Number(usage);
      // An unlimited host cgroup is not a memory budget for this process.
      if (
        !Number.isSafeInteger(limitBytes) ||
        limitBytes <= 0 ||
        limitBytes >= 2 ** 60 ||
        !Number.isSafeInteger(usedBytes) ||
        usedBytes < 0
      )
        continue;
      const cached = Number(
        String(stats).match(
          new RegExp(`(?:^|\\n)${paths[3]} (\\d+)(?:\\n|$)`),
        )?.[1] ?? 0,
      );
      return { usageBytes: Math.max(0, usedBytes - cached), limitBytes };
    } catch {
      /* Non-container and unsupported platforms retain health checks. */
    }
  }
  return null;
}

export function createWebMemoryCheck({
  readMemory = readContainerMemory,
  ratio = 0.75,
  sampleLimit = 3,
  onPressure = async () => {},
} = {}) {
  let samples = 0,
    tripped = false;
  return async () => {
    if (tripped) return false;
    let memory = null;
    try {
      memory = await readMemory();
    } catch {
      /* Missing telemetry is not evidence of pressure. */
    }
    const valid =
      Number.isFinite(memory?.usageBytes) &&
      memory.usageBytes >= 0 &&
      Number.isFinite(memory?.limitBytes) &&
      memory.limitBytes > 0;
    const pressure = valid && memory.usageBytes >= memory.limitBytes * ratio;
    samples = pressure ? samples + 1 : 0;
    if (samples >= sampleLimit) {
      tripped = true;
      await onPressure(memory);
    }
    return !pressure;
  };
}

export function createWebHealthCheck({
  fetchImpl = fetch,
  timeoutMs = 3000,
  failureLimit = 5,
  onUnhealthy = async () => {},
} = {}) {
  let failures = 0,
    tripped = false;
  return async () => {
    if (tripped) return false;
    let ok = false;
    try {
      const response = await fetchImpl('http://127.0.0.1:3000/api/health', {
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response.arrayBuffer();
      ok = response.ok;
    } catch {
      /* A hung body and an unreachable server both count as failures. */
    }
    failures = ok ? 0 : failures + 1;
    if (failures >= failureLimit) {
      tripped = true;
      await onUnhealthy();
    }
    return ok;
  };
}

// A dev proxy can outlive its OOM-killed worker. Docker's unhealthy flag alone
// does not restart it. Exit the owning container after sustained local failure;
// the existing restart policy then recreates the web process, not the trader.
export function runWebServer({
  command = process.execPath,
  args = [
    'node_modules/wrangler/bin/wrangler.js',
    'dev',
    '--config',
    'dist/server/wrangler.json',
    '--ip',
    '0.0.0.0',
    '--port',
    '3000',
  ],
  startupMs = 30000,
  intervalMs = 15000,
  stopGraceMs = 5000,
  timeoutMs = 3000,
  failureLimit = 5,
  fetchImpl = fetch,
  readMemory = readContainerMemory,
  handleSignals = true,
  log = (message) => process.stderr.write(`${message}\n`),
} = {}) {
  return new Promise((resolve) => {
    const grouped = process.platform !== 'win32';
    const child = spawn(command, args, { stdio: 'inherit', detached: grouped });
    let interval,
      killTimer,
      busy = false,
      stopping = false,
      failed = false,
      finished = false;
    const signalChild = (signal) => {
      if (!child.pid) return;
      try {
        if (grouped) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    };
    const finish = (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearInterval(interval);
      clearTimeout(killTimer);
      if (handleSignals) {
        process.off('SIGTERM', terminate);
        process.off('SIGINT', terminate);
      }
      resolve(failed ? 1 : code);
    };
    const stop = (failure) => {
      if (stopping || finished) return;
      stopping = true;
      failed = failure;
      clearTimeout(timer);
      clearInterval(interval);
      signalChild('SIGTERM');
      killTimer = setTimeout(() => signalChild('SIGKILL'), stopGraceMs);
    };
    const terminate = () => stop(false);
    const check = createWebHealthCheck({
      fetchImpl,
      timeoutMs,
      failureLimit,
      onUnhealthy: async () => {
        log(
          '[web-health] Local web responses failed repeatedly; restarting the web process.',
        );
        stop(true);
      },
    });
    const checkMemory = createWebMemoryCheck({
      readMemory,
      onPressure: async (memory) => {
        log(
          `[web-memory] Sustained web working set ${Math.round(memory.usageBytes / 1048576)} MiB of ${Math.round(memory.limitBytes / 1048576)} MiB; restarting the web process before its limit.`,
        );
        stop(true);
      },
    });
    const tick = async () => {
      if (busy || stopping || finished) return;
      busy = true;
      try {
        await checkMemory();
        if (!stopping) await check();
      } finally {
        busy = false;
      }
    };
    if (handleSignals) {
      process.on('SIGTERM', terminate);
      process.on('SIGINT', terminate);
    }
    child.once('error', () => {
      failed = true;
      finish(1);
    });
    child.once('exit', (code) => finish(stopping ? 0 : (code ?? 1)));
    const timer = setTimeout(() => {
      void tick();
      interval = setInterval(() => void tick(), intervalMs);
    }, startupMs);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = await runWebServer();

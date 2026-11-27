// Bound the wait even when a network implementation ignores AbortSignal.
// Callers must keep writes outside this operation and check the signal before
// starting another step, so a late response cannot save an abandoned result.
export async function withDeadline(
  operation,
  { timeoutMs, signal, message = 'Operation deadline exceeded' },
) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  let timer;
  let onAbort;
  const cancelled = new Promise((_, reject) => {
    const cancel = (reason) => {
      controller.abort(reason);
      reject(reason);
    };
    timer = setTimeout(() => {
      const error = new Error(message);
      error.name = 'TimeoutError';
      cancel(error);
    }, timeoutMs);
    onAbort = () => cancel(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return operation(controller.signal);
      }),
      cancelled,
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

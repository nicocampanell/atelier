// When to re-read the server. Every pass is still a full read, so nothing can be missed: only the
// timing changes. Five seconds after a change, doubling while nothing changes, and not at all
// while the page is hidden unless local work is still waiting to be sent.

export const POLL_MIN_MS = 5000;
export const POLL_MAX_MS = 60_000;

export function createPoller(pass: () => Promise<unknown>, pending: () => boolean) {
  let delay = POLL_MIN_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let stopped = false;
  let started = 0;

  const arm = () => {
    clearTimeout(timer);
    if (stopped || running) return;
    const busy = pending();
    if (document.hidden && !busy) return;
    timer = setTimeout(run, busy ? POLL_MIN_MS : delay);
    delay = Math.min(delay * 2, POLL_MAX_MS);
  };
  const run = async () => {
    clearTimeout(timer);
    if (running || stopped) return;
    running = true;
    started = Date.now();
    try {
      await pass();
    } finally {
      running = false;
      arm();
    }
  };
  /** The server had something new, or a local write needs another try. */
  const changed = () => {
    delay = POLL_MIN_MS;
    arm();
  };
  /** Someone is looking again: read now unless the last pass started under `fresh` ms ago. */
  const wake = (fresh: number) => {
    if (document.hidden) return arm();
    delay = POLL_MIN_MS;
    if (Date.now() - started >= fresh) void run();
    else arm();
  };
  const onReturn = () => wake(1000);
  const onUse = () => wake(POLL_MIN_MS);
  const onOnline = () => wake(0);
  document.addEventListener('visibilitychange', onReturn);
  window.addEventListener('focus', onReturn);
  window.addEventListener('online', onOnline);
  window.addEventListener('pointerdown', onUse, true);
  void run();

  return {
    changed,
    stop() {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pointerdown', onUse, true);
    },
  };
}

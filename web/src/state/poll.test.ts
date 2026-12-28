// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPoller, POLL_MAX_MS, POLL_MIN_MS } from './poll';

let hidden = false;
let pending = false;
const pass = vi.fn(async () => {});
let poller: ReturnType<typeof createPoller>;
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const show = (value: boolean) => {
  hidden = !value;
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  vi.useFakeTimers();
  hidden = false;
  pending = false;
  pass.mockClear();
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  poller = createPoller(pass, () => pending);
});
afterEach(() => {
  poller.stop();
  vi.useRealTimers();
});

describe('poller', () => {
  it('backs off while nothing changes, up to the ceiling, and speeds up after a change', async () => {
    await tick(0);
    let runs = 1;
    for (const wait of [5000, 10_000, 20_000, 40_000, POLL_MAX_MS, POLL_MAX_MS]) {
      await tick(wait - 1);
      expect(pass).toHaveBeenCalledTimes(runs);
      await tick(1);
      expect(pass).toHaveBeenCalledTimes(++runs);
    }
    poller.changed();
    await tick(POLL_MIN_MS);
    expect(pass).toHaveBeenCalledTimes(runs + 1);
  });

  it('stops while hidden and reads at once on return', async () => {
    await tick(0);
    show(false);
    await tick(10 * POLL_MAX_MS);
    expect(pass).toHaveBeenCalledTimes(1);
    show(true);
    expect(pass).toHaveBeenCalledTimes(2);
  });

  it('keeps retrying unsent local work while hidden', async () => {
    await tick(0);
    show(false);
    pending = true;
    poller.changed();
    await tick(POLL_MIN_MS * 3);
    expect(pass).toHaveBeenCalledTimes(4);
  });

  it('reads at once when the network returns or a backed-off tab is used', async () => {
    await tick(0);
    window.dispatchEvent(new Event('online'));
    await tick(0);
    expect(pass).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new Event('pointerdown'));
    await tick(0);
    expect(pass).toHaveBeenCalledTimes(2);
    await tick(POLL_MIN_MS - 1);
    expect(pass).toHaveBeenCalledTimes(2);
  });
});

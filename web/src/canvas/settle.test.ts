import { expect, it } from 'vitest';
import { SETTLE_MS, SPRING_LINEAR, settleProgress } from './settle';

// Percent done, measured from the reference recording.
const measured: [number, number][] = [[33, 21], [40, 25], [67, 54], [100, 78], [133, 85], [167, 96], [200, 99]];
const samples = SPRING_LINEAR.slice('linear('.length, -1).split(',').map(Number);
const sampled = (ms: number) => {
  const at = (ms / SETTLE_MS) * (samples.length - 1);
  const i = Math.floor(at);
  return samples[i] + (samples[Math.min(i + 1, samples.length - 1)] - samples[i]) * (at - i);
};

it.each(measured)('at %ims the easing is about %i%% done', (ms, percent) => {
  expect(Math.abs(sampled(ms) * 100 - percent)).toBeLessThanOrEqual(8);
  expect(Math.abs(settleProgress(ms) * 100 - percent)).toBeLessThanOrEqual(8);
});

it('runs from 0 to exactly 1', () => {
  expect(samples[0]).toBe(0);
  expect(samples.at(-1)).toBe(1);
});

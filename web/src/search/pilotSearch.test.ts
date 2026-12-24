import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PILOT_SEARCH_DELAY_MS, WARM_THROTTLE_MS, resetPilotSearch, runPilotSearch, stableMerge, warmSearch } from './pilotSearch';
import { useSearchMatches } from './SearchBar';
import { refsStore } from '../refs/store';
import { REFERENCES } from '../data/references';

type Input = { op: string; query?: string; queryId?: string; literalOnly?: boolean };

const deferred = () => {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => { resolve = done; });
  return { promise, resolve };
};

beforeEach(() => {
  vi.useFakeTimers();
  resetPilotSearch();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const stubBridge = (embed: (input: Input) => Promise<unknown>) => {
  const spy = vi.fn(embed);
  vi.stubGlobal('atelierSearch', { embed: spy, onRetryIndex: () => {} });
  return spy;
};
const wait = (ms = PILOT_SEARCH_DELAY_MS) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it('adds new ids without reordering the ones on screen or displacing the first', () => {
  expect(stableMerge(['a', 'b', 'c'], ['s', 'c', 'a', 't', 'b'])).toEqual(['a', 's', 'b', 't', 'c']);
  expect(stableMerge(['a', 'gone'], ['a', 'z'])).toEqual(['a', 'z']);
  expect(stableMerge([], ['z', 'a'])).toEqual(['z', 'a']);
});

it('sends the keyword search at once and the model search after the typing pause', async () => {
  const embed = stubBridge(async (input) => input.literalOnly ? ['a'] : { queryId: input.queryId, ids: ['a', 'b'] });
  const onIds = vi.fn();
  runPilotSearch({ query: 'dog', literal: true, onIds });
  expect(embed).toHaveBeenCalledTimes(1);
  await wait(0);
  expect(onIds).toHaveBeenLastCalledWith(['a'], 'literal');
  await wait();
  expect(onIds).toHaveBeenLastCalledWith(['a', 'b'], 'fused');
  expect(embed.mock.calls[0][0].queryId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
});

it('never delivers a cancelled, superseded or mismatched reply', async () => {
  const slow = deferred();
  stubBridge(async (input) => input.literalOnly ? { superseded: true } : slow.promise);
  const onIds = vi.fn();
  const cancel = runPilotSearch({ query: 'old', literal: true, onIds });
  await wait();
  cancel();
  slow.resolve(['stale']);
  await wait(0);
  stubBridge(async () => ({ queryId: 'someone-else', ids: ['x'] }));
  runPilotSearch({ query: 'new', literal: true, onIds });
  await wait(PILOT_SEARCH_DELAY_MS * 3);
  expect(onIds).not.toHaveBeenCalled();
});

it('does not let a late keyword reply replace the fused results', async () => {
  const literal = deferred();
  stubBridge(async (input) => input.literalOnly ? literal.promise : ['a', 'b']);
  const onIds = vi.fn();
  runPilotSearch({ query: 'dog', literal: true, onIds });
  await wait();
  literal.resolve(['a']);
  await wait(0);
  expect(onIds.mock.calls).toEqual([[['a', 'b'], 'fused']]);
});

it('falls back to the single old call when the bridge rejects the new fields', async () => {
  const embed = stubBridge(async (input) => {
    if (input.queryId || input.literalOnly) throw 'invalid args `input` for command `local_inference`: unknown field `queryId`';
    return ['a'];
  });
  const onIds = vi.fn();
  runPilotSearch({ query: 'dog', literal: true, onIds });
  await wait();
  expect(onIds.mock.calls).toEqual([[['a'], 'fused']]);
  embed.mockClear();
  runPilotSearch({ query: 'cat', literal: true, onIds });
  await wait();
  expect(embed.mock.calls.map(([input]) => input)).toEqual([{ op: 'search', query: 'cat', kind: undefined }]);
});

it('throttles warming and ignores a bridge without it', async () => {
  const embed = stubBridge(async () => { throw 'invalid args: unknown variant `warm`'; });
  warmSearch();
  warmSearch();
  await wait(0);
  expect(embed.mock.calls).toEqual([[{ op: 'warm' }]]);
  await wait(WARM_THROTTLE_MS);
  warmSearch();
  expect(embed).toHaveBeenCalledTimes(2);
});

it('does nothing for Electron, which has no atelierSearch', () => {
  const embed = vi.fn();
  vi.stubGlobal('atelierDesktop', { embed });
  warmSearch();
  runPilotSearch({ query: 'dog', literal: true, onIds: () => {} })();
  expect(embed).not.toHaveBeenCalled();
});

it('shows keyword matches, then fused matches without moving what is on screen', async () => {
  const refs = ['u-a', 'u-b', 'u-s'].map((id) => ({ ...REFERENCES[0], id, title: 'x', serverId: undefined }));
  vi.spyOn(refsStore, 'getSnapshot').mockReturnValue({ list: refs, byId: {} });
  const fused = deferred();
  const embed = stubBridge(async (input) => input.literalOnly ? ['u-b', 'u-a'] : input.op === 'search' ? fused.promise : []);
  const seen: (string[] | undefined)[] = [];
  const Probe = () => { seen.push(useSearchMatches('zebra')); return null; };
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(createElement(Probe)));
  await wait(0);
  expect(seen.at(-1)).toEqual(['local:u-b', 'local:u-a']);
  await wait();
  await act(async () => { fused.resolve(['u-s', 'u-a', 'u-b']); });
  expect(seen.at(-1)).toEqual(['local:u-b', 'local:u-s', 'local:u-a']);

  // A re-run after indexing goes straight to the fused search, so nothing reverts in between.
  embed.mockClear();
  await act(async () => { window.dispatchEvent(new Event('atelier-index-ready')); });
  await wait();
  expect(embed.mock.calls.map(([input]) => input.literalOnly).filter(Boolean)).toEqual([]);
  expect(seen.at(-1)).toEqual(['local:u-b', 'local:u-s', 'local:u-a']);
  act(() => root.unmount());
});

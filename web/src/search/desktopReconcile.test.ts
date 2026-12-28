import { afterEach, expect, it, vi } from 'vitest';
import { startIndex } from './desktopIndex';
import { refsStore } from '../refs/store';
import { REFERENCES } from '../data/references';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('reconciles only when the set of ready IDs changes, and again after a failure', async () => {
  const [a, b] = ['u-a', 'u-b'].map((id) => ({...REFERENCES[0], id, userAdded:true, status:'ready' as const, kind:'note' as const}));
  const embed = vi.fn().mockResolvedValue([]);
  const onRetryIndex = vi.fn();
  vi.stubGlobal('atelierDesktop', {embed, onRetryIndex});
  const show = (...list: typeof a[]) => vi.spyOn(refsStore,'getSnapshot').mockReturnValue({list, byId:Object.fromEntries(list.map(r => [r.id, r]))});
  vi.spyOn(refsStore,'subscribe').mockReturnValue(()=>{});
  vi.spyOn(console,'warn').mockImplementation(()=>{});
  const sent = () => embed.mock.calls.filter(([input])=>input.op==='reconcile').map(([input])=>input.ids);
  const drain = () => onRetryIndex.mock.calls[0][0]();
  show(a, b);
  embed.mockRejectedValueOnce(new Error('worker gone'));
  startIndex();
  await vi.waitFor(()=>expect(console.warn).toHaveBeenCalled());
  await drain();
  await drain();
  expect(sent()).toEqual([['u-a','u-b'], ['u-a','u-b']]);
  show(a);
  await drain();
  await drain();
  show();
  await drain();
  expect(sent().slice(2)).toEqual([['u-a'], []]);
});

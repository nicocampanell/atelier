import { afterEach, expect, it, vi } from 'vitest';
import { startIndex } from './desktopIndex';
import { refsStore } from '../refs/store';
import { blobStore } from '../refs/idb';
import { REFERENCES } from '../data/references';
import { videoInput } from './videoInput';

vi.mock('./videoInput', () => ({videoInput: vi.fn()}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps video notes searchable after decoder failure and retries the missing media', async () => {
  const ref = {...REFERENCES[0], id:'u-fixture', userAdded:true, status:'ready' as const, kind:'video' as const, body:'blue checkout'};
  const embed = vi.fn().mockResolvedValue([]);
  const onRetryIndex = vi.fn();
  vi.stubGlobal('atelierDesktop', {embed, onRetryIndex});
  vi.spyOn(refsStore,'getSnapshot').mockReturnValue({list:[ref],byId:{[ref.id]:ref}});
  vi.spyOn(refsStore,'subscribe').mockReturnValue(()=>{});
  vi.spyOn(blobStore,'get').mockResolvedValue(new Blob(['clip']));
  const sample = {frames:[{timestamp:0,bytes:new Uint8Array([1])}],duration:1};
  vi.mocked(videoInput).mockRejectedValueOnce(new Error('decoder busy')).mockResolvedValueOnce(sample);
  startIndex();
  await vi.waitFor(()=>expect(embed).toHaveBeenCalledWith(expect.objectContaining({op:'index',text:expect.stringContaining('blue checkout')})));
  await onRetryIndex.mock.calls[0][0]();
  expect(embed).toHaveBeenCalledWith(expect.objectContaining({video:sample}));
});

it('sends the pilot no half surrogate pairs, which its bridge rejects', async () => {
  const ref = {...REFERENCES[0], id:'u-emoji', userAdded:true, status:'ready' as const, kind:'note' as const, title:'x'.repeat(8191) + '😀'};
  const embed = vi.fn(async (input: {op:string; text?:string; items?:{text:string}[]}) => input.op === 'stale' ? [ref.id] : []);
  vi.stubGlobal('atelierSearch', {embed, onRetryIndex: vi.fn()});
  vi.spyOn(refsStore,'getSnapshot').mockReturnValue({list:[ref],byId:{[ref.id]:ref}});
  vi.spyOn(refsStore,'subscribe').mockReturnValue(()=>{});
  startIndex();
  await vi.waitFor(()=>expect(embed).toHaveBeenCalledWith(expect.objectContaining({op:'index'})));
  const sent = embed.mock.calls.map(([input])=>input.text ?? input.items?.[0].text).filter(Boolean);
  expect(sent).toEqual(Array(2).fill('x'.repeat(8191) + '\uFFFD'));
});

it('sends the pilot no media for what its index already holds', async () => {
  const refs = ['u-held', 'u-new'].map(id => ({...REFERENCES[0], id, userAdded:true, status:'ready' as const, kind:'image' as const}));
  const embed = vi.fn(async (input: {op:string}) => input.op === 'stale' ? ['u-new'] : []);
  vi.stubGlobal('atelierSearch', {embed, onRetryIndex: vi.fn()});
  vi.spyOn(refsStore,'getSnapshot').mockReturnValue({list:refs,byId:Object.fromEntries(refs.map(r=>[r.id,r]))});
  vi.spyOn(refsStore,'subscribe').mockReturnValue(()=>{});
  const get = vi.spyOn(blobStore,'get').mockResolvedValue(new Blob(['pixels']));
  const ready = vi.fn();
  window.addEventListener('atelier-index-ready', ready, {once:true});
  startIndex();
  await vi.waitFor(()=>expect(ready).toHaveBeenCalled());
  expect(embed.mock.calls.map(([input])=>input.op)).toEqual(['reconcile','stale','index']);
  expect(embed).toHaveBeenLastCalledWith(expect.objectContaining({id:'u-new', bytes:expect.any(Uint8Array)}));
  expect(get.mock.calls.map(([id])=>id)).toEqual(['u-new']);
});

it('indexes an item again after it leaves and returns to ready', async () => {
  const ref = {...REFERENCES[0], id:'u-again', userAdded:true, status:'ready' as const, kind:'note' as const};
  const embed = vi.fn().mockResolvedValue([]);
  const onRetryIndex = vi.fn();
  vi.stubGlobal('atelierDesktop', {embed, onRetryIndex});
  const show = (status: 'ready' | 'failed') => {
    const current = {...ref, status};
    vi.spyOn(refsStore,'getSnapshot').mockReturnValue({list:[current],byId:{[ref.id]:current}});
  };
  vi.spyOn(refsStore,'subscribe').mockReturnValue(()=>{});
  const indexed = () => embed.mock.calls.filter(([input])=>input.op==='index').length;
  show('ready');
  startIndex();
  await vi.waitFor(()=>expect(indexed()).toBe(1));
  show('failed');
  await onRetryIndex.mock.calls[0][0]();
  show('ready');
  await onRetryIndex.mock.calls[0][0]();
  expect(indexed()).toBe(2);
});

import { createBlobStore, type BlobStore } from '../refs/idb';
import { describe, expect, it, test } from 'vitest';
import { previewSize } from './previewImage';

test('preview copies cover the pixels a card occupies, and large cards keep the thumbnail', () => {
  expect([1, 64, 65, 128, 256, 257].map(previewSize)).toEqual([64, 64, 128, 128, 256, null]);
});

describe('kept copies', () => {
  it.each([
    ['the reference is removed', (store: BlobStore) => store.delete('u-a')],
    ['its thumbnail is rewritten', (store: BlobStore) => store.put('u-a', 'thumb', new Blob(['new']))],
  ])('go when %s', async (_name, change) => {
    const store = createBlobStore(null);
    await store.put('u-a', 'thumb', new Blob(['old']));
    await store.put('u-a', 'p64', new Blob(['small']));
    expect(await store.get('u-a', 'p64')).toBeDefined();
    await change(store);
    expect(await store.get('u-a', 'p64')).toBeUndefined();
  });
});

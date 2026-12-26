import { expect, test } from 'vitest';
import { previewSize } from './previewImage';

test('preview copies cover the pixels a card occupies, and large cards keep the thumbnail', () => {
  expect([1, 64, 65, 128, 256, 257].map(previewSize)).toEqual([64, 64, 128, 128, 256, null]);
});

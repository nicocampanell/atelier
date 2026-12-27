import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { CanvasContact } from './CanvasContact';
import { connectedGroups, outlinePath } from './outline';
import type { TileBox } from './geometry';

const box = (id: string, x: number): TileBox => ({ id, x, y: 0, w: 100, h: 100, kind: 'card' });

it('draws every resting group into one path, however many there are', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const groups = connectedGroups(Array.from({ length: 200 }, (_, i) => box(`c${i}`, i * 300)));
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => root.render(createElement(CanvasContact, { groups, zoom: 1 })));
  const paths = host.querySelectorAll('path.group-outline');
  expect(paths).toHaveLength(1);
  expect(paths[0].getAttribute('d')).toBe(groups.map((g) => outlinePath(g.boxes)).join(''));
  await act(async () => root.unmount());
});

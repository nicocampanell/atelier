import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const ensureOriginal = vi.fn();
vi.mock('../refs/store', async (load) => ({
  ...(await load<typeof import('../refs/store')>()),
  ensureOriginal,
  useReference: () => ({ id: 'u-clip', kind: 'video', title: 'Clip', source: 'Upload', tags: [], color: '#000', w: 240, h: 180, status: 'ready', sync: 'local', userAdded: true }),
}));

afterEach(() => vi.unstubAllGlobals());

it('asks for a video original only once its card comes near the screen', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let show = (_near: boolean) => {};
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { show = (near) => callback([{ isIntersecting: near }]); }
    observe() {}
    disconnect() {}
  });
  const { Block } = await import('./Block');
  const noop = () => {};
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(createElement(Block, {
    item: { id: 'b1', refId: 'u-clip', x: 0, y: 0, w: 240, h: 180, z: 1 }, selected: false, dragging: false,
    onPointerDown: noop, onPointerMove: noop, onPointerUp: noop, onKeyDown: noop, onDoubleClick: noop,
  })));
  show(false);
  expect(ensureOriginal).not.toHaveBeenCalled();
  show(true);
  expect(ensureOriginal).toHaveBeenCalledWith('u-clip');
  await act(async () => root.unmount());
});

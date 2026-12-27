import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { refsInternal } from '../refs/store';
import { Block } from './Block';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.useFakeTimers();
  refsInternal.add({ id: 'u-far', kind: 'image', title: 'Far', source: 'example.test', tags: [], color: '#888', w: 260, h: 200, status: 'ready', thumbSrc: 'blob:far' });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const noop = () => {};
const show = (lowDetail: boolean) =>
  act(() => root.render(createElement(Block, {
    item: { id: 'b1', refId: 'u-far', x: 0, y: 0, w: 260, h: 200, z: 1 }, selected: false, dragging: false, lowDetail,
    onPointerDown: noop, onPointerMove: noop, onPointerUp: noop, onKeyDown: noop, onDoubleClick: noop,
  })));
const img = () => host.querySelector('img');

it('a card mounted far out creates no image, then gets one when zoomed in', () => {
  show(true);
  expect(img()).toBeNull();
  show(false);
  expect(img()).not.toBeNull();
});

it('a card that already showed its image still fades it out before dropping it', () => {
  show(false);
  show(true);
  expect(img()).not.toBeNull();
  act(() => vi.advanceTimersByTime(200));
  expect(img()).toBeNull();
  show(false);
  show(true);
  expect(img()).not.toBeNull();
});

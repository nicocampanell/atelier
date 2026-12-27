import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { refsInternal } from '../refs/store';
import { SearchBar } from './SearchBar';
import { PAGE } from './tilePages';

let near: () => void = () => {};
afterEach(() => vi.unstubAllGlobals());

it('mounts results a page at a time, including the tile the arrows reach', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) { near = () => callback([{ isIntersecting: true }]); }
    observe() {}
    disconnect() {}
  });
  window.matchMedia ??= () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  window.CSS ??= { escape: (s: string) => s } as typeof CSS;
  Element.prototype.scrollIntoView ??= () => {};
  for (let i = 0; i < PAGE * 3; i++) {
    refsInternal.add({ id: `u-${i}`, kind: 'note', title: `note ${i}`, body: 'x', source: 'Upload', tags: [], color: '#fff', w: 1, h: 1, status: 'ready' } as never);
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => root.render(createElement(SearchBar, { open: true, onOpen() {}, onClose() {}, onAdd() {}, onShowResults() {} })));
  const input = document.querySelector<HTMLInputElement>('.sr-input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'note');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const tiles = () => document.querySelectorAll('.sr-grid .sr-tile').length;
  expect(tiles()).toBe(PAGE);
  expect(document.body.textContent).toContain(`Results · ${PAGE * 3}`);

  await act(async () => near());
  expect(tiles()).toBe(PAGE * 2);

  // jsdom has no layout, so the grid is one column and each press is one tile.
  for (let i = 0; i < PAGE * 2; i++) {
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
  }
  expect(document.querySelector('.sr-tile[data-active]')?.id).toBeTruthy();
  expect(tiles()).toBe(PAGE * 3);
  await act(async () => root.unmount());
});

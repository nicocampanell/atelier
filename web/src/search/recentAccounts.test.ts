// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { setAccount } from '../cloud/account';
import { useRecentSearches } from './useRecentSearches';
import { useRecentlyViewed } from './useRecentlyViewed';

function mount() {
  let api!: { searches: ReturnType<typeof useRecentSearches>; viewed: ReturnType<typeof useRecentlyViewed> };
  const root = createRoot(document.createElement('div'));
  function Probe() { api = { searches: useRecentSearches(), viewed: useRecentlyViewed() }; return null; }
  act(() => root.render(createElement(Probe)));
  return { get: () => api, unmount: () => act(() => root.unmount()) };
}

it('keeps history per account and unscoped without one', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  const add = (query: string) => {
    const hooks = mount();
    act(() => { hooks.get().searches.add(query); hooks.get().viewed.add(query); });
    hooks.unmount();
  };
  const read = () => {
    const hooks = mount();
    const value = [hooks.get().searches.recents, hooks.get().viewed.ids];
    hooks.unmount();
    return value;
  };
  add('plain');
  expect(localStorage.getItem('atelier.recent-searches.v1')).toContain('plain');
  expect(localStorage.getItem('atelier.recently-viewed.v1')).toContain('plain');
  setAccount('alice');
  add('secret');
  setAccount('bob');
  for (const list of read()) expect(list).not.toContain('secret');
  setAccount('alice');
  for (const list of read()) expect(list).toContain('secret');
  setAccount('');
});

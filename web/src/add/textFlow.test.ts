// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keepTextFields } from '../state/boards';
import { reducer } from '../state/board';
import { emitTextEvent, subscribeText, syncTextItems } from '../canvas/textBox';
import { _resetForTests, refsInternal, refsStore } from '../refs/store';
import { addNote } from '../refs/actions';
import type { BoardItem } from '../types';
import { NoteEditor } from './NoteEditor';

const newText = (body = '') => {
  const added = addNote('', 'Untitled note');
  if (!added.ok) throw new Error(added.error);
  refsInternal.update(added.ref.id, { textStyle: 'medium', title: '', body, w: 160, h: 49 });
  return added.ref.id;
};
const place = (refId: string) => reducer({ items: [], selected: [] }, { type: 'add', item: { id: 'a', refId, x: 0, y: 0, w: 160, h: 49 } }).items[0];

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  await _resetForTests();
});
afterEach(() => vi.unstubAllGlobals());

describe('text on a board', () => {
  it('a new empty text gets its size and hugs', () => {
    const item = place(newText());
    expect(item).toMatchObject({ x: 0, y: 0, fontSize: 24, autoWidth: true });
    expect(item.w).toBeLessThan(160);
  });

  it('a width given from outside ends hugging; a move does not', () => {
    const item = place(newText());
    const run = (patch: Partial<BoardItem>) => reducer({ items: [item], selected: [] }, { type: 'resize', sizes: { a: patch } }).items[0];
    expect(run({ x: 9, w: item.w }).autoWidth).toBe(true);
    expect(run({ w: 300 }).autoWidth).toBeUndefined();
  });

  it('server-mapped items keep the local font size', () => {
    const local = { ...place(newText()), fontSize: 36 };
    const mapped = { id: 'a', refId: local.refId, x: 1, y: 2, w: 3, h: 4, z: 1 };
    expect(keepTextFields(mapped, local)).toMatchObject({ x: 1, fontSize: 36, autoWidth: true });
    expect(keepTextFields(mapped, undefined)).toBe(mapped);
  });

  it('clearing a placement restores the shared body and keeps the other copy', () => {
    const id = newText('original');
    const first = place(id);
    let items = [first, { ...first, id: 'copy' }];
    const off = subscribeText(event => { items = syncTextItems(items, refsStore.get, event); });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => root.render(createElement(NoteEditor, { reference: refsStore.get(id)!, itemId: 'copy', onDone: () => {} })));
    const area = host.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, '');
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => area.blur());
    off();
    act(() => root.unmount());
    host.remove();
    expect(items.map(item => item.id)).toEqual(['a']);
    expect(refsStore.get(id)?.body).toBe('original');
  });

  it('editing saves as you type, and committing empty text removes it', () => {
    const id = newText('hello');
    const events: string[] = [];
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => root.render(createElement(NoteEditor, { reference: refsStore.get(id)!, fontSize: 24, onDone: () => events.push('done') })));
    const area = host.querySelector('textarea')!;
    expect(area.className).toContain('text-box');
    expect(area.style.fontSize).toBe('24px');
    const type = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value);
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });
    type('hello there');
    expect(refsStore.get(id)!.body).toBe('hello there');
    type('  ');
    act(() => area.blur());
    expect(events).toEqual(['done']);
    expect(refsStore.get(id)).toBeUndefined();
    act(() => root.unmount());
    host.remove();
    emitTextEvent({ type: 'remove', refId: id }); // no listeners left: must not throw
  });
});

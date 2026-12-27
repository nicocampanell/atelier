import { describe, expect, it } from 'vitest';
import { diff } from './patch';

const snap = (ids: string[], over: Record<string, unknown> = {}) =>
  ({ version: 1, boards: 'a', seen: null, refs: ids.map(id => ({ id, tags: ['t'] })), ...over });

describe('diff', () => {
  it('ignores key order and undefined keys, which the database does not keep', () => {
    const next = { seen: null, boards: 'a', version: 1, refs: [{ tags: ['t'], src: undefined, id: 'x' }] };
    expect(diff(snap(['x']), next)).toEqual({ fields: {}, upsert: [], remove: [] });
  });
  it('names edited, added and removed records', () => {
    const next = snap(['n', 'b'], { boards: 'b' });
    next.refs[1].tags = ['u'];
    expect(diff(snap(['a', 'b']), next)).toEqual({ fields: { boards: 'b' }, upsert: next.refs, remove: ['a'] });
  });
  it.each([
    ['records changed places', snap(['a', 'b']), snap(['b', 'a'])],
    ['a record came back into the middle', snap(['a', 'c']), snap(['a', 'b', 'c'])],
    ['a top-level key went away', snap([], { missing: [] }), snap([])],
  ])('gives up when %s', (_name, base, next) => {
    expect(diff(base, next)).toBeNull();
  });
});

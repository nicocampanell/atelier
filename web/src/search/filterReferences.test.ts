import { describe, expect, it } from 'vitest';
import { filterReferences as filter } from './SearchBar';
import { REFERENCES } from '../data/references';

const filterReferences = (query: string, tags: string[]) => filter(query, tags, REFERENCES);

describe('filterReferences', () => {
  it('returns everything for an empty query', () => {
    expect(filterReferences('', [])).toHaveLength(REFERENCES.length);
  });

  it('is case-insensitive', () => {
    const a = filterReferences('GREEN VELVET', []).map((r) => r.id);
    expect(a).toContain('r-sofa');
    expect(a).toEqual(filterReferences('green velvet', []).map((r) => r.id));
  });

  it('ANDs multiple words', () => {
    const one = filterReferences('green', []);
    const two = filterReferences('green velvet', []);
    expect(two.length).toBeGreaterThan(0);
    expect(two.length).toBeLessThan(one.length);
    expect(filterReferences('velvet zzzzqq', [])).toEqual([]);
  });

  it('ANDs tags', () => {
    const both = filterReferences('', ['food', 'green']);
    expect(both.length).toBeGreaterThan(0);
    for (const r of both) expect(r.tags).toEqual(expect.arrayContaining(['food', 'green']));
    expect(both.length).toBeLessThan(filterReferences('', ['food']).length);
  });

  it('combines query and tags', () => {
    const r = filterReferences('pizza', ['food']);
    expect(r.map((x) => x.id)).toContain('f-pizza');
    expect(filterReferences('pizza', ['interior'])).toEqual([]);
  });

  it('shows visual-only matches in server order and keeps local matches and tag filters', () => {
    const [poster, photo, local] = [
      { ...REFERENCES[0], id: 'poster', serverId: 'srv-poster', title: 'IMG_001', tags: ['print'] },
      { ...REFERENCES[0], id: 'photo', serverId: 'srv-photo', title: 'Monochrome poster', tags: ['photo'] },
      { ...REFERENCES[0], id: 'local', title: 'Local monochrome poster', tags: ['print'] },
    ].map((ref) => ({ ...ref, body: undefined }));
    const list = [photo, local, poster];
    const serverIds = ['srv-poster', 'srv-photo'];
    expect(filter('monochrome poster', [], list, serverIds)).toEqual([poster, photo, local]);
    expect(filter('monochrome poster', ['print'], list, serverIds)).toEqual([poster, local]);
    expect(filter('monochrome poster', [], list)).toEqual([photo, local]);
  });
});

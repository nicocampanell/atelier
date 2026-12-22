import { expect, it } from 'vitest';
import { filterReferences } from './SearchBar';
import type { Reference } from '../types';

it('finds a captured URL, original selection and separate thought', () => {
  const captured: Reference = {
    id: 'u-desktop-1', kind: 'note', title: 'Selected text', source: 'Safari',
    url: 'https://example.com/checkout', body: 'Original card layout', thought: 'Borrow the blue corner',
    tags: [], color: '#fffdf6', w: 240, h: 160, status: 'ready', userAdded: true,
  };
  for (const query of ['checkout', 'original card', 'blue corner']) {
    expect(filterReferences(query, [], [captured]).map((r) => r.id)).toEqual([captured.id]);
  }
});

import type { Reference } from '../types';

/* Values the app fills in by itself (refs/actions.ts, refs/desktopCapture.ts, refs/backend.ts,
   cloud/extensionInbox.ts, ink drawings). They describe how an item arrived, not what is in it. */
const AUTO_SOURCES = new Set(['Upload', 'Note', 'Screenshot', 'Selection', 'Link', 'Saved', 'Drawing']);
const AUTO_TITLES = new Set([
  'Untitled', 'Untitled image', 'Untitled video', 'Untitled note',
  'Screenshot', 'Selected text', 'Link', 'Note', 'Drawing',
]);
const AUTO_TAGS = new Set(['added']);

/** The parts of a reference worth searching, for both the semantic index and keyword matching. */
export const meaningfulText = (r: Reference): string[] => [
  AUTO_TITLES.has(r.title) ? '' : r.title,
  r.body ?? '',
  r.thought ?? '',
  AUTO_SOURCES.has(r.source) ? '' : r.source,
  r.url ?? '',
  ...r.tags.filter((tag) => !AUTO_TAGS.has(tag)),
].filter(Boolean);

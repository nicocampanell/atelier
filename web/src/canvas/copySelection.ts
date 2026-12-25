import { meaningfulText } from '../search/meaningfulText';
import type { BoardItem, Reference } from '../types';

/** `u-` plus eight hex digits: unique within one library, and cheap for a model to read. */
const SHORT_ID = 10;

/**
 * One line per selected thing, id first, so an agent can fetch exactly these in a single MCP call
 * without searching. The label is only there to tell the lines apart; the MCP returns the content.
 */
export function copySelectionText(
  items: BoardItem[],
  getRef: (id: string) => Reference | undefined,
  boardName: (id: string) => string | undefined,
): string {
  const line = (id: string, kind: string, label?: string) =>
    [id, kind, label && JSON.stringify(label.trim().split('\n')[0].slice(0, 48))].filter(Boolean).join(' ');
  const lines = items.map((item) => {
    if (item.boardId) return line(item.boardId, 'board', boardName(item.boardId));
    const ref = getRef(item.refId);
    if (!ref || ref.ink) return '';
    const id = ref.serverId ?? (ref.id.startsWith('u-') ? ref.id.slice(0, SHORT_ID) : ref.id);
    return line(id, ref.kind, meaningfulText(ref)[0]);
  }).filter(Boolean);
  if (!lines.length) return '';
  return ['Atelier references. Fetch all with the atelier MCP tool get_references(ids):', ...new Set(lines)].join('\n');
}

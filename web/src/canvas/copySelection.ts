import type { BoardItem, Reference } from '../types';

/** Plain text that remains useful when pasted into an agent or any text editor. */
export function copySelectionText(
  items: BoardItem[],
  getRef: (id: string) => Reference | undefined,
  boardName: (id: string) => string | undefined,
): string {
  return items.map((item) => {
    if (item.boardId) return `Board: ${boardName(item.boardId) || 'Untitled board'}`;
    const ref = getRef(item.refId);
    if (!ref || ref.ink) return '';
    return [
      ref.title || ref.kind,
      ref.body,
      ref.thought ? `Thought: ${ref.thought}` : '',
      ref.tags.length ? `Tags: ${ref.tags.join(', ')}` : '',
      ref.url ? `Source: ${ref.url}` : ref.source ? `Source: ${ref.source}` : '',
    ].filter(Boolean).join('\n');
  }).filter(Boolean).join('\n\n');
}

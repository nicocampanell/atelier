/**
 * Search results mount a page at a time: a first keystroke matches most of a library,
 * and mounting thousands of tiles at once held up the letter being typed.
 */
import { useCallback, useState } from 'react';

export const PAGE = 60;

/** How many results to mount: at least the first `needed`, back to one page when `resetKey` changes. */
export function useTilePages(resetKey: string, needed: number) {
  const [state, setState] = useState({ key: resetKey, count: PAGE });
  if (state.key !== resetKey) setState({ key: resetKey, count: PAGE });
  const count = Math.max(state.key === resetKey ? state.count : PAGE, Math.ceil(needed / PAGE) * PAGE);
  const more = useCallback(() => setState({ key: resetKey, count: count + PAGE }), [resetKey, count]);
  return [count, more] as const;
}

/** Sits after the last tile and asks for the next page as it comes near. Key it by the count. */
export function MoreTiles({ onNear }: { onNear: () => void }) {
  const watch = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) onNear(); },
      { root: el.closest('.sr-panel-inner'), rootMargin: '0px 0px 800px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [onNear]);
  return <div ref={watch} aria-hidden="true" style={{ height: 1 }} />;
}

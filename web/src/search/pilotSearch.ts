// Search over the Tauri pilot's `local_inference` command (window.atelierSearch). Hosted web and
// Electron never call into this file's requests: they have no atelierSearch.

/** Typing pause before the model search. The keyword phase is not delayed. */
export const PILOT_SEARCH_DELAY_MS = 180;
/** Shorter than the worker's shortest idle exit (10 s after indexing media), so warm is not skipped
 * for a worker that has just left. */
export const WARM_THROTTLE_MS = 8_000;

export type SearchPhase = 'literal' | 'fused';

let warmedAt = -Infinity;
let sequence = 0;
/** False once the bridge has rejected `literalOnly` / `queryId` as unknown fields. */
let extended = true;

/** For tests. */
export function resetPilotSearch() {
  warmedAt = -Infinity;
  sequence = 0;
  extended = true;
}

const unsupported = (error: unknown) => /unknown (field|variant)|invalid args/i.test(String(error));

/** Loads the text model ahead of the first query. Best effort, and a no-op outside the pilot. */
export function warmSearch() {
  const api = window.atelierSearch;
  if (!api || Date.now() - warmedAt < WARM_THROTTLE_MS) return;
  warmedAt = Date.now();
  void api.embed({ op: 'warm' }).catch(() => {});
}

/** The ids in a reply, or null when it was superseded or answers some other query. */
export function replyIds(reply: unknown, queryId: string): string[] | null {
  if (Array.isArray(reply)) return reply as string[];
  if (!reply || typeof reply !== 'object') return null;
  const value = reply as { superseded?: boolean; queryId?: string; ids?: unknown; results?: unknown; result?: unknown };
  if (value.superseded || (value.queryId != null && value.queryId !== queryId)) return null;
  const ids = value.ids ?? value.results ?? value.result;
  return Array.isArray(ids) ? (ids as string[]) : null;
}

/**
 * Keeps `shown` items in the order they are already in and places new ones at their rank in `next`,
 * never above the first shown item: that one is the default selection.
 */
export function stableMerge(shown: readonly string[], next: readonly string[]): string[] {
  const wanted = new Set(next);
  const merged = shown.filter((id) => wanted.has(id));
  const have = new Set(merged);
  const floor = merged.length ? 1 : 0;
  next.forEach((id, rank) => {
    if (have.has(id)) return;
    have.add(id);
    merged.splice(Math.min(merged.length, Math.max(rank, floor)), 0, id);
  });
  return merged;
}

/**
 * Keyword results at once, then the fused results after a typing pause. Returns a cancel function;
 * nothing is delivered after it is called, so an older query never overwrites a newer one.
 */
export function runPilotSearch({ query, kind, literal, onIds }: {
  query: string;
  kind?: string;
  /** False when results for this query are already on screen (a re-run after indexing). */
  literal: boolean;
  onIds(ids: string[], phase: SearchPhase): void;
}): () => void {
  const api = window.atelierSearch;
  if (!api) return () => {};
  const queryId = `q${Date.now().toString(36)}-${++sequence}`;
  const base = { op: 'search' as const, query, kind };
  let live = true;
  let fused = false;

  if (literal && extended) {
    void api.embed({ ...base, queryId, literalOnly: true }).then((reply) => {
      const ids = replyIds(reply, queryId);
      if (live && !fused && ids) onIds(ids, 'literal');
    }).catch((error) => {
      // The single call below still answers.
      if (unsupported(error)) extended = false;
    });
  }

  const full = async (retry: boolean): Promise<void> => {
    const sentExtended = extended;
    try {
      const reply = await api.embed(sentExtended ? { ...base, queryId } : base);
      if (!live) return;
      const ids = replyIds(reply, queryId);
      if (ids) {
        fused = true;
        onIds(ids, 'fused');
      } else if (retry) {
        // Superseded by another search box while this query is still the one on screen.
        timer = window.setTimeout(() => void full(false), PILOT_SEARCH_DELAY_MS);
      }
    } catch (error) {
      if (!sentExtended || !unsupported(error)) return; // Word matching remains available.
      extended = false;
      if (live) await full(retry);
    }
  };
  let timer = window.setTimeout(() => void full(true), PILOT_SEARCH_DELAY_MS);

  return () => {
    live = false;
    window.clearTimeout(timer);
  };
}

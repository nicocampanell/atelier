interface DesktopCapture { id: string; bytes?: Uint8Array; kind?: 'image' | 'note' | 'link'; text?: string; url?: string; source?: string; title?: string }

interface Window {
  atelierSearch?: Pick<NonNullable<Window['atelierDesktop']>, 'onRetryIndex'> & {
    /** The desktop operations plus the pilot's own. `warm` and superseded searches don't reply with
     * an id list; see search/pilotSearch.ts. */
    embed(input:
      | Parameters<NonNullable<Window['atelierDesktop']>['embed']>[0]
      | { op: 'warm' }
      /** Replies with the ids that still need an `index`. */
      | { op: 'stale'; items: { id: string; kind: string; text: string }[] }
      | { op: 'search'; query: string; kind?: string; queryId?: string; literalOnly?: boolean }
    ): Promise<string[]>;
    /** Deletes this account's on-device index, then signs out and reloads. */
    signOut(): Promise<void>;
  };
  __TAURI_INTERNALS__?: {invoke: (command: string, args: unknown) => Promise<string[]>};

  atelierDesktop?: {
    onCapture(callback: (capture: DesktopCapture) => void): () => void;
    onThought(callback: (value: { id: string; note: string }) => Promise<boolean>): () => void;
    ackCapture(id: string): void;
    failCapture(id: string): void;
    openLink(url: string): void;
    revealFile(id: string): void;
    onRetryIndex(callback: () => void): void;
    captureRegion(): void;
    embed(input:
      | { op: 'reconcile'; ids: string[] }
      | { op: 'index'; id: string; kind: string; text: string; bytes?: Uint8Array; video?: Awaited<ReturnType<typeof import('./search/videoInput').videoInput>> }
      | { op: 'search'; query: string; kind?: string }
    ): Promise<string[]>;
  };
}

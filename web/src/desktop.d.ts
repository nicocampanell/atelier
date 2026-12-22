interface DesktopCapture { id: string; bytes?: Uint8Array; kind?: 'image' | 'note' | 'link'; text?: string; url?: string; source?: string; title?: string }

interface Window {
  atelierSearch?: Pick<NonNullable<Window['atelierDesktop']>, 'embed' | 'onRetryIndex'> & {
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

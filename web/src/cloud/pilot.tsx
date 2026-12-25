import { createRoot } from 'react-dom/client';
import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { supabase } from '../auth/supabase';
import { SignIn } from '../auth/SignIn';
import { openLibrary } from './library';
import { startExtensionInbox } from './extensionInbox';
import '../index.css';

const root = createRoot(document.getElementById('root')!);
const status = document.createElement('div');
status.setAttribute('role', 'status');
status.style.cssText = 'position:fixed;bottom:12px;left:12px;z-index:9999;background:var(--shell-bg);color:inherit;font-size:13px;border-radius:12px;padding:10px;max-width:280px';
function report(message: string) {
  status.textContent = message;
  if (message.startsWith('Another device')) {
    const button = document.createElement('button');
    button.className = 'dlg__btn';
    button.textContent = 'Use cloud version';
    button.onclick = () => {
      if (window.confirm('Discard unsynced edits on this Mac and load the cloud version?'))
        window.dispatchEvent(new Event('atelier-use-cloud'));
    };
    status.append(button);
  }
  if (message) document.body.append(status);
  else status.remove();
}

/** Deletes the account's on-device search index. A failure never blocks signing out. */
async function clearSearch(userId: string | null) {
  if (userId) await window.__TAURI_INTERNALS__?.invoke('local_inference', { userId, input: { op: 'clear' } }).catch(() => {});
}

/** Who to open the cached library for when the session can't be refreshed offline. */
const LAST_USER = 'atelier.last-user';

async function start() {
  const client = supabase;
  if (!client) throw new Error('Missing Supabase configuration');
  const { data: { session }, error } = await client.auth.getSession();
  // A retryable error means the stored session is kept and only the network is missing.
  const userId = session?.user.id ?? (isAuthRetryableFetchError(error) ? localStorage.getItem(LAST_USER) : null);
  if (!userId) {
    root.render(<SignIn signIn={async (email, password) => {
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      localStorage.setItem(LAST_USER, data.user.id);
      location.reload();
    }} />);
    return;
  }
  localStorage.setItem(LAST_USER, userId);
  let signingOut = false;
  let stopCaptures = () => {};
  client.auth.onAuthStateChange((event, next) => {
    // Offline, the initial event has no session; that is not a sign-out.
    if (event === 'INITIAL_SESSION' && !next) return;
    if (event === 'SIGNED_OUT') localStorage.removeItem(LAST_USER);
    if (next?.user.id !== userId) {
      signingOut = true;
      stopCaptures();
      location.reload();
    }
  });
  root.render(<p role="status">Opening library…</p>);
  await openLibrary(client, userId, report);
  window.atelierSearch = {
    async signOut() {
      signingOut = true; // Stops the indexer from rebuilding what is about to be deleted.
      stopCaptures();
      await clearSearch(userId);
      await client.auth.signOut({ scope: 'local' }).catch(() => {});
      location.reload();
    },
    onRetryIndex(callback) { window.addEventListener('atelier-retry-index', callback); },
    async embed(input) {
      const bridge = window.__TAURI_INTERNALS__;
      if (!bridge || signingOut) throw new Error('Local search unavailable');
      const payload = JSON.parse(JSON.stringify(input, (_, value) =>
        value instanceof Uint8Array || value instanceof Float32Array ? Array.from(value) : value));
      return bridge.invoke('local_inference', { userId, input: payload });
    },
  };
  const { default: App } = await import('../App');
  root.render(<App />);
  const { startIndex } = await import('../search/desktopIndex');
  startIndex();
  const { startNativeCapture } = await import('./nativeCapture');
  if (signingOut) return;
  const stopNative = startNativeCapture(userId, report);
  const stopInbox = startExtensionInbox();
  stopCaptures = () => {
    stopNative();
    stopInbox();
  };
}
void start().catch(() => root.render(<div className="dlg-scrim"><div className="dlg" role="alert">
  <p>Couldn’t open your library. Check your connection and try again.</p>
  <button className="dlg__btn" onClick={() => location.reload()}>Retry</button>
  <button className="dlg__btn" onClick={async () => {
    const userId = localStorage.getItem(LAST_USER);
    localStorage.removeItem(LAST_USER);
    await clearSearch(userId);
    await supabase?.auth.signOut({scope:'local'});
    location.reload();
  }}>Sign out</button>
</div></div>));

import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  signOut: vi.fn(),
  openLibrary: vi.fn(async () => {}),
  listener: undefined as undefined | ((event: string, session: unknown) => void),
}));
vi.mock('../auth/supabase', () => ({ supabase: { auth: {
  getSession: mocks.getSession,
  signOut: mocks.signOut,
  onAuthStateChange: (fn: (event: string, session: unknown) => void) => { mocks.listener = fn; },
} } }));
vi.mock('./extensionInbox', () => ({ startExtensionInbox: () => () => {} }));
vi.mock('./nativeCapture', () => ({ startNativeCapture: () => () => {} }));
vi.mock('./library', () => ({ openLibrary: mocks.openLibrary }));
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: () => {} }) }));
vi.mock('../App', () => ({ default: () => null }));
vi.mock('../search/desktopIndex', () => ({ startIndex: () => {} }));

const reload = vi.fn();
async function start() {
  vi.resetModules();
  await import('./pilot');
  await new Promise(resolve => setTimeout(resolve, 20));
}

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '<div id="root"></div>';
  vi.clearAllMocks();
  vi.stubGlobal('location', { reload });
});

describe('opening with an expired session', () => {
  it('opens the last user offline and ignores the empty initial session', async () => {
    localStorage.setItem('atelier.last-user', 'me');
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: new AuthRetryableFetchError('offline', 0) });
    await start();
    expect(mocks.openLibrary).toHaveBeenCalledWith(expect.anything(), 'me', expect.any(Function));
    mocks.listener!('INITIAL_SESSION', null);
    expect(reload).not.toHaveBeenCalled();
    mocks.listener!('SIGNED_OUT', null);
    expect(reload).toHaveBeenCalledOnce();
    expect(localStorage.getItem('atelier.last-user')).toBeNull();
  });

  it('asks to sign in when the session is really gone', async () => {
    localStorage.setItem('atelier.last-user', 'me');
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await start();
    expect(mocks.openLibrary).not.toHaveBeenCalled();
  });
});

describe('explicit sign-out', () => {
  it('clears this account\u2019s search index before the session, then blocks indexing', async () => {
    const order: string[] = [];
    const invoke = vi.fn(async () => { order.push('clear'); return []; });
    mocks.signOut.mockImplementation(async () => { order.push('signOut'); });
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'me' } } }, error: null });
    await start();
    await window.atelierSearch!.signOut();
    expect(invoke).toHaveBeenCalledWith('local_inference', { userId: 'me', input: { op: 'clear' } });
    expect(order).toEqual(['clear', 'signOut']);
    await expect(window.atelierSearch!.embed({ op: 'reconcile', ids: [] })).rejects.toThrow();
    expect(invoke).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});

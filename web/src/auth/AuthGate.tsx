import { SignIn } from './SignIn';
import { useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { useBackendStatus } from '../refs/backend';
import '../add/add.css';
import { bindSession, signIn, signOut } from './session';
import { supabase } from './supabase';

/**
 * Blocks the canvas until there is a Supabase email/password session.
 * On backend 401 (unauthorized status), clears the session and shows sign-in again.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const backend = useBackendStatus();

  useEffect(() => bindSession((s) => {
    setSession(s);
    setReady(true);
  }), []);

  useEffect(() => {
    if (backend === 'unauthorized' && session) void signOut();
  }, [backend, session]);

  if (!ready) {
    return (
      <div className="dlg-scrim" style={{ background: 'var(--shell-bg)' }}>
        <p className="dlg__hint" role="status">
          Checking session…
        </p>
      </div>
    );
  }

  if (!supabase) {
    return (
      <div className="dlg-scrim" style={{ background: 'var(--shell-bg)' }}>
        <div className="dlg" role="alert">
          <h2 className="dlg__title">Missing auth config</h2>
          <p className="dlg__hint">
            Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code>, then rebuild.
          </p>
        </div>
      </div>
    );
  }

  if (!session) {
    return <SignIn signIn={signIn} />;
  }

  return <>{children}</>;
}

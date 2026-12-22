import { useState, type FormEvent } from 'react';
import '../add/add.css';

export function SignIn({ signIn }: { signIn: (email: string, password: string) => Promise<void> }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await signIn(email.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setBusy(false);
      setPassword('');
    }
  };

  return (
    <div className="dlg-scrim" style={{ background: 'var(--shell-bg)' }}>
      <div className="dlg" role="dialog" aria-labelledby="auth-title" aria-modal="true">
        <h2 id="auth-title" className="dlg__title">
          Sign in
        </h2>
        <form onSubmit={submit}>
          <label className="dlg__hint" htmlFor="auth-email" style={{ display: 'block', marginBottom: 6 }}>
            Email
          </label>
          <input
            id="auth-email"
            className="dlg__input"
            type="email"
            name="email"
            autoComplete="username"
            required
            spellCheck={false}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{ fontSize: 16 }}
          />
          <label className="dlg__hint" htmlFor="auth-password" style={{ display: 'block', margin: '12px 0 6px' }}>
            Password
          </label>
          <input
            id="auth-password"
            className="dlg__input"
            type="password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={{ fontSize: 16 }}
          />
          {error && (
            <p className="dlg__error" role="alert">
              {error}
            </p>
          )}
          <div className="dlg__row">
            <button type="submit" className="dlg__btn dlg__btn--primary" disabled={busy || !email.trim() || !password}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

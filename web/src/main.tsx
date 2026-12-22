import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { AuthGate } from './auth/AuthGate';
import { refsReady } from './refs/store';

if (import.meta.env.DEV) void import('./dev/seed');

// Saved references load from IndexedDB first: boards drop items whose reference they can't find.
void refsReady.then(() => {
  const local = import.meta.env.MODE === 'desktop' && !!window.atelierDesktop;
  if (local) void import('./search/desktopIndex').then(({ startIndex }) => startIndex());
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {local ? <App /> : <AuthGate><App /></AuthGate>}
    </StrictMode>,
  );
});

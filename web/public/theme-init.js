// Apply the saved/OS theme before first paint (mirrors src/theme/useTheme.ts).
try {
  var t = localStorage.getItem('atelier.theme');
  if (t !== 'light' && t !== 'dark') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  document.documentElement.classList.toggle('dark', t === 'dark');
} catch {}

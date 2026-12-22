if (import.meta.env.MODE === 'desktop' && import.meta.env.VITE_TAURI_PILOT === '1') {
  void import('./cloud/pilot');
} else {
  void import('./standard');
}

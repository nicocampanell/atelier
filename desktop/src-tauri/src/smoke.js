// Runs inside the real WKWebView, on every load. Compiled only with the `smoke` feature.
(() => {
  const config = window.__SMOKE__ || {};
  const stats = { blocked: 0, downloads: 0 };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = String(input?.url ?? input);
    const remote = url.includes('.supabase.co/');
    // Simulated offline: every Supabase request fails, as it would with no network.
    if (remote && config.phase === 'offline') { stats.blocked++; throw new TypeError('Load failed'); }
    const response = await realFetch(input, init);
    if (response.ok && url.includes('/storage/v1/object/') && (init?.method ?? 'GET') === 'GET') stats.downloads++;
    return response;
  };

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(label, check, seconds = 30) {
    document.title = `pilot-step:${label} (${document.visibilityState})`;
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) {
      const value = await check();
      if (value) return value;
    }
    throw new Error('timeout: ' + label);
  }
  const $ = selector => document.querySelector(selector);
  const visible = selector => $(selector)?.getBoundingClientRect().width > 0;
  function type(element, value) {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const key = (target, init) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  const synced = () => !Object.keys(localStorage).some(k => k.startsWith('atelier.pending'));
  const search = async query => window.atelierSearch.embed({ op: 'search', query }).catch(() => []);

  async function seed() {
    const create = await until('new board button', () => [...document.querySelectorAll('button, [role=button]')]
      .find(el => (el.getAttribute('aria-label') || el.textContent).trim() === 'New board'));
    create.click();
    const name = await until('board name field', () => $('[placeholder="Untitled board"]'));
    type(name, 'Smoke board');
    await sleep(300);
    key(name, { key: 'Enter', code: 'Enter' });
    await until('board name saved', () => !$('[placeholder="Untitled board"]'));
    // Open it: a note added inside a board starts in the editor.
    key(await until('board tile', () => $('[aria-label="Open board Smoke board"]')), { key: 'Enter', code: 'Enter' });
    // The toolbar is open only once the zoom into the board has finished. Before that,
    // the app sends new notes to the main area and never opens the editor.
    await until('board open', () => $('[role=toolbar][aria-label=Tools][data-state=open]'));

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const paint = canvas.getContext('2d');
    paint.fillStyle = '#c22';
    paint.fillRect(0, 0, 64, 64);
    const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const input = await until('file input', () => $('input[type=file]'));
    const transfer = new DataTransfer();
    transfer.items.add(new File([image], 'smoke.png', { type: 'image/png' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await until('image on the board', () => [...document.images].some(img => img.src.startsWith('blob:') && img.naturalWidth > 0));

    key(document.body, { key: 'N', code: 'KeyN', ctrlKey: true, shiftKey: true });
    const body = await until('note editor', () => $('[aria-label="Note text"]'));
    type(body, 'Golden retriever puppy playing in the park');
    await sleep(300);
    body.blur();
    await until('note saved', () => !$('[aria-label="Note text"]'));
    // Board layout saves are debounced and have no visible signal.
    await sleep(3000);
    await until('cloud sync', synced, 60);
  }

  async function run() {
    const state = await until('first screen', () => visible('#auth-email') ? 'gate' : visible('[data-tile]') && 'library', 40);
    if (window.atelierDesktop) throw new Error('Electron bridge present');
    if (!config.phase) return state;

    if (config.phase === 'signout') {
      if (state === 'gate') {
        if (!sessionStorage.getItem('smoke.signout')) throw new Error('session was not restored');
        return 'signed-out';
      }
      await until('search bridge', () => window.atelierSearch);
      // Right-click the canvas for the add menu, then sign out the way a user does.
      $('.canvas-frame').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
      const button = label => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === label);
      (await until('cloud library menu item', () => button('Cloud library…'))).click();
      const signOut = await until('sign out button', () => button('Sign out'));
      sessionStorage.setItem('smoke.signout', '1');
      signOut.click();
      return; // The app reloads to the sign-in screen.
    }

    if (state === 'gate') {
      if (!config.email) throw new Error('session was not restored');
      if (sessionStorage.getItem('smoke.submitted')) throw new Error('sign-in rejected: ' + ($('.dlg__error')?.textContent ?? 'no message'));
      type($('#auth-email'), config.email);
      type($('#auth-password'), config.password);
      await sleep(300);
      sessionStorage.setItem('smoke.submitted', '1');
      $('#auth-email').form.requestSubmit();
      return; // The app reloads; this script runs again with the session.
    }
    await until('search bridge', () => window.atelierSearch);
    if (config.phase === 'seed') await seed();
    if (config.phase === 'device') {
      await until('media download', () => stats.downloads > 0 &&
        [...document.images].some(img => img.src.startsWith('blob:') && img.naturalWidth > 0), 60);
      return 'downloads=' + stats.downloads;
    }

    // The first run does not know the note's ID yet; later runs must find exactly that note.
    const note = config.note;
    const found = async query => (await search(query)).some(id => !note || id === note);
    await until('literal search', () => found('retriever'), 60);
    // No shared words with the note: only the local model can find it.
    await until('semantic search', () => found('young dog outdoors'), 180);
    if (config.phase === 'offline' && !stats.blocked) throw new Error('offline block was never exercised');
    // Let WebKit flush storage before the process exits.
    await sleep(3000);
    return note ?? 'seeded';
  }

  window.addEventListener('DOMContentLoaded', () => {
    run().then(
      detail => { if (detail !== undefined) document.title = 'pilot-ready' + (config.phase ? ':' + detail : ''); },
      error => { document.title = 'pilot-failed:' + error.message + ' | ' + document.body.innerText.slice(0, 200).replace(/\s+/g, ' '); },
    );
  });
})();

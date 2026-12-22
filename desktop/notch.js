'use strict';
(() => {
  const card = document.getElementById('card');
  const flight = document.getElementById('flight');
  const title = document.getElementById('title');
  const image = document.getElementById('image');
  const preview = document.getElementById('preview');
  const textPreview = document.getElementById('textPreview');
  const source = document.getElementById('source');
  const thought = document.getElementById('thought');
  const status = document.getElementById('status');
  const save = document.getElementById('save');
  const skip = document.getElementById('skip');
  const dismiss = document.getElementById('dismiss');
  const heading = document.getElementById('heading');
  let capture = null;
  let timer;
  let engaged = false;
  let finishing = false;
  let animation;
  const cancelTimer = () => { clearTimeout(timer); timer = undefined; };
  function interactive(yes) { window.notch.interactive(yes); }
  function close(note = '') {
    if (!capture || finishing) return;
    finishing = true;
    cancelTimer();
    const id = capture.id;
    Promise.resolve(window.notch.finish({ id, note })).then(async ok => {
      if (!ok) throw new Error('Persistence failed');
      if (!capture || capture.id !== id) return;
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches && !capture.reducedMotion) {
        const exit = card.animate([{opacity:1, transform:'translate(-50%,0) scale(1)'},{opacity:0, transform:'translate(-50%,-8px) scale(.98)'}], {duration:160, easing:'ease-in'});
        await exit.finished.catch(() => {});
      }
      if (!capture || capture.id !== id) return;
      card.hidden = true;
      card.setAttribute('aria-hidden', 'true');
      capture = null;
      interactive(false);
      window.notch.closed(id);
    }).catch(() => {
      if (!capture || capture.id !== id) return;
      finishing = false;
      status.textContent = 'Could not save your note. Try again.';
      save.disabled = false;
    });
  }
  function scheduleDismiss() {
    cancelTimer();
    if (capture?.error) timer = setTimeout(() => close(), 12000);
    else if (!engaged) timer = setTimeout(() => close(), 6000);
  }
  function engage() { if (!capture || capture.error) return; engaged = true; cancelTimer(); }
  card.addEventListener('pointerenter', () => { if (capture) { interactive(true); cancelTimer(); } });
  card.addEventListener('pointerleave', () => { interactive(false); if (!card.contains(document.activeElement)) scheduleDismiss(); });
  card.addEventListener('pointerdown', () => { engage(); window.notch.focus(); });
  card.addEventListener('focusin', engage);
  card.addEventListener('focusout', () => setTimeout(() => { if (!card.matches(':hover') && !card.contains(document.activeElement)) interactive(false); }, 0));
  thought.addEventListener('input', engage);
  save.addEventListener('click', () => { save.disabled = true; close(thought.value.trim()); });
  skip.addEventListener('click', () => close());
  dismiss.addEventListener('click', () => close());
  source.addEventListener('click', () => { engage(); window.notch.openSource(); });
  card.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); save.click(); }
  });
  function show(item) {
    cancelTimer();
    if (animation) animation.cancel();
    capture = item;
    engaged = false;
    finishing = false;
    save.disabled = false;
    thought.value = '';
    status.textContent = item.error || '';
    heading.textContent = item.error ? 'Could not capture' : 'Saved to Atelier';
    title.textContent = item.title || (item.kind === 'text' ? 'Selected text' : 'Capture');
    const hasImage = typeof item.image === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(item.image);
    image.hidden = !hasImage;
    if (hasImage) image.src = item.image; else image.removeAttribute('src');
    textPreview.hidden = hasImage;
    textPreview.textContent = item.text || item.title || 'Capture';
    source.textContent = item.source || 'Open source';
    source.title = item.url || '';
    source.hidden = !item.url;
    preview.hidden = !!item.error;
    card.classList.toggle('card--error', !!item.error);
    card.style.setProperty('--card-top', Math.max(8, Number(item.top) || 0) + 'px');
    card.hidden = false;
    card.setAttribute('aria-hidden', 'false');
    interactive(false);
    const reduced = item.reducedMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const rect = item.rect;
    if (!reduced && rect && [rect.x,rect.y,rect.width,rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0) {
      flight.replaceChildren();
      if (hasImage) { const copy = document.createElement('img'); copy.src = item.image; copy.alt = ''; flight.append(copy); }
      else { const copy = document.createElement('span'); copy.textContent = item.text || item.title || 'Capture'; flight.append(copy); }
      const end = preview.getBoundingClientRect();
      Object.assign(flight.style, {left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px'});
      const scale = Math.min(1, end.width / rect.width, end.height / rect.height);
      animation = flight.animate([{ opacity: .94, transform: 'translate(0,0) scale(1)' }, { opacity: 0, transform: `translate(${end.left + end.width / 2 - (rect.x + rect.width / 2)}px,${end.top + end.height / 2 - (rect.y + rect.height / 2)}px) scale(${scale})` }], {duration: 430, easing: 'cubic-bezier(.22,1,.36,1)'});
      const currentAnimation = animation;
      currentAnimation.finished.catch(() => {}).finally(() => { if (animation === currentAnimation) { flight.replaceChildren(); flight.style.opacity = '0'; } });
      card.animate([{opacity:0, transform:'translate(-50%,-12px) scale(.97)'},{opacity:1, transform:'translate(-50%,0) scale(1)'}], {duration:280, delay:170, easing:'cubic-bezier(.22,1,.36,1)', fill:'backwards'});
    }
    scheduleDismiss();
  }
  window.notch.onShow(show);
})();

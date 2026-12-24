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
  let animations = [];
  const easeOut = 'cubic-bezier(.23,1,.32,1)';
  const stopMotion = () => { animations.forEach(animation => animation.cancel()); animations = []; flight.replaceChildren(); };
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
      stopMotion();
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches && !capture.reducedMotion) {
        const exit = card.animate([{opacity:1},{opacity:0}], {duration:125,easing:easeOut,fill:'forwards'});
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
    stopMotion();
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
    const size = item.imageSize;
    image.style.aspectRatio = size?.width > 0 && size.height > 0 ? `${size.width} / ${size.height}` : '';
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
    if (!reduced && hasImage && !item.error && size?.width > 0 && size.height > 0 &&
        rect && [rect.x,rect.y,rect.width,rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0) {
      const end = image.getBoundingClientRect();
      const fit = Math.min(end.width / size.width, end.height / size.height);
      const width = size.width * fit, height = size.height * fit;
      const x = end.left + end.width / 2, y = end.top + end.height / 2;
      const scale = item.source === 'Figma' ? .97 : Math.min(rect.width / width, rect.height / height);
      const copy = document.createElement('img');
      copy.src = item.image;
      copy.alt = '';
      flight.append(copy);
      Object.assign(flight.style,{left:`${x - width / 2}px`,top:`${y - height / 2}px`,width:`${width}px`,height:`${height}px`});
      const travel = flight.animate([
        {opacity:1,transform:`translate(${rect.x + rect.width / 2 - x}px,${rect.y + rect.height / 2 - y}px) scale(${scale})`},
        {opacity:1,transform:'translate(0,0) scale(1)'}
      ],{duration:240,easing:easeOut});
      const reveal = image.animate([{opacity:0},{opacity:1,offset:.94},{opacity:1}],{duration:240,easing:'ease-in'});
      animations = [travel,reveal];
      travel.finished.then(() => { copy.remove(); }, () => {});
    }
    scheduleDismiss();
  }
  window.notch.onShow(show);
})();

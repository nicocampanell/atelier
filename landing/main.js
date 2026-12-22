const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

const form = document.getElementById("waitlist");
const status = document.getElementById("waitlist-status");
const email = document.getElementById("email");
const submit = form?.querySelector('button[type="submit"]');
const collage = document.getElementById("collage");
const root = document.documentElement;

const KEY = "atelier.waitlist.v1";

function alreadyJoined(value) {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(list) && list.includes(value);
  } catch {
    return false;
  }
}

function remember(value) {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || "[]");
    const next = Array.isArray(list) ? list : [];
    if (!next.includes(value)) next.push(value);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // ponytail: local-only waitlist until a real store exists
  }
}

form?.addEventListener("submit", (event) => {
  event.preventDefault();
  const value = String(email?.value || "")
    .trim()
    .toLowerCase();

  if (!email?.checkValidity()) {
    status.textContent = "Enter a valid email.";
    email?.focus();
    return;
  }

  if (alreadyJoined(value)) {
    form.classList.add("is-done");
    status.textContent = "You’re already on the list.";
    return;
  }

  submit.disabled = true;
  remember(value);
  form.classList.add("is-done");
  status.textContent = "You’re on the list. We’ll write when it’s ready.";
  email.value = "";
  submit.disabled = false;
});

if (collage) {
  const io = new IntersectionObserver(
    ([entry]) => {
      collage.classList.toggle("is-offscreen", !entry.isIntersecting);
    },
    { threshold: 0.05 },
  );
  io.observe(collage);
}

if (!reduceMotion && finePointer) {
  let targetX = 0;
  let targetY = 0;
  let currentX = 0;
  let currentY = 0;
  let raf = 0;

  const tick = () => {
    currentX += (targetX - currentX) * 0.08;
    currentY += (targetY - currentY) * 0.08;
    root.style.setProperty("--px", currentX.toFixed(3));
    root.style.setProperty("--py", currentY.toFixed(3));
    raf = Math.abs(targetX - currentX) + Math.abs(targetY - currentY) > 0.001 ? requestAnimationFrame(tick) : 0;
  };

  window.addEventListener(
    "pointermove",
    (event) => {
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2;
      targetX = (event.clientX - cx) / cx;
      targetY = (event.clientY - cy) / cy;
      if (!raf) raf = requestAnimationFrame(tick);
    },
    { passive: true },
  );
}

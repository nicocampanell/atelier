import { Liquid } from 'liquid-gooey';
import type { Contact } from './snap';

// Keep only the rim of Liquid's joined silhouette. The canvas and cards stay unfiltered.
const outlineFilter = `
  <feGaussianBlur in="SourceGraphic" stdDeviation="4.5" result="soft"/>
  <feColorMatrix in="soft" type="matrix"
    values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -7.8" result="joined"/>
  <feComposite in="SourceGraphic" in2="joined" operator="atop" result="shape"/>
  <feMorphology in="shape" operator="erode" radius="1.65" result="inside"/>
  <feComposite in="shape" in2="inside" operator="out"/>
`;

export function CanvasContact({ contact }: { contact: Contact | null }) {
  if (!contact) return null;
  const { a, b } = contact;
  const left = Math.min(a.x, b.x);
  const top = Math.min(a.y, b.y);
  const width = Math.max(a.x + a.w, b.x + b.w) - left;
  const height = Math.max(a.y + a.h, b.y + b.h) - top;
  return (
    <Liquid
      data-gooey-pair=""
      aria-hidden="true"
      fill="var(--accent)"
      filter={outlineFilter}
      style={{ position: 'absolute', left, top, width, height, pointerEvents: 'none' }}
    >
      {[a, b].map((box, i) => (
        <Liquid.Item key={i} style={{ position: 'absolute', left: box.x - left, top: box.y - top }}>
          <div style={{ width: box.w, height: box.h, borderRadius: 'var(--frame-radius)' }} />
        </Liquid.Item>
      ))}
    </Liquid>
  );
}

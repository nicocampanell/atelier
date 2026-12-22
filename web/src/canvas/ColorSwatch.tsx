import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { inkColor } from './ink';

const COLORS: [string, string][] = [
  ['ink', 'Ink'],
  ['#e5484d', 'Red'],
  ['#f08c2e', 'Orange'],
  ['#f2c230', 'Yellow'],
  ['#30a46c', 'Green'],
  ['#3b82f6', 'Blue'],
  ['#8e4ec6', 'Purple'],
  ['#d6579b', 'Pink'],
];

/** Open state for a small popover: closes on an outside press or Escape. */
export function usePopover() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation(); // only the popover closes, not the tool or the board
      setOpen(false);
      root.current?.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  return { open, setOpen, root };
}

/** The current color as a square button that opens the palette. */
export function ColorSwatch({ color, onChange, small }: { color: string; onChange(color: string): void; small?: boolean }) {
  const { open, setOpen, root } = usePopover();
  const custom = !COLORS.some(([c]) => c === color);
  const name = COLORS.find(([c]) => c === color)?.[1] ?? color;
  return (
    <div className="pop" ref={root}>
      <button type="button" className={small ? 'swatch swatch--small' : 'swatch'} aria-label={`Color: ${name}`} title="Color" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span style={{ background: inkColor(color) }} />
      </button>
      {open && (
        <div className="pop__panel pop__colors" role="group" aria-label="Colors">
          {COLORS.map(([c, label]) => (
            <button
              key={c}
              type="button"
              className="dot"
              aria-label={label}
              title={label}
              aria-pressed={c === color}
              onClick={() => {
                onChange(c);
                setOpen(false);
              }}
            >
              <span style={{ background: inkColor(c) }} />
            </button>
          ))}
          <label className="dot dot--custom" title="Custom color" data-on={custom || undefined}>
            <span style={custom ? { background: color } : undefined}>{!custom && <Plus size={14} aria-hidden="true" />}</span>
            <input type="color" aria-label="Custom color" value={custom ? color : '#888888'} onChange={(e) => onChange(e.target.value)} />
          </label>
        </div>
      )}
    </div>
  );
}

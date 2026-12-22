import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, Hand, MousePointer2, Type } from 'lucide-react';
import { ColorSwatch, usePopover } from './ColorSwatch';
import { INK_STYLES, inkColor, MAX_SIZE, MIN_SIZE, strokePath, type InkStyle, type Pen } from './ink';
import './tools.css';

export type Tool = 'cursor' | 'hand' | 'draw' | 'text';

/** Single-key shortcuts, by KeyboardEvent.code. */
export const TOOL_KEYS: Record<string, Tool> = { KeyV: 'cursor', KeyH: 'hand', KeyD: 'draw', KeyT: 'text' };

const STYLE_NAMES: Record<InkStyle, string> = { rough: 'Rough', smooth: 'Smooth', tapered: 'Tapered' };
const SAMPLE = Array.from({ length: 48 }, (_, i) => [6 + i * 2.5, 10 + Math.sin(i / 7) * 1.5]).flat();

const StrokeSample = ({ style }: { style: InkStyle }) => (
  <svg className="stroke-sample" viewBox="0 0 130 20" aria-hidden="true">
    <path d={strokePath(SAMPLE, { size: 6, style })} fill="currentColor" />
  </svg>
);

/** The pencil stands in the bar and rises out of it in draw mode; its lead is the pen's color. */
const Pencil = ({ color }: { color: string }) => (
  <svg className="tool-pencil" viewBox="0 0 28 60" width="28" height="60" aria-hidden="true">
    <defs>
      <linearGradient id="pencil-body" x1="0" x2="1">
        <stop offset="0" stopColor="#c9c9c7" />
        <stop offset=".22" stopColor="#fff" />
        <stop offset=".7" stopColor="#f3f3f1" />
        <stop offset="1" stopColor="#b9b9b6" />
      </linearGradient>
      <linearGradient id="pencil-cone" x1="0" x2="1">
        <stop offset="0" stopColor="#6d6d6b" />
        <stop offset=".35" stopColor="#a9a9a6" />
        <stop offset="1" stopColor="#555553" />
      </linearGradient>
    </defs>
    <path d="M2 27 12.600 3.200Q14 .8 15.400 3.200L26 27v4H2z" fill="url(#pencil-cone)" />
    <path d="M10.600 7.700 12.600 3.200Q14 .8 15.400 3.200l2 4.500q-1.700 1.400-3.400.3-1.700 1.100-3.400-.3z" style={{ fill: inkColor(color) }} />
    <path d="M2 27q2-3.500 4.200 0 3.600 4.500 7.800 0 4.200 4.500 7.800 0 2.200-3.500 4.200 0v33H2z" fill="url(#pencil-body)" />
    <path d="M9.500 31v29M18.500 31v29" stroke="#14120e" strokeOpacity=".09" />
  </svg>
);

const clampSize = (n: number) => Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(n)));

function PenPanel({ pen, onPen, closing }: { pen: Pen; onPen(pen: Pen): void; closing: boolean }) {
  const [text, setText] = useState(String(pen.size));
  useEffect(() => setText(String(pen.size)), [pen.size]);
  const styles = usePopover();
  const commit = () => {
    const n = Number(text);
    if (text.trim() && Number.isFinite(n)) onPen({ ...pen, size: clampSize(n) });
    setText(String(text.trim() && Number.isFinite(n) ? clampSize(n) : pen.size));
  };
  return (
    <div className="pen-panel" data-chrome role="group" aria-label="Pen" inert={closing || undefined}>
      <ColorSwatch color={pen.color} onChange={(color) => onPen({ ...pen, color })} />
      <div className="pen-size">
        <input
          className="pen-size__number"
          inputMode="numeric"
          aria-label="Size"
          title="Size"
          value={text}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
          }}
        />
        <div className="pen-size__track">
          <input
            type="range"
            min={MIN_SIZE}
            max={MAX_SIZE}
            value={pen.size}
            aria-label="Size slider"
            onChange={(e) => onPen({ ...pen, size: Number(e.target.value) })}
            onPointerUp={(e) => e.currentTarget.blur()} // give single-key shortcuts back
          />
        </div>
      </div>
      <div className="pop" ref={styles.root}>
        <button type="button" className="pen-style" aria-label={`Stroke: ${STYLE_NAMES[pen.style]}`} title="Stroke" aria-expanded={styles.open} onClick={() => styles.setOpen(!styles.open)}>
          <StrokeSample style={pen.style} />
          <ChevronDown size={14} strokeWidth={2} aria-hidden="true" />
        </button>
        {styles.open && (
          <div className="pop__panel pop__styles" role="group" aria-label="Strokes">
            {INK_STYLES.map((style) => (
              <button
                key={style}
                type="button"
                className="pop__style"
                aria-pressed={style === pen.style}
                onClick={() => {
                  onPen({ ...pen, style });
                  styles.setOpen(false);
                }}
              >
                <span>{STYLE_NAMES[style]}</span>
                <StrokeSample style={style} />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface Props {
  tool: Tool;
  onTool(tool: Tool): void;
  pen: Pen;
  onPen(pen: Pen): void;
  /** A transition is leaving the board. */
  closing: boolean;
}

/** The canvas modes, above the board bar. Draw mode opens the pen panel above them. */
export function ToolBar({ tool, onTool, pen, onPen, closing }: Props) {
  const button = (id: Tool, label: string, key: string, icon: ReactNode) => (
    <button type="button" className="tool" data-tool={id} aria-label={label} title={`${label} (${key})`} aria-pressed={tool === id} onClick={() => onTool(id)}>
      {icon}
    </button>
  );
  return (
    <>
      {tool === 'draw' && <PenPanel pen={pen} onPen={onPen} closing={closing} />}
      <div className="tool-bar" data-chrome data-state={closing ? 'closed' : 'open'} inert={closing || undefined} role="toolbar" aria-label="Tools">
        {button('cursor', 'Cursor', 'V', <MousePointer2 size={18} strokeWidth={1.75} aria-hidden="true" />)}
        {button('hand', 'Drag', 'H', <Hand size={18} strokeWidth={1.75} aria-hidden="true" />)}
        {button('draw', 'Draw', 'D', <Pencil color={pen.color} />)}
        {button('text', 'Text', 'T', <Type size={18} strokeWidth={1.75} aria-hidden="true" />)}
      </div>
    </>
  );
}

import { useEffect, useRef, useState, type FocusEvent } from 'react';
import type { Reference } from '../types';
import { removeRef, updateNote } from '../refs/actions';
import { emitTextEvent } from '../canvas/textBox';
import './add.css';

/**
 * Inline editor drawn on a note block: a title input and a body textarea. The note is saved
 * when focus leaves the editor (blur), including after Escape.
 * Freestanding text is only a textarea laid out like its display: it saves as you type, so the
 * box follows, and is removed if committed empty.
 */
export function NoteEditor({ reference: r, itemId, fontSize, textAlign, onDone }: { reference: Reference; itemId?: string; fontSize?: number; textAlign?: 'left' | 'center'; onDone(): void }) {
  const [title, setTitle] = useState(r.title === 'Untitled note' ? '' : r.title);
  const [body, setBody] = useState(r.body ?? '');
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const originalBody = useRef(r.body);
  const done = useRef(false);

  useEffect(() => {
    const el = bodyRef.current;
    el?.focus({ preventScroll: true });
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const save = () => {
    if (done.current) return;
    done.current = true;
    // Read the live DOM values so a blur that lands before React re-renders never loses text.
    const t = titleRef.current?.value ?? title;
    const b = bodyRef.current?.value ?? body;
    // Duplicates share a library reference. Clearing an existing placement must
    // leave the original text available to other boards and to undo.
    if (r.textStyle && !b.trim() && itemId && originalBody.current?.trim()) {
      updateNote(r.id, { body: originalBody.current });
      onDone();
      emitTextEvent({ type: 'remove', refId: r.id, itemId });
      return;
    }
    updateNote(r.id, { title: t.trim(), body: b.trim() });
    onDone();
    if (r.textStyle && !b.trim()) {
      emitTextEvent({ type: 'remove', refId: r.id });
      removeRef(r.id)?.commit();
    }
  };

  const onBlur = (e: FocusEvent) => {
    if (!rootRef.current?.contains(e.relatedTarget as Node | null)) save();
  };

  return (
    <div
      ref={rootRef}
      className={r.textStyle ? 'note-edit note-edit--text' : 'note-edit'}
      data-no-drag
      onBlur={onBlur}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation(); // typing must not nudge, delete or navigate the block
        if (e.key === 'Escape') {
          e.preventDefault();
          (document.activeElement as HTMLElement | null)?.blur();
        }
      }}
    >
      {!r.textStyle && <input
        ref={titleRef}
        className="note-edit__title"
        value={title}
        maxLength={80}
        placeholder="Untitled note"
        aria-label="Note title"
        spellCheck={false}
        onChange={(e) => setTitle(e.target.value)}
      />}
      <textarea
        ref={bodyRef}
        className={r.textStyle ? 'text-box note-edit__body' : 'note-edit__body'}
        style={r.textStyle ? { fontSize, textAlign } : undefined}
        value={body}
        placeholder={r.textStyle ? 'Text' : 'Write something…'}
        aria-label="Note text"
        onChange={(e) => {
          setBody(e.target.value);
          if (r.textStyle) updateNote(r.id, { body: e.target.value });
        }}
        // The box grows a frame after the text does; never leave the textarea scrolled.
        onScroll={r.textStyle ? (e) => { e.currentTarget.scrollTop = 0; } : undefined}
      />
    </div>
  );
}

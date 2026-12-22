import { describe, expect, it, vi } from 'vitest';

describe('video uploads', () => {
  it('accepts a video and keeps the original for later playback', async () => {
    const { addVideoFile } = await import('./actions');
    const { refsStore } = await import('./store');
    const { blobStore } = await import('./idb');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:video' }));
    const file = new File(['video bytes'], 'clip.mp4', { type: 'video/mp4' });
    const added = addVideoFile(file);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    await vi.waitFor(() => expect(refsStore.get(added.ref.id)?.status).toBe('ready'));
    expect(await blobStore.get(added.ref.id, 'orig')).toBe(file);
    expect(refsStore.get(added.ref.id)).toMatchObject({ kind: 'video', title: 'clip', src: 'blob:video' });
  });

  it('rejects unsupported, empty and oversized videos', async () => {
    const { addVideoFile } = await import('./actions');
    expect(addVideoFile(new File(['x'], 'x.mov', { type: 'video/quicktime' }))).toMatchObject({ ok: false });
    expect(addVideoFile(new File([], 'x.mp4', { type: 'video/mp4' }))).toMatchObject({ ok: false });
    const oversized = new File([new Uint8Array(25 * 1024 * 1024 + 1)], 'x.mp4', { type: 'video/mp4' });
    expect(addVideoFile(oversized)).toMatchObject({ ok: false });
  });
});

describe('addNote with an empty body', () => {
  it('accepts an empty body when a title is given (new note flow)', async () => {
    const { addNote } = await import('./actions');
    const r = addNote('', 'Untitled note');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.ref.title).toBe('Untitled note');
      expect(r.ref.body).toBe('');
      expect(r.ref.h).toBeGreaterThanOrEqual(130);
    }
  });
  it('still rejects a note with neither body nor title', async () => {
    const { addNote } = await import('./actions');
    expect(addNote('   ').ok).toBe(false);
  });
});

describe('optional note titles', () => {
  it('keeps a title empty when saving a note body', async () => {
    const { addNote, updateNote } = await import('./actions');
    const { refsStore } = await import('./store');
    const result = addNote('', 'Untitled note');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    updateNote(result.ref.id, { title: '', body: '• First\n• Second' });
    expect(refsStore.get(result.ref.id)).toMatchObject({ title: '', body: '• First\n• Second' });
  });
});

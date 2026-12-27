import { afterEach, describe, expect, it, vi } from 'vitest';

const { processImage, addCapture, get } = vi.hoisted(() => ({
  processImage: vi.fn(), addCapture: vi.fn(), get: vi.fn(),
}));
vi.mock('./image', () => ({ processImage, blockSize: () => ({ w: 240, h: 120 }) }));
vi.mock('./store', () => ({ refsInternal: { addCapture }, refsStore: { get } }));

import { saveDesktopCapture } from './desktopCapture';

describe('desktop capture', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

  it('preserves original bytes and returns only after durable storage', async () => {
    vi.stubGlobal('URL', { createObjectURL: vi.fn().mockReturnValue('blob:test'), revokeObjectURL: vi.fn() });
    processImage.mockResolvedValue({ width: 400, height: 200, color: '#fff', thumb: new Blob(['preview']) });
    addCapture.mockResolvedValue(true);
    const ref = await saveDesktopCapture({ id: '1234', bytes: new Uint8Array([1, 2, 3]) });
    expect(ref.id).toBe('u-desktop-1234');
    expect(ref.source).toBe('Screenshot');
    expect([...new Uint8Array(await addCapture.mock.calls[0][1].arrayBuffer())]).toEqual([1, 2, 3]);
    // The captured file is what gets stored, so no resized original is encoded.
    expect(processImage).toHaveBeenCalledWith(expect.any(Blob), { keepFile: true });
  });

  it('reports a storage failure and releases temporary URLs', async () => {
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: vi.fn().mockReturnValue('blob:test'), revokeObjectURL });
    processImage.mockResolvedValue({ width: 400, height: 200, color: '#fff', thumb: new Blob(['preview']) });
    addCapture.mockResolvedValue(false);
    await expect(saveDesktopCapture({ id: '1234', bytes: new Uint8Array([1]) })).rejects.toThrow('Could not save');
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('does not store invalid input or reprocess an existing capture', async () => {
    await expect(saveDesktopCapture({ id: '../bad', bytes: new Uint8Array([1]) })).rejects.toThrow('invalid');
    get.mockReturnValue({ id: 'u-desktop-1234' });
    expect(await saveDesktopCapture({ id: '1234', bytes: new Uint8Array([1]) })).toEqual({ id: 'u-desktop-1234' });
    expect(processImage).not.toHaveBeenCalled();
  });

  it('persists selected text unchanged and retains a safe source URL', async () => {
    addCapture.mockResolvedValue(true);
    const ref = await saveDesktopCapture({ id: 'text-1', kind: 'note', text: '  Original selected text\n', url: 'https://example.com/story', source: 'Safari' });
    expect(ref).toMatchObject({ id: 'u-desktop-text-1', kind: 'note', body: '  Original selected text\n', source: 'Safari', url: 'https://example.com/story' });
    expect(addCapture).toHaveBeenCalledWith(ref);
    expect(ref.thought).toBeUndefined();
  });

  it('keeps native file links and rejects unsafe link schemes', async () => {
    addCapture.mockResolvedValue(true);
    const ref = await saveDesktopCapture({ id: 'file-1', kind: 'link', url: 'file:///Users/example/file.txt', title: 'file.txt' });
    expect(ref.url).toBe('file:///Users/example/file.txt');
    await expect(saveDesktopCapture({ id: 'bad-1', kind: 'link', url: 'javascript:alert(1)' })).rejects.toThrow('unsupported source');
  });

  it('reports metadata persistence failures for selected text', async () => {
    addCapture.mockResolvedValue(false);
    await expect(saveDesktopCapture({ id: 'text-2', kind: 'note', text: 'Hello' })).rejects.toThrow('Could not save');
  });
});

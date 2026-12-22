/** Prepare a bounded local video sample for the multimodal model. */
export async function videoInput(blob: Blob): Promise<{ frames: { bytes: Uint8Array; timestamp: number }[]; duration: number; samples?: Float32Array }> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.preload = 'auto';
  video.muted = true;

  const waitFor = (event: string, action: () => void): Promise<void> => new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener(event, done);
      video.removeEventListener('error', failed);
    };
    const done = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(new Error('Could not read this video.')); };
    video.addEventListener(event, done, { once: true });
    video.addEventListener('error', failed, { once: true });
    timer = setTimeout(() => { cleanup(); reject(new Error('Video sampling timed out.')); }, 8000);
    try { action(); } catch { failed(); }
  });

  try {
    await waitFor('loadedmetadata', () => { video.src = url; video.load(); });
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) throw new Error('Video has no readable frames.');
    const duration = video.duration;
    const windowSeconds = Math.min(duration, 30);
    const count = Math.min(6, Math.max(1, Math.ceil(windowSeconds)));
    const scale = Math.min(1, 400 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create video preview.');
    const frames: { bytes: Uint8Array; timestamp: number }[] = [];
    for (let i = 0; i < count; i++) {
      const timestamp = Math.min(duration - 0.001, (i + 0.5) * windowSeconds / count);
      await waitFor('seeked', () => { video.currentTime = Math.max(0, timestamp); });
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = await new Promise<Blob>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Video frame encoding timed out.')), 8000);
        canvas.toBlob((value) => {
          clearTimeout(timer);
          if (value) resolve(value);
          else reject(new Error('Could not encode video frame.'));
        }, 'image/jpeg', 0.8);
      });
      frames.push({ bytes: new Uint8Array(await image.arrayBuffer()), timestamp });
    }

    // Avoid decoding a whole long recording just to extract its first 30 seconds.
    let samples: Float32Array | undefined;
    if (duration <= 30 && blob.size <= 25 * 1024 * 1024 && typeof AudioContext !== 'undefined') {
      let audio: AudioContext | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        audio = new AudioContext();
        const context = audio;
        const decoded = await Promise.race([
          blob.arrayBuffer().then((bytes) => context.decodeAudioData(bytes)),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Audio decoding timed out.')), 8000); }),
        ]);
        const length = Math.min(30 * 16000, Math.floor(decoded.duration * 16000));
        const out = new Float32Array(length);
        const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
        for (let i = 0; i < length; i++) {
          const position = i * decoded.sampleRate / 16000;
          const index = Math.floor(position);
          const fraction = position - index;
          for (const channel of channels) out[i] += ((channel[index] ?? 0) * (1 - fraction) + (channel[index + 1] ?? 0) * fraction) / channels.length;
        }
        if (out.length) samples = out;
      } catch { /* Audio is optional. The visual sample remains useful. */ }
      finally { clearTimeout(timer); if (audio) void audio.close(); }
    }
    return { frames, duration, ...(samples ? { samples } : {}) };
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

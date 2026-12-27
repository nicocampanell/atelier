/** Bytes as base64: WebKit takes seconds to write a few megabytes as a JSON number array. */
function base64(bytes: Uint8Array): string {
  const native = (bytes as Uint8Array & { toBase64?(): string }).toBase64;
  if (native) return native.call(bytes); // macOS 15.2 and later
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** An inference request as `local_inference` reads it: media and audio samples in base64. */
export const toWire = (input: unknown): unknown => JSON.parse(JSON.stringify(input, (_, value) => {
  if (value instanceof Uint8Array) return base64(value);
  if (value instanceof Float32Array) return base64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  return value;
}));

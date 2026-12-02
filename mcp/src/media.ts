const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

type MediaError = { status: "missing" | "unsupported" | "unavailable" | "too_large"; reason: string; httpStatus?: number };
type Download = { status: "available"; mimeType: string; bytes: Buffer } | MediaError;
export type ImageResult =
  | { status: "available"; mimeType: string; data: string }
  | MediaError;

function imageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.length >= 6 && ["GIF87a", "GIF89a"].includes(Buffer.from(bytes.subarray(0, 6)).toString("ascii"))) return "image/gif";
  if (bytes.length >= 12 && Buffer.from(bytes.subarray(0, 4)).toString("ascii") === "RIFF" && Buffer.from(bytes.subarray(8, 12)).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

async function readMedia(response: Response, types: string[], limit: number, label: "image" | "video"): Promise<Download> {
  if (!response.ok) return { status: "unavailable", reason: `Could not download the ${label} (${response.status}).`, httpStatus: response.status };
  const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!types.includes(type)) {
    await response.body?.cancel();
    return { status: "unsupported", reason: `The asset is not a supported ${label}.` };
  }
  const tooLarge = { status: "too_large", reason: `The ${label} exceeds the ${limit / 1024 / 1024} MiB inspection limit.` } as const;
  const size = Number(response.headers.get("content-length"));
  if (size > limit) {
    await response.body?.cancel();
    return tooLarge;
  }
  if (!response.body) return { status: "unavailable", reason: `The ${label} response was empty.` };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel();
        return tooLarge;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return { status: "available", mimeType: type, bytes: Buffer.concat(chunks, total) };
}

/** Only resolve Atelier-owned asset paths and the configured Supabase signed storage target. */
async function download(url: string, apiUrl: string, supabaseUrl: string, token: string, media: { types: string[]; limit: number; label: "image" | "video"; previewFallback?: string }): Promise<Download> {
  const { types, limit, label, previewFallback } = media;
  let asset: URL;
  let api: URL;
  let storage: URL;
  try {
    api = new URL(apiUrl);
    storage = new URL(supabaseUrl);
    asset = new URL(url, api);
  } catch {
    return { status: "unsupported", reason: `The ${label} URL is invalid.` };
  }
  const isInternalAsset = asset.origin === api.origin && /^\/api\/assets\/[^/]+$/.test(asset.pathname) && !asset.search && !asset.hash && !asset.username && !asset.password;
  if (!isInternalAsset) {
    if (!previewFallback) return { status: "unsupported", reason: "The video URL does not point to an Atelier asset." };
    // The API resolves the save under the user's identity and applies its own safe-fetch policy.
    asset = new URL(previewFallback, api);
  }
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetch(asset, { headers: { Authorization: `Bearer ${token}` }, redirect: "manual", signal });
    if (response.status === 404 && !isInternalAsset) {
      return { status: "unavailable", reason: "The preview is missing or this Atelier API does not support saved preview retrieval yet." };
    }
    if (response.status === 413) return { status: "too_large", reason: `The ${label} exceeds the Atelier size limit.` };
    if (response.status === 415) return { status: "unsupported", reason: `The asset is not a supported ${label}.` };
    if (response.status >= 300 && response.status < 400) {
      if (!isInternalAsset) return { status: "unavailable", reason: "The Atelier preview endpoint returned an unexpected redirect." };
      const location = response.headers.get("location");
      if (!location) return { status: "unavailable", reason: "The asset redirect has no destination." };
      const target = new URL(location, asset);
      if (target.origin !== storage.origin || target.username || target.password || !target.pathname.startsWith("/storage/v1/object/sign/")) {
        return { status: "unavailable", reason: "The asset redirect did not point to the configured Supabase Storage." };
      }
      const downloaded = await fetch(target, { redirect: "manual", signal });
      return await readMedia(downloaded, types, limit, label);
    }
    return await readMedia(response, types, limit, label);
  } catch {
    return { status: "unavailable", reason: `Could not retrieve the ${label} from Atelier Storage.` };
  }
}

export async function inspectImage(previewUrl: string | null, saveId: string, apiUrl: string, supabaseUrl: string, token: string): Promise<ImageResult> {
  if (!previewUrl) return { status: "missing", reason: "This save has no preview image." };
  const image = await download(previewUrl, apiUrl, supabaseUrl, token, {
    types: ["image/png", "image/jpeg", "image/gif", "image/webp"],
    limit: MAX_IMAGE_BYTES,
    label: "image",
    previewFallback: `/api/saves/${encodeURIComponent(saveId)}/preview`,
  });
  if (image.status !== "available") return image;
  if (imageType(image.bytes) !== image.mimeType) return { status: "unsupported", reason: "Image bytes do not match the declared media type." };
  return { status: "available", mimeType: image.mimeType, data: image.bytes.toString("base64") };
}

export function downloadVideo(assetUrl: string | undefined, mediaType: string | undefined, apiUrl: string, supabaseUrl: string, token: string): Promise<Download> {
  if (!assetUrl) return Promise.resolve({ status: "missing", reason: "This save has no video asset." });
  if (mediaType !== "video/mp4" && mediaType !== "video/webm") {
    return Promise.resolve({ status: "unsupported", reason: "The asset is not MP4 or WebM." });
  }
  return download(assetUrl, apiUrl, supabaseUrl, token, { types: [mediaType], limit: MAX_VIDEO_BYTES, label: "video" });
}

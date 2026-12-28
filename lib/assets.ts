// Upload sniffing, private Storage, and asset lookup.
import { randomUUID } from "node:crypto";
import { db, sbError } from "./db";
import { ApiError } from "./http";
import { getServiceClient } from "./supabase";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const BUCKET = "atelier-assets";
export const MAX_THUMB_BYTES = 1024 * 1024;
/** Matches THUMB_MAX in web/src/refs/image.ts. */
const MAX_THUMB_SIDE = 640;
/** A downscaled copy lives beside its original; no column records it. */
const thumbKey = (key: string) => `${key}.thumb`;

export interface Sniffed {
  kind: "image" | "file" | "video";
  mediaType: string;
  text: string | null;
}

function startsWith(b: Uint8Array, sig: number[], offset = 0): boolean {
  return sig.every((v, i) => b[offset + i] === v);
}

/** Identify an upload by its bytes only. Returns null when it isn't on the allowlist. */
export function sniffUpload(b: Uint8Array): Sniffed | null {
  if (b.length === 0) return null;
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "image", mediaType: "image/png", text: null };
  if (startsWith(b, [0xff, 0xd8, 0xff])) return { kind: "image", mediaType: "image/jpeg", text: null };
  if (startsWith(b, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) || startsWith(b, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])) {
    return { kind: "image", mediaType: "image/gif", text: null };
  }
  if (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) {
    return { kind: "image", mediaType: "image/webp", text: null };
  }
  if (startsWith(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { kind: "file", mediaType: "application/pdf", text: null };

  // ISO base media files identify their format in the initial ftyp box.
  if (b.length >= 16 && startsWith(b, [0x66, 0x74, 0x79, 0x70], 4)) {
    const boxSize = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(0);
    const brand = String.fromCharCode(...b.subarray(8, 12));
    if (boxSize >= 16 && boxSize <= b.length && ["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ", "MSNV", "dash"].includes(brand)) {
      return { kind: "video", mediaType: "video/mp4", text: null };
    }
    return null;
  }
  // WebM is an EBML container whose header declares the webm document type.
  if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]) && b.length >= 5) {
    const first = b[4];
    let width = 1;
    while (width <= 8 && !(first & (0x80 >> (width - 1)))) width++;
    if (width <= 4 && b.length >= 4 + width) {
      let size = first & (0xff >> width);
      for (let i = 1; i < width; i++) size = size * 256 + b[4 + i];
      const end = 4 + width + size;
      const type = [0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d];
      if (end <= b.length && end <= 1024) {
        for (let i = 4 + width; i + type.length <= end; i++) {
          if (startsWith(b, type, i)) return { kind: "video", mediaType: "video/webm", text: null };
        }
      }
    }
    return null;
  }

  // Plain text: valid UTF-8, no NUL bytes, and not markup that browsers would render.
  if (b.includes(0)) return null;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(b);
  } catch {
    return null;
  }
  if (/^\s*<(\?xml|!doctype|html|svg|script|head|body)/i.test(text.replace(/^﻿/, ""))) return null;
  return { kind: "file", mediaType: "text/plain", text: text.replace(/^﻿/, "") };
}

function ownedKey(userId: string, key: string): boolean {
  return key.startsWith(`${userId}/`) && !key.includes("..");
}

/** Upload bytes to private bucket. Returns storage key `{userId}/{assetId}`. */
export async function storeAssetBytes(userId: string, bytes: Uint8Array): Promise<string> {
  const key = `${userId}/${randomUUID()}`;
  const { error } = await getServiceClient().storage.from(BUCKET).upload(key, bytes, {
    contentType: sniffUpload(bytes)?.mediaType ?? "application/octet-stream",
    upsert: false,
  });
  if (error) throw error;
  return key;
}

/** Signed preview URL, or null when the key is foreign / missing. */
export async function signedAssetUrl(userId: string, key: string, expiresSec = 120): Promise<string | null> {
  if (!ownedKey(userId, key)) return null;
  const { data, error } = await getServiceClient().storage.from(BUCKET).createSignedUrl(key, expiresSec);
  if (error) return null;
  return data.signedUrl;
}

/** Download object bytes; null when foreign or missing. */
export async function downloadAssetBytes(userId: string, key: string): Promise<Uint8Array | null> {
  if (!ownedKey(userId, key)) return null;
  const { data, error } = await getServiceClient().storage.from(BUCKET).download(key);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

/** Remove Storage objects that belong to this user (best-effort). */
export async function removeAssetObjects(userId: string, keys: string[]): Promise<void> {
  const owned = keys.filter((k) => ownedKey(userId, k)).flatMap((k) => [k, thumbKey(k)]);
  if (!owned.length) return;
  await getServiceClient().storage.from(BUCKET).remove(owned);
}

export interface AssetFile {
  mediaType: string;
  bytes: Buffer;
  storagePath: string;
}

/** Resolve storage_path for an owned, non-deleted asset. */
async function assetPath(userId: string, assetId: string): Promise<{ mediaType: string; storagePath: string; bytes: number } | null> {
  const { data: row, error } = await db()
    .from("asset")
    .select("media_type, storage_path, save_id, bytes")
    .eq("user_id", userId)
    .eq("id", assetId)
    .maybeSingle();
  if (error) sbError(error);
  if (!row || !ownedKey(userId, row.storage_path)) return null;

  const { data: save, error: sErr } = await db()
    .from("save")
    .select("id")
    .eq("user_id", userId)
    .eq("id", row.save_id)
    .is("deleted_at", null)
    .maybeSingle();
  if (sErr) sbError(sErr);
  if (!save) return null;
  return { mediaType: row.media_type, storagePath: row.storage_path, bytes: row.bytes };
}

/** Owner-filtered lookup; null when missing, foreign, or its save is deleted. */
export async function readAsset(userId: string, assetId: string): Promise<AssetFile | null> {
  const meta = await assetPath(userId, assetId);
  if (!meta) return null;
  const bytes = await downloadAssetBytes(userId, meta.storagePath);
  if (!bytes) return null;
  return { mediaType: meta.mediaType, bytes: Buffer.from(bytes), storagePath: meta.storagePath };
}

/** Bearer-gated signed preview URL for an asset id. `thumb` falls back to the original. */
export async function signedUrlForAsset(userId: string, assetId: string, thumb = false, expiresSec = 120): Promise<string | null> {
  const meta = await assetPath(userId, assetId);
  if (!meta) return null;
  const small = thumb ? await signedAssetUrl(userId, thumbKey(meta.storagePath), expiresSec) : null;
  return small ?? signedAssetUrl(userId, meta.storagePath, expiresSec);
}

/** Pixel size of a thumbnail: PNG, JPEG or one of WebP's three layouts. */
function thumbSize(b: Uint8Array): { w: number; h: number } | null {
  if (!startsWith(b, [0x57, 0x45, 0x42, 0x50], 8)) return imageSize(b);
  if (b.length < 30) return null;
  const at = (i: number, n: number) => b.subarray(i, i + n).reduceRight((sum, byte) => sum * 256 + byte, 0);
  const layout = String.fromCharCode(...b.subarray(12, 16));
  if (layout === "VP8X") return { w: at(24, 3) + 1, h: at(27, 3) + 1 };
  if (layout === "VP8L") return { w: (at(21, 4) & 0x3fff) + 1, h: ((at(21, 4) >>> 14) & 0x3fff) + 1 };
  if (layout === "VP8 ") return { w: at(26, 2) & 0x3fff, h: at(28, 2) & 0x3fff };
  return null;
}

/**
 * Stores the thumbnail a client made for an image. Only a real, small copy is taken and the first one
 * wins; the original is never written. False when the asset isn't the user's or has since been deleted.
 */
export async function storeThumbnail(userId: string, assetId: string, bytes: Uint8Array): Promise<boolean> {
  const sniffed = sniffUpload(bytes);
  const size = sniffed?.kind === "image" && sniffed.mediaType !== "image/gif" ? thumbSize(bytes) : null;
  if (!sniffed || !size || Math.max(size.w, size.h) > MAX_THUMB_SIDE) {
    throw new ApiError(415, "unsupported_type", `A thumbnail must be a JPEG, PNG or WebP of at most ${MAX_THUMB_SIDE}px.`);
  }
  const meta = await assetPath(userId, assetId);
  // A GIF's thumbnail would be a still frame.
  if (!meta || !meta.mediaType.startsWith("image/") || meta.mediaType === "image/gif" || bytes.length >= meta.bytes) return false;
  const bucket = getServiceClient().storage.from(BUCKET);
  const { error } = await bucket.upload(thumbKey(meta.storagePath), bytes, { contentType: sniffed.mediaType, upsert: false });
  // Storage reports an existing object as statusCode "409".
  if (error && (error as { statusCode?: string }).statusCode !== "409") throw error;
  // A delete that ran since the check above may have missed this object. A later one removes it itself.
  if (!(await assetPath(userId, assetId).catch(() => null))) {
    await bucket.remove([thumbKey(meta.storagePath)]);
    return false;
  }
  return true;
}

/** Pixel size from PNG / GIF / JPEG headers, or null (also for WebP and anything unknown). */
export function imageSize(b: Uint8Array): { w: number; h: number } | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length >= 24 && startsWith(b, [0x89, 0x50, 0x4e, 0x47])) return { w: dv.getUint32(16), h: dv.getUint32(20) };
  if (b.length >= 10 && startsWith(b, [0x47, 0x49, 0x46])) return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: dv.getUint16(i + 5), w: dv.getUint16(i + 7) };
      i += 2 + dv.getUint16(i + 2);
    }
  }
  return null;
}

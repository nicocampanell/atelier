import type { SupabaseClient } from "@supabase/supabase-js";
import { embedVisual } from "./embed";
import { loadImageBytes, visualMediaType } from "./image";

// Bound buffering and base64 allocation on Workers.
const MAX_VISUAL_BYTES = 10 * 1024 * 1024;

export async function indexVisualSave(
  client: SupabaseClient,
  userId: string,
  saveId: string,
  previewUrl: string | null,
): Promise<"indexed" | "unavailable" | "failed"> {
  const { data: asset, error } = await client
    .from("asset")
    .select("storage_path, media_type, bytes")
    .eq("user_id", userId)
    .eq("save_id", saveId)
    .limit(1)
    .maybeSingle();
  if (error) return "failed";

  const bytes = await loadImageBytes(userId, {
    storagePath: asset?.storage_path ?? null,
    mediaType: asset?.media_type ?? null,
    bytes: asset?.bytes ?? null,
    previewUrl,
  }, MAX_VISUAL_BYTES, 5000);
  const mediaType = bytes ? visualMediaType(bytes) : null;
  if (!bytes || !mediaType) return "unavailable";

  const embedding = await embedVisual({ image: { bytes, mediaType } });
  if (!embedding) return "failed";

  const { data: written, error: writeError } = await client
    .from("save")
    .update({ visual_embedding_v1: JSON.stringify(embedding) })
    .eq("user_id", userId)
    .eq("id", saveId)
    .is("deleted_at", null)
    .is("visual_embedding_v1", null)
    .select("id");
  if (writeError) return "failed";
  return written?.length ? "indexed" : "unavailable";
}

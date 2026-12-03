import { isVisualSearchEnabled } from "../lib/search/embed";
import { indexVisualSave } from "../lib/search/visual";
import { indexCaptionSave, isCaptionEnabled } from "../lib/search/caption";
import { getServiceClient } from "../lib/supabase";

// `--captions` fills the caption channel (needs GEMINI_API_KEY); the default fills pixel vectors.
const captions = process.argv.includes("--captions");

async function backfill() {
  const userId = process.env.ATELIER_OWNER_USER_ID?.trim();
  if (!userId || !isVisualSearchEnabled()) {
    throw new Error("Set ATELIER_OWNER_USER_ID and VOYAGE_API_KEY before backfilling.");
  }
  if (captions && !isCaptionEnabled()) throw new Error("Set GEMINI_API_KEY (and VOYAGE_API_KEY) before backfilling captions.");
  const client = getServiceClient();
  const counts = { indexed: 0, unavailable: 0, failed: 0 };
  let after: string | undefined;
  while (true) {
    let query = client.from("save")
      .select("id, preview_url")
      .eq("user_id", userId)
      .eq("status", "ready")
      .is("deleted_at", null)
      .is(captions ? "caption_embedding_v1" : "visual_embedding_v1", null)
      .or("kind.in.(image,file),preview_url.not.is.null")
      .order("id")
      .limit(100);
    if (after !== undefined) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) throw new Error(`Could not list backfill candidates (${error.code}). Check the migration and credentials.`);
    if (!data?.length) break;
    for (const row of data) {
      // Gemini's free tier allows 15 requests a minute; pace caption calls under that.
      if (captions) await new Promise((resolve) => setTimeout(resolve, 4500));
      const result = await (captions ? indexCaptionSave : indexVisualSave)(client, userId, row.id, row.preview_url);
      counts[result]++;
    }
    after = data.at(-1)!.id;
    console.log(JSON.stringify(counts));
  }
  console.log("Backfill finished", counts);
  if (counts.failed) process.exitCode = 1;
}

backfill().catch((error) => {
  console.error(error instanceof Error ? error.message : "Backfill failed.");
  process.exitCode = 1;
});

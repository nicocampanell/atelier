// The single embedding entry point. No EMBEDDING_API_KEY -> null -> keyword-only search.
export type EmbedInput = { text: string } | { image: { bytes: Uint8Array; mediaType: string } };
export type Embedder = (input: EmbedInput) => Promise<number[] | null> | number[] | null;

let fake: Embedder | null = null;

/** Tests inject a fake embedder; pass null to remove it. */
export function setEmbedderForTests(fn: Embedder | null): void {
  fake = fn;
}

/** True when an embedding provider key is configured (or a test embedder is set). */
export function isSemanticEnabled(): boolean {
  return fake !== null || Boolean(process.env.EMBEDDING_API_KEY);
}

export async function embed(input: EmbedInput): Promise<number[] | null> {
  if (fake) return (await fake(input)) ?? null;
  const key = process.env.EMBEDDING_API_KEY;
  if (!key) return null;
  // TODO(provider): the provider and model name could not be verified against
  // current official documentation, so no real call is made yet. Implement the
  // HTTP request here (key from env only; never log the key or the input) and
  // return the vector. Until then semantic search stays off in practice.
  void input;
  return null;
}

const VISUAL_DIMENSIONS = 1024; // Matches save.visual_embedding_v1.

export function isVisualSearchEnabled(): boolean {
  return Boolean(process.env.VOYAGE_API_KEY?.trim());
}

/** Text queries and image documents must use the same fixed embedding model. */
export async function embedVisual(input: EmbedInput): Promise<number[] | null> {
  const key = process.env.VOYAGE_API_KEY?.trim();
  if (!key) return null;
  const content = "text" in input
    ? { type: "text", text: input.text }
    : { type: "image_base64", image_base64: `data:${input.image.mediaType};base64,${Buffer.from(input.image.bytes).toString("base64")}` };
  try {
    const res = await fetch("https://api.voyageai.com/v1/multimodalembeddings", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "voyage-multimodal-3.5",
        input_type: "text" in input ? "query" : "document",
        inputs: [{ content: [content] }],
        truncation: false,
      }),
      signal: AbortSignal.timeout("text" in input ? 3000 : 10_000),
    });
    if (!res.ok) return null;
    const vector = ((await res.json()) as { data?: { embedding?: unknown }[] }).data?.[0]?.embedding;
    if (!Array.isArray(vector) || vector.length !== VISUAL_DIMENSIONS) return null;
    if (!vector.every((n) => typeof n === "number" && Number.isFinite(Math.fround(n)))) return null;
    return vector.some((n) => Math.fround(n) !== 0) ? vector : null;
  } catch {
    return null;
  }
}

import { visualQueryVariants } from "./visual-query";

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
const MAX_QUERY_VECTORS = 128;
export type VisualQueryVector = { vector: number[]; weight: number };
const visualQueries = new Map<string, Promise<{ vectors: VisualQueryVector[]; complete: boolean }>>();

export function isVisualSearchEnabled(): boolean {
  return Boolean(process.env.VOYAGE_API_KEY?.trim());
}

/** Cache complete results and coalesce repeats within a running Worker isolate. */
export async function embedVisualQuery(text: string): Promise<VisualQueryVector[]> {
  if (!isVisualSearchEnabled()) return [];
  const variants = visualQueryVariants(text);
  if (!variants.length) return [];
  const existing = visualQueries.get(text);
  if (existing) return (await existing).vectors;
  const pending = fetchVisualQuery(variants);
  visualQueries.set(text, pending);
  if (visualQueries.size > MAX_QUERY_VECTORS) {
    const oldest = visualQueries.keys().next().value;
    if (oldest !== undefined) visualQueries.delete(oldest);
  }
  const result = await pending;
  if (!result.complete && visualQueries.get(text) === pending) visualQueries.delete(text);
  return result.vectors;
}

function validVisualVector(value: unknown): value is number[] {
  if (!Array.isArray(value) || value.length !== VISUAL_DIMENSIONS) return false;
  if (!value.every((n) => typeof n === "number" && Number.isFinite(Math.fround(n)))) return false;
  return value.some((n) => Math.fround(n) !== 0);
}

/** Average unit vectors (prompt ensembling) so many phrasings cost one lookup. */
function centroid(vectors: number[][]): number[] | null {
  const sum = new Array<number>(VISUAL_DIMENSIONS).fill(0);
  for (const v of vectors) {
    const norm = Math.sqrt(v.reduce((s, n) => s + n * n, 0)) || 1;
    for (let i = 0; i < VISUAL_DIMENSIONS; i++) sum[i] += v[i] / norm;
  }
  const norm = Math.sqrt(sum.reduce((s, n) => s + n * n, 0));
  return norm > 1e-9 ? sum.map(n => n / norm) : null;
}

/** The literal query always leads; with paraphrases, their centroid adds the loose, broad reach. */
async function fetchVisualQuery(variants: string[]): Promise<{ vectors: VisualQueryVector[]; complete: boolean }> {
  const embedded = await requestVisualVectors(variants.map(text => ({ type: "text", text })), "query");
  const literal = embedded[0];
  if (!literal) return { vectors: [], complete: false };
  const valid = embedded.filter((v): v is number[] => Boolean(v));
  const vectors: VisualQueryVector[] = [{ vector: literal, weight: 1 }];
  const mean = valid.length > 1 ? centroid(valid) : null;
  if (mean) vectors.push({ vector: mean, weight: 1 });
  return { vectors, complete: valid.length === variants.length };
}

type VisualContent = { type: "text"; text: string } | { type: "image_base64"; image_base64: string };

async function requestVisualVectors(contents: VisualContent[], inputType: "query" | "document"): Promise<(number[] | null)[]> {
  const key = process.env.VOYAGE_API_KEY?.trim();
  if (!key) return [];
  try {
    const res = await fetch("https://api.voyageai.com/v1/multimodalembeddings", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "voyage-multimodal-3.5",
        input_type: inputType,
        inputs: contents.map(content => ({ content: [content] })),
        truncation: false,
      }),
      signal: AbortSignal.timeout(inputType === "query" ? 3000 : 10_000),
    });
    if (!res.ok) return [];
    const data = ((await res.json()) as { data?: { index?: number; embedding?: unknown }[] }).data;
    if (!Array.isArray(data)) return [];
    const ordered: (number[] | null)[] = Array(contents.length);
    for (const [position, item] of data.entries()) {
      const index = item.index ?? position;
      if (!Number.isInteger(index) || index < 0 || index >= contents.length || index in ordered) return [];
      ordered[index] = validVisualVector(item.embedding) ? item.embedding : null;
    }
    return ordered;
  } catch {
    return [];
  }
}

/** Text queries and image documents must use the same fixed embedding model. */
export async function embedVisual(input: EmbedInput): Promise<number[] | null> {
  if (!isVisualSearchEnabled()) return null;
  const content: VisualContent = "text" in input
    ? { type: "text", text: input.text }
    : { type: "image_base64", image_base64: `data:${input.image.mediaType};base64,${Buffer.from(input.image.bytes).toString("base64")}` };
  const [vector] = await requestVisualVectors([content], "text" in input ? "query" : "document");
  return vector ?? null;
}

/** Embed generated caption text as a stored document in the same space as the query vectors. */
export async function embedVisualDocumentText(text: string): Promise<number[] | null> {
  if (!isVisualSearchEnabled() || !text.trim()) return null;
  const [vector] = await requestVisualVectors([{ type: "text", text: text.slice(0, 2000) }], "document");
  return vector ?? null;
}

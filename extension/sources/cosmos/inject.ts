import { emitHook, itemRequest } from "../_lib/emit";
import { installInterceptor, type RequestLens } from "../_lib/intercept";
import { asId, at, firstHttpUrl, isRecord, type JsonRecord, type JsonValue, nonEmpty, parseJsonValue } from "../_lib/json";

// Cosmos has no "save" endpoint of its own: saving is connecting an element to a cluster, and that
// mutation only answers `success`. So the images are remembered from the queries the page already makes.
const GRAPHQL_RE = /^https:\/\/api\.(?:cosmos\.so|p\.cos\.ms)\/graphql(?:\?|$)/i;
const MAX_REMEMBERED = 2000;
/** One bulk action must not flood the library. */
const MAX_PER_SAVE = 20;

interface Seen {
  imageUrl: string;
  title?: string;
}

function operations(json: JsonValue | null): JsonRecord[] {
  if (Array.isArray(json)) return json.filter(isRecord);
  return isRecord(json) ? [json] : [];
}

function imageOf(media: JsonValue | undefined): string | undefined {
  const first = Array.isArray(media) ? media[0] : media;
  // A video's own url is the movie file; the library wants its still.
  if (at(first, "__typename") === "Video") return firstHttpUrl(first, [["thumbnail", "url"]]);
  return firstHttpUrl(first, [["url"]]);
}

function remember(value: JsonValue, seen: Map<string, Seen>): void {
  if (Array.isArray(value)) {
    for (const entry of value) remember(entry, seen);
    return;
  }
  if (!isRecord(value)) return;
  const id = asId(value.id);
  const imageUrl = id ? imageOf(value.media) : undefined;
  if (id && imageUrl) {
    const title = nonEmpty(value.productTitle) ?? nonEmpty(at(value, "generatedCaption", "text"));
    seen.delete(id);
    seen.set(id, { imageUrl, ...(title ? { title: title.slice(0, 300) } : {}) });
    if (seen.size > MAX_REMEMBERED) seen.delete(seen.keys().next().value as string);
  }
  for (const entry of Object.values(value)) remember(entry, seen);
}

/** Element ids a request connects to at least one cluster; removals are not saves. */
function savedIds(op: JsonRecord): string[] {
  const variables = op.variables;
  const connects =
    op.operationName === "AddElementsToCluster" ||
    (op.operationName === "EditElementsConnectionsToClusters" &&
      Array.isArray(at(variables, "clusterIdsToConnect")) &&
      (at(variables, "clusterIdsToConnect") as JsonValue[]).length > 0);
  const ids = connects ? at(variables, "elementIds") : undefined;
  if (!Array.isArray(ids)) return [];
  return ids.map(asId).filter((id): id is string => !!id && /^[\w-]{1,64}$/.test(id));
}

/** For elements the server rendered into the page, which no query ever fetched. */
function imageInPage(id: string): string | undefined {
  const tile = document.querySelector<HTMLImageElement>(`a[href$="/e/${id}"] img`)?.src;
  if (tile?.startsWith("https://")) return tile;
  if (location.pathname !== `/e/${id}`) return undefined;
  const meta = document.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content;
  // The site-wide fallback card is not the element.
  return meta?.startsWith("https://cdn.cosmos.so/") ? meta : undefined;
}

export function inject(): void {
  const seen = new Map<string, Seen>();
  installInterceptor({
    id: "cosmos",
    match: (req: RequestLens) => req.method === "POST" && GRAPHQL_RE.test(req.url),
    async onResponse(req, res) {
      if (!res.ok) return;
      const replies = operations(parseJsonValue(await res.readText()));
      for (const reply of replies) if (reply.data) remember(reply.data, seen);
      const requests = operations(parseJsonValue(await req.readBody()));
      requests.forEach((op, index) => {
        const failed = replies[index]?.errors;
        if (Array.isArray(failed) && failed.length > 0) return;
        for (const id of savedIds(op).slice(0, MAX_PER_SAVE)) {
          const found = seen.get(id);
          emitHook(
            "cosmos",
            itemRequest(`https://www.cosmos.so/e/${id}`, found?.imageUrl ?? imageInPage(id), found?.title),
            `cosmos:element:${id}`,
          );
        }
      });
    },
  });
}

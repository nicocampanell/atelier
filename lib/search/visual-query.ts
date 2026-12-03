/** Ground a design term in things that would be visible in a reference. */
const FACETS: { pattern: RegExp; alternatives: [string, string] }[] = [
  { pattern: /\bdark[\s-]+(?:mode|theme)\b/i, alternatives: ["black or charcoal surfaces with light text", "a dark user interface with contrasting controls"] },
  { pattern: /\bhand[\s-]*drawn\b/i, alternatives: ["illustration with sketchbook linework and imperfect pencil or ink strokes", "hand-rendered marks and visible paper texture"] },
  { pattern: /\bjapandi\b/i, alternatives: ["Japanese and Scandinavian minimalist interior, natural wood, warm neutral tones", "calm uncluttered room with simple furnishings and organic materials"] },
  { pattern: /\barchitectur(?:e|al)\b/i, alternatives: ["a physical building, facade or interior space, with visible structure and materials", "architecture of constructed spaces, windows, walls and geometric forms"] },
  { pattern: /\b(?:warm(?:th|[\s-]+toned)?|cozy|cosy)\b/i, alternatives: ["warm colors, earthy or golden tones", "soft lighting and warm neutral colors"] },
  { pattern: /\bmonochrom(?:e|atic)\b/i, alternatives: ["shades of a single color", "a limited tonal palette with light and dark variations"] },
  { pattern: /\bminimal(?:ist)?\b/i, alternatives: ["uncluttered layout and generous empty space", "simple shapes and restrained visual detail"] },
  { pattern: /\btypography\b/i, alternatives: ["prominent lettering and typefaces", "layout organized around fonts and lettering"] },
  { pattern: /\b(?:ui|app screen|interface)\b/i, alternatives: ["website or app interface", "digital screen with controls and layout"] },
  { pattern: /\b(?:interiors?|living room|bedroom)\b/i, alternatives: ["indoor space with furnishings, surfaces and lighting", "a furnished room with visible materials and spatial layout"] },
  { pattern: /\b(?:retro|vintage)\b/i, alternatives: ["period styling, aged textures and historical design details", "a nostalgic visual treatment and older design forms"] },
  { pattern: /\b(?:editorial|magazine layout)\b/i, alternatives: ["publication layout combining images, titles and columns", "magazine-style visual hierarchy and typography"] },
];
const REQUEST_PREFIX = /^(?:(?:can|could|would) you\s+)?(?:find|show|give) me\s+(?:(?:some|an?)\s+)?(?:(?:references?|images?|examples?|something|things?)(?:\s+(?:that (?:feel|feels|look|looks) like|with|of|for))?\s+)?/i;

/** Literal input comes first; avoid paraphrasing negative or unusually long requests. */
export function visualQueryVariants(text: string): string[] {
  const literal = text.trim();
  if (!literal || literal.length > 500) return [];
  if (/\b(?:no|not|never|without|except|excluding|exclude|avoid|neither|nor|cannot|isn['’]t|aren['’]t|don['’]t|doesn['’]t|can['’]t)\b|(?:^|\s)-\w/i.test(literal)) return [literal];
  const focused = literal.replace(REQUEST_PREFIX, "").trim() || literal;
  const matching = FACETS.filter(({ pattern }) => pattern.test(focused));
  if (!matching.length && focused === literal && focused.split(/\s+/).length < 3) return [literal];

  const variants = [literal];
  const visual = `Visual reference of ${focused}`;
  const detailed = [focused, ...matching.map(({ alternatives }) => alternatives[0])].join(". ");
  for (const text of [detailed, matching.length ? [visual, ...matching.map(({ alternatives }) => alternatives[1])].join(". ") : visual]) {
    if (text.length <= 500 && !variants.includes(text)) variants.push(text);
  }
  return variants;
}

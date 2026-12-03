/**
 * Query expansion for vibe search. Text-to-image similarity is low and narrow, so one literal
 * phrase "homes in" on a few images. Several differently-phrased descriptions of the same idea
 * are embedded together and averaged (prompt ensembling), which reaches loosely related images.
 */
type Facet = { pattern: RegExp; alternatives: [string, string] };
const f = (pattern: RegExp, a: string, b: string): Facet => ({ pattern, alternatives: [a, b] });

const FACETS: Facet[] = [
  // Interfaces
  f(/\bdark[\s-]+(?:mode|theme|ui|interface|dashboard)\b/i, "black or charcoal surfaces with light text", "a dark user interface with contrasting controls"),
  f(/\blight[\s-]+(?:mode|theme)\b/i, "white and pale surfaces with dark text", "a bright clean user interface"),
  f(/\b(?:ui|ux|app screens?|interface|dashboard|web ?app|saas|landing page|website|web design)\b/i, "website or app interface", "digital screen with controls, cards and layout"),
  f(/\b(?:mobile|ios|android|iphone)\b/i, "a phone app screen with touch controls", "mobile interface in a portrait frame"),
  f(/\b(?:glass(?:morphism)?|frosted|translucent|liquid glass)\b/i, "translucent frosted surfaces with blur and soft highlights", "layered glass-like panels over colorful backgrounds"),
  f(/\b(?:brutalis[mt]|neo[\s-]?brutalis[mt])\b/i, "raw bold blocks, heavy borders and stark contrast", "unpolished geometric layout with harsh outlines and flat color"),
  f(/\b(?:skeuomorph\w*|neumorph\w*)\b/i, "soft realistic textures, shadows and tactile controls", "embossed buttons and surfaces that look physical"),
  f(/\b(?:dashboard|chart|data viz|dataviz|infographic)\b/i, "charts, graphs and data panels", "a data visualisation with labelled figures"),
  f(/\b(?:icons?|iconography)\b/i, "a set of small consistent symbols", "simple pictograms drawn in a matching style"),
  f(/\b(?:logo|brand(?:ing)?|identity|wordmark)\b/i, "a logo or brand mark on a plain background", "brand identity design with marks, colors and type"),
  // Style & technique
  f(/\bhand[\s-]*(?:drawn|made|lettered|rendered)\b|\bsketch(?:y|book)?\b|\bdoodle\b/i, "illustration with sketchbook linework and imperfect pencil or ink strokes", "hand-rendered marks and visible paper texture"),
  f(/\bwater[\s-]?colou?r|\bgouache|\bink wash\b/i, "soft translucent paint washes bleeding on paper", "painted artwork with loose brush strokes and pigment"),
  f(/\billustrat\w+|\bcartoon|\bvector art\b/i, "a drawn illustration with stylised shapes", "artwork with defined outlines and flat or painted color"),
  f(/\b3d\b|\brender(?:ing)?\b|\bblender\b|\bcgi\b/i, "a glossy three-dimensional computer render", "smooth modelled objects with lighting and depth"),
  f(/\bcollage\b|\bcut[\s-]?out\b|\bscrapbook\b/i, "layered cut paper and mixed images", "a collage of overlapping fragments and textures"),
  f(/\b(?:grain(?:y)?|film|analog(?:ue)?|polaroid|lo-?fi)\b/i, "film grain, soft focus and faded analog color", "a photograph with visible noise and nostalgic tones"),
  f(/\b(?:retro|vintage|nostalg\w+|y2k|90s|80s|70s|mid[\s-]century)\b/i, "period styling, aged textures and historical design details", "a nostalgic visual treatment and older design forms"),
  f(/\b(?:cyberpunk|vaporwave|synthwave|futuristic|sci[\s-]?fi|neon)\b/i, "glowing neon colors against dark backgrounds", "futuristic technology aesthetics with electric light"),
  f(/\b(?:pastel|soft colou?rs?|candy)\b/i, "pale low-saturation colors with a gentle feel", "soft pink, blue and mint tones"),
  f(/\b(?:vibrant|colou?rful|saturated|bold colou?rs?|maximalis[mt])\b/i, "saturated contrasting colors filling the frame", "bold vivid palette with energetic visual density"),
  f(/\bmonochrom(?:e|atic)\b|\bblack (?:and|&) white\b|\bgrayscale\b/i, "shades of a single color", "a limited tonal palette with light and dark variations"),
  f(/\bminimal(?:ist|ism)?\b|\bclean\b|\bsimple\b|\bwhitespace\b/i, "uncluttered layout and generous empty space", "simple shapes and restrained visual detail"),
  f(/\bgradient|\bmesh gradient|\baurora\b/i, "smooth blends of color across the surface", "soft color transitions and glowing backgrounds"),
  f(/\btypograph\w*|\blettering\b|\bfonts?\b|\btypeface\b|\bserif\b/i, "prominent lettering and typefaces", "layout organized around fonts and lettering"),
  f(/\bposter\b|\bflyer\b|\bpackag\w+|\bcover art\b/i, "a printed graphic design piece with bold composition", "poster-style layout combining image and lettering"),
  f(/\b(?:editorial|magazine(?: layout)?|zine)\b/i, "publication layout combining images, titles and columns", "magazine-style visual hierarchy and typography"),
  f(/\b(?:pattern|texture|surface|material|fabric|textile)\b/i, "a repeating or tactile surface texture", "close-up of material, weave or pattern"),
  // Places, spaces & things
  f(/\bjapandi\b|\bwabi[\s-]?sabi\b|\bscandi(?:navian)?\b/i, "Japanese and Scandinavian minimalist interior, natural wood, warm neutral tones", "calm uncluttered room with simple furnishings and organic materials"),
  f(/\barchitectur\w*|\bbuilding|\bfacade|\bbrutalist concrete|\bskyscraper|\bcathedral\b/i, "a physical building, facade or interior space, with visible structure and materials", "architecture of constructed spaces, windows, walls and geometric forms"),
  f(/\b(?:interiors?|living room|bedroom|kitchen|bathroom|room|furniture|decor)\b/i, "indoor space with furnishings, surfaces and lighting", "a furnished room with visible materials and spatial layout"),
  f(/\b(?:landscape|nature|forest|mountains?|ocean|sea|beach|desert|sky|sunset|outdoors?)\b/i, "an outdoor natural scene with sweeping scenery", "photograph of terrain, sky and natural light"),
  f(/\b(?:city|urban|street|skyline|downtown)\b/i, "an urban scene with streets, buildings and people", "city environment with signage and architecture"),
  f(/\b(?:portrait|person|people|face|fashion|fashion model)\b/i, "a person in frame, posed or candid", "fashion or portrait photography with a clear subject"),
  f(/\b(?:food|dish|meal|recipe|restaurant|cafe|coffee)\b/i, "plated food or drink on a table", "an appetising close-up of a meal or cafe scene"),
  f(/\b(?:product|packaging|object|still life|gadget)\b/i, "a single product photographed on a clean background", "an object styled in a studio composition"),
  f(/\b(?:motion|animation|gif|transition)\b/i, "a still from an animation or motion design", "frames showing movement, blur or stepped transitions"),
  f(/\b(?:moody|dramatic|cinematic|noir|dark (?:photo|portrait|scene|room|academia|aesthetic))\b/i, "low-key lighting with deep shadows and contrast", "a cinematic frame with dramatic atmosphere"),
  f(/\b(?:warm(?:th|[\s-]+toned)?|cozy|cosy|golden|earthy)\b/i, "warm colors, earthy or golden tones", "soft lighting and warm neutral colors"),
  f(/\b(?:(?:cool|cold|icy)[\s-]+(?:tones?|colou?rs?|palette)|icy|teal|blue tones?)\b/i, "cool blue and teal tones", "a calm cold palette with crisp light"),
];

const REQUEST_PREFIX = /^(?:(?:can|could|would) you\s+)?(?:find|show|give|get) me\s+(?:(?:some|an?)\s+)?(?:(?:references?|images?|pictures?|examples?|something|things?|stuff)(?:\s+(?:that (?:feel|feels|look|looks|has|have) (?:like|a)|with|of|for|about))?\s+)?/i;
const NEGATION = /\b(?:no|not|never|without|except|excluding|exclude|avoid|neither|nor|cannot|isn['’]t|aren['’]t|don['’]t|doesn['’]t|can['’]t)\b|(?:^|\s)-\w/i;
export const MAX_VISUAL_VARIANTS = 5;
const MAX_QUERY_CHARS = 500;

/**
 * Literal input comes first. Negative or unusually long requests are never paraphrased. Every
 * other request is broadened: the word "aesthetic" and similar filler are dropped, matching
 * facets contribute concrete visual descriptions, and generic templates supply a loose fallback.
 */
export function visualQueryVariants(text: string): string[] {
  const literal = text.trim();
  if (!literal || literal.length > MAX_QUERY_CHARS) return [];
  if (NEGATION.test(literal)) return [literal];
  const focused = (literal.replace(REQUEST_PREFIX, "").trim() || literal).replace(/\b(?:aesthetics?|vibes?|style|look|feel|inspo|inspiration|moodboard|mood board)\b/gi, " ").replace(/\s+/g, " ").trim() || literal;
  const matching = FACETS.filter(({ pattern }) => pattern.test(focused)).slice(0, 3);

  const out: string[] = [literal];
  const add = (v: string) => {
    const t = v.trim();
    if (t && t.length <= MAX_QUERY_CHARS && !out.includes(t) && out.length < MAX_VISUAL_VARIANTS) out.push(t);
  };
  if (!matching.length && focused.split(/\s+/).length < 3) {
    // A specific short object ("cat") stays close to its literal meaning.
    add(`A photo or image of ${focused}`);
    return out;
  }
  if (focused !== literal) add(focused);
  add([focused, ...matching.map(({ alternatives }) => alternatives[0])].join(". "));
  if (matching.length) add([`Visual reference of ${focused}`, ...matching.map(({ alternatives }) => alternatives[1])].join(". "));
  add(`A photo, screenshot or artwork that looks like ${focused}`);
  add(`Moodboard image with the aesthetic of ${focused}`);
  return out;
}

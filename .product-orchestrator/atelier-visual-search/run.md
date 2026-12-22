# Atelier visual search

## Contract r2

Nico wants to find saved visual references with ordinary design language, including poster, warm, typography, monochrome poster, and clean UI. Search keeps its existing entry points across the canvas and MCP.

- VS1: New saves with a supported image or preview persist a visual embedding. Provider or image failures leave the save and text index usable.
- VS2: The full query retrieves image matches across the owner's library, with kind and deletion filters applied before limiting results. Canvas and Library display ranked server matches alongside local results. Keyword and identifier search keep working.
- VS3: An owner-scoped backfill gives already-saved references the same retrieval path and can rerun without re-embedding successful rows.
- VS4: Live retrieval returns relevant results for the five sample queries on representative images, with partial and unrelated references ranked lower.

## Architecture

The current image tagging pipeline and keyword RPC remain in place. The production embedding adapter was a stub, and Jev reranking capped candidates at 24 from the latest 200 saves. The new path adds an optional Voyage multimodal embedding, a versioned pgvector column on the existing save, and exact cosine retrieval in a service-role-only RPC. Keeping vectors separate from content segments avoids replacing keyword rows during backfill. Exact search prioritizes recall and a bounded response at the current library size. A large-library index can follow measured query latency. The backend specialist reviewed the proposed design and identified model isolation, soft-delete cleanup, error fallback and safe backfill requirements.

## Baseline and project record

The checkout already has in-flight video changes. Root typecheck had Vite environment and Worker Request type errors before this run. The old visual-tags check failed at its image fixture before exercising the database. Baseline logs are at /tmp/atelier-search-baseline.log and /tmp/atelier-search-trace-tags.log.

No canonical Notion page is mapped in the repository. The local Notion search returned "Invalid or revoked user API key" after a network-enabled retry. Pending record update is this contract, architecture decision and final verification outcome once the existing project home can be resolved.

## Verification and rollout

- API verification `node --import tsx --test lib/search/visual.test.ts` used a mocked embedding provider and Supabase endpoints. It covered stored image bytes, the full five query strings, visual-only ranking, authorization, identifier bypass and database/provider fallback.
- Disposable PGlite and pgvector verification applied the committed schema plus the proposed migration and checked retrieval past 1,200 newer saves, tenant/kind/status constraints, permissions and vector removal on soft delete. Command: `node /tmp/atelier-visual-sql/verify.mjs`. Evidence: `verification/sql.log`.
- Canvas suite passed 188 tests with `VITE_API_URL='' npm --prefix web test`. The isolated Chromium test at `/tmp/atelier-visual-browser/verify.mjs` passed synthetic sign-in and both Library and canvas visual result journeys. Evidence: `verification/browser.log`.
- Web typecheck passed. Root typecheck produced the exact baseline errors in Vite environment declarations and Worker request types. `git diff --check` passed.
- VS4 remains blocked because no Voyage credential is available. Mocked results do not validate relevance on real images. Hosted migration, secret configuration and backfill are pending. Rollout steps are in the repository README and Cloudflare deployment guide.
- Backfill harness `node --import tsx /tmp/atelier-visual-sql/backfill.mjs` processed 103 synthetic saves across two pages. A simulated provider failure produced exit code 1 after indexing the other 102. A rerun indexed only the failed row.

Independent verifier `/root/final_search_check` reproduced the API, pgvector, backfill and focused web tests for snapshot `ee67d9fa664ea9ca83f478d8d8212d6b717347b62623f92f9743299c3d904763`. VS1–VS3 passed with synthetic data. The evidence gate remains blocked on VS4. No hosted migration, deployment or backfill was run.

## Production release

GitHub main is at `56417fc77ba220ccca62ff5d6bf6df101cef00da`. Cloudflare Worker version `f3ecc705-d329-4dae-838c-4ec9097e1dd7` is active and Pages deployment `25877da2` matches the live site HTML. The Supabase retry successfully applied `atelier_visual_search` version `20261202204653`. The production column and RPC both returned HTTP 200. The Worker still has no Voyage secret, so activation, backfill, and real-image relevance remain pending.

## Voyage activation and live checks

Nico authorized sending existing and future saved images, supported previews and search queries to Voyage. The first backfill indexed 3 saves and hit HTTP 429 on subsequent requests. A paced rerun indexed the remaining 11, and a production count confirmed 14 indexed with none remaining. The Worker secret is active.

Real images exposed a recall problem with cosine floor 0.30. A disposable Postgres check and independent review passed with floor 0.18, retaining owner and kind filters, deletion handling, and service-role-only RPC access. GitHub commit `cc893e6` records the calibration and Supabase has applied it. Authenticated production search returned visual-only results for clean UI (3), warm (5), monochrome poster (12), poster (11) and typography (4). An unrelated query matched by color in the diagnostic, so these checks establish live retrieval and limited relevance evidence rather than broad precision. The current Voyage key returned HTTP 429 after short bursts of requests.

## Search-as-you-type production fix

The live cat result was the black cat stamp. Before the fix, `c` and `ca` consumed Voyage requests and a repeated `cat` request fell back to zero results. Commit `650277b` uses keyword search for prefixes shorter than three characters, waits 600 ms after typing, and caches successful query embeddings per Worker isolate. The Worker deployment `3c62949a-9fb2-45ab-b048-2ed667f9b131` and Pages deployment `c964866b` are live. The public HTML matched the production build and the Worker health check passed. A live replay of `c → ca → cat → cat → cat → cat` kept the black cat stamp first through all four completed queries. Independent local API and filter tests and isolated Chromium smoke checks also passed.

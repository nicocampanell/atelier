# Atelier video references

Criteria revision 1. Baseline f0ca106, clean working tree.

Nico requested file upload, browser capture, playback and agent-readable video in Atelier. The existing canvas and Chrome context menu provide the entry points. The connected Notion title search returned no Atelier project page; no canonical destination was verified.

- V1. Add a local MP4 or WebM up to 25 MiB using the existing file and drop flow, persist it to the selected board, reopen it and play it after reload.
- V2. Save a direct web video with Chrome's video context menu, persist the actual bytes with source and project, and report unsupported streams or inaccessible files accurately.
- V3. Open an authorized stored video with MCP and return timestamped visual evidence that the agent can use to describe motion.
- V4. Reject out-of-range or mismatched input, keep originals private and preserve image and link behavior.

## Architecture and delivery

The multipart save endpoint validates bytes and a type hint, writes to existing private Supabase Storage, and returns kind video and an owner-gated asset route. The browser and canvas share that upload contract. The Chrome worker downloads only media selected through a user gesture, using the current site permission or a specific optional host grant. It limits transferred bytes and keeps source provenance. The canvas loads the asset with existing auth when a user opens its player. Node MCP downloads the owned file and samples frames with local FFmpeg. This keeps the Cloudflare API and storage model intact. A remote transcoder or stream recorder would add a separate ingestion and execution workflow. Audio transcription and segmented or protected web streams are outside this milestone.

Backend owns API and storage, canvas owns web/src, MCP owns mcp/src, and the lead owns Chrome capture, documentation and integration. Independent verification follows integration. The existing visual direction and auth model apply.

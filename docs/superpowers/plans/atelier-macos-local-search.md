# Atelier for macOS

Bring Atelier’s existing canvas to Apple Silicon Macs. Let Nico capture, organize and search references offline with Google’s EmbeddingGemma 2, then sync with the hosted library and Chrome extension.

## Current decision · December 12

Nico requested documentation and a working pilot. The [product history](https://app.notion.com/p/43487197863681eb93a3d004166eb982) and [technical plan](https://app.notion.com/p/43487197863681dfb934d7cee8d443ef) are the project records. The [Mac pilot](../../../desktop/README.md) uses Electron and the full 740M model with text, vision and audio, including video frame processing. The hosted canvas is a retirement candidate. Preserve access and browser data until migration is proved and a shutdown decision is explicit.

## In scope

- Reuse the Vite and React canvas in an Electron app.
- Keep media and metadata locally. Support region capture and keyword search while the model downloads.
- Run visual search locally without a Voyage key. The pilot runs quantized CPU inference. Evaluate acceleration and ranking quality separately.
- Plan two-way sync with the Supabase-backed service. The pilot is local only.

## Proposed architecture

Keep the existing Workers API, Supabase Auth, Postgres and Storage. Let the Mac own a local index. After future integration a Chrome save could sync immediately to the hosted library and become searchable by appearance on the Mac after it downloads and indexes the media.

[Supabase Edge Functions](https://supabase.com/docs/guides/functions/limits) have 256 MB of memory and two seconds of CPU time. The [built-in model](https://supabase.com/docs/guides/functions/ai-models) embeds text. For always-on visual search, use a separate service running the same EmbeddingGemma 2 pipeline for assets and queries, with Supabase storing and searching vectors. This adds hosting cost.

### What to test first

- Compare [EmbeddingGemma 2](https://huggingface.co/docs/transformers/en/model_doc/embedding_gemma2) at 512 and 768 dimensions with [existing Voyage results](../../../.product-orchestrator/atelier-visual-search/run.md) on real searches. Measure memory, latency and top-five matches. Check [Core ML operator coverage](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html) on the actual export.
- Prove one offline capture survives a restart and reconnects exactly once. Keep the SQLite write and pending operation in one transaction. Use a server change cursor with deletion records and revision checks. Test a missed event, a retry and a concurrent board edit.
- Keep the [existing Voyage vectors](../../../supabase/migrations/20261202_visual_search.sql) separate. Add a versioned cloud index only if hosted search needs it. Track model version and source hash so edits trigger reindexing.

### What to borrow from Pond

[Pond’s desktop app](https://github.com/raphaelsalaja/pond/tree/f2a817bc4a9d06f2b2bf96083ecd9ce41534b838/apps/desktop) treats library files as the source of truth and keeps indexes separate. Its Chrome extension uses native messaging. Keep Atelier’s hosted capture path for now so Chrome can save independently of the Mac.

Use [Pond’s retrieval pipeline](https://github.com/raphaelsalaja/pond/blob/f2a817bc4a9d06f2b2bf96083ecd9ce41534b838/apps/desktop/src/main/core/library-retrieval.ts) as the baseline. Rank keywords, text vectors and media vectors separately, then combine ranks. A single prefixed query can search both vector channels. Start with versioned 768-dimensional vectors. Test whether 512 changes which images appear.

[Pond’s worker](https://github.com/raphaelsalaja/pond/blob/f2a817bc4a9d06f2b2bf96083ecd9ce41534b838/apps/desktop/src/renderer/src/features/enrichment/lib/inference-core.ts) runs quantized ONNX with Transformers.js and WebGPU or WASM. Use Electron for the pilot. Benchmark alternatives on the same corpus before considering a runtime change.

### Capture and intent

[Margin](https://ednaho.com/work/margin) pairs a single capture gesture with a chance to record a decision. For Atelier, propose saving immediately, then offering an optional note such as “Borrow the spacing, skip the animation.” Keep the source, time and original note with the reference through search and board export. Keep generated descriptions separate. A selection in a supported app can take priority over a region capture. App-specific access needs testing.

### Mobile and cloud options

Propose a shared capture record with a client-generated ID, original asset, source, capture time, optional note and board. Save offline first. On iOS, a [Share extension and App Group](https://developer.apple.com/documentation/technologyoverviews/app-extensions) can stage a capture for the app to sync later. Start with save, browse, search and add to board. Full canvas editing remains open.

[Google’s modular encoders](https://developers.googleblog.com/en/embeddinggemma-2-the-developer-guide/) let a smaller device run text queries against synced media vectors. Test a quantized text and vision configuration on an 8 GB Mac under normal design workloads. Measure peak memory, query latency and responsiveness during indexing. Keep keyword search available without any model.

For hosted search, use the existing API to authorize access to versioned vectors in Supabase. A private service on [Cloud Run](https://cloud.google.com/run/docs/about-instance-autoscaling) could index new assets while the Mac is asleep. Start with queued work and measure cold starts. Upload only content the user has chosen to sync. Compare results on identical samples before mixing local and hosted outputs. Skip work already completed for the same owner, source hash, model and preprocessing version.

## Open questions

- Is Atelier for collecting references, documenting personal design iterations, or connecting both?
- Should mobile include full board editing or focus on capture and retrieval?
- Which devices must support offline visual search, and may synced media be processed in the cloud?

- Must web and MCP visual search still work when the Mac is offline after Voyage is removed?
- Does offline access cover every original video or only cached media and previews?
- How should Atelier handle a board edited on the Mac and web before they reconnect?

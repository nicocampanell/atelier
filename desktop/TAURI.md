# Atelier Mac migration · proposed architecture · r1

Keep the existing React canvas, shortcuts, pen and board UI. Replace the Electron host with Tauri 2 and system WKWebView on macOS first. Ship a separate offline pilot. Leave hosted builds, extension, sync and the installed app untouched. Do not ship both runtimes in the final bundle.

## Sequence and exit checks

1. Baseline and shell. Record the current Electron revision and renderer inputs. Build the same offline renderer with a pilot flag and separate output. Run packaged assets without a dev server. Deny remote navigation, popups and network resources. Grant no native commands initially. Verify open, draw, restart, paste, drag, fonts, trackpad zoom, video codecs and dark mode under WebKit. Keep Electron until every gate passes.
2. Durable storage before moving real data. Keep IndexedDB and localStorage for disposable pilot fixtures only. Add a typed repository behind the existing stores. Rust owns a versioned SQLite catalog for boards, placements, ink, notes, refs and settings plus app-private immutable media files. Stage files, verify lengths and hashes, rename before committing catalog rows, and clean abandoned staging on restart. Rebuild derived indexes. Hydrate refs before boards. Gate on crash, full disk, large video, missing original and concurrent save tests.
3. Transfer. Electron exports a consistent read-only snapshot after flushing writes and pausing edits. Include blobs, originals, IDs, nested boards, preferences, provenance and a versioned checksum manifest. Never open Chromium databases from WebKit. Validate sizes, paths, schema, duplicates and relationships before importing into a new store. Compare counts, hashes and rendered fixtures after restart. Reject corrupt input without touching active data. Repeat imports must be idempotent. Keep the old profile intact. Provide reverse export and test restoring new edits before switching the default.
4. Native features. Replace preload with a typed adapter and narrowly scoped main-window commands. Validate payloads in Rust. Resolve opaque file IDs internally and allow only user-initiated HTTP(S) links. Reuse the Swift selection helper, replace Node bindings with a supervised signed helper protocol. Port menus, activation, hidden-window startup, region shortcut, double Option, Escape, notch and thought replies. Require explicit permission gestures. Test denied access, multiple displays, secure inputs, stale events, cancellation and retries on a real Mac.
5. Search. Keep literal search available immediately. Move derived vectors to a disposable versioned index. Compare native inference against the existing full 740M pipeline on text, images, frames and audio before retiring Transformers.js. Load on demand, bound queue and memory, unload idle weights. Only explicit model setup can download verified assets. No renderer network exception. If native parity fails, retain Electron for production.
6. Release. Test arm64 first, then Intel if supported. Sign nested helpers before the app, notarize, test fresh installs, upgrades, permissions and rollback. Freeze Electron edits during final import. Switch only after independent review of the exact signed build. Retire Electron packaging after a successful restore rehearsal and user acceptance.

## Performance decision

Compare release builds on the same Mac, OS and fixture snapshot. Five alternating cold launches per app, then empty idle at 60 seconds, a 500-item board, pan/zoom and drawing, capture, first query and post-search idle. Include WebContent, GPU, helpers and model processes. Record median physical footprint, idle CPU, launch to usable board, p95 frame time and installed bytes with model cache separate. Proposed gate is at least 25% less idle footprint and a smaller bundle with no more than 10% worse launch or frame times. Do not compare a feature-incomplete pilot to full Electron as proof of savings.

## Pilot replay and worker review

With Rust stable, Xcode command line tools and the existing web dependencies, run `sh desktop/src-tauri/run.sh` from the repo. Use synthetic content only. The pilot skips auth in desktop mode and leaves the Electron bridge absent. Native capture and indexing are unavailable. Cargo uses embedded assets, so rebuild after renderer changes.

Two Sonnet 5.6 reviews identified additional transfer gates. Finish import before starting renderer JavaScript. Preserve seq, serverId, sync flags, seen state, legacy fallback records, pending captures and capture-sources. Replay a durable capture queue only after renderer readiness. Enforce the existing 25 MB cap, commit blobs and metadata before acknowledgement, and deduplicate a replay after a crash between commit and acknowledgement. Exercise stale helper output and focus cancellation. Keep permission-sensitive calls in the signed app process via Swift C ABI where helper attribution differs.

After building the renderer, run `cargo run --locked --features smoke` inside desktop/src-tauri. A visible-width board tile and absence of the Electron bridge trigger pilot-ready and exit zero. This only checks startup against a clean board overview. It does not exercise input or prove performance.

## Cloud storage + local inference

This section describes the pilot as built and supersedes the offline, no-auth notes above.

**Run.** Needs the Rust toolchain in `~/.cargo` (rustup stable), Node 22.13+ on `PATH` (for Vite and the smoke runner only), `web/.env.local`, `npm install` in `web/`, and the model already in `~/Library/Caches/Atelier/embeddinggemma-2` (`ensureModel()` in `desktop/ai/ensure.mjs` downloads it, after `npm install` in `desktop/ai/`; inference never does).

- App (dev): `sh desktop/src-tauri/run.sh`, then sign in with email and password.
- End-to-end smoke: `sh desktop/src-tauri/run.sh smoke`. Needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the repo's `.env.local`. It creates a throwaway account on that project, uses separate WebKit data stores, and removes the account, media, local index and stores afterwards.
- Same smoke against a bundled `.app` started with no `PATH`: `sh desktop/src-tauri/run.sh smoke-app`. It builds into `target/smoke`, so it never replaces the release app.
- Gate only: `cargo run --locked --features smoke` in `desktop/src-tauri` checks that the app boots to the sign-in screen.

**Build the .app.** Once: `cargo install tauri-cli --locked --version '^2'`. Then `sh desktop/src-tauri/build-app.sh`, which writes `desktop/src-tauri/target/release/bundle/macos/Atelier Pilot.app` (Apple silicon, macOS 14+, ad-hoc signed). ONNX Runtime is linked statically, so the app is one binary with nothing beside it. BUNDLE_SIZE The model cache is separate, about 482 MB.

**How it fits.** Supabase (`desktop_library` plus the private `atelier-assets` bucket) is permanent storage; WebKit storage is the offline cache. The renderer calls one command, `local_inference`, validated in Rust. It runs the worker, which is this same executable started with `--inference-worker` before Tauri, under `sandbox-exec` with all network access denied and only `HOME` and `TMPDIR` in its environment. The vector index is per account under the app data directory, and signing out deletes that account's directory (`op: clear`). A session that expires or is revoked without a sign-out keeps the index.

### Inference protocol

`invoke('local_inference', { userId, input })`. The command also speaks the same requests to the worker as JSON lines (`{"result": …}` or `{"error": …}` back).

| `input` | Reply |
|---|---|
| `{op:"warm"}` | `{ok:true}` once the worker is up and the text model has run once |
| `{op:"search", query, kind?}` | `string[]` of reference IDs, best first |
| `{op:"search", …, literalOnly:true}` | keyword matches only, read by the app process, so it never waits for the worker or a model load |
| `{op:"search", …, queryId}` | `{queryId, ids}` instead of a bare array. If a search with another `queryId` arrives while this one is still queued: `{queryId, superseded:true}` |
| `{op:"index", id, kind, text, bytes?, video?}` | `[]` |
| `{op:"reconcile", ids}` | `[]` |
| `{op:"clear"}` | `[]` (handled by the app, never sent to the worker) |

`queryId` is at most 64 characters of `[A-Za-z0-9_-]`. Supersession is app-wide: two search boxes that both send IDs supersede each other. Searches without one are never superseded. Unknown fields are rejected.

### The worker

- **Models load per modality.** A text query loads only the text model; the vision and audio encoders load when an image, video or soundtrack first needs embedding. Only process exit reliably returns their memory, so the worker exits after 10 idle seconds with an encoder loaded and 60 with text only.
- **ONNX Runtime options.** CPU only (the automatic choice is CoreML, which rejects the empty feature tensors). Memory-pattern planning is off. Weight prepacking is off for the media encoders (half the image time and less memory) and on for the text model (about three times faster).
- **Search** is a dot product over every stored vector, held contiguously and reloaded only after a write. A vector matches when it scores 0.06 above its own baseline (its dot with `background.f32`, the mean of 16 queries about nothing), and within 0.04 of the best such match; keyword matches come first. `node desktop/bench/search-eval.mjs` measures it. The last 32 query embeddings are cached.
- **Parity.** Vectors are interchangeable with the Electron app's Node pipeline (`index-store.cjs`), and hashes are identical, so an existing index is not embedded again. `cargo test --locked` compares against `tests/fixtures/golden.json`: token IDs, text, image, video and audio vectors, the mel front end (skipped where the model is not cached). Regenerate with `node desktop/bench/inference-golden.mjs`. Keep `ort`, `tokenizers` and the image code pinned to what those tests pass.
- Two differences from Node, both deliberate: an image or video with no text still gets its media vector (Node's empty-text error stopped there), and grayscale-with-alpha images embed (Transformers.js throws). AVIF, HEIC and SVG are not decoded.

**Smoke and hidden windows.** WebKit stops animation frames in a covered window, so the zoom into a board never finishes and a new note goes to the main area with no editor. That caused the `timeout: note editor` flake. Smoke builds turn occlusion detection off (a private WebKit setter, compiled only with the `smoke` feature), do not take focus, and keep the display awake. The test waits for the board toolbar, not a fixed delay.

**Verified in the Tauri window (dev and bundled):** email/password sign-in; session restored after restarting the app; image and note saved to Supabase with original and thumbnail uploaded; image embedded locally; literal and semantic note search; reopen with every Supabase request blocked; media download into a fresh data store; sign-out deleting only that account's index.

**Verified outside the window:** Rust payload and account-ID validation and the golden parity tests (`cargo test`); the worker under `sandbox-exec` with the network denied; memory and latency against the Node worker (`bench/README.md`).

**Not verified:** the release `.app` driven through its own UI (the automated run uses the same build plus the `smoke` feature); a Mac other than the build machine; video and audio sampling in WebKit; offline with the network really off, or after the access token has expired; drag, paste, pen and trackpad behavior; whole-app launch time; typing in the search bar (the smoke test calls the same bridge the bar uses).

**Remaining before distribution.**

- Developer ID signing and notarization. The bundle is ad-hoc signed with the hardened runtime off. There is no JIT or separate native library left, so turning it on should need no extra entitlements (not tried).
- `sandbox-exec` is deprecated by Apple. It still works and there is no drop-in supported replacement for denying a child process the network; revisit with an App Sandbox helper (XPC service) during release signing.
- The app does not download the model. A fresh Mac has keyword search only until the model cache is filled.
- Apple silicon only; Intel has not been built.
- A search that arrives while an image is being embedded waits for it (a few seconds for video). Keyword results do not wait.

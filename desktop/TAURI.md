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

**Run.** Needs the Rust toolchain in `~/.cargo` (rustup stable), Node 22.13+ on `PATH`, `web/.env.local`, `npm install` in `web/` and `desktop/ai/`, and the model already in `~/Library/Caches/Atelier/embeddinggemma-2` (`ensureModel()` in `desktop/ai/ensure.mjs` downloads it; inference never does).

- App (dev): `sh desktop/src-tauri/run.sh`, then sign in with email and password.
- End-to-end smoke: `sh desktop/src-tauri/run.sh smoke`. Needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in the repo's `.env.local`. It creates a throwaway account on that project, uses separate WebKit data stores, and removes the account, media, local index and stores afterwards.
- Same smoke against a bundled `.app` started with no `PATH`: `sh desktop/src-tauri/run.sh smoke-app`. It builds into `target/smoke`, so it never replaces the release app.
- Gate only: `cargo run --locked --features smoke` in `desktop/src-tauri` checks that the app boots to the sign-in screen.

**Build the .app.** Once: `cargo install tauri-cli --locked --version '^2'`. Then `sh desktop/src-tauri/build-app.sh`, which writes `desktop/src-tauri/target/release/bundle/macos/Atelier Pilot.app` (Apple silicon, ad-hoc signed). The script:

1. `fetch-node.sh` downloads Node 22.24.0 from nodejs.org, checks it against `SHASUMS256.txt` and the pinned SHA-256, and puts it in `binaries/` (gitignored). To upgrade, change the version and hash together.
2. `stage-worker.sh` copies the worker and only the packages it loads into `bundle-resources/` (gitignored). A dependency change in `desktop/ai` can need a change to that list; `run.sh smoke-app` catches a missing file.
3. `cargo tauri build --config tauri.bundle.conf.json` adds the Node sidecar and those resources, and sets the `bundled` feature so the app never uses the source tree or a Node from `PATH`. Plain `cargo` builds keep the dev paths.

About 182 MB installed (Node 107 MB, worker 65 MB, app 10 MB). The model cache is separate, about 482 MB.

**How it fits.** Supabase (`desktop_library` plus the private `atelier-assets` bucket) is permanent storage; WebKit storage is the offline cache. The renderer calls one command, `local_inference`, validated in Rust. It runs the worker under `sandbox-exec` with all network access denied. The worker loads the model on first use and exits after 60 idle seconds. The vector index is per account under the app data directory, and signing out deletes that account's directory (`op: clear`). A session that expires or is revoked without a sign-out keeps the index.

**Smoke and hidden windows.** WebKit stops animation frames in a covered window, so the zoom into a board never finishes and a new note goes to the main area with no editor. That caused the `timeout: note editor` flake. Smoke builds turn occlusion detection off (a private WebKit setter, compiled only with the `smoke` feature), do not take focus, and keep the display awake. The test waits for the board toolbar, not a fixed delay.

**Verified in the Tauri window (dev and bundled):** email/password sign-in; session restored after restarting the app; image and note saved to Supabase with original and thumbnail uploaded; image embedded locally; literal and semantic note search; reopen with every Supabase request blocked; media download into a fresh data store; sign-out deleting only that account's index.

**Verified outside the window:** Rust payload and account-ID validation (`cargo test`); the release bundle's own Node and resources indexing an image and a note and searching them with an empty environment and network denied; keyword search when the model is missing; worker exit when idle.

**Not verified:** the release `.app` driven through its own UI (the automated run uses the same build plus the `smoke` feature); a Mac other than the build machine; video and audio sampling in WebKit; offline with the network really off, or after the access token has expired; drag, paste, pen and trackpad behavior; idle memory and launch time; typing in the search bar (the smoke test calls the same bridge the bar uses).

**Remaining before distribution.**

- Developer ID signing and notarization. The bundle is ad-hoc signed with the hardened runtime off. Turning it on needs JIT entitlements for the Node sidecar, and every native file under `Resources/worker` (`.node`, `.dylib`) must be signed with the same identity.
- `sandbox-exec` is deprecated by Apple. It still works and there is no drop-in supported replacement for denying a child process the network; revisit with an App Sandbox helper (XPC service) during release signing.
- The app does not download the model. A fresh Mac has keyword search only until the model cache is filled.
- Apple silicon only; no Intel Node or native modules.

#!/bin/sh
# Builds the ad-hoc signed .app into target/release/bundle/macos. Extra arguments go to cargo tauri build.
set -eu
cd "$(dirname "$0")"
PATH="$HOME/.cargo/bin:$PATH"
[ -x binaries/node-aarch64-apple-darwin ] || sh fetch-node.sh
sh stage-worker.sh
(cd ../../web && VITE_TAURI_PILOT=1 npx vite build --mode desktop --outDir ../desktop/src-tauri/renderer --emptyOutDir)
exec cargo tauri build --config tauri.bundle.conf.json "$@" -- --locked

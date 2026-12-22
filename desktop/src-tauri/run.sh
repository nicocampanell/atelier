#!/bin/sh
set -eu
cd "$(dirname "$0")"
PATH="$HOME/.cargo/bin:$PATH"
if [ "${1:-}" = smoke-app ]; then
  # A separate target directory, so a test build never replaces the release .app.
  CARGO_TARGET_DIR="$PWD/target/smoke" sh build-app.sh --features smoke
  ATELIER_APP="target/smoke/release/bundle/macos/Atelier Pilot.app" exec node smoke.cjs
fi
(cd ../../web && VITE_TAURI_PILOT=1 npx vite build --mode desktop --outDir ../desktop/src-tauri/renderer --emptyOutDir)
[ "${1:-}" != smoke ] || exec node smoke.cjs
exec cargo run --locked

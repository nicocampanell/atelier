#!/bin/sh
# Copies the search worker and only the packages it loads at run time into bundle-resources/.
set -eu
cd "$(dirname "$0")"
out=bundle-resources/worker
modules=../ai/node_modules
[ -d "$modules/@huggingface/transformers" ] || { echo "Run npm ci in desktop/ai first." >&2; exit 1; }
rm -rf bundle-resources
mkdir -p "$out/ai/node_modules"
cp ../local-inference.cjs ../index-store.cjs "$out/"
cp ../ai/index.mjs ../ai/package.json "$out/ai/"
cp binaries/node-LICENSE "$out/"

copy() { # package, then the paths it needs (LICENSE files come along)
  package=$1; shift
  mkdir -p "$out/ai/node_modules/$package"
  for path in package.json "$@"; do
    mkdir -p "$out/ai/node_modules/$package/$(dirname "$path")"
    cp -R "$modules/$package/$path" "$out/ai/node_modules/$package/$path"
  done
  for license in "$modules/$package"/LICENSE*; do
    [ ! -f "$license" ] || cp "$license" "$out/ai/node_modules/$package/"
  done
}
copy @huggingface/transformers dist/transformers.node.mjs
copy @huggingface/jinja dist
copy @huggingface/tokenizers dist
copy onnxruntime-common dist
# libonnxruntime.1.dylib is the one the binding links; the versioned twin is a duplicate.
copy onnxruntime-node dist bin/napi-v6/darwin/arm64/onnxruntime_binding.node bin/napi-v6/darwin/arm64/libonnxruntime.1.dylib
copy sharp dist
copy detect-libc lib
copy semver bin classes functions internal ranges index.js preload.js range.bnf
copy @img/colour index.cjs color.cjs
copy @img/sharp-darwin-arm64 index.cjs lib
copy @img/sharp-libvips-darwin-arm64 lib versions.json

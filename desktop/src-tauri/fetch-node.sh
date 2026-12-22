#!/bin/sh
# Downloads the pinned Node runtime that ships inside the .app. The binary is not committed.
set -eu
cd "$(dirname "$0")"
VERSION=22.24.0
# Copied from SHASUMS256.txt for this release; change both together.
SHA256=3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b
[ "$(uname -m)" = arm64 ] || { echo "Only Apple silicon is pinned." >&2; exit 1; }
name="node-v$VERSION-darwin-arm64"
target=binaries/node-aarch64-apple-darwin

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
base="https://nodejs.org/dist/v$VERSION"
curl --proto '=https' -sSfL -o "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt"
grep -qx "$SHA256  $name.tar.gz" "$tmp/SHASUMS256.txt" || { echo "Published checksum differs from the pin." >&2; exit 1; }
curl --proto '=https' -sSfL -o "$tmp/$name.tar.gz" "$base/$name.tar.gz"
echo "$SHA256  $tmp/$name.tar.gz" | shasum -a 256 -c - >/dev/null
tar -xzf "$tmp/$name.tar.gz" -C "$tmp" "$name/bin/node" "$name/LICENSE"
mkdir -p binaries
mv "$tmp/$name/bin/node" "$target"
mv "$tmp/$name/LICENSE" binaries/node-LICENSE
echo "Fetched Node $VERSION to $target"

#!/bin/sh
set -eu
cd "$(dirname "$0")"
task_tmp=$(mktemp -d "${TMPDIR:-/tmp}/atelier-native-build.XXXXXX")
trap 'rm -rf "$task_tmp"' EXIT HUP INT TERM
cp AtelierCapture.swift "$task_tmp/main.swift"
swiftc -O SelectionResolver.swift OptionTap.swift "$task_tmp/main.swift" -o atelier-capture
./atelier-capture --self-test
node_headers=${NODE_INCLUDE_DIR:-/usr/local/include/node}
if [ ! -f "$node_headers/node_api.h" ]; then
  echo "Node-API headers not found in $node_headers. Set NODE_INCLUDE_DIR." >&2
  exit 1
fi
clang -O2 -fPIC -I"$node_headers" -DNODE_GYP_MODULE_NAME=atelier_access -c bridge.c -o "$task_tmp/bridge.o"
swiftc -O -emit-library SelectionResolver.swift "$task_tmp/bridge.o" -Xlinker -undefined -Xlinker dynamic_lookup -o atelier-access.node

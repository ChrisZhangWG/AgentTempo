#!/bin/bash
set -eu
cd "$(dirname "$0")"
out="${1:?Specify an isolated build directory}"
mkdir -p "$out"
python3 stage.py "$out"
flags=(-D LAB_APP)
if [[ "${2:-}" == test ]];then flags=(-D LAB_TEST);fi
swiftc -whole-module-optimization -Osize "${flags[@]}" -target "$(uname -m)-apple-macosx15.0" "$out"/{Board,Panel,main}.swift Lab.swift Canvas.swift Input.swift Layout.swift Desktop.swift Gesture.swift Checks.swift bench.swift -o "$out/bench"

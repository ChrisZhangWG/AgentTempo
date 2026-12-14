#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
export AT="$HOME/Library/Application Support/AgentTempo"
export X="$(mktemp -d)"
trap 'rm -rf "$X"' EXIT
if [[ "$1" = web ]];then
  base="${2:?Specify the December 13 release Swift source directory}"
  mkdir "$X/web"
  for name in main.swift Desktop.swift;do
    cp "$base/$name" "$X/web/"
    patch -s "$X/web/$name" <"tests/$name.diff"
  done
  cp "$HOME/Applications/AgentTempo.app/Contents/Resources/Board.html" "$X/web/Board.origin"
  swiftc -Osize -whole-module-optimization -D LAB_TEST ../MenuBar/{Board,Panel}.swift "$X/web/"{Desktop,main}.swift Gesture.swift -o "$X/web/bench"
else
  [[ "$1" = native ]]
  bash compile.sh "$X/native" test
fi
python3 -u tests/run.py "$@"

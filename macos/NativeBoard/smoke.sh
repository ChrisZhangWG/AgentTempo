#!/bin/bash
# Never run a hidden status item in the installed application's preferences.
set -eu
source_app="${1:?Path to staged app}"
codesign --verify --strict --deep "$source_app"
scratch="$(mktemp -d)"
trap 'python3 -c "import shutil,sys;shutil.rmtree(sys.argv[1])" "$scratch"' EXIT
app="$scratch/BoardCheck.app"
ditto "$source_app" "$app"
plutil -replace CFBundleIdentifier -string local.agenttempo.nativecheck "$app/Contents/Info.plist"
codesign --force --sign - "$app"
"$app/Contents/MacOS/AgentTempo" --native-check

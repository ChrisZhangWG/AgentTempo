#!/bin/bash
set -euo pipefail
out="${1:?empty new build path}"
test ! -e "$out"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
cd "$(dirname "$0")"
args=(-Osize -whole-module-optimization -enable-bare-slash-regex -target "$(uname -m)-apple-macosx15.0")
bundle_reader(){
 node ../MenuBar/Reader/build.mjs "$1/Reader.html"
 cp ReaderHost.html "$1/"
 ditto ../MenuBar/Reader/Licenses "$1/Reader-Licenses"
}
if [[ "${2:-}" == test ]];then
 bundle_reader "$out"
 swiftc "${args[@]}" -D LAB_TEST *.swift ../MenuBar/Foreground.swift -o "$out/bench"
 exit
fi
app="$out/AgentTempo.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
bundle_reader "$app/Contents/Resources"
if [[ -n "${INITIAL_PREFS:-}" ]]; then
 cp "$INITIAL_PREFS" "$app/Contents/Resources/Initial.plist"
fi
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.agenttempo.menu</string>
<key>CFBundleName</key><string>AgentTempo</string>
<key>CFBundleExecutable</key><string>AgentTempo</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundleVersion</key><string>5</string>
<key>CFBundleShortVersionString</key><string>0.4</string>
<key>LSUIElement</key><true/>
<key>LSMinimumSystemVersion</key><string>15.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
mkdir "$out/AppIcon.iconset"
(cd ../MenuBar && swift Icon.swift "$out/AppIcon.iconset")
iconutil -c icns "$out/AppIcon.iconset" -o "$app/Contents/Resources/AppIcon.icns"
cp ../../public/fonts/allo/OFL.txt "$app/Contents/Resources/Allo-OFL.txt"
swiftc "${args[@]}" *.swift ../MenuBar/Foreground.swift -o "$app/Contents/MacOS/AgentTempo"
codesign -s - --force "$app"
codesign --verify --strict --deep "$app"

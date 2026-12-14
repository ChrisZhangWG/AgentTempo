#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
target="${1:-$HOME/Applications/AgentTempo.app}"
mkdir -p "$(dirname "$target")"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
app="$stage/AgentTempo.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$stage/AppIcon.iconset"
node bundle.mjs "$app/Contents/Resources/Board.html"
node Reader/build.mjs "$app/Contents/Resources/Reader.html"
cp -R Reader/Licenses "$app/Contents/Resources/Reader-Licenses"
cp ../../public/fonts/allo/OFL.txt "$app/Contents/Resources/Allo-OFL.txt"
swift Icon.swift "$stage/AppIcon.iconset"
iconutil -c icns "$stage/AppIcon.iconset" -o "$app/Contents/Resources/AppIcon.icns"
swiftc -Osize -enable-bare-slash-regex -target "$(uname -m)-apple-macosx15.0" Board.swift Foreground.swift Panel.swift Desktop.swift Reader.swift main.swift -o "$app/Contents/MacOS/AgentTempo"
cat > "$app/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>local.agenttempo.menu</string>
<key>CFBundleName</key><string>AgentTempo</string>
<key>CFBundleExecutable</key><string>AgentTempo</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleIconFile</key><string>AppIcon</string>
<key>CFBundleVersion</key><string>3</string>
<key>CFBundleShortVersionString</key><string>0.2</string>
<key>LSUIElement</key><true/>
<key>LSMinimumSystemVersion</key><string>15.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
codesign --force --sign - "$app"
if [[ -e "$target" ]] && [[ "$(plutil -extract CFBundleIdentifier raw "$target/Contents/Info.plist")" != local.agenttempo.menu ]]; then
    exit 1
fi
ditto "$app" "$target"
codesign --verify --strict "$target"

#!/bin/bash
set -eu
cd "$(dirname "$0")"
output="${1:?New path ending in .app required}"
build="${2:?Build folder required}"
[[ "$output" = /*.app && ! -e "$output" ]] || exit 1
if [[ ! -x "$build/bench" ]]; then bash compile.sh "$build"; fi
mkdir "$output"
bundle="$output/Contents"
mkdir -p "$bundle/MacOS" "$bundle/Resources"
cp "$build/bench" "$bundle/MacOS/TempoNativeLab"
cp "$HOME/Library/Application Support/AgentTempo/bin/at-core-v3" "$bundle/MacOS/"
cp "$HOME/Applications/AgentTempo.app/Contents/Resources/"{AppIcon.icns,Allo-OFL.txt} "$bundle/Resources/"
python3 - "$bundle" <<'PY'
import plistlib,sys,pathlib
with open(pathlib.Path(sys.argv[1])/'Info.plist','wb') as f:
 plistlib.dump(dict(CFBundleName='AgentTempo Native Lab',CFBundleExecutable='TempoNativeLab',CFBundleIdentifier='local.agenttempo.nativelab',CFBundlePackageType='APPL',CFBundleShortVersionString='0.1',CFBundleVersion='1',CFBundleIconFile='AppIcon',LSMinimumSystemVersion='15.0',LSUIElement=True,NSHighResolutionCapable=True),f)
PY
codesign -f -s - "$bundle/MacOS/at-core-v3"
codesign -f -s - "$output"
codesign --verify --strict --deep "$output"

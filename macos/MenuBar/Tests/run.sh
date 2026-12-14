#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
tmp=$(mktemp -d)
export AGENTTEMPO_DATA_DIR="$tmp"
export HWM_ADAPTER_PORT=46139
node --input-type=module <<'JS'
import {createCoreState} from "./scripts/agenttempo-core/schema.mjs";
import {writeFileSync} from "node:fs";
const board = createCoreState();
const id = "12345678-1234-1234-1234-123456789abc";
board.workstreams.items = [{id: "example", title:"Test", subtitle:""}];
board.workstreams.items.push({id:"empty",title:"Empty Notes",subtitle:""});
board.overview.projectOrderIds = ["example","empty"];
board.overview.pinnedWorkstreamIds = ["example"];
board.overview.hiddenWorkstreamIds = ["empty"];
board.overview.projectLanes = {example:"focus",empty:"on-deck"};
board.memberships.primaryAssignments[id] = "example";
board.overview.selectedThreads.example = [id];
writeFileSync(process.env.AGENTTEMPO_DATA_DIR + "/core-v1.json", JSON.stringify(board));
JS
node scripts/codex-session-server.mjs &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; rm -rf "$tmp"' EXIT
swiftc macos/MenuBar/Board.swift macos/MenuBar/Tests/Check.swift -o "$tmp/test"
kill -0 "$pid"
"$tmp/test"

#!/bin/bash
set -eu
cd "$(dirname "$0")"
export AT="$HOME/Library/Application Support/AgentTempo"
export X="${1:?new test directory}"
bash build.sh "$X/native" test
python3 -u ../NativeLab/tests/run.py native --check
python3 -u ../NativeLab/tests/run.py native

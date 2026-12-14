#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
source ./env.sh
cargo fmt --check
cargo test --release --locked
nice -n 15 cargo build --release --locked
for test in baseline compare watch disconnect recovery search remote store history http integration client tools native probe latency; do
  node "tests/$test.mjs"
done
node tests/bench.mjs

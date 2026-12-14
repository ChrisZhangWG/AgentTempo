# Source from migration/rust. Keep the toolchain and build outputs out of AT.
export ATDEV="${ATDEV:-$HOME/Library/Caches/AgentTempo-rust}"
export CARGO_HOME="$ATDEV/cargo" RUSTUP_HOME="$ATDEV/rustup" CARGO_TARGET_DIR="$ATDEV/target"
export CARGO_BUILD_JOBS=2
export PATH="$CARGO_HOME/bin:$PATH"

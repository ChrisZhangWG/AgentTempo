# AgentTempo Native Lab

Independent macOS 15+ board experiment. The AppKit canvas and SwiftUI menu share one Model, the Allo and Songti SC descriptors, project initials and accent rank, status colors and corner radii. The board uses four palettes. The menu stays dark. No WKWebView, HTML or JS is used in the lab app.

The app expects a private snapshot in ~/Library/Application Support/AgentTempoNativeLab/Seed. For a new lab, seed.py takes a folder with core-v1.json and a sessions export. It refuses to replace an existing seed. Keep these files outside source control. The app starts a disposable Rust fixture on an ephemeral loopback port. It saves board edits in the lab seed. Quit with Command-Q. Closing the window keeps the Lab menu active.

The snapshot does not watch Codex or SSH. Alerts and Self Tools are inactive. New Chat is simulated where available. Opening an existing conversation deliberately follows its real Codex link and may trigger the production read observer. Benchmarks suppress those links. No Reader or foreground observer is installed. AppKit hit targets and keyboard navigation are experimental and lack full accessibility parity.

## Local build

Run from this folder on the development Mac with the installed AT resources. Use a new output path and a fresh absolute build directory.

```sh
bash package.sh "$HOME/Applications/Tempo Test.app" "$(mktemp -d)"
bash tests/run.sh native --check
bash tests/run.sh native
bash tests/run.sh web "$HOME/Library/Application Support/AgentTempo/maintenance/codex-foreground-20261213-2031/release"
```

stage.py applies checked substitutions only to build copies. tests/*.diff generate the WebKit baseline driver against the December 13 release sources. The benchmark's data-ready assertions assume the original sample of 22 projects, 5 on the board and 8 visible sessions. The check suite writes to a temporary copy.

The runner samples proc_pid_rusage physical footprint and RSS in MiB for the UI, temporary Rust worker, and the three new WebKit processes when present. Drag lines report changed positions, duration in ms, p95 interval in ms, count of gaps above 25 ms and CPU percentage of one core. These are application-level observations, not a display frame counter. No device input is injected.

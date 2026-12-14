# AgentTempo for macOS

Build on macOS 15 or later with Swift, Node and the project dependencies installed.
Run `bash macos/MenuBar/build.sh /tmp/AgentTempo.app` from the repository.
To update the installed copy, quit AgentTempo after the board confirms that it has saved.
Run `bash macos/MenuBar/build.sh` and reopen `~/Applications/AgentTempo.app`.
Rebuild after changes to React, CSS or Swift. The release build contains the
board and fonts in Contents/Resources/Board.html and uses system WebKit.

Opening the app normally opens the board. The login agent runs
`open -g "$HOME/Applications/AgentTempo.app" --args --menu-only`. Closing the
board releases the web view. Command-Q quits both surfaces. The separate local
service still supplies sessions, events and durable state at 127.0.0.1:4319.

The local.agenttempo launch agent sets AGENTTEMPO_BOARD_HTML to the absolute
path to Board.html. The supervisor serves it on loopback port 3000, without
a separate development server. With that setting unset the same supervisor
uses the original development server. The desktop window uses the loopback
origin for adapter access, but loads HTML from the application bundle.
Theme and other browser preferences are per client. Project data is shared.

Run `bash macos/MenuBar/Tests/run.sh` for the isolated adapter tests. Use
the layout guard in PROJECT_INDEX.md before and after UI checks. Verify
menu-only login, hover, Open full board, project search, close and reopen.

In the menu, drag a project header to On Deck to store the project. Search
opens a separate cabinet over the right side without filtering the board.
Click an On Deck folder to preview it or drag it onto the left drop area
or Focus button to restore it. Empty folders are searchable too. Click an
In Focus result to locate its existing card without changing the layout.

In installed mode scripts/dev-live.mjs loads the adapter directly. The two
ports share one Node process. The local.agenttempo launch arguments include
--optimize-for-size and --max-semi-space-size=8 before the script name.
Changes to the service require restarting the local.agenttempo job.

# Still Reader in AgentTempo

Install the repository dependencies, then run `npm ci --ignore-scripts` in this directory. From MenuBar run `bash build.sh /tmp/AgentTempo.app` for an isolated build. The build bundles the local React entry point, typography, Sage overlay and licenses. No development server is needed. Run the TypeScript tests with `tsx --test tests/*.test.ts` when tsx is installed.

The Board document owns the only WKWebView. Reader is loaded from the signed bundle into a same-origin srcdoc on first use. Cmd-1 returns to Board and Cmd-2 opens Reader. Native clipboard, export and atomic storage go through Reader.swift. The existing Rust adapter supplies online voices on demand. Local voices are filtered by localService.

Reader data lives in ~/Library/Application Support/AgentTempo/Reader/reader.json. Its top-level dictionary keeps the original Still Reader localStorage strings. The Chrome origin and the native file are independent after migration. Import only a verified export of the still-reader- keys from the chosen origin into an empty destination before first use. Check for new edits at release time. Never overwrite an existing native file. To roll back, quit the app, restore the saved app bundle and keep the Reader folder. Do not restore a historical core-v1.json over a working board.

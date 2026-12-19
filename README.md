# AgentTempo

I built AgentTempo to keep track of Codex sessions across multiple projects. Each project has its own card on a local macOS board. See which sessions are running, which need your input and which have results ready to read. Click a session to open the conversation in Codex.

![AgentTempo native board in dark mode with fictional projects and sessions](docs/images/native-board.png)

## Board and Still Reader

- Drag project cards to reorder them or move them between Focus and On Deck. Open Project Finder with **⌘F** or search session history with **⌘⇧F**.
- Click **Reader** or press **⌘2** to open Still Reader inside the same window. Read Markdown, highlight and annotate passages, or write a draft. Use **⌘1** to return to the board.
- Still Reader loads WebKit when opened. The main board uses AppKit. Closing the window releases the Reader view and reduces the board's graphics memory while the menu bar panel stays available.

![Still Reader inside AgentTempo displaying fictional reading material](docs/images/still-reader.png)

## Weekly Codex usage in the menu bar

Open the menu bar panel to see your remaining weekly Codex allowance and the time until it resets. Hover over the percentage for the exact reset time in your time zone. A green check confirms a successful refresh while the numbers stay visible.

![AgentTempo menu bar panel showing 38% remaining, 2 days and 11 hours until reset, and a green check after refresh](docs/images/menu-quota.png)

AgentTempo reads the latest weekly limit reported in local Codex session logs. It makes no extra network requests for usage data. If the reading has expired or Codex hasn't reported a weekly limit yet, the panel shows `Codex —`. Rebuild both the Rust backend and the macOS app when upgrading.

All screenshots use sample data.

## Build and run the macOS app

Use macOS 15 or later, Xcode command-line tools, Node.js 22.15 or later, a Rust toolchain with Cargo, and an installed Codex runtime. Open Codex once so its local session directory exists.

```sh
git clone https://github.com/ChrisZhangWG/AgentTempo.git
cd AgentTempo
npm ci
npm ci --prefix macos/MenuBar/Reader
cargo build --locked --release --manifest-path migration/rust/Cargo.toml --bin at-core
bash macos/NativeBoard/build.sh "$PWD/build/native-0.4"
```

On a new installation, initialize an empty local workspace. The exclusive write preserves an existing workspace.

```sh
node --input-type=module <<'JS'
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createCoreState } from './scripts/agenttempo-core/schema.mjs';

const folder = join(homedir(), 'Library/Application Support/AgentTempo/state');
mkdirSync(folder, { recursive: true, mode: 0o700 });
try {
  writeFileSync(join(folder, 'core-v1.json'), JSON.stringify(createCoreState()), {
    flag: 'wx', mode: 0o600,
  });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
JS
```

Start the Rust backend in a terminal, then open the app from Finder or another terminal.

```sh
./migration/rust/target/release/at-core serve
```

```sh
open "$PWD/build/native-0.4/AgentTempo.app"
```

The native app connects to the backend on port 4319. Optional Self Tools and online Reader voices depend on locally configured resources. The original browser app is also available via `npm run launch` and uses the same adapter port. Run only one adapter at a time.

## Local data and optional search

Board order, session links, read state, and recovery copies are stored under `~/Library/Application Support/AgentTempo/state/`. Still Reader saves separately under `~/Library/Application Support/AgentTempo/Reader/`. Session refresh and Messages search work locally. macOS banners are optional and silent.

AI search and Deeper search are optional. To enable them, set `OPENAI_API_KEY` in the adapter environment or in the ignored project file `.env.local`. Those searches send the query and selected conversation excerpts to the OpenAI API and use separate API billing. Use Messages search for local-only lookup.

## Development

```sh
npm test
npx tsc --noEmit --incremental false
npm run dev:live
```

`npm test` builds the app before running the test suite. `npm run dev:live` starts the UI and adapter in the foreground.

## License

[MIT](LICENSE)

# Build and run AgentTempo for macOS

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

The native app connects to the backend on port 4319. Online Reader voices depend on locally configured resources. The original browser app is also available via `npm run launch` and uses the same adapter port. Run only one adapter at a time.

## Windows projects

Connect to the Windows host in Codex Desktop first. AgentTempo uses the existing SSH alias and needs noninteractive SSH access, SFTP, Windows PowerShell and a working `codex app-server` on that host. For the Windows badge, use an SSH alias containing `windows`.

Hover over a Windows project heading and click + in the app or menu bar. AgentTempo checks the project folder, creates a chat with paginated history, then verifies the saved chat before opening it. The toolbar dot is green when connected, amber while reconnecting and gray when offline. Hover for a text label.

The Mac reads the remote session index and recent log tails over SFTP. A temporary PowerShell watcher signals file changes over SSH and exits when the Mac stops responding.

## Local data and optional search

Board order, session links, read state, and recovery copies are stored under `~/Library/Application Support/AgentTempo/state/`. Still Reader saves separately under `~/Library/Application Support/AgentTempo/Reader/`. Messages search runs locally. The board offers Light and Dark. If you previously selected Eye Comfort or HKUL, the board now opens in Light.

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

# AgentTempo

![AgentTempo cover showing fictional projects and session statuses](docs/images/cover.png)

AgentTempo is a local macOS dashboard for coordinating Codex projects and sessions. See which sessions are running, need your input, or have an unread result, then open the session in Codex.

## Dashboard

Project cards show all board-visible sessions in a compact grid. Each row includes the session status, latest activity, and a short preview. Drag to reorder project cards or sessions, and use the Projects shelf to move projects between Focus and On Deck.

Use **Hide from board** to clear a session from its project card while keeping it searchable and linked to its project. Drag it back from the Sessions sidebar or use Undo after hiding it. New activity can bring hidden sessions back to the board.

Project Finder opens with **⌘F**. The Sessions sidebar can search local conversations. Light, Dark, Eye Comfort and HKUL-inspired themes are available.

The screenshots show fictional projects, sessions and messages.

![AgentTempo dashboard in light mode](docs/images/AgentTempo-interface-light.png)

[Dark mode screenshot](docs/images/AgentTempo-interface-dark.png) · [High-resolution cover](docs/images/cover@2x.png)

## Install and launch

You need macOS, Node.js 22.15 or later, and a Codex runtime installed through Codex Desktop, ChatGPT Desktop, or the Codex CLI in a standard installation location.

```sh
git clone https://github.com/ChrisZhangWG/AgentTempo.git
cd AgentTempo
npm ci
npm run launch
```

The launcher starts the UI at [127.0.0.1:3000](http://127.0.0.1:3000/) and its adapter at port 4319, then opens Chrome. Run `npm run launch:background` to start the services without opening the browser.

## Local data and optional search

Board order, session links, read state, and recovery copies are stored under `~/Library/Application Support/AgentTempo/state/`. Session refresh and Messages search work locally. macOS banners are optional and silent.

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

# WordBridge

A word game with solo play and real-time matches for 2–8 players, finding words matching shared letter pairs.

## Quick Start

```bash
npm install
npm start
```

Then open **http://localhost:3000** in two browser tabs.

## How to Play

1. Choose **Solo**, or enter your name and create or join a room using its 6-character code.
2. Choose the time per word: 10, 20, 30 or 60 seconds (default 10). In a room, the host also configures word categories; players ready up before the host starts.
3. For each of 10 rounds, enter a word matching the displayed first and last letters (e.g., "about" for A...T) in the native text input.
4. Submit using **Submit Word** or Enter. In multiplayer, the first valid submission gets a +1 speed bonus.
5. The round recap shows your answer and score. In multiplayer it also shows the whole group's ranks, answers, points earned, and totals, and marks the longest valid answers. One alternate word appears at a time when available. After 10 rounds the highest multiplayer total wins; solo tracks a best score separately for each duration.

## Game Rules

- **Word validation**: Must exist in dictionary, exact S-L match
- **Invalid word**: 0 points for that round
- **Speed bonus**: First valid submission gets +1 point
- **Word categories**: Host can toggle noun/adjective/verb words, countries, US states and US cities
- **Dictionary**: Local lookup with supplemental vocabulary and demonyms such as `arab`. See [dictionary sources and rebuild instructions](dictionary/README.md).
- **Offensive terms**: Filtered out
- **Disconnection**: A transient disconnect reserves the seat during a short grace window; a permanent departure can forfeit the match

## Project Structure

```
├── server.js              # Node.js + Express + Socket.io server
├── game.js                # Client-side Socket.io logic
├── index.html             # Single-page app with screen state machine
├── style.css              # Responsive game and lobby styles
├── word_lookup.json       # Pre-computed word lookup
├── word_categories.json   # Word-to-category mapping
├── build_lookup.js        # Build script for dictionary data
├── tests/                 # Server, browser-UI and multi-client e2e suites
├── words_scowl70.txt      # Source dictionary (SCOWL 70)
├── package.json           # Dependencies
└── dictionary/            # Supplemental word sources and provenance
```

## Deployment

### Render (Recommended)

1. Create a free account at [render.com](https://render.com)
2. Connect your GitHub repository
3. Create a new **Web Service** — Render auto-detects `render.yaml`
4. Deploys automatically on push to `master`

Or use the [Render CLI](https://render.com/docs/cli):

```bash
npm install -g @render/cli
render login
render deploy
```

### Cloudflare Tunnel (Quick Alternative)

```bash
# Install cloudflared if needed
brew install cloudflared

# Run tunnel (temporary URL)
cloudflared tunnel --url http://localhost:3000
```

### Ngrok (Quick Alternative)

```bash
# Install ngrok if needed
brew install ngrok

# Run tunnel (requires account)
ngrok http 3000
```

### LocalTunnel (Quick Alternative)

```bash
npx localtunnel --port 3000
```

## Architecture

- **Server**: Express + Socket.io, manages game rooms for 2-8 players
- **Client**: Single-page app with screen-state machine (name → lobby → room lobby → game → results → game end)
- **Input**: Native text input supports mobile and hardware keyboards; on iOS, tap the input if the keyboard does not open automatically.
- **Sessions**: Per-tab resume token. A refresh or transient reconnect reclaims the same player/seat; grace expiry removes the player and reassigns the host. A second live tab sharing a token is rejected without kicking the incumbent
- **Dictionary**: Pre-computed S-L pair lookup
- **Categories**: Noun/adjective/verb, countries, US states, US cities — host-configurable
- **Timing**: Server-synchronized multiplayer timer; host selects 10, 20, 30 or 60 seconds per round. Solo has its own duration setting.
- **Profiles**: Player profiles with emoji avatars

## Tests

```bash
npm test              # server + browser UI + multiplayer e2e
npm run test:server   # node:test Socket.IO server suites
npm run test:ui       # local Chromium UI regressions
npm run test:e2e      # two-client browser lifecycle suites
```

Tests need Node >= 22 and a local Chromium/Chrome (`CHROME_PATH` if not auto-detected). They install nothing and make no external requests. Mobile viewport emulation in desktop Chromium is not a real mobile browser or OS keyboard test; see `tests/README.md`.

## Socket Events

See `AGENTS.md` for full socket event documentation.

## License

MIT — see [LICENSE](LICENSE)

# UI regression tests

Dependency-free Chromium checks serve the real frontend from a local static
server with a fake Socket.IO client. They do not install or download software
and block non-local browser requests.

## Run

Node >= 22 and a local Chromium/Chrome are required. From the repository root:

```sh
CHROME_PATH=/usr/bin/chromium npm run test:ui
```

Use `BROWSER_TMPDIR` or `TMPDIR` for browser profiles and `UI_SCREENSHOT_DIR`
for screenshots.

`tests/qa-mobile.js` is a separate, offline real-server QA helper requiring the
production runtime dependencies. It runs two rounds with 2, 4 and 8 actual
browser clients. See [the replay command](../README.md#optional-mobile-screenshot-qa).

## Coverage

- Native labelled text input, touch focus, selection, browser text insertion,
  hyphen, backspace and Enter; validation, input sanitization, 20-character
  cap, composition guard, timer lock and category-rejection retry.
- Offline solo scoring without a Socket.IO client, including the generated
   dictionary words `adrift`, `arab`, and `communication`; solo best, replay and end state.
- Server-driven round transitions, scoreboards, reconnection and partial entry
  preservation; full two-client lifecycle tests are in `tests/e2e/`.
- Critical-timer tile visibility, onset, shake, Comfort Mode, reduced motion
   and high contrast; all-player standings, rank ties and longest-word ties,
   score and position changes, alternate-word rotation/filtering and timer cleanup.
- Portrait, narrow, short, landscape and simulated visual viewport offsets,
  safe-area and reachability checks; compact landscape may scroll vertically.
- Dedicated compact regressions check notched landscape overlap, 320×280
  eight-player two- and three-digit own scores, and disconnect notice clipping.
- Long-name scoreboards, disconnect notices, the three-step keyboard-operable
  help carousel, lobby/help/results scrolling,
  conflict copy, blocked external requests and uncaught page exceptions.
- Real-server screenshots and fit/reachability checks for two rounds and
   results with 2, 4 and 8 players, including waiting states and complete
   standings; 20 wide characters in a keyboard-sized emulated viewport.

CDP text insertion and synthetic composition are browser-level simulations,
not an actual clipboard, mobile OS keyboard, Safari or iPhone verification.

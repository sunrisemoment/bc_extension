# BC Crash Lab

Chrome extension that reads the BC.Game crash page from one tab and opens the analysis UI in a separate full-page extension tab.

It does three things:

1. Collects the latest crash/hash from `https://bc.game/game/crash` with a silent content script plus a page bridge.
2. Rebuilds game history from the captured hash and salt.
3. Shows a two-column board with threshold streak counts, separate `<= 2x` and `> 2x` graphs, a trend board, and a `20 x 25` recent-values grid.

## Files

- `manifest.json`: Manifest V3 entrypoint.
- `src/background.js`: Opens the full-page GUI and coordinates refresh requests.
- `src/core.js`: JavaScript port of the hash/crash calculator.
- `src/page-bridge.js`: Hooks fetch, XHR, and WebSocket traffic on the BC.Game page.
- `src/content.js`: Silent collector for live hash/crash data on the BC.Game tab.
- `gui/index.html`: Full-page extension UI.
- `gui/app.js`: Renders the streak panel, charts, trend board, and recent grid.
- `gui/styles.css`: GUI layout and styling.
- `scripts/smoke-test.js`: Local calculator smoke test.

## Load in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder: `C:\Users\Administrator\Documents\bc_extension`.
5. Open `https://bc.game/game/crash` in one tab.
6. Click the extension icon to open the full-page GUI in another tab.

## Notes

- `Refresh Source` asks the open BC.Game crash tab for the latest data.
- `Use Live` copies the latest captured hash into the analysis field.
- If automatic capture misses the right hash, paste a known hash and click `Rebuild`.

## Smoke test

Run:

```powershell
node .\scripts\smoke-test.js
```

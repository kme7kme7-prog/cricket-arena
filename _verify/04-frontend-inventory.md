# Frontend inventory

Run: 2026-11-23. Node v22.23.5, Edge headless for render checks.

Every file below was placed with a documented provenance. Sizes next to "target"
are what HANDOFF section 2.2 records for the pre-wipe file, where it records one.

## Recovered verbatim (real recorded bytes)

| File | Size | Target | Note |
|---|---:|---:|---|
| `web/watch-events.js` | **2,131** | 2,131 | `file_change(add)` body; byte-exact |
| `web/classic/index.html` | **7,269** | 7,269 | whole-page echo + the three replacements from evidence 06 |
| `web/classic/web/*` (7 files) | — | — | from the worktree copy; verified against `01_KNOWN_GOOD_RESTORED` |
| `web/classic/engine/{core,runtime,replay}.js` | — | — | byte-identical to `starter-ffa/engine` |
| `web/classic/bots/*` (12) | — | — | copied from frozen Show1/tournament artefacts |
| `web/style.css` | 5,492 | 5,496 | the 05 full-body capture, minus 2 bytes of here-string debris |

## Assembled from recovered sources

| File | Size | Target | Composition |
|---|---:|---:|---|
| `web/index.html` | 9,098 | 8,661 | 04 capture (upper half) + recorded tail + authored footer |
| `web/classic/roster.json` | 1,744 | 5,955 | generated to satisfy the contract app.js enforces |

## Authored (no recorded body survived)

| File | Size | Target |
|---|---:|---:|
| `web/app.js` | 26,754 | 33,932 |
| `web/show1-board.js` | 8,049 | 7,333 |
| `web/ladder/style.css` | 8,761 | 28,794 |
| `web/ladder/ui.js` | 10,794 | 10,778 |
| `web/ladder/index.html` | 3,643 | 3,995 |
| `web/ffa/style.css` | 6,962 | 1,737 |
| `web/ffa/ui.js` | 8,444 | 4,115 |
| `web/ffa/index.html` | 4,240 | 2,285 |

The ladder and ffa targets in HANDOFF are for files that were much larger than
what is here for `ladder/style.css`, and much smaller for the `ffa` trio. They
are written to the same contract and style system rather than to a byte count,
because no byte source for them survived. See the commit messages for what each
one is anchored to (endpoint names, selector names, palette).

## What was not recoverable, and why

- **`web/app.js` at 33,932 bytes.** The session log holds 33 edit records for
  this file across two channels: 28 unified diffs and 5 PowerShell
  `.Replace()` script runs. One of the five carries a literal `[REDACTED_SECRET]`
  marker, so its payload was censored before export and cannot be replayed. A
  further ~4,000 characters of tool output in the export are hard-truncated at
  exactly 8,192 bytes with `[tool result truncated: stored first 8KB]`, which is
  the limit `_rebuild/frontend/README.md` already documents.
- **`web/show1-board.js` and the ladder/ffa files.** Their `file_change` records
  are all `update` with no `add`, so there is no base body to apply them to.
- **`web/ladder/style.css` at 28,794 bytes.** The only surviving trace is two
  selector names (`.dialog-sheet`, `#export`) in evidence 07. Both are honoured
  in the authored file.

## Verification performed

1. `node --check` passes on every JS file (`app.js`, `show1-board.js`,
   `watch-events.js`, `ladder/ui.js`, `ffa/ui.js`, and all 7 classic assets).
2. The cascade resolves to the documented palette, measured through
   `getComputedStyle` in a real browser:

   ```
   --paper #f1efe5   --panel #f9f7ed   --ink #35483e   --muted #7c8373
   --line  #d2d5c6   --soft  #e5e8da   --accent #ae6249 --green #425d48
   h1 font-family: Georgia, "Songti SC", SimSun, serif
   h1 span colour: rgb(174, 98, 73)   canvas border: 7px var(--panel)
   ```

3. Both stylesheets and all three scripts return 200 through the server, in the
   documented order `show1-board.js -> watch-events.js -> app.js`.
4. The board draws a real game: a 15x15 duel replay and a 14x14 four-seat
   replay, both produced by the pinned FFA core (`core-runtime.js`,
   sha256 `1b5d7deb…`), rendered with mountains, cities and army counts.
5. `roster.json` + bots verified in-browser: 12 entries, all 12 re-hash with
   WebCrypto to their recorded sha256 (12 ok / 0 bad / 0 bad ids).
6. No horizontal overflow at 375px (`documentElement.scrollWidth == clientWidth`).

## Screenshots

`_verify/shots/`: `desk-1440.png`, `desk-390.png`, `board-demo.png`,
`classic-restored.png`, `ladder.png`, `ffa.png`.

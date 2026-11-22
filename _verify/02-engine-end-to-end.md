# End-to-end engine verification

Run: 2026-11-23
Host: Windows, Node v22.23.5

Hashing the core only proves the bytes are unchanged. It does not prove the
engine still plays a game. This run closes that gap.

## What was run

A throwaway entry `entries/recovery-smoke/bot.js` (a ~1.2 KB legality probe:
find the largest owned cell, step onto an adjacent non-mountain, non-own
tile) was created, played one `practice` stage, then removed again. The
workspace manifest does not cover `entries/`, and `check-workspace.mjs`
re-verified PASS while the entry existed and again after removal.

    node tools/evaluate.mjs --entry recovery-smoke --stage practice

## Result

```json
{"stage":"practice","cap":600,"mode":"rotate","valid":4,"faults":0,
 "recovered":0,"points":5,"comparisons":12,"sole_wins":0,"ties":4,
 "source":"521c9e918bc55c14eba3d588c8a774c068376e2cb93b1e0249251cce08a7e04b"}
```

Exit code 0. What this demonstrates:

| Claim | Evidence |
|---|---|
| Engine spawns 4 independent bot workers | 4 games, all 4 seats populated |
| Seats rotate between games | `s11-r0`..`s11-r3` each put `current` in a different seat |
| 600-turn practice cap is honoured | every game reports `turns: 600` |
| Opponents load and act | `locust`, `blitz`, `fortress` all present, `faults: [0,0,0,0]` |
| Replays are produced and hashed | `replay_sha256` + `terminal_sha256` + `actions_sha256` per game |
| Rule identity is carried through | `core_sha256` = `1b5d7deb…`, `rules` = `ffa-standard-1.0.0` |
| Scoring works | `points: 5 / comparisons: 12`, `ties_or_shared: 4` |

All four games ended by `turn-limit` with the naive probe alive but never
taking a general - which is expected for a bot that only walks into adjacent
empty tiles and ignores priorities.

## Note on the draws

`ties: 4` here is not a rule defect. This probe is deliberately passive and
never concentrates force, so running out the clock is the correct outcome.
The published 600-turn practice cap is a quick self-check, not a strength
measurement; the challenge cap is 1,800.

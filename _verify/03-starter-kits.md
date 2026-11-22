# Starter kits: extraction and verification

Run: 2026-11-23
Host: Windows, Node v22.23.5, 7-Zip 24.09

HANDOFF section 5 step 2 asked for the three published starter kits to be
unpacked at the project root and their contents checked. Done, in that order.

## 1. Published ZIP integrity (before extraction)

All three still match HANDOFF section 3 byte-for-byte:

| ZIP | SHA-256 | Match |
|---|---|---|
| `_kits/starter-standard.zip` | `c83a644c3adcf2a967638a195c355423465aa6da994e5753feefe7d9594cf0f2` | yes |
| `_kits/starter.zip` | `090719ec912a33e7530f50e13d27ce3300dd589ee4badc7bf29b86924b327540` | yes |
| `_kits/starter-ffa.zip` | `c3221dd68457cac0e84f14676815e9c01af2603960b1314e6d9226b35159db3b` | yes |

Extraction was safe by construction: no destination directory existed, all
three archives are flat (no leading path component), longest entry path is
43 characters, and no archive contains explicit directory entries.

## 2. Extracted file counts

| Directory | Files | ZIP entries |
|---|---:|---:|
| `starter/` | 58 | 58 |
| `starter-standard/` | 57 | 57 |
| `starter-ffa/` | 31 | 31 |

## 3. `starter-ffa` - manifest and self-check

    cd starter-ffa && sha256sum engine/core-runtime.js
    1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f

`manifest.json` lists 22 file hashes. All 22 match on disk, 0 differ,
0 missing. `manifest.core_sha256` equals the pinned core.

Self-check:

    cd starter-ffa && node verify.mjs
    PASS F-01 public neutral fake; one army, edge, mountain, eliminated and malformed; exact frame equality
    PASS F-02 remote capture and city transfer invisible; visible city then static fog; both ABIs
    PASS chase, cycle, mutual, equal strength, 2/3/4 contested, inheritance, ranking, growth, eight-turn priority
    PASS source UTF-8 65536/65537, 24 positions x six and stable RNG by entrant
    exit 0

## 4. Three-way engine identity

The FFA engine exists in three places on this disk. All eight files are
byte-identical across all three, which closes the question of whether the
published kit, the recovery kit, and the author workspace drifted apart:

| File | starter-ffa/engine | _kits/cricket-ffa-final-1121-qa3/engine | workspace/engine/engine |
|---|---|---|---|
| API.md | `33ea0b5e45505257` | same | same |
| LICENSE-JAX.txt | `c616dbd4408af717` | same | same |
| bot-worker.js | `642c7fa7aee71ac2` | same | same |
| browser-worker.js | `3c559afc56b0fa92` | same | same |
| core-runtime.js | `1b5d7debef3ce563` | same | same |
| core.js | `31024a14cb1d9df1` | same | same |
| replay.js | `25980e5f81c3c4ca` | same | same |
| runtime.js | `41b4de25727470bd` | same | same |

## 5. Duel kits actually play

Both duel kits were run end-to-end on this machine.

    cd starter-standard && node train.js run
    expansion-blue  图 12010  蓝方 胜  170 回合  领地 58:0    兵力 96:0     137 ms
    expansion-red   图 12010  红方 胜  271 回合  领地 138:0   兵力 311:0    124 ms
    attack-blue     图 12011  蓝方 胜  323 回合  领地 184:0   兵力 525:0    159 ms
    attack-red      图 12011  红方 负  276 回合  领地 0:177   兵力 0:599    136 ms
    defense-blue    图 12012  蓝方 负  710 回合  领地 0:401   兵力 0:3511   368 ms
    defense-red     图 12012  红方 负  804 回合  领地 0:426   兵力 0:4596   379 ms
    记录第 1/32 批 · 1306 ms · d0e580ba3b5770fe7482bad0be6bd5d8c2f2c83f7dbebf238feac1960e19dad5
    exit 0

    cd starter && node train.js run
    (same six fixtures; supply differences show in army counts and in the
     defense-blue / defense-red turn counts: 725 / 753 instead of 710 / 804)
    exit 0

Both kits carry `practice_max_turns` and `competitive_max_turns` of **1800**
in `candidate-profile.json`, which matches the rule decision recorded in the
chat log ("回合上限 1,800") and the FFA `authoring-policy.json`
(`practice.cap 600`, `challenge.cap 1800`).

The 600-turn FFA practice cap is intentionally a quick smoke check, not a
strength measurement; that distinction is written into the policy file.

## 6. Cleanup

The `node train.js run` invocations wrote `.practice/` caches inside the two
duel kits. Those were removed file-by-file (never with a recursive delete)
and `.practice/` is now covered by `.gitignore`, together with the FFA
evaluations and iteration logs, because all of them are regenerable output.

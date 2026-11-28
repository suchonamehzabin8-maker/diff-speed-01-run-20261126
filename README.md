[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/suchonamehzabin8-maker/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/suchonamehzabin8-maker/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

# diff-speed — a faster drop-in for makefun-diff 1.0.0

`solve.js` returns make.fun's own patch of two texts, byte for byte what
makefun-diff 1.0.0 returns — same lines, same Myers search with the same
deletion-wins tie-break, same hunks — but much faster.

## Why it is faster

The reference builds one linked-list path object per (d, k) step of the Myers
search: millions of small allocations per case, and it compares lines as
strings. This entry instead:

- runs the search over flat `Int32Array` rows, one row per d, holding each
  diagonal's furthest old position (or -2 for a diagonal with no path) — no
  allocation at all in the inner loop;
- interns each case's lines to small integers once, so the search compares
  ints, not strings;
- rebuilds the script by walking the stored rows backwards with plain
  arithmetic — a snake's length is just the difference of two stored positions,
  so no line is ever compared twice.

The decisions at every step are the rule's, replayed exactly, so the script —
and the patch — is the reference's, byte for byte.

## Results (practice set, 4 cases of 21k–32k lines)

| | CPU time, whole set |
|---|---|
| makefun-diff 1.0.0 (house baseline) | ~1,260 ms |
| this entry | ~357 ms |

About 3.5× faster, with every case's answer byte-identical to the baseline's
(checked on the practice set and on 92 self-generated cases — 62 drawn by the
kit's own case generator plus 30 edge cases, including empty texts, no trailing
newline, `\r` in lines, identical texts, and huge common prefixes/suffixes).

## Files

- `solve.js` — the drop-in: `run({ old, new })` returns the patch as one JSON string.
- `main.ts` — the harness driver: reads `/input/cases.json`, answers each case
  with `run`, writes `/output/answers.json`.

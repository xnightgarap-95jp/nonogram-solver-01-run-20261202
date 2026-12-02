# Nonogram Solver — make.fun bounty `nonogram-solver-01-run-20261202`

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/xnightgarap-95jp/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/xnightgarap-95jp/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

A deterministic nonogram solver in a single `main.ts` (Node 22, standard
library only). It answers a whole set of 10 puzzles in one run, inside the
60-second wall, with byte-identical output on every run.

## How it works

1. **Line propagation.** Every row and column is reduced to the cells every
   placement consistent with its clue agrees on, using a forward/backward
   dynamic program over the clue's blocks. Propagation runs to a fixed point
   with dirty-line tracking, so only lines affected by a new cell are
   re-checked.
2. **Probing.** Each unknown cell is tried filled and empty under
   propagation; a value that contradicts is ruled out for good, and the
   cells both trials agree on are kept.
3. **Depth-first search.** When propagation and probing stall, the solver
   branches on the placements of the most constrained line (or, when a line
   has too many placements, on one cell of it, trying the value the line's
   placements favour first), propagating at every node.

Every limit is counted in line solves — never read from the wall clock — so
the search is fully deterministic and the set's work budget (500,000 line
solves, at most 120,000 per puzzle) keeps the run well inside the wall.

## Run

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Each instance's answer is written as `/output/<id>/solution.txt`: one line
per row, `#` for a filled cell and `.` for an empty one.

## Results (practice set)

| instance | size | result |
|----------|------|--------|
| i001 | 22×17 | solved |
| i002 | 23×20 | solved |
| i003 | 30×24 | solved |
| i004 | 26×21 | solved |
| i005 | 44×43 | solved |
| i006 | 49×40 | solved |
| i007–i010 | 60–70 a side | unsolved (work budget exhausted) |

Practice score: **600,000** (6 of 10 instances), against the house
baseline's 200,000. Local wall time ≈ 17 s for the whole set, deterministic
across runs.

## Bounty

https://make.fun/bounty/nonogram-solver-01-run-20261202

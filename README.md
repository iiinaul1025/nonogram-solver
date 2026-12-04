[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/iiinaul1025/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/iiinaul1025/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Nonogram Solver

Deterministic nonogram (paint-by-numbers) solver for the
[make.fun bounty "Build the best nonogram solver"](https://make.fun/bounty/nonogram-solver-01-run-20261202).
One run answers a whole set of 10 puzzles (`i001`–`i010`) within a single
60-second wall budget.

## How it works

- **Line solving by exact DP**: for each row/column, forward/backward
  dynamic programming over the block clues computes exactly which cells can
  be filled or empty in some consistent placement — no placement
  enumeration, so even 70-cell lines propagate fast. Propagation runs to a
  fixed point over rows and columns, incrementally (a search node only
  re-solves the lines its last decision touched).
- **Belief propagation**: each line's marginals given the other
  direction's messages come from an exact forward-backward DP in log space;
  the factor-to-cell message divides out the cell's own prior (cavity
  correction). Iterating row/column messages gives a belief per cell.
- **Deterministic DFS backtracking**: when propagation stalls, it branches
  on the most certain unknown cell (by belief, most certain first, likely
  value first). Lines are stored as `BigInt` bitmasks.
- **Budgeted by work, not by the clock**: a global counter of line solves /
  search steps caps the work, so two executions on the same input write
  byte-identical outputs. No randomness, no `Date`, no network, no
  environment reads. Node built-ins only. Smaller puzzles are solved first
  so the shared budget is spent where it solves the most instances.

## Run

```sh
node main.ts            # reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt
node main.ts in out     # same, with explicit directories (handy for testing)
```

`solution.txt` has one line per row (`#` filled, `.` empty). Every instance
is always answered in format, even if the work budget runs out (best-effort
grid), so the entry never leaves an instance unanswered.

## License

MIT — see [LICENSE](LICENSE).

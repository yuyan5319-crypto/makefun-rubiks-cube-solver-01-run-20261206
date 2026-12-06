# CUBE-X

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/yuyan5319-crypto/makefun-rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/yuyan5319-crypto/makefun-rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)


A from-scratch 3x3x3 Rubik's Cube solver: Herbert Kociemba's two-phase
algorithm, implemented by hand in a single `main.ts` (Node 22, erasable
TypeScript, no dependencies).

It reads each scrambled cube from `/input/<id>/cube.txt` and writes a
solution to `/output/<id>/solution.txt`. Phase 1 drives the cube into the
subgroup where all corners and edges are oriented and the middle slice is in
place; phase 2 solves inside that subgroup. All move tables and pruning
tables are built at run time by breadth-first search over pairs of
coordinates, and the search keeps the shortest solution it can find inside a
fixed, deterministic node budget — the same input always yields the same
output, with no clock and no randomness.

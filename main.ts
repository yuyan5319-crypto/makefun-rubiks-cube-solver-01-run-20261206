// CUBE-X: a from-scratch 3x3x3 Rubik's Cube solver, written by hand for
// make.fun's "Build the best Rubik's Cube solver" bounty (run 2026-12-06).
//
// Method: Herbert Kociemba's two-phase algorithm, implemented from the
// definitions, with every table built at run time by breadth-first search.
// A cube is a cubie state (8 corners with permutation + twist, 12 edges with
// permutation + flip). Phase 1 drives it into the subgroup G1 where every
// corner and edge is oriented and the four middle-slice edges sit in the
// slice; phase 2 solves inside G1. Both phases are depth-first searches
// guided by exact-distance pruning tables over pairs of coordinates, so the
// search only ever walks states that can still reach the goal in time.
//
// Coordinates and tables (all built at start-up, nothing shipped):
//   phase 1: corner twist (3^7 = 2187), edge flip (2^11 = 2048), the slice
//     coordinate (which 4 of the 12 edge slots hold slice edges, C(12,4)=495).
//     Pruning tables are the exact distances of the pairs (slice, twist),
//     (slice, flip) and (twist, flip); the heuristic is their maximum.
//   phase 2: corner permutation (8! = 40320), permutation of the 8 non-slice
//     edges (8!), permutation of the 4 slice edges (4! = 24). Pruning tables
//     are the exact distances of (corner perm, slice perm) and (edge perm,
//     slice perm); the heuristic is their maximum. Phase 2 is run as an
//     iterative-deepening search, so the first solution found for a phase-1
//     state is the shortest one for that state.
// Search: phase-1 prefixes are enumerated by increasing depth (up to 12) and
// every phase-1 state found is completed in phase 2 with a limit that
// tightens as the best solution improves, so the run keeps the shortest
// total it can find inside a fixed, deterministic node budget. The budget
// counts search nodes only, never wall time, so the same input always yields
// the same output byte for byte. The budget is shared across the set: each
// cube gets a base allowance plus whatever earlier cubes left unused (up to
// a cap), so a hard cube late in the set can use the slack an easy cube
// saved, while no cube ever gets less than its base allowance.
//
// Interface (per the bounty kit): reads /input/<id>/cube.txt (a 54-letter
// Kociemba facelet string, faces U R F D L B) for the ten instances
// i001..i010 and writes /output/<id>/solution.txt with space-separated moves
// (U R F D L B, each alone, with 2, or with '). Runs on Node 22, no network,
// no clock, no randomness, no environment reads for variation.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// ---------------------------------------------------------------------------
// Small combinatorics: binomial coefficients C[n][k] and factorials.
// ---------------------------------------------------------------------------
const C: number[][] = [];
for (let n = 0; n <= 12; n++) {
  C[n] = [];
  for (let k = 0; k <= 12; k++) {
    C[n][k] = k === 0 || k === n ? 1 : k > n ? 0 : C[n - 1][k - 1] + C[n - 1][k];
  }
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

// ---------------------------------------------------------------------------
// Cubie model. A state is cp[8], co[8], ep[12], eo[12]. The six face turns
// are permutations plus orientation deltas in "new[to] = old[from]" form:
// after a turn, the cubie now at slot `to` came from slot `from`, and its
// orientation grows by the delta listed for `to`.
// ---------------------------------------------------------------------------
interface MoveCube { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

const BASIC: MoveCube[] = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

interface CubeState { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

function solvedState(): CubeState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

// The 18 moves: move m = face * 3 + power, power 0 = quarter turn,
// 1 = half turn, 2 = counter-quarter turn. Each is the face turn composed
// with itself the right number of times.
function composeMove(face: number, power: number): MoveCube {
  let cp = [0, 1, 2, 3, 4, 5, 6, 7];
  let co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  let eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const b = BASIC[face];
  const times = power === 1 ? 2 : power === 2 ? 3 : 1;
  for (let k = 0; k < times; k++) {
    const ncp = new Array<number>(8);
    const nco = new Array<number>(8);
    const nep = new Array<number>(12);
    const neo = new Array<number>(12);
    for (let to = 0; to < 8; to++) {
      const from = b.cp[to];
      ncp[to] = cp[from];
      nco[to] = (co[from] + b.co[to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      const from = b.ep[to];
      nep[to] = ep[from];
      neo[to] = (eo[from] + b.eo[to]) % 2;
    }
    cp = ncp; co = nco; ep = nep; eo = neo;
  }
  return { cp, co, ep, eo };
}

const MOVES: MoveCube[] = [];
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) MOVES.push(composeMove(f, p));
}

function applyMove(s: CubeState, m: number): CubeState {
  const b = MOVES[m];
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = s.cp[from];
    co[to] = (s.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = s.ep[from];
    eo[to] = (s.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

function applyMoves(s: CubeState, moves: number[]): CubeState {
  let cur = s;
  for (const m of moves) cur = applyMove(cur, m);
  return cur;
}

function isSolved(s: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates. Twist reads the first seven corner orientations as a base-3
// number (the eighth is fixed by the twist sum); flip reads the first eleven
// edge orientations as a binary number; slice ranks the sorted positions of
// the four slice edges (FR, FL, BL, BR, edge numbers 8..11) among the twelve
// slots as a 4-combination. The solved slice coordinate is 494.
// ---------------------------------------------------------------------------
function getTwist(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

function getFlip(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}

function getSlice(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return C[pos[0]][1] + C[pos[1]][2] + C[pos[2]][3] + C[pos[3]][4];
}

// Factorial (Lehmer) index of a permutation of 0..n-1, and its inverse.
function permIndex(arr: number[]): number {
  let idx = 0;
  const n = arr.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}

function permFromIndex(idx: number, n: number): number[] {
  const pool: number[] = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    out[i] = pool.splice(q, 1)[0];
  }
  return out;
}

// Representative states: a state with the given coordinate and everything
// else solved, used to build the move tables by direct application.
function stateWithTwist(t: number): CubeState {
  const s = solvedState();
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    s.co[i] = t % 3;
    sum += s.co[i];
    t = (t / 3) | 0;
  }
  s.co[7] = (3 - (sum % 3)) % 3;
  return s;
}

function stateWithFlip(f: number): CubeState {
  const s = solvedState();
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    s.eo[i] = f % 2;
    sum += s.eo[i];
    f = (f / 2) | 0;
  }
  s.eo[11] = sum % 2;
  return s;
}

function stateWithSlice(slice: number): CubeState {
  const s = solvedState();
  const pos: number[] = [];
  let rem = slice;
  let k = 4;
  for (let n = 11; n >= 0 && k > 0; n--) {
    if (C[n][k] <= rem) {
      pos.push(n);
      rem -= C[n][k];
      k--;
    }
  }
  pos.reverse();
  let si = 0;
  let ni = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.indexOf(i) >= 0) s.ep[i] = 8 + si++;
    else s.ep[i] = ni++;
  }
  return s;
}

// ---------------------------------------------------------------------------
// Move tables: for each coordinate value and each of the 18 moves (phase 1)
// or the 10 phase-2 moves, the coordinate after the move.
// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2.
// ---------------------------------------------------------------------------
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const SLICE_SOLVED = 494;

function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const s = stateWithTwist(t);
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = getTwist(applyMove(s, m).co);
  }
  const flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const s = stateWithFlip(f);
    for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = getFlip(applyMove(s, m).eo);
  }
  const sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const st = stateWithSlice(s);
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = getSlice(applyMove(st, m).ep);
  }
  const cpMove = new Uint16Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    const s = solvedState();
    s.cp = permFromIndex(p, 8);
    for (let j = 0; j < 10; j++) cpMove[p * 10 + j] = permIndex(applyMove(s, P2[j]).cp);
  }
  const ep8Move = new Uint16Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    const s = solvedState();
    s.ep = [...permFromIndex(p, 8), 8, 9, 10, 11];
    for (let j = 0; j < 10; j++) ep8Move[p * 10 + j] = permIndex(applyMove(s, P2[j]).ep.slice(0, 8));
  }
  const spMove = new Uint8Array(24 * 10);
  for (let p = 0; p < 24; p++) {
    const s = solvedState();
    s.ep = [0, 1, 2, 3, 4, 5, 6, 7, ...permFromIndex(p, 4).map((x) => x + 8)];
    for (let j = 0; j < 10; j++) {
      spMove[p * 10 + j] = permIndex(applyMove(s, P2[j]).ep.slice(8).map((x) => x - 8));
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, ep8Move, spMove };
}

// ---------------------------------------------------------------------------
// Pruning tables: exact breadth-first distances over a pair of coordinates,
// from the solved pair. A table entry is the smallest number of moves that
// takes the pair to solved, so it lower-bounds the true distance.
// ---------------------------------------------------------------------------
function buildPruning(
  nA: number,
  nB: number,
  moveA: Uint16Array | Uint8Array,
  moveB: Uint16Array | Uint8Array,
  nMoves: number,
  startA: number,
  startB: number,
): Int8Array {
  const size = nA * nB;
  const table = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  const start = startA * nB + startB;
  table[start] = 0;
  queue[tail++] = start;
  let depth = 0;
  while (head < tail) {
    const levelEnd = tail;
    depth++;
    for (; head < levelEnd; head++) {
      const idx = queue[head];
      const a = (idx / nB) | 0;
      const b = idx % nB;
      const baseA = a * nMoves;
      const baseB = b * nMoves;
      for (let m = 0; m < nMoves; m++) {
        const next = moveA[baseA + m] * nB + moveB[baseB + m];
        if (table[next] < 0) {
          table[next] = depth;
          queue[tail++] = next;
        }
      }
    }
  }
  return table;
}

// Tables are built once, at start-up, before any cube is solved.
const MT = buildMoveTables();
const sliceTwistPrun = buildPruning(495, 2187, MT.sliceMove, MT.twistMove, 18, SLICE_SOLVED, 0);
const sliceFlipPrun = buildPruning(495, 2048, MT.sliceMove, MT.flipMove, 18, SLICE_SOLVED, 0);
const twistFlipPrun = buildPruning(2187, 2048, MT.twistMove, MT.flipMove, 18, 0, 0);
const cpSpPrun = buildPruning(40320, 24, MT.cpMove, MT.spMove, 10, 0, 0);
const ep8SpPrun = buildPruning(40320, 24, MT.ep8Move, MT.spMove, 10, 0, 0);

// Phase-1 heuristic: max of the three pair distances. Phase-2 heuristic:
// max of the two pair distances. Both are admissible lower bounds.
function h1(tw: number, fl: number, sl: number): number {
  const a = sliceTwistPrun[sl * 2187 + tw];
  const b = sliceFlipPrun[sl * 2048 + fl];
  const c = twistFlipPrun[tw * 2048 + fl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}

function h2(cp: number, e8: number, sp: number): number {
  const a = cpSpPrun[cp * 24 + sp];
  const b = ep8SpPrun[e8 * 24 + sp];
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// Facelet strings. Faces in Kociemba order U, R, F, D, L, B; each facelet
// holds the letter of the face its colour belongs to. Corners URF, UFL,
// ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR,
// FL, BL, BR. Each entry lists the facelet positions of one cubie, in the
// order its colours are named.
// ---------------------------------------------------------------------------
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function toFacelets(s: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + s.co[i]) % 3]] = CORNER_COLOR[s.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + s.eo[i]) % 2]] = EDGE_COLOR[s.ep[i]][n];
    }
  }
  return out.join('');
}

function fromFacelets(s: string): CubeState | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedState();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------------------
// Search. Budgets count nodes, never time, so the run is deterministic.
// ---------------------------------------------------------------------------
class BudgetOut extends Error {
  constructor() {
    super('node budget exhausted');
  }
}

const NODE_BUDGET = 6000000;
const MAX_CUBE_BUDGET = 12000000;
const FALLBACK_BUDGET = 3000000;
const PHASE1_MAX_DEPTH = 12;

let nodes = 0;
let nodeLimit = 0;
// Nodes an earlier cube left unused, carried to the next cube.
let pool = 0;

function tick(): void {
  nodes++;
  if (nodes > nodeLimit) throw new BudgetOut();
}

// A move may never follow a move of the same face, and never follow the
// first face of a commuting pair with its partner (no D after U, no L after
// R, no B after F): the partner order (D before U, L before R, B before F)
// reaches the same states, so forbidding one direction only removes
// duplicate sequences, never states. This cuts both search trees by about
// a fifth at every level.
const FORBID_AFTER = [3, 4, 5, -1, -1, -1];

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function solveCube(cube: CubeState): number[] | null {
  const tw0 = getTwist(cube.co);
  const fl0 = getFlip(cube.eo);
  const sl0 = getSlice(cube.ep);
  const lb1 = h1(tw0, fl0, sl0);
  let best: number[] | null = null;
  let bestLen = Infinity;
  const path1: number[] = [];
  const path2: number[] = [];

  // Depth-limited phase-2 search for a solution of exactly `depth` moves.
  function dfs2(cp: number, e8: number, sp: number, depth: number, lastFace: number): boolean {
    tick();
    if (depth === 0) return cp === 0 && e8 === 0 && sp === 0;
    if (h2(cp, e8, sp) > depth) return false;
    for (let j = 0; j < 10; j++) {
      const m = P2[j];
      const face = (m / 3) | 0;
      if (face === lastFace || face === FORBID_AFTER[lastFace]) continue;
      path2.push(m);
      if (dfs2(MT.cpMove[cp * 10 + j], MT.ep8Move[e8 * 10 + j], MT.spMove[sp * 10 + j], depth - 1, face)) {
        return true;
      }
      path2.pop();
    }
    return false;
  }

  // Shortest phase-2 solution of at most `limit` moves (iterative
  // deepening from the heuristic), or -1 when there is none.
  function solvePhase2(cp: number, e8: number, sp: number, limit: number): number {
    const h = h2(cp, e8, sp);
    if (h > limit) return -1;
    for (let d = h; d <= limit; d++) {
      path2.length = 0;
      if (dfs2(cp, e8, sp, d, -1)) return d;
    }
    return -1;
  }

  // Enumerate phase-1 prefixes of exactly `depth` moves. At every prefix
  // that lands in G1, complete it in phase 2 with a limit that only ever
  // accepts something shorter than the best solution so far.
  function dfs1(tw: number, fl: number, sl: number, depth: number, lastFace: number): void {
    tick();
    if (depth === 0) {
      if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
        const limit = best === null
          ? Math.min(12, 22 - path1.length)
          : Math.min(13, bestLen - 1 - path1.length);
        if (limit < 0) return;
        const c = applyMoves(cube, path1);
        const cp = permIndex(c.cp);
        const e8 = permIndex(c.ep.slice(0, 8));
        const sp = permIndex(c.ep.slice(8).map((x) => x - 8));
        const d2 = solvePhase2(cp, e8, sp, limit);
        if (d2 >= 0) {
          const total = path1.length + d2;
          if (total < bestLen) {
            bestLen = total;
            best = [...path1, ...path2];
          }
        }
      }
      return;
    }
    if (h1(tw, fl, sl) > depth) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === lastFace || face === FORBID_AFTER[lastFace]) continue;
      path1.push(m);
      dfs1(MT.twistMove[tw * 18 + m], MT.flipMove[fl * 18 + m], MT.sliceMove[sl * 18 + m], depth - 1, face);
      path1.pop();
    }
  }

  // This cube's allowance: the base budget plus the pool, capped so one
  // cube cannot eat the whole set's budget. Unused allowance returns to the
  // pool for the next cube; a cube that spends its whole allowance returns
  // nothing.
  const budget = Math.min(NODE_BUDGET + pool, MAX_CUBE_BUDGET);
  nodes = 0;
  nodeLimit = budget;
  try {
    for (let d1 = lb1; d1 <= PHASE1_MAX_DEPTH; d1++) {
      if (best !== null && d1 >= bestLen) break;
      dfs1(tw0, fl0, sl0, d1, -1);
    }
  } catch (e) {
    if (!(e instanceof BudgetOut)) throw e;
  }
  if (best === null) {
    // A fresh allowance for the last resort, on top of what was spent.
    nodeLimit = nodes + FALLBACK_BUDGET;
    best = emergencySolve(cube, lb1, path1, path2, solvePhase2);
  }
  pool = Math.max(0, budget - nodes);
  return best;
}

// Last resort, only when the main search spent its whole budget without a
// solution (not seen on any practice cube: the first solution normally
// arrives within a few hundred thousand nodes). Takes the first few G1
// states at increasing phase-1 depth and allows phase 2 up to 18 moves,
// which every G1 state admits. Gives up quietly rather than overrunning.
function emergencySolve(
  cube: CubeState,
  lb1: number,
  path1: number[],
  path2: number[],
  solvePhase2: (cp: number, e8: number, sp: number, limit: number) => number,
): number[] | null {
  // Runs inside the caller's node budget (extended by the fallback
  // allowance); it never resets the counter, so the pool accounting in
  // solveCube stays exact.
  let tried = 0;
  const MAX_TRIED = 40;
  try {
    for (let d1 = lb1; d1 <= PHASE1_MAX_DEPTH && tried < MAX_TRIED; d1++) {
      const found = findG1States(cube, d1, MAX_TRIED - tried);
      for (const prefix of found) {
        tried++;
        const c = applyMoves(cube, prefix);
        const cp = permIndex(c.cp);
        const e8 = permIndex(c.ep.slice(0, 8));
        const sp = permIndex(c.ep.slice(8).map((x) => x - 8));
        path1.length = 0;
        path1.push(...prefix);
        const d2 = solvePhase2(cp, e8, sp, 18);
        if (d2 >= 0) return [...path1, ...path2];
      }
    }
  } catch (e) {
    if (!(e instanceof BudgetOut)) throw e;
  }
  return null;
}

// Collects up to `cap` phase-1 prefixes of exactly `depth` moves that land
// in G1, in depth-first order.
function findG1States(cube: CubeState, depth: number, cap: number): number[][] {
  const out: number[][] = [];
  const path: number[] = [];
  const tw0 = getTwist(cube.co);
  const fl0 = getFlip(cube.eo);
  const sl0 = getSlice(cube.ep);
  function rec(tw: number, fl: number, sl: number, d: number, lastFace: number): void {
    tick();
    if (out.length >= cap) return;
    if (d === 0) {
      if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) out.push([...path]);
      return;
    }
    if (h1(tw, fl, sl) > d) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === lastFace || face === FORBID_AFTER[lastFace]) continue;
      path.push(m);
      rec(MT.twistMove[tw * 18 + m], MT.flipMove[fl * 18 + m], MT.sliceMove[sl * 18 + m], d - 1, face);
      path.pop();
      if (out.length >= cap) return;
    }
  }
  rec(tw0, fl0, sl0, depth, -1);
  return out;
}

// ---------------------------------------------------------------------------
// Driver: one run answers every instance in the input directory.
// ---------------------------------------------------------------------------
const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT).sort()) {
  const cube = fromFacelets(readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), moves === null ? '\n' : moves.map(moveName).join(' ') + '\n');
}

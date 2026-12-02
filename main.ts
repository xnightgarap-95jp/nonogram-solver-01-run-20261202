// Nonogram solver: exact line propagation, probing and depth-first search.
//
// One program answers a whole set of 10 puzzles in a single run. Each puzzle
// is solved by the same pipeline, in order:
//   1. line propagation to a fixed point: every row and column is reduced to
//      the cells every placement consistent with its clue agrees on;
//   2. probing: every unknown cell is tried both ways under propagation, and
//      a value that contradicts is ruled out for good;
//   3. depth-first search: branch on the placements of the most constrained
//      line (or, when a line has too many placements, on one cell of it),
//      propagating at every node.
// The search is deterministic: iteration orders are fixed, every limit is
// counted in line solves (never read from the wall clock), and no randomness
// is used anywhere, so two runs write byte-identical answers.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

type Clue = number[];

interface Puzzle {
  width: number;
  height: number;
  rows: Clue[];
  cols: Clue[];
}

/** Parse puzzle.txt: "<width> <height>", then one clue line a row, then one a column. */
function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): Clue => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width: width!,
    height: height!,
    rows: lines.slice(1, 1 + height!).map(clue),
    cols: lines.slice(1 + height!, 1 + height! + width!).map(clue),
  };
}

/**
 * Scratch buffers for one line analysis, reused across calls so the solver
 * does not allocate per line. Grown on demand to the longest line seen.
 */
interface LineWork {
  preF: Int32Array;
  preE: Int32Array;
  fwd: Uint8Array;
  bwd: Uint8Array;
  diff: Int32Array;
  canEmpty: Uint8Array;
  forced: Int8Array;
}

function lineWorkFor(maxLen: number, maxBlocks: number): LineWork {
  const w = maxLen + 1;
  return {
    preF: new Int32Array(w),
    preE: new Int32Array(w),
    fwd: new Uint8Array((maxBlocks + 1) * w),
    bwd: new Uint8Array((maxBlocks + 1) * w),
    diff: new Int32Array(w + 1),
    canEmpty: new Uint8Array(maxLen),
    forced: new Int8Array(maxLen),
  };
}

/**
 * Analyse one line against its clue: `forced[i]` becomes FILLED or EMPTY
 * when every placement consistent with the clue agrees on cell i, and stays
 * UNKNOWN otherwise. Returns false when no placement fits (contradiction).
 *
 * The analysis is a forward/backward dynamic program. fwd[j][i] says the
 * first j blocks fit inside cells [0, i); bwd[j][i] says blocks j.. fit
 * inside cells [i, L). A cell can be empty when some split of the blocks
 * leaves it out, and filled when some block covers it with a fitting prefix
 * before it and a fitting suffix after it.
 */
function analyzeLine(cells: Int8Array, clue: Clue, ws: LineWork): boolean {
  const L = cells.length;
  const k = clue.length;
  const W = L + 1;
  const { preF, preE, fwd, bwd, diff, canEmpty, forced } = ws;
  for (let i = 0; i < L; i++) {
    preF[i + 1] = preF[i] + (cells[i] === FILLED ? 1 : 0);
    preE[i + 1] = preE[i] + (cells[i] === EMPTY ? 1 : 0);
  }
  const noFilled = (a: number, b: number): boolean => preF[b] - preF[a] === 0;
  const noEmpty = (a: number, b: number): boolean => preE[b] - preE[a] === 0;
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  // Boundary entries the recurrences below never write but do read: no block
  // fits in an empty prefix, and no remaining block fits in an empty suffix.
  // They must be reset on every call: the workspace is reused across lines
  // of different lengths, so a stale 1 from an earlier line would corrupt
  // the next line's deductions.
  for (let j = 1; j <= k; j++) fwd[j * W] = 0;
  for (let j = 0; j < k; j++) bwd[j * W + L] = 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W;
    const prev = (j - 1) * W;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && cells[i - 1] !== FILLED;
      if (!ok) {
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          ok = j === 1 ? fwd[s] === 1 : s >= 1 && cells[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W + L] !== 1) return false;
  for (let i = 0; i <= L; i++) bwd[k * W + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W;
    const next = (j + 1) * W;
    for (let i = L - 1; i >= 0; i--) {
      let ok = cells[i] !== FILLED && bwd[base + i + 1] === 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          ok = j === k - 1 ? bwd[k * W + e] === 1 : e < L && cells[e] !== FILLED && bwd[next + e + 1] === 1;
        }
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  for (let c = 0; c < L; c++) {
    canEmpty[c] = 0;
    if (cells[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W + c] === 1 && bwd[j * W + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  diff.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && cells[s - 1] !== FILLED && fwd[j * W + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W + e] === 1 : e < L && cells[e] !== FILLED && bwd[(j + 1) * W + e + 1] === 1;
      if (!right) continue;
      diff[s]++;
      diff[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += diff[c];
    const canFill = run > 0;
    const canBeEmpty = canEmpty[c] === 1;
    if (!canFill && !canBeEmpty) return false;
    forced[c] = canFill && canBeEmpty ? UNKNOWN : canFill ? FILLED : EMPTY;
  }
  return true;
}

type Status = 'solved' | 'stuck' | 'contradiction' | 'budget';

interface SolverState {
  p: Puzzle;
  g: Int8Array;
  work: number;
  budget: number;
  ws: LineWork;
  colBuf: Int8Array;
}

function makeState(p: Puzzle, budget: number): SolverState {
  const maxLen = Math.max(p.width, p.height);
  let maxBlocks = 0;
  for (const c of [...p.rows, ...p.cols]) maxBlocks = Math.max(maxBlocks, c.length);
  return {
    p,
    g: new Int8Array(p.width * p.height),
    work: 0,
    budget,
    ws: lineWorkFor(maxLen, maxBlocks),
    colBuf: new Int8Array(p.height),
  };
}

function unknownCount(s: SolverState): number {
  let n = 0;
  for (let i = 0; i < s.g.length; i++) if (s.g[i] === UNKNOWN) n++;
  return n;
}

function verifyGrid(p: Puzzle, g: Int8Array): boolean {
  const lineClue = (cells: Int8Array): Clue => {
    const out: Clue = [];
    let run = 0;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i] === FILLED) run++;
      else if (run > 0) {
        out.push(run);
        run = 0;
      }
    }
    if (run > 0) out.push(run);
    return out;
  };
  const same = (a: Clue, b: Clue): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < p.height; y++) {
    if (!same(lineClue(g.subarray(y * p.width, (y + 1) * p.width)), p.rows[y]!)) return false;
  }
  const col = new Int8Array(p.height);
  for (let x = 0; x < p.width; x++) {
    for (let y = 0; y < p.height; y++) col[y] = g[y * p.width + x]!;
    if (!same(lineClue(col), p.cols[x]!)) return false;
  }
  return true;
}

/**
 * Propagate line deductions to a fixed point. `rowDirty` / `colDirty` mark
 * the lines to (re)check; every line that changes marks the crossing lines
 * dirty. One analysed line costs one unit of work; hitting the budget stops
 * with status 'budget' and leaves a sound partial grid behind.
 */
function propagate(s: SolverState, rowDirty: Uint8Array, colDirty: Uint8Array): Status {
  const { p, g, ws } = s;
  const W = p.width;
  const H = p.height;
  for (;;) {
    let anyDirty = false;
    for (let y = 0; y < H; y++) {
      if (rowDirty[y] === 0) continue;
      rowDirty[y] = 0;
      anyDirty = true;
      const row = g.subarray(y * W, (y + 1) * W);
      let hasUnknown = false;
      for (let x = 0; x < W; x++) if (row[x] === UNKNOWN) { hasUnknown = true; break; }
      if (!hasUnknown) continue;
      if (++s.work > s.budget) return 'budget';
      if (!analyzeLine(row, p.rows[y]!, ws)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (ws.forced[x] !== UNKNOWN && ws.forced[x] !== row[x]) {
          row[x] = ws.forced[x]!;
          colDirty[x] = 1;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (colDirty[x] === 0) continue;
      colDirty[x] = 0;
      anyDirty = true;
      const col = s.colBuf;
      let hasUnknown = false;
      for (let y = 0; y < H; y++) {
        col[y] = g[y * W + x]!;
        if (col[y] === UNKNOWN) hasUnknown = true;
      }
      if (!hasUnknown) continue;
      if (++s.work > s.budget) return 'budget';
      if (!analyzeLine(col, p.cols[x]!, ws)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (ws.forced[y] !== UNKNOWN && ws.forced[y] !== col[y]) {
          g[y * W + x] = ws.forced[y]!;
          rowDirty[y] = 1;
        }
      }
    }
    if (!anyDirty) break;
    let stillDirty = false;
    for (let y = 0; y < H; y++) if (rowDirty[y] === 1) { stillDirty = true; break; }
    if (!stillDirty) for (let x = 0; x < W; x++) if (colDirty[x] === 1) { stillDirty = true; break; }
    if (!stillDirty) break;
  }
  if (unknownCount(s) === 0) return verifyGrid(p, g) ? 'solved' : 'contradiction';
  return 'stuck';
}

function allDirty(s: SolverState): [Uint8Array, Uint8Array] {
  return [new Uint8Array(s.p.height).fill(1), new Uint8Array(s.p.width).fill(1)];
}

function singleDirty(s: SolverState, cell: number): [Uint8Array, Uint8Array] {
  const rd = new Uint8Array(s.p.height);
  const cd = new Uint8Array(s.p.width);
  rd[(cell / s.p.width) | 0] = 1;
  cd[cell % s.p.width] = 1;
  return [rd, cd];
}

/**
 * One probe trial: set `cell` to `value` on a copy of the grid and propagate.
 * The trial shares the caller's work budget, so a trial that runs out of
 * budget is inconclusive rather than a proof of anything.
 */
function trial(s: SolverState, cell: number, value: number): { status: Status; g: Int8Array } {
  const g = s.g.slice();
  g[cell] = value;
  const t: SolverState = { ...s, g, work: s.work };
  const [rd, cd] = singleDirty(s, cell);
  const status = propagate(t, rd, cd);
  s.work = t.work;
  return { status, g };
}

/**
 * Probing: for each unknown cell, try it filled and empty under propagation.
 * A value that contradicts is ruled out and the other one is set; when both
 * trials stall, the cells they agree on are set. Repeats while a pass moves
 * anything. Returns the propagation status of the (possibly solved) grid.
 */
function probe(s: SolverState): Status {
  for (;;) {
    let moved = false;
    for (let cell = 0; cell < s.g.length; cell++) {
      if (s.g[cell] !== UNKNOWN) continue;
      if (s.work >= s.budget) return 'budget';
      const a = trial(s, cell, FILLED);
      if (a.status === 'solved') {
        s.g.set(a.g);
        return 'solved';
      }
      const b = trial(s, cell, EMPTY);
      if (b.status === 'solved') {
        s.g.set(b.g);
        return 'solved';
      }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'contradiction' || b.status === 'contradiction') {
        const good = a.status === 'contradiction' ? b : a;
        s.g.set(good.g);
        if (unknownCount(s) === 0) return verifyGrid(s.p, s.g) ? 'solved' : 'contradiction';
        moved = true;
        continue;
      }
      if (a.status === 'stuck' && b.status === 'stuck') {
        let changed = false;
        for (let i = 0; i < s.g.length; i++) {
          if (s.g[i] === UNKNOWN && a.g[i] !== UNKNOWN && a.g[i] === b.g[i]) {
            s.g[i] = a.g[i]!;
            changed = true;
          }
        }
        if (changed) {
          const [rd, cd] = allDirty(s);
          const st = propagate(s, rd, cd);
          if (st !== 'stuck') return st;
          moved = true;
        }
      }
    }
    if (!moved) return 'stuck';
  }
}

/**
 * Enumerate the placements of one line that fit its known cells, up to
 * `cap` of them. A placement is a filled-mask: 1 where a block covers the
 * cell. Returns the masks found and whether the enumeration hit the cap.
 */
function placementsOf(cells: Int8Array, clue: Clue, cap: number): { masks: Uint8Array[]; capped: boolean } {
  const L = cells.length;
  const k = clue.length;
  const masks: Uint8Array[] = [];
  let capped = false;
  const cur = new Uint8Array(L);
  const place = (j: number, pos: number): void => {
    if (capped) return;
    if (j === k) {
      for (let i = pos; i < L; i++) if (cells[i] === FILLED) return;
      masks.push(cur.slice());
      if (masks.length >= cap) capped = true;
      return;
    }
    const len = clue[j]!;
    let rest = 0;
    for (let t = j + 1; t < k; t++) rest += clue[t]! + 1;
    for (let s = pos; s + len + rest <= L; s++) {
      let ok = true;
      for (let i = pos; i < s; i++) if (cells[i] === FILLED) { ok = false; break; }
      if (!ok) break;
      for (let i = s; i < s + len; i++) if (cells[i] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      if (j < k - 1 && cells[s + len] === FILLED) continue;
      for (let i = s; i < s + len; i++) cur[i] = 1;
      place(j + 1, s + len + 1);
      for (let i = s; i < s + len; i++) cur[i] = 0;
      if (capped) return;
    }
  };
  place(0, 0);
  return { masks, capped };
}

/** Read one line's cells out of the grid into a scratch buffer. */
function readLine(s: SolverState, isRow: boolean, index: number, buf: Int8Array): Int8Array {
  const { p, g } = s;
  if (isRow) {
    const row = g.subarray(index * p.width, (index + 1) * p.width);
    buf.set(row);
    return buf.subarray(0, p.width);
  }
  for (let y = 0; y < p.height; y++) buf[y] = g[y * p.width + index]!;
  return buf.subarray(0, p.height);
}

/** Write a placement mask back onto one line: block cells filled, the rest empty. */
function applyPlacement(s: SolverState, isRow: boolean, index: number, mask: Uint8Array): void {
  const { p, g } = s;
  if (isRow) {
    for (let x = 0; x < p.width; x++) g[index * p.width + x] = mask[x] === 1 ? FILLED : EMPTY;
  } else {
    for (let y = 0; y < p.height; y++) g[y * p.width + index] = mask[y] === 1 ? FILLED : EMPTY;
  }
}

const PLACEMENT_CAP = 24;

/**
 * Depth-first search. At each node the grid is propagated; when it stalls,
 * branch on the placements of the line with the fewest of them (at most
 * PLACEMENT_CAP), or on a single cell of the line with the fewest unknowns
 * when every line has too many placements. Values are tried filled-first
 * when the cell is filled in the majority of the line's sampled placements,
 * empty-first otherwise, so the first branch is usually the right one.
 * Returns true when a solution was found (left in s.g).
 */
function search(s: SolverState): boolean {
  const [rd, cd] = allDirty(s);
  const st = propagate(s, rd, cd);
  if (st === 'solved') return true;
  if (st !== 'stuck') return false;
  const { p } = s;
  const buf = new Int8Array(Math.max(p.width, p.height));
  let bestIsRow = true;
  let bestIndex = -1;
  let bestMasks: Uint8Array[] | null = null;
  let bestUnknowns = Infinity;
  let bestCell = -1;
  for (let y = 0; y < p.height; y++) {
    const line = readLine(s, true, y, buf);
    let n = 0;
    for (let i = 0; i < line.length; i++) if (line[i] === UNKNOWN) n++;
    if (n === 0) continue;
    if (n < bestUnknowns) {
      bestUnknowns = n;
      bestIsRow = true;
      bestIndex = y;
      bestCell = y * p.width + line.indexOf(UNKNOWN);
    }
    if (bestMasks === null || n <= 8) {
      const { masks, capped } = placementsOf(line, p.rows[y]!, PLACEMENT_CAP);
      if (!capped && (bestMasks === null || masks.length < bestMasks.length)) {
        bestIsRow = true;
        bestIndex = y;
        bestMasks = masks;
      }
    }
  }
  for (let x = 0; x < p.width; x++) {
    const line = readLine(s, false, x, buf);
    let n = 0;
    for (let i = 0; i < line.length; i++) if (line[i] === UNKNOWN) n++;
    if (n === 0) continue;
    if (n < bestUnknowns) {
      bestUnknowns = n;
      bestIsRow = false;
      bestIndex = x;
      bestCell = line.indexOf(UNKNOWN) * p.width + x;
    }
    if (bestMasks === null || n <= 8) {
      const { masks, capped } = placementsOf(line, p.cols[x]!, PLACEMENT_CAP);
      if (!capped && (bestMasks === null || masks.length < bestMasks.length)) {
        bestIsRow = false;
        bestIndex = x;
        bestMasks = masks;
      }
    }
  }
  if (bestIndex < 0) return false;
  if (bestMasks !== null && bestMasks.length > 1) {
    for (const mask of bestMasks) {
      if (s.work >= s.budget) return false;
      const g = s.g.slice();
      const child: SolverState = { ...s, g };
      applyPlacement(child, bestIsRow, bestIndex, mask);
      if (search(child)) {
        s.g.set(child.g);
        return true;
      }
      s.work = child.work;
    }
    return false;
  }
  const cell = bestCell;
  const line = readLine(s, bestIsRow, bestIndex, buf);
  const clue = bestIsRow ? p.rows[bestIndex]! : p.cols[bestIndex]!;
  const { masks } = placementsOf(line, clue, 200);
  const pos = bestIsRow ? cell % p.width : (cell / p.width) | 0;
  let filled = 0;
  for (const m of masks) if (m[pos] === 1) filled++;
  const order = masks.length > 0 && filled * 2 >= masks.length ? [FILLED, EMPTY] : [EMPTY, FILLED];
  for (const v of order) {
    if (s.work >= s.budget) return false;
    const g = s.g.slice();
    g[cell] = v;
    const child: SolverState = { ...s, g };
    const [crd, ccd] = singleDirty(s, cell);
    const st2 = propagate(child, crd, ccd);
    if (st2 === 'solved') {
      s.g.set(child.g);
      s.work = child.work;
      return true;
    }
    if (st2 === 'stuck' && search(child)) {
      s.g.set(child.g);
      s.work = child.work;
      return true;
    }
    s.work = child.work;
  }
  return false;
}

/**
 * Solve one puzzle. The work budget scales with the puzzle's size so the
 * whole set stays inside the 60-second wall by work, not by the clock, and
 * is capped per puzzle and per set.
 */
let globalWorkLeft = 500000;

function solvePuzzle(p: Puzzle): { grid: Int8Array; work: number } {
  const cells = p.width * p.height;
  const budget = Math.max(0, Math.min(3000 + 60 * cells, 120000, globalWorkLeft));
  const s = makeState(p, budget);
  const [rd, cd] = allDirty(s);
  let st = propagate(s, rd, cd);
  if (st === 'stuck') st = probe(s);
  if (st === 'stuck') search(s);
  globalWorkLeft -= s.work;
  return { grid: s.g, work: s.work };
}

function gridText(p: Puzzle, g: Int8Array): string {
  const rows: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let line = '';
    for (let x = 0; x < p.width; x++) line += g[y * p.width + x] === FILLED ? '#' : '.';
    rows.push(line);
  }
  return rows.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const { grid } = solvePuzzle(puzzle);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}

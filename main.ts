// main.ts — Deterministic nonogram solver.
// Entry for make.fun bounty nonogram-solver-01-run-20261202.
// Node 22+ (plain JavaScript, erasable-syntax only), builtins only.
// No network, no clock, no randomness, no environment reads:
// the same input always produces byte-identical output.
// Usage: node /bot/main.ts [/input] [/output] [--propagate-only]
import * as fs from "node:fs";
import * as path from "node:path";

// ---------------------------------------------------------------------------
// Work budget (deterministic: counts line solves / search steps, never time).
// ---------------------------------------------------------------------------
let work = 0;
let workCap = 60000;
let exhausted = false;

// ---------------------------------------------------------------------------
// Puzzle parsing. puzzle.txt holds width and height, then the block lengths
// of every row top to bottom, then every column left to right. The exact
// text layout is not spelled out, so several layouts are tried in order
// and the first one that validates exactly is used.
// ---------------------------------------------------------------------------
function intsOf(line) {
  const t = line.trim();
  if (t === "") return [];
  const parts = t.split(/[\s,;]+/).filter((s) => s !== "");
  const out = [];
  for (const p of parts) {
    if (!/^-?\d+$/.test(p)) return null;
    out.push(parseInt(p, 10));
  }
  return out;
}

function readHeader(body) {
  // Returns { W, H, idx } or null. Header is "W H" on one line, or W and H
  // on two lines.
  if (!body.length) return null;
  const first = intsOf(body[0]);
  if (first === null) return null;
  if (first.length === 2) return { W: first[0], H: first[1], idx: 1 };
  if (first.length === 1 && body.length > 1) {
    const second = intsOf(body[1]);
    if (second !== null && second.length === 1) {
      return { W: first[0], H: second[0], idx: 2 };
    }
  }
  return null;
}

function clueOf(line, dimLen) {
  // One clue line: space/comma separated ints, "" or "0" means no blocks.
  const t = intsOf(line);
  if (t === null) return null;
  if (t.length === 0) return [];
  if (t.length === 1 && t[0] === 0) return [];
  for (const v of t) if (v <= 0) return null;
  let sum = 0;
  for (const v of t) sum += v;
  if (sum + (t.length - 1) > dimLen) return null;
  return t;
}

function parsePrimary(body, skipBlankSep) {
  const h = readHeader(body);
  if (!h || h.W <= 0 || h.H <= 0 || h.W > 200 || h.H > 200) return null;
  const { W, H } = h;
  let idx = h.idx;
  if (body.length < idx + H + W) return null;
  const rowLines = body.slice(idx, idx + H);
  let cidx = idx + H;
  if (skipBlankSep) {
    while (cidx < body.length && body[cidx].trim() === "") cidx++;
  }
  if (body.length < cidx + W) return null;
  const colLines = body.slice(cidx, cidx + W);
  // No unexplained non-blank lines may remain.
  for (let i = cidx + W; i < body.length; i++) {
    if (body[i].trim() !== "") return null;
  }
  const rowClues = [];
  for (const ln of rowLines) {
    const c = clueOf(ln, W);
    if (c === null) return null;
    rowClues.push(c);
  }
  const colClues = [];
  for (const ln of colLines) {
    const c = clueOf(ln, H);
    if (c === null) return null;
    colClues.push(c);
  }
  return { W, H, rowClues, colClues };
}

function parseCounts(body) {
  // Fallback layout: header, then one integer per line, each clue group
  // prefixed by its count: <count> <v1> <v2> ... for H rows then W columns.
  const h = readHeader(body);
  if (!h || h.W <= 0 || h.H <= 0 || h.W > 200 || h.H > 200) return null;
  const { W, H } = h;
  const ints = [];
  for (let i = h.idx; i < body.length; i++) {
    const t = intsOf(body[i]);
    if (t === null) return null;
    for (const v of t) ints.push(v);
  }
  let pos = 0;
  const dims = [];
  for (let r = 0; r < H; r++) dims.push(W);
  for (let c = 0; c < W; c++) dims.push(H);
  const clues = [];
  for (let g = 0; g < dims.length; g++) {
    if (pos >= ints.length) return null;
    const m = ints[pos++];
    if (m < 0) return null;
    if (m === 0) {
      clues.push([]);
      continue;
    }
    if (pos + m > ints.length) return null;
    const cl = ints.slice(pos, pos + m);
    pos += m;
    for (const v of cl) if (v <= 0) return null;
    let sum = 0;
    for (const v of cl) sum += v;
    if (sum + (cl.length - 1) > dims[g]) return null;
    clues.push(cl);
  }
  if (pos !== ints.length) return null;
  return { W, H, rowClues: clues.slice(0, H), colClues: clues.slice(H) };
}

function parsePuzzle(text) {
  const raw = text.split(/\r?\n/);
  while (raw.length && raw[raw.length - 1].trim() === "") raw.pop();
  let start = 0;
  while (start < raw.length && raw[start].trim() === "") start++;
  const body = raw.slice(start);
  return (
    parsePrimary(body, false) ||
    parsePrimary(body, true) ||
    parseCounts(body)
  );
}

// ---------------------------------------------------------------------------
// Line solving by exact DP (no placement enumeration).
// cell[i]: 0 unknown, 1 filled, 2 empty. Returns { ok, forced } where
// forced[i] is 0 unknown / 1 filled / 2 empty, or { ok:false } on
// contradiction. fwd/bwd are "open" tables: fwd[b][i] = first b blocks fit
// inside cells [0..i); bwd[b][i] = blocks b.. fit inside cells [i..n).
// ---------------------------------------------------------------------------
function solveLine(n, clues, cell) {
  work++;
  if (work > workCap) {
    exhausted = true;
    return null;
  }
  const k = clues.length;
  const filled = new Uint8Array(n);
  const emptyK = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    filled[i] = cell[i] === 1 ? 1 : 0;
    emptyK[i] = cell[i] === 2 ? 1 : 0;
  }
  const pf = new Int32Array(n + 1);
  const pe = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    pf[i + 1] = pf[i] + filled[i];
    pe[i + 1] = pe[i] + emptyK[i];
  }
  const blockFits = (b, s) => {
    const L = clues[b];
    return s + L <= n && pe[s + L] - pe[s] === 0;
  };
  const W2 = n + 1;
  const fwd = new Uint8Array((k + 1) * W2);
  const bwd = new Uint8Array((k + 1) * W2);
  fwd[0] = 1;
  for (let i = 1; i <= n; i++) fwd[i] = fwd[i - 1] && !filled[i - 1] ? 1 : 0;
  for (let b = 1; b <= k; b++) {
    const L = clues[b - 1];
    const base = b * W2;
    const prev = (b - 1) * W2;
    for (let i = 1; i <= n; i++) {
      let v = 0;
      if (fwd[base + i - 1] && !filled[i - 1]) v = 1;
      else if (i >= L) {
        const s = i - L;
        if (blockFits(b - 1, s)) {
          if (s === 0) {
            if (b === 1) v = 1;
          } else if (fwd[prev + s - 1] && !filled[s - 1]) v = 1;
        }
      }
      fwd[base + i] = v;
    }
  }
  bwd[k * W2 + n] = 1;
  for (let i = n - 1; i >= 0; i--) {
    bwd[k * W2 + i] = bwd[k * W2 + i + 1] && !filled[i] ? 1 : 0;
  }
  for (let b = k - 1; b >= 0; b--) {
    const L = clues[b];
    const base = b * W2;
    const next = (b + 1) * W2;
    for (let i = n - 1; i >= 0; i--) {
      let v = 0;
      if (bwd[base + i + 1] && !filled[i]) v = 1;
      else if (i + L <= n && blockFits(b, i)) {
        if (i + L === n) {
          if (b === k - 1) v = 1;
        } else if (bwd[next + i + L + 1] && !filled[i + L]) v = 1;
      }
      bwd[base + i] = v;
    }
  }
  if (!fwd[k * W2 + n]) return { ok: false };
  // Cells that can be filled: any valid placement of some block covering them.
  const diff = new Int32Array(n + 1);
  for (let b = 0; b < k; b++) {
    const L = clues[b];
    for (let s = 0; s + L <= n; s++) {
      if (!blockFits(b, s)) continue;
      let pre;
      if (s === 0) pre = b === 0;
      else pre = fwd[b * W2 + s - 1] && !filled[s - 1];
      if (!pre) continue;
      let suf;
      if (s + L === n) suf = b === k - 1;
      else suf = bwd[(b + 1) * W2 + s + L + 1] && !filled[s + L];
      if (!suf) continue;
      diff[s]++;
      diff[s + L]--;
    }
  }
  const forced = new Uint8Array(n);
  let run = 0;
  for (let c = 0; c < n; c++) {
    run += diff[c];
    const fp = run > 0;
    let ep = false;
    if (!filled[c]) {
      for (let b = 0; b <= k; b++) {
        if (fwd[b * W2 + c] && bwd[b * W2 + c + 1]) {
          ep = true;
          break;
        }
      }
    }
    if (fp && !ep) forced[c] = 1;
    else if (ep && !fp) forced[c] = 2;
    else if (!fp && !ep) return { ok: false };
    else forced[c] = cell[c];
  }
  return { ok: true, forced };
}

// ---------------------------------------------------------------------------
// Placement enumeration for one line (used only for branching).
// Returns { count, placements } with count capped at cap+1.
// ---------------------------------------------------------------------------
// Cheap check for a fully-known line: its filled runs must equal the
// clues exactly. propagate() skips re-solving complete lines, so without
// this a guessed cell that completes a line would never be re-checked and
// the search could "solve" a grid that violates its clues.
function lineValid(n, clues, cell) {
  let b = 0;
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (cell[i] === 1) run++;
    else if (run) {
      if (b >= clues.length || clues[b] !== run) return false;
      b++;
      run = 0;
    }
  }
  if (run) {
    if (b >= clues.length || clues[b] !== run) return false;
    b++;
  }
  return b === clues.length;
}

function newState(H, W) {
  return {
    H,
    W,
    rowF: new Array(H).fill(0n),
    rowE: new Array(H).fill(0n),
    colF: new Array(W).fill(0n),
    colE: new Array(W).fill(0n),
    allRow: (1n << BigInt(W)) - 1n,
    allCol: (1n << BigInt(H)) - 1n,
  };
}
function cloneState(st) {
  return {
    H: st.H,
    W: st.W,
    rowF: st.rowF.slice(),
    rowE: st.rowE.slice(),
    colF: st.colF.slice(),
    colE: st.colE.slice(),
    allRow: st.allRow,
    allCol: st.allCol,
  };
}
function rowCells(st, r) {
  const cell = new Uint8Array(st.W);
  for (let c = 0; c < st.W; c++) {
    const bit = 1n << BigInt(c);
    if (st.rowF[r] & bit) cell[c] = 1;
    else if (st.rowE[r] & bit) cell[c] = 2;
  }
  return cell;
}
function colCells(st, c) {
  const cell = new Uint8Array(st.H);
  for (let r = 0; r < st.H; r++) {
    const bit = 1n << BigInt(r);
    if (st.colF[c] & bit) cell[r] = 1;
    else if (st.colE[c] & bit) cell[r] = 2;
  }
  return cell;
}
// Set one cell. Returns 1 if it changed a mask, 0 if already known,
// -1 on contradiction.
function setCell(st, r, c, val) {
  const rbit = 1n << BigInt(c);
  const cbit = 1n << BigInt(r);
  if (val === 1) {
    if (st.rowE[r] & rbit) return -1;
    if (st.rowF[r] & rbit) return 0;
    st.rowF[r] |= rbit;
    st.colF[c] |= cbit;
    return 1;
  }
  if (st.rowF[r] & rbit) return -1;
  if (st.rowE[r] & rbit) return 0;
  st.rowE[r] |= rbit;
  st.colE[c] |= cbit;
  return 1;
}
function isSolved(st) {
  for (let r = 0; r < st.H; r++) {
    if ((st.rowF[r] | st.rowE[r]) !== st.allRow) return false;
  }
  return true;
}

// Propagate line solving to a fixed point. Returns false on contradiction.
// seedR/seedC list the lines to start from (default: all lines). A child
// search node only needs the branched cell's row and column re-solved,
// because its parent was already at a fixed point.
function propagate(st, rowClues, colClues, seedR, seedC) {
  const { H, W } = st;
  const dirtyR = new Uint8Array(H);
  const dirtyC = new Uint8Array(W);
  const qR = [];
  const qC = [];
  if (seedR) {
    for (const r of seedR) {
      if (!dirtyR[r]) {
        dirtyR[r] = 1;
        qR.push(r);
      }
    }
  } else {
    for (let r = 0; r < H; r++) {
      dirtyR[r] = 1;
      qR.push(r);
    }
  }
  if (seedC) {
    for (const c of seedC) {
      if (!dirtyC[c]) {
        dirtyC[c] = 1;
        qC.push(c);
      }
    }
  } else {
    for (let c = 0; c < W; c++) {
      dirtyC[c] = 1;
      qC.push(c);
    }
  }
  while (qR.length || qC.length) {
    while (qR.length) {
      const r = qR.pop();
      if (!dirtyR[r]) continue;
      dirtyR[r] = 0;
      if ((st.rowF[r] | st.rowE[r]) === st.allRow) {
        if (!lineValid(W, rowClues[r], rowCells(st, r))) return false;
        continue;
      }
      const res = solveLine(W, rowClues[r], rowCells(st, r));
      if (res === null || !res.ok) return false;
      for (let c = 0; c < W; c++) {
        if (res.forced[c] === 0) continue;
        const s = setCell(st, r, c, res.forced[c]);
        if (s === -1) return false;
        if (s === 1 && !dirtyC[c]) {
          dirtyC[c] = 1;
          qC.push(c);
        }
      }
      if (exhausted) return true;
    }
    while (qC.length) {
      const c = qC.pop();
      if (!dirtyC[c]) continue;
      dirtyC[c] = 0;
      if ((st.colF[c] | st.colE[c]) === st.allCol) {
        if (!lineValid(H, colClues[c], colCells(st, c))) return false;
        continue;
      }
      const res = solveLine(H, colClues[c], colCells(st, c));
      if (res === null || !res.ok) return false;
      for (let r = 0; r < H; r++) {
        if (res.forced[r] === 0) continue;
        const s = setCell(st, r, c, res.forced[r]);
        if (s === -1) return false;
        if (s === 1 && !dirtyR[r]) {
          dirtyR[r] = 1;
          qR.push(r);
        }
      }
      if (exhausted) return true;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Belief propagation. A line's marginals given independent priors come from
// an exact forward-backward DP in log space; the factor-to-cell message is
// the marginal with the cell's own prior divided out (cavity correction, in
// odds). Iterating row/column messages gives a belief per cell that guides
// the search: branch on the most certain cell, likely value first.
// ---------------------------------------------------------------------------
const NEG = -1e100;
function lse(a, b) {
  if (a <= NEG / 2) return b;
  if (b <= NEG / 2) return a;
  if (a < b) {
    const t = a;
    a = b;
    b = t;
  }
  const d = b - a;
  return d < -40 ? a : a + Math.log1p(Math.exp(d));
}
function clampP(p) {
  if (p < 1e-6) return 1e-6;
  if (p > 1 - 1e-6) return 1 - 1e-6;
  return p;
}

// Exact per-cell marginals P(filled) for one line given independent priors.
// prior[i]: P(cell i filled) from the other direction; 0/1 for known cells.
// Returns Float64Array, or null when no placement fits the known cells.
function lineMarginals(n, clues, prior) {
  work += 4;
  if (work > workCap) {
    exhausted = true;
    return null;
  }
  const k = clues.length;
  const lq1 = new Float64Array(n);
  const lq0 = new Float64Array(n);
  const bad = new Int32Array(n + 1);
  const pref1 = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const p = prior[i];
    lq1[i] = p <= 0 ? NEG : Math.log(p);
    lq0[i] = p >= 1 ? NEG : Math.log(1 - p);
    bad[i + 1] = bad[i] + (p <= 0 ? 1 : 0);
    pref1[i + 1] = pref1[i] + (p <= 0 ? 0 : lq1[i]);
  }
  const W2 = n + 1;
  const F = new Float64Array((k + 1) * W2).fill(NEG);
  const B = new Float64Array((k + 1) * W2).fill(NEG);
  F[0] = 0;
  for (let i = 1; i <= n; i++) F[i] = F[i - 1] + lq0[i - 1];
  for (let b = 1; b <= k; b++) {
    const L = clues[b - 1];
    const base = b * W2;
    const prev = (b - 1) * W2;
    for (let i = 1; i <= n; i++) {
      let v = F[base + i - 1] + lq0[i - 1];
      if (i >= L) {
        const s = i - L;
        if (bad[s + L] - bad[s] === 0) {
          const block = pref1[s + L] - pref1[s];
          let t;
          if (s === 0) t = b === 1 ? block : NEG;
          else t = F[prev + s - 1] + lq0[s - 1] + block;
          v = lse(v, t);
        }
      }
      F[base + i] = v;
    }
  }
  B[k * W2 + n] = 0;
  for (let i = n - 1; i >= 0; i--) B[k * W2 + i] = B[k * W2 + i + 1] + lq0[i];
  for (let b = k - 1; b >= 0; b--) {
    const L = clues[b];
    const base = b * W2;
    const next = (b + 1) * W2;
    for (let i = n - 1; i >= 0; i--) {
      let v = B[base + i + 1] + lq0[i];
      if (i + L <= n && bad[i + L] - bad[i] === 0) {
        const block = pref1[i + L] - pref1[i];
        let t;
        if (i + L === n) t = b === k - 1 ? block : NEG;
        else t = block + lq0[i + L] + B[next + i + L + 1];
        v = lse(v, t);
      }
      B[base + i] = v;
    }
  }
  const logZ = F[k * W2 + n];
  if (logZ <= NEG / 2) return null;
  const marg = new Float64Array(n);
  for (let c = 0; c < n; c++) {
    if (prior[c] <= 0) {
      marg[c] = 0;
      continue;
    }
    if (prior[c] >= 1) {
      marg[c] = 1;
      continue;
    }
    let logEmpty = NEG;
    for (let b = 0; b <= k; b++) {
      const f = F[b * W2 + c];
      const bb = B[b * W2 + c + 1];
      if (f <= NEG / 2 || bb <= NEG / 2) continue;
      logEmpty = lse(logEmpty, f + bb);
    }
    const pEmpty = Math.exp(logEmpty + lq0[c] - logZ);
    let m = 1 - pEmpty;
    if (!(m >= 0)) m = 0;
    if (m > 1) m = 1;
    marg[c] = m;
  }
  return marg;
}

// Belief propagation over the row/column factor graph.
// Returns { belief, rowMsg, colMsg }, or null on contradiction.
function bpBeliefs(st, rowClues, colClues, iters) {
  const { H, W } = st;
  const rowMsg = new Float64Array(H * W);
  const colMsg = new Float64Array(H * W);
  const known = (r, c) => {
    const bit = 1n << BigInt(c);
    if (st.rowF[r] & bit) return 1;
    if (st.rowE[r] & bit) return 0;
    return -1;
  };
  for (let r = 0; r < H; r++) {
    let s = 0;
    for (const v of rowClues[r]) s += v;
    const d = clampP(s / W);
    for (let c = 0; c < W; c++) rowMsg[r * W + c] = d;
  }
  for (let c = 0; c < W; c++) {
    let s = 0;
    for (const v of colClues[c]) s += v;
    const d = clampP(s / H);
    for (let r = 0; r < H; r++) colMsg[r * W + c] = d;
  }
  const prior = new Float64Array(Math.max(W, H));
  for (let it = 0; it < iters; it++) {
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const kv = known(r, c);
        prior[c] = kv < 0 ? colMsg[r * W + c] : kv;
      }
      const marg = lineMarginals(W, rowClues[r], prior);
      if (!marg) return null;
      if (exhausted) return null;
      for (let c = 0; c < W; c++) {
        const kv = known(r, c);
        if (kv >= 0) {
          rowMsg[r * W + c] = kv;
          continue;
        }
        const m = clampP(marg[c]);
        const pr = clampP(prior[c]);
        // cavity: odds(message) = odds(marginal) / odds(prior)
        const o = (m / (1 - m)) / (pr / (1 - pr));
        const msg = clampP(o / (1 + o));
        rowMsg[r * W + c] = 0.5 * rowMsg[r * W + c] + 0.5 * msg;
      }
    }
    for (let c = 0; c < W; c++) {
      for (let r = 0; r < H; r++) {
        const kv = known(r, c);
        prior[r] = kv < 0 ? rowMsg[r * W + c] : kv;
      }
      const marg = lineMarginals(H, colClues[c], prior);
      if (!marg) return null;
      if (exhausted) return null;
      for (let r = 0; r < H; r++) {
        const kv = known(r, c);
        if (kv >= 0) {
          colMsg[r * W + c] = kv;
          continue;
        }
        const m = clampP(marg[r]);
        const pr = clampP(prior[r]);
        const o = (m / (1 - m)) / (pr / (1 - pr));
        const msg = clampP(o / (1 + o));
        colMsg[r * W + c] = 0.5 * colMsg[r * W + c] + 0.5 * msg;
      }
    }
  }
  const belief = new Float64Array(H * W);
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const kv = known(r, c);
      if (kv >= 0) {
        belief[r * W + c] = kv;
        continue;
      }
      const a = rowMsg[r * W + c];
      const b = colMsg[r * W + c];
      const num = a * b;
      const den = num + (1 - a) * (1 - b);
      belief[r * W + c] = den === 0 ? 0.5 : num / den;
    }
  }
  return { belief, rowMsg, colMsg };
}

// Cells where the row and column messages agree strongly, most certain
// first: [row, col, value]. At most maxN, threshold thresh.
// Unknown cells ordered by belief certainty (most certain first).
function makeOrder(st, belief) {
  const { H, W } = st;
  const cells = [];
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const bit = 1n << BigInt(c);
      if ((st.rowF[r] | st.rowE[r]) & bit) continue;
      cells.push(r * W + c);
    }
  }
  cells.sort((a, b) => {
    const da = Math.abs(belief[a] - 0.5);
    const db = Math.abs(belief[b] - 0.5);
    if (db !== da) return db - da;
    return a - b;
  });
  return { cells, belief };
}

function dfs(st, rowClues, colClues, depth, order, seedR, seedC) {
  if (exhausted) return null;
  if (!propagate(st, rowClues, colClues, seedR, seedC)) return null;
  if (exhausted) return null;
  if (isSolved(st)) return st;
  const { H, W } = st;
  // Refresh the BP-guided cell order at shallow depths; deeper nodes reuse
  // the ancestor's order (beliefs go stale slowly, and recomputing BP at
  // every node costs more than it saves).
  if (depth <= 2) {
    const bp = bpBeliefs(st, rowClues, colClues, 10);
    if (!bp) return null;
    if (exhausted) return null;
    order = makeOrder(st, bp.belief);
  }
  // Pick the next unknown cell in the order (most certain first).
  let pick = -1;
  let pickBelief = 0.5;
  if (order) {
    for (let i = 0; i < order.cells.length; i++) {
      const idx = order.cells[i];
      const r = (idx / W) | 0;
      const c = idx % W;
      const bit = 1n << BigInt(c);
      if ((st.rowF[r] | st.rowE[r]) & bit) continue;
      pick = idx;
      pickBelief = order.belief[idx];
      break;
    }
  }
  if (pick < 0) {
    outer: for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const bit = 1n << BigInt(c);
        if (!((st.rowF[r] | st.rowE[r]) & bit)) {
          pick = r * W + c;
          pickBelief = 0.5;
          break outer;
        }
      }
    }
  }
  if (pick < 0) return st;
  const r = (pick / W) | 0;
  const c = pick % W;
  const first = pickBelief >= 0.5 ? 1 : 2;
  for (const val of [first, 3 - first]) {
    const st2 = cloneState(st);
    if (setCell(st2, r, c, val) === -1) continue;
    const res = dfs(st2, rowClues, colClues, depth + 1, order, [r], [c]);
    if (res) return res;
    if (exhausted) return null;
  }
  return null;
}

function gridOf(st) {
  const lines = [];
  for (let r = 0; r < st.H; r++) {
    let s = "";
    for (let c = 0; c < st.W; c++) {
      s += (st.rowF[r] >> BigInt(c)) & 1n ? "#" : ".";
    }
    lines.push(s);
  }
  return lines.join("\n") + "\n";
}

function solvePuzzle(puzzle, propagateOnly, cap) {
  // `work` is cumulative across the whole set; `cap` is the absolute
  // cumulative work allowed by the end of this puzzle.
  exhausted = false;
  workCap = cap;
  const st = newState(puzzle.H, puzzle.W);
  if (propagateOnly) {
    propagate(st, puzzle.rowClues, puzzle.colClues);
    return { state: st, solved: isSolved(st), exhausted };
  }
  const res = dfs(st, puzzle.rowClues, puzzle.colClues, 0, null);
  if (res) return { state: res, solved: true, exhausted };
  return { state: st, solved: false, exhausted };
}

// ---------------------------------------------------------------------------
// Main: read /input/<id>/puzzle.txt for i001..i010, write
// /output/<id>/solution.txt for each. Smaller puzzles first so the shared
// work budget is spent where it solves the most instances.
// ---------------------------------------------------------------------------
function main() {
  const inputDir = process.argv[2] || "/input";
  const outputDir = process.argv[3] || "/output";
  const propagateOnly = process.argv.includes("--propagate-only");
  const TOTAL_CAP = 300000;
  let ids = [];
  try {
    ids = fs
      .readdirSync(inputDir)
      .filter((d) => /^i\d{3}$/.test(d))
      .sort();
  } catch {
    ids = [];
  }
  if (!ids.length) {
    for (let i = 1; i <= 10; i++) ids.push("i" + String(i).padStart(3, "0"));
  }
  const puzzles = [];
  for (const id of ids) {
    try {
      const text = fs.readFileSync(path.join(inputDir, id, "puzzle.txt"), "utf8");
      const p = parsePuzzle(text);
      if (p) puzzles.push({ id, ...p });
    } catch {
      // Unreadable / unparsable instance: nothing valid can be written.
    }
  }
  puzzles.sort((a, b) => a.W * a.H - b.W * b.H || (a.id < b.id ? -1 : 1));
  let remaining = puzzles.length;
  for (const p of puzzles) {
    // Fair share of the work left, recomputed per puzzle so unused budget
    // rolls forward to the harder (larger) puzzles solved later.
    const cap = work + Math.floor((TOTAL_CAP - work) / Math.max(1, remaining));
    const { state } = solvePuzzle(p, propagateOnly, cap);
    fs.mkdirSync(path.join(outputDir, p.id), { recursive: true });
    fs.writeFileSync(path.join(outputDir, p.id, "solution.txt"), gridOf(state), "utf8");
    remaining--;
  }
}

main();

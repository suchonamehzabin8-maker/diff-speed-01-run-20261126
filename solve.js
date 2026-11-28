// solve.js — a faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns make.fun's own patch of input { old, new }, two texts, as one
// JSON string: exactly what makefun-diff 1.0.0's diffPatch returns, for every input.
//
// The rule, as the kit states it: a text is cut after every "\n" (the only separator;
// a "\r" is part of its line), and a last line with no "\n" is a line too. The common
// prefix of lines is kept, then the common suffix of the lines left. Between them,
// Myers's greedy search runs from the first lines: for d = 0, 1, 2, ... edits and each
// diagonal k = x - y from -d to d in steps of 2, the furthest point a path of d edits
// reaches on k is either one old line past the furthest (d-1)-point on diagonal k - 1
// (a deletion) or one new line past the furthest (d-1)-point on diagonal k + 1 (an
// insertion), whichever lies further into the old text, and the deletion when both
// reach the same point; a move past the end of either text is no candidate. From that
// point the path keeps every line equal in both texts as far as it can. The first path
// to reach the ends of both texts is the edit script.
//
// The patch: a first line "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I",
// then each hunk: a line "@ os ol ns nl", then one line per line it covers: "=" and
// the line for a kept line, "-" for a deleted one, "+" for an inserted one. Each run
// of changes between two kept lines lists its deletions, then its insertions. A hunk
// holds every change run with up to 3 kept lines before and after it, and two runs
// with at most 6 kept lines between them share a hunk, every kept line between them
// shown. A line that ends its file without a newline is written with one and followed
// by a line "%". Identical texts are the first line alone, hunks=0.
//
// How this is faster than the reference: the reference builds one linked-list path
// object per (d, k) step of the search — millions of small allocations per case —
// and compares lines as strings. This module instead runs the search over flat
// typed-array rows (one row per d, holding each diagonal's furthest old position,
// stored plus two so a zero-filled slot reads as no path), compares lines by
// integer ids interned once per case, and rebuilds the script by walking the
// stored rows backwards with plain arithmetic (a snake's length is just the
// difference of two stored positions, so no line is ever compared twice). The
// decisions at every step are the rule above, replayed exactly, so the script —
// and the patch — is the reference's, byte for byte, while the search does no
// allocation at all in its inner loop.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * A text's parts, cut after every "\n" (the only separator; a "\r" is part of
 * its part). The text's lines are its parts except a last empty one: a text
 * ending in "\n" has no line for its last part, and every line but the last
 * ends in "\n". The line count is parts.length, less one when the last part is
 * empty (the empty text has no lines; "\n" has one, an empty line).
 */
function splitParts(text) {
  return text.split('\n');
}

/** The number of lines a parts array holds. */
function lineCount(parts) {
  return parts.length - (parts[parts.length - 1] === '' ? 1 : 0);
}

/**
 * Intern both texts' lines to small integers, so the search compares ints, not
 * strings. A line is its part plus whether it ends in "\n" (every line but the
 * last does), so the id is the part's id doubled plus that bit; the parts
 * themselves are interned, never a built line string. Returns the two id arrays
 * (one per line, plus one slot past the end holding a sentinel, -1 for the old
 * text and -2 for the new, so a snake can never run past a text's end by
 * matching sentinels).
 */
function intern(partsA, partsB, n, m) {
  const ids = new Map();
  const aId = new Int32Array(n + 1);
  const bId = new Int32Array(m + 1);
  let next = 0;
  const lastA = partsA.length - 1;
  for (let i = 0; i < n; i++) {
    let id = ids.get(partsA[i]);
    if (id === undefined) {
      id = next++;
      ids.set(partsA[i], id);
    }
    aId[i] = id * 2 + (i < lastA ? 1 : 0);
  }
  const lastB = partsB.length - 1;
  for (let i = 0; i < m; i++) {
    let id = ids.get(partsB[i]);
    if (id === undefined) {
      id = next++;
      ids.set(partsB[i], id);
    }
    bId[i] = id * 2 + (i < lastB ? 1 : 0);
  }
  aId[n] = -1;
  bId[m] = -2;
  return { aId, bId };
}

/**
 * The runs of the edit script of the middle lines aId[a0..a1) into bId[b0..b1):
 * [{ kind, count }], in order, kinds KEEP / DELETE / INSERT. This is the rule's
 * search, with the furthest point of every (d, k) kept in a flat row so the script
 * is rebuilt by walking the rows backwards instead of by carrying a linked path
 * through the search.
 *
 * Two things keep the inner loop lean. First, the search can only reach the ends
 * on the one diagonal k = (a1 - 1) - (b1 - 1), so only that diagonal is ever
 * tested for arrival. Second, the id arrays carry a sentinel past each middle end
 * (aId[a1] = -1, bId[b1] = -2, restored by the caller), so a snake's walk is a
 * bare equality test with no bounds check: the sentinels can never be equal.
 * Rows store old positions plus two, so a zero-filled slot reads as NO_PATH and
 * no row is ever filled by hand.
 */
function editRuns(aId, bId, a0, a1, b0, b1) {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n === 0 && m === 0) return [];
  // Positions are absolute indices into the id arrays; x runs over old lines,
  // y over new lines, and k = x - y. The middle starts just before (a0, b0).
  const kTarget = a1 - b1;

  // rows[d] is the furthest old position reached on each diagonal k of d edits,
  // at index k + d, stored plus two (0: no path reaches that diagonal). Positions
  // fit in 16 bits (the texts hold at most 65,530 lines); wider texts fall back
  // to 32 bits.
  const Row = Math.max(a1, b1) < 65530 ? Uint16Array : Int32Array;
  const rows = [];
  let row = new Row(1);
  let x = a0 - 1;
  let y = b0 - 1;
  while (aId[x + 1] === bId[y + 1]) {
    x++;
    y++;
  }
  row[0] = x + 2;
  rows.push(row);

  let D = 0;
  let kEnd = 0;
  if (x + 1 < a1 || y + 1 < b1) {
    let done = false;
    for (let d = 1; d <= n + m && !done; d++) {
      row = new Row(2 * d + 1);
      const prev = rows[d - 1];
      const prevLen = prev.length;
      for (let i = 0; i <= 2 * d; i += 2) {
        const k = i - d;
        // The (d-1)-point on diagonal k - 1 sits at index i - 2 of the previous
        // row, the one on k + 1 at index i.
        const rmS = i >= 2 ? prev[i - 2] : 0;
        const adS = i < prevLen ? prev[i] : 0;
        const canRm = rmS !== 0 && rmS - 1 < a1;
        const canAd = adS !== 0 && adS - 2 - k < b1;
        if (!canRm && !canAd) continue;
        let xx;
        let yy;
        if (canRm && (!canAd || rmS - 1 >= adS - 2)) {
          xx = rmS - 1;
          yy = xx - k;
        } else {
          xx = adS - 2;
          yy = xx - k;
        }
        while (aId[xx + 1] === bId[yy + 1]) {
          xx++;
          yy++;
        }
        row[i] = xx + 2;
      }
      rows.push(row);
      // Only the diagonal kTarget = a1 - b1 can reach the ends, so arrival is
      // tested once per row, here, instead of once per diagonal.
      const ti = kTarget + d;
      if (ti >= 0 && ti <= 2 * d) {
        const endX = row[ti];
        if (endX !== 0) {
          const ex = endX - 2;
          if (ex + 1 >= a1 && ex - kTarget + 1 >= b1) {
            D = d;
            kEnd = kTarget;
            done = true;
          }
        }
      }
    }
  }

  // Walk the rows backwards from (D, kEnd): at each d the predecessor is the
  // same one the forward pass chose (the rule replayed on the stored row), the
  // snake between the edit's landing point and the stored point is kept lines,
  // and the edit itself is one deleted or inserted line.
  const ops = [];
  let d = D;
  let k = kEnd;
  x = rows[D][kEnd + D] - 2;
  while (d > 0) {
    const prev = rows[d - 1];
    const prevLen = prev.length;
    const rmS = k + d - 2 >= 0 ? prev[k + d - 2] : 0;
    const adS = k + d < prevLen ? prev[k + d] : 0;
    const canRm = rmS !== 0 && rmS - 1 < a1;
    const canAd = adS !== 0 && adS - 2 - k < b1;
    let del;
    let px;
    let x0;
    if (canRm && (!canAd || rmS - 1 >= adS - 2)) {
      del = true;
      px = rmS - 2;
      x0 = rmS - 1;
    } else {
      del = false;
      px = adS - 2;
      x0 = adS - 2;
    }
    const keep = x - x0;
    if (keep > 0) ops.push(KEEP, keep);
    ops.push(del ? DELETE : INSERT, 1);
    x = px;
    k = del ? k - 1 : k + 1;
    d--;
  }
  if (x + 1 > a0) ops.push(KEEP, x + 1 - a0);

  // The ops were collected backwards, in (kind, count) pairs; reverse them and
  // merge neighbours of one kind into the script's runs.
  const runs = [];
  for (let i = ops.length - 2; i >= 0; i -= 2) {
    const kind = ops[i];
    const count = ops[i + 1];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/**
 * One line of the patch, as pieces: its op, the line, a newline, and "%" on a
 * line of its own when the line ends its file without a newline. A line ends
 * in "\n" exactly when it is not its text's last part.
 */
function pushLine(out, op, parts, i) {
  out.push(op, parts[i]);
  if (i < parts.length - 1) out.push('\n');
  else out.push('\n%\n');
}

/** make.fun's own patch of input.old into input.new (the header). */
export function diffPatch(oldText, newText) {
  const partsA = splitParts(oldText);
  const partsB = splitParts(newText);
  const n = lineCount(partsA);
  const m = lineCount(partsB);
  const { aId, bId } = intern(partsA, partsB, n, m);

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aId[prefix] === bId[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aId[n - 1 - suffix] === bId[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  // Sentinels past the middle ends, so the search's snakes stop at the middle
  // instead of running into the trimmed suffix; restored right after.
  const midA1 = n - suffix;
  const midB1 = m - suffix;
  const saveA = aId[midA1];
  const saveB = bId[midB1];
  aId[midA1] = -1;
  bId[midB1] = -2;
  runs.push(...editRuns(aId, bId, prefix, midA1, prefix, midB1));
  aId[midA1] = saveA;
  bId[midB1] = saveB;
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushLine(out, '=', partsA, at);
      for (let i = 0; i < c.dels; i++) pushLine(out, '-', partsA, c.o + i);
      for (let i = 0; i < c.ins; i++) pushLine(out, '+', partsB, c.p + i);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine(out, '=', partsA, at);
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  return diffPatch(input.old, input.new);
}

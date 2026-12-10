// A sync service keeps both files but usually not the common ancestor. This merge therefore uses the lines the
// two files still share as anchors: a gap changed on one side is taken, a gap changed on both becomes a normal
// conflict region. It never guesses which overlapping edit should win.

const MAX_LCS_CELLS = 4_000_000;

function commonLines(a, b) {
  const n = a.length;
  const m = b.length;
  let head = 0;
  while (head < n && head < m && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < n - head && tail < m - head && a[n - 1 - tail] === b[m - 1 - tail]) tail += 1;

  const pairs = [];
  for (let index = 0; index < head; index += 1) pairs.push([index, index]);
  const rows = n - head - tail;
  const cols = m - head - tail;
  if (rows > 0 && cols > 0 && rows * cols <= MAX_LCS_CELLS) {
    const width = cols + 1;
    const table = new Uint32Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i -= 1) {
      for (let j = cols - 1; j >= 0; j -= 1) {
        table[i * width + j] = a[head + i] === b[head + j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < rows && j < cols) {
      if (a[head + i] === b[head + j]) {
        pairs.push([head + i, head + j]);
        i += 1;
        j += 1;
      } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i += 1;
      else j += 1;
    }
  }
  for (let index = tail; index > 0; index -= 1) pairs.push([n - index, m - index]);
  return pairs;
}

const sameLines = (a, b) => a.length === b.length && a.every((line, index) => line === b[index]);

/**
 * @param {string} ours the note as it is now
 * @param {string} theirs the conflict copy
 * @returns {{ text: string, conflicts: number }}
 */
export function mergeConflictCopy(ours, theirs) {
  const left = String(ours ?? '');
  const right = String(theirs ?? '');
  if (left === right) return { text: left, conflicts: 0 };

  const eol = left.includes('\r\n') ? '\r\n' : '\n';
  const a = left === '' ? [] : left.split(/\r?\n/);
  const b = right === '' ? [] : right.split(/\r?\n/);
  const anchors = commonLines(a, b);
  const out = [];
  let conflicts = 0;
  let leftAt = 0;
  let rightAt = 0;

  const takeGap = (leftGap, rightGap) => {
    if (sameLines(leftGap, rightGap)) out.push(...leftGap);
    else if (leftGap.length === 0) out.push(...rightGap);
    else if (rightGap.length === 0) out.push(...leftGap);
    else {
      conflicts += 1;
      out.push('<<<<<<< this device', ...leftGap, '=======', ...rightGap, '>>>>>>> conflict copy');
    }
  };

  for (const [leftIndex, rightIndex] of anchors) {
    takeGap(a.slice(leftAt, leftIndex), b.slice(rightAt, rightIndex));
    out.push(a[leftIndex]);
    leftAt = leftIndex + 1;
    rightAt = rightIndex + 1;
  }
  takeGap(a.slice(leftAt), b.slice(rightAt));
  return { text: out.join(eol), conflicts };
}

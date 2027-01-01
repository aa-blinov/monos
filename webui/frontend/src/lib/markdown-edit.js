function lineBounds(text, start, end) {
  const safeStart = Math.max(0, Math.min(text.length, start));
  const safeEnd = Math.max(safeStart, Math.min(text.length, end));
  const lineStart = text.lastIndexOf('\n', safeStart - 1) + 1;
  const effectiveEnd = safeEnd > safeStart && text[safeEnd - 1] === '\n' ? safeEnd - 1 : safeEnd;
  const nextBreak = text.indexOf('\n', effectiveEnd);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  return { lineStart, lineEnd, safeStart, safeEnd };
}

export function wrapSelection(text, start, end, before, after = before, placeholder = '') {
  const src = String(text ?? '');
  const safeStart = Math.max(0, Math.min(src.length, start));
  const safeEnd = Math.max(safeStart, Math.min(src.length, end));
  const selected = src.slice(safeStart, safeEnd);

  // Unwrap if the delimiter sits immediately outside the selection.
  if (
    before.length > 0 &&
    after.length > 0 &&
    safeStart >= before.length &&
    src.slice(safeStart - before.length, safeStart) === before &&
    src.slice(safeEnd, safeEnd + after.length) === after
  ) {
    const next = src.slice(0, safeStart - before.length) + selected + src.slice(safeEnd + after.length);
    return {
      value: next,
      selectionStart: safeStart - before.length,
      selectionEnd: safeEnd - before.length,
    };
  }

  // Unwrap if the selection itself includes the surrounding delimiters.
  if (
    selected.length >= before.length + after.length &&
    selected.startsWith(before) &&
    selected.endsWith(after)
  ) {
    const inner = selected.slice(before.length, selected.length - after.length);
    const next = src.slice(0, safeStart) + inner + src.slice(safeEnd);
    return {
      value: next,
      selectionStart: safeStart,
      selectionEnd: safeStart + inner.length,
    };
  }

  const content = selected || placeholder;
  const replacement = `${before}${content}${after}`;
  const next = src.slice(0, safeStart) + replacement + src.slice(safeEnd);
  return {
    value: next,
    selectionStart: safeStart + before.length,
    selectionEnd: safeStart + before.length + content.length,
  };
}

export function toggleLinePrefix(text, start, end, prefix, { replaceHeading = false, numbered = false } = {}) {
  const src = String(text ?? '');
  const { lineStart, lineEnd, safeStart, safeEnd } = lineBounds(src, start, end);
  const block = src.slice(lineStart, lineEnd);
  const lines = block.split('\n');

  let updated;
  if (replaceHeading) {
    const allMatch = lines.every((line) => line.startsWith(prefix));
    updated = lines.map((line) => {
      if (allMatch) return line.slice(prefix.length);
      const stripped = line.replace(/^#{1,6}\s+/, '');
      return `${prefix}${stripped}`;
    });
  } else if (numbered) {
    const numPattern = /^\d+\.\s+/;
    const allMatch = lines.every((line) => numPattern.test(line));
    updated = lines.map((line, index) => (allMatch ? line.replace(numPattern, '') : `${index + 1}. ${line.replace(numPattern, '')}`));
  } else {
    const allMatch = lines.every((line) => line.startsWith(prefix));
    updated = lines.map((line) => (allMatch ? line.slice(prefix.length) : `${prefix}${line}`));
  }

  const replacement = updated.join('\n');
  const next = src.slice(0, lineStart) + replacement + src.slice(lineEnd);
  if (safeStart === safeEnd && lines.length === 1) {
    const delta = replacement.length - block.length;
    const caret = Math.max(lineStart, safeStart + delta);
    return { value: next, selectionStart: caret, selectionEnd: caret };
  }
  return { value: next, selectionStart: lineStart, selectionEnd: lineStart + replacement.length };
}

export function insertLink(text, start, end, placeholder = 'text') {
  const src = String(text ?? '');
  const safeStart = Math.max(0, Math.min(src.length, start));
  const safeEnd = Math.max(safeStart, Math.min(src.length, end));
  const label = src.slice(safeStart, safeEnd) || placeholder;
  const url = 'https://';
  const replacement = `[${label}](${url})`;
  const urlStart = safeStart + label.length + 3;
  return {
    value: src.slice(0, safeStart) + replacement + src.slice(safeEnd),
    selectionStart: urlStart,
    selectionEnd: urlStart + url.length,
  };
}

export function insertBlock(text, start, end, kind, labels = {}) {
  const src = String(text ?? '');
  const safeStart = Math.max(0, Math.min(src.length, start));
  const safeEnd = Math.max(safeStart, Math.min(src.length, end));
  const before = src.slice(0, safeStart);
  const after = src.slice(safeEnd);
  const selected = src.slice(safeStart, safeEnd);

  const lead = before.length === 0 ? '' : (before.endsWith('\n\n') ? '' : (before.endsWith('\n') ? '\n' : '\n\n'));
  const trail = after.length === 0 ? '' : (after.startsWith('\n\n') ? '' : (after.startsWith('\n') ? '\n' : '\n\n'));

  let body = '';
  let selOffsetStart = 0;
  let selOffsetEnd = 0;

  if (kind === 'codeBlock') {
    const inner = selected || '';
    body = `\`\`\`\n${inner}\n\`\`\``;
    selOffsetStart = 4;
    selOffsetEnd = 4 + inner.length;
  } else if (kind === 'hr') {
    body = '---';
    selOffsetStart = body.length;
    selOffsetEnd = body.length;
  } else if (kind === 'table') {
    const col1 = labels.col1 || 'Column 1';
    const col2 = labels.col2 || 'Column 2';
    body = `| ${col1} | ${col2} |\n| --- | --- |\n|  |  |`;
    selOffsetStart = 2;
    selOffsetEnd = 2 + col1.length;
  } else {
    return { value: src, selectionStart: safeStart, selectionEnd: safeEnd };
  }

  const next = `${before}${lead}${body}${trail}${after}`;
  const base = before.length + lead.length;
  return {
    value: next,
    selectionStart: base + selOffsetStart,
    selectionEnd: base + selOffsetEnd,
  };
}

export function indentLines(text, start, end, { outdent = false } = {}) {
  const src = String(text ?? '');
  const { lineStart, lineEnd, safeStart, safeEnd } = lineBounds(src, start, end);
  const block = src.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  let firstDelta = 0;

  const updated = lines.map((line, index) => {
    if (outdent) {
      const m = /^( {1,2}|\t)/.exec(line);
      if (m) {
        if (index === 0) firstDelta = -m[0].length;
        return line.slice(m[0].length);
      }
      return line;
    }
    if (index === 0) firstDelta = 2;
    return `  ${line}`;
  });

  const replacement = updated.join('\n');
  const next = src.slice(0, lineStart) + replacement + src.slice(lineEnd);
  if (safeStart === safeEnd && lines.length === 1) {
    const caret = Math.max(lineStart, safeStart + firstDelta);
    return { value: next, selectionStart: caret, selectionEnd: caret };
  }
  return { value: next, selectionStart: lineStart, selectionEnd: lineStart + replacement.length };
}

export function continueListOnEnter(text, start, end) {
  const src = String(text ?? '');
  if (start !== end) return null;
  const lineStart = src.lastIndexOf('\n', start - 1) + 1;
  const nextBreak = src.indexOf('\n', start);
  const lineEnd = nextBreak === -1 ? src.length : nextBreak;
  const line = src.slice(lineStart, lineEnd);
  const match = /^(\s*)([-*+]\s+\[[ xX]\]\s+|[-*+]\s+|(\d+)\.\s+)(.*)$/.exec(line);
  if (!match) return null;

  const indent = match[1];
  const fullMarker = match[2];
  const numberPart = match[3];
  const rest = match[4];

  if (!rest.trim() && start === lineEnd) {
    const next = src.slice(0, lineStart) + src.slice(lineEnd);
    return { value: next, selectionStart: lineStart, selectionEnd: lineStart };
  }

  let nextMarker = fullMarker;
  if (numberPart) nextMarker = `${Number(numberPart) + 1}. `;
  else if (/\[[ xX]\]/.test(fullMarker)) nextMarker = fullMarker.replace(/\[[ xX]\]/, '[ ]');

  const insert = `\n${indent}${nextMarker}`;
  const next = src.slice(0, start) + insert + src.slice(end);
  const caret = start + insert.length;
  return { value: next, selectionStart: caret, selectionEnd: caret };
}

'use strict';

/**
 * Bounded, redacted YAML line diff for backup restore previews.
 *
 * Only changed/removed lines are shown in the preview, capped in count and
 * length. Every output line passes through redactSensitiveText so tokens,
 * URL credentials and private key blocks never leave the worker.
 */

const { redactSensitiveText } = require('./diagnostics-report.cjs');

const MAX_DIFF_LINES = 500;
const MAX_PREVIEW_LINES = 80;
const MAX_PREVIEW_LINE_LENGTH = 240;

function normalizeText(text) {
  return String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function splitLines(normalized) {
  if (!normalized) return [];
  const lines = normalized.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function safeLine(line) {
  return redactSensitiveText(String(line == null ? '' : line)).slice(0, MAX_PREVIEW_LINE_LENGTH);
}

function diffLines(currentLines, backupLines) {
  const a = currentLines;
  const b = backupLines;
  const n = a.length;
  const m = b.length;
  // LCS table is bounded because callers cap both arrays; use 16-bit lengths.
  const table = new Uint16Array((n + 1) * (m + 1));
  const width = m + 1;
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j]
        ? table[(i + 1) * width + (j + 1)] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + (j + 1)]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'same', line: a[i] });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j] >= table[i * width + (j + 1)]) {
      ops.push({ type: 'remove', line: a[i] });
      i += 1;
    } else {
      ops.push({ type: 'add', line: b[j] });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: 'remove', line: a[i] });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: 'add', line: b[j] });
    j += 1;
  }
  return ops;
}

function diffYaml(currentText, backupText, options) {
  const opts = options || {};
  const currentRaw = String(currentText == null ? '' : currentText);
  const backupRaw = String(backupText == null ? '' : backupText);
  const currentNorm = normalizeText(currentRaw);
  const backupNorm = normalizeText(backupRaw);
  const changed = currentRaw !== backupRaw;
  const currentLines = splitLines(currentNorm);
  const backupLines = splitLines(backupNorm);
  if (currentNorm === backupNorm) {
    return {
      changed,
      lineEndingsOnly: changed,
      added: 0,
      removed: 0,
      unchanged: currentLines.length,
      preview: [],
      previewTruncated: false,
      truncated: false,
      currentLines: currentLines.length,
      backupLines: backupLines.length,
    };
  }
  const cap = Number.isFinite(opts.maxDiffLines) && opts.maxDiffLines > 0
    ? Math.floor(opts.maxDiffLines) : MAX_DIFF_LINES;
  const previewLimit = Number.isFinite(opts.maxPreviewLines) && opts.maxPreviewLines > 0
    ? Math.floor(opts.maxPreviewLines) : MAX_PREVIEW_LINES;
  const truncated = currentLines.length > cap || backupLines.length > cap;
  const a = currentLines.slice(0, cap);
  const b = backupLines.slice(0, cap);
  const ops = diffLines(a, b);
  let added = 0;
  let removed = 0;
  let unchanged = 0;
  const changedOps = [];
  // Include one line of context around changes but never print the whole file.
  let lastEmitted = -1;
  for (let index = 0; index < ops.length; index++) {
    const op = ops[index];
    if (op.type === 'add') added += 1;
    else if (op.type === 'remove') removed += 1;
    else unchanged += 1;
    if (op.type !== 'same') {
      if (lastEmitted < index - 2) {
        const ctx = ops[Math.max(0, index - 1)];
        if (ctx && ctx.type === 'same') changedOps.push({ type: 'same', line: ctx.line });
      }
      changedOps.push(op);
      lastEmitted = index;
    }
  }
  const previewTruncated = changedOps.length > previewLimit;
  const preview = changedOps.slice(0, previewLimit).map((op) => {
    const prefix = op.type === 'add' ? '+ ' : (op.type === 'remove' ? '- ' : '  ');
    return prefix + safeLine(op.line);
  });
  return {
    changed: true,
    lineEndingsOnly: false,
    added,
    removed,
    unchanged,
    preview,
    previewTruncated,
    truncated,
    currentLines: currentLines.length,
    backupLines: backupLines.length,
  };
}

module.exports = {
  MAX_DIFF_LINES,
  MAX_PREVIEW_LINES,
  MAX_PREVIEW_LINE_LENGTH,
  diffYaml,
};

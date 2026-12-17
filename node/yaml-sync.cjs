'use strict';

/** Minimal YAML mapping helpers for syncing scalar values in Hermes config.yaml. */

function lineIndent(line) {
  const m = /^( *)/.exec(line);
  return m ? m[1].length : 0;
}
function isIgnorable(line) {
  const t = line.trim();
  return t === '' || t.startsWith('#');
}
function keyOf(line) {
  const m = /^(\s*)([A-Za-z0-9_.-]+)\s*:(.*)$/.exec(line);
  if (!m) return null;
  return { indent: m[1].length, key: m[2], rest: m[3] };
}
function blockEnd(lines, startIndex, indent) {
  let i = startIndex + 1;
  while (i < lines.length) {
    const line = lines[i];
    if (isIgnorable(line)) { i++; continue; }
    const ind = lineIndent(line);
    if (ind <= indent) break;
    i++;
  }
  return i;
}
function formatScalar(value) {
  const s = String(value);
  if (/^[A-Za-z0-9._~:\/-]+$/.test(s)) return s;
  return JSON.stringify(s);
}
function splitTrailingComment(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return { value: '', comment: '' };
  if (s[0] === '"') {
    let i = 1;
    let escaped = false;
    for (; i < s.length; i++) {
      const ch = s[i];
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') break;
    }
    if (i < s.length) {
      const tail = s.slice(i + 1).trim();
      return { value: s.slice(0, i + 1), comment: tail.startsWith('#') ? ' ' + tail : '' };
    }
  } else if (s[0] === "'") {
    let i = 1;
    for (; i < s.length; i++) {
      if (s[i] === "'") {
        if (s[i + 1] === "'") { i++; continue; }
        break;
      }
    }
    if (i < s.length) {
      const tail = s.slice(i + 1).trim();
      return { value: s.slice(0, i + 1), comment: tail.startsWith('#') ? ' ' + tail : '' };
    }
  }
  let commentAt = -1;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '#' && (i === 0 || /\s/.test(s[i - 1]))) { commentAt = i; break; }
  }
  if (commentAt >= 0) {
    return { value: s.slice(0, commentAt).trimEnd(), comment: ' ' + s.slice(commentAt) };
  }
  return { value: s, comment: '' };
}
function parseScalar(raw) {
  const value = splitTrailingComment(raw).value;
  if (value.startsWith('"')) {
    try { return JSON.parse(value); } catch { return value.slice(1, -1); }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}
function findChild(lines, start, end, indent, key) {
  for (let i = start; i < end; i++) {
    const k = keyOf(lines[i]);
    if (k && k.indent === indent && k.key === key) return { index: i, ...k };
  }
  return null;
}
function getScalar(text, path) {
  const lines = String(text || '').split(/\r?\n/);
  let start = 0, end = lines.length, indent = -2;
  for (const part of path) {
    const found = findChild(lines, start, end, indent + 2, part);
    if (!found) return null;
    indent = found.indent;
    start = found.index;
    end = blockEnd(lines, found.index, indent);
    if (part === path[path.length - 1]) {
      return parseScalar(found.rest);
    }
  }
  return null;
}
function setScalar(text, path, value) {
  const source = String(text || '');
  const eol = /\r\n/.test(source) ? '\r\n' : '\n';
  const hadTrailingNewline = /\r?\n$/.test(source) || !source;
  const lines = source.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  let start = 0, end = lines.length, indent = -2;
  for (let p = 0; p < path.length; p++) {
    const part = path[p];
    const last = p === path.length - 1;
    const targetIndent = indent + 2;
    const found = findChild(lines, start, end, targetIndent, part);
    if (last) {
      const comment = found ? splitTrailingComment(found.rest).comment : '';
      const newLine = ' '.repeat(targetIndent) + part + ': ' + formatScalar(value) + comment;
      if (found) {
        lines[found.index] = newLine;
      } else {
        let insertAt = (p === 0) ? lines.length : end;
        while (insertAt > start + 1 && isIgnorable(lines[insertAt - 1])) insertAt--;
        lines.splice(insertAt, 0, newLine);
      }
      return lines.join(eol) + (hadTrailingNewline ? eol : '');
    }
    if (!found) {
      const keyLine = ' '.repeat(targetIndent) + part + ':';
      let insertAt = (p === 0) ? lines.length : end;
      while (insertAt > start + 1 && isIgnorable(lines[insertAt - 1])) insertAt--;
      lines.splice(insertAt, 0, keyLine);
      start = insertAt;
      end = insertAt + 1;
      indent = targetIndent;
      continue;
    }
    indent = found.indent;
    start = found.index;
    end = blockEnd(lines, found.index, indent);
  }
  return lines.join(eol) + (hadTrailingNewline ? eol : '');
}

function locateBlock(lines, path) {
  let start = 0, end = lines.length, indent = -2, found = null;
  for (const part of path) {
    found = findChild(lines, start, end, indent + 2, part);
    if (!found) return null;
    indent = found.indent;
    start = found.index;
    end = blockEnd(lines, found.index, indent);
  }
  return found ? { index: found.index, indent: found.indent, end } : null;
}

function getMappingEntries(text, path) {
  const lines = String(text || '').split(/\r?\n/);
  const loc = locateBlock(lines, path);
  if (!loc) return null;
  const childIndent = loc.indent + 2;
  const entries = [];
  let current = null;
  for (let i = loc.index + 1; i < loc.end; i++) {
    const k = keyOf(lines[i]);
    if (k && k.indent === childIndent) {
      if (current) entries.push(current);
      current = { key: k.key, lines: [lines[i]] };
    } else if (current) {
      current.lines.push(lines[i]);
    }
  }
  if (current) entries.push(current);
  for (const entry of entries) {
    while (entry.lines.length > 1 && isIgnorable(entry.lines[entry.lines.length - 1])) entry.lines.pop();
  }
  return { indent: loc.indent, entries };
}

function getMappingKeys(text, path) {
  const map = getMappingEntries(text, path);
  return map ? map.entries.map((entry) => entry.key) : null;
}

function formatKey(key) {
  const s = String(key);
  if (/^[A-Za-z0-9_][A-Za-z0-9._\/@+-]*$/.test(s)) return s;
  return JSON.stringify(s);
}

function setMappingEntries(text, path, entries) {
  const source = String(text || '');
  const eol = /\r\n/.test(source) ? '\r\n' : '\n';
  const hadTrailingNewline = /\r?\n$/.test(source) || !source;
  const lines = source.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  let start = 0, end = lines.length, indent = -2;
  for (let p = 0; p < path.length; p++) {
    const part = path[p];
    const last = p === path.length - 1;
    const targetIndent = indent + 2;
    const found = findChild(lines, start, end, targetIndent, part);
    if (last) {
      const childIndent = targetIndent + 2;
      const comment = found ? splitTrailingComment(found.rest).comment : '';
      const list = Array.isArray(entries) ? entries : [];
      if (!list.length) {
        const emptyLine = ' '.repeat(targetIndent) + part + ': {}' + comment;
        if (found) {
          const oldEnd = blockEnd(lines, found.index, found.indent);
          lines.splice(found.index, oldEnd - found.index, emptyLine);
        } else {
          let insertAt = (p === 0) ? lines.length : end;
          while (insertAt > start + 1 && isIgnorable(lines[insertAt - 1])) insertAt--;
          lines.splice(insertAt, 0, emptyLine);
        }
        return lines.join(eol) + (hadTrailingNewline ? eol : '');
      }
      const block = [' '.repeat(targetIndent) + part + ':' + comment];
      for (const entry of list) {
        if (entry && Array.isArray(entry.lines) && entry.lines.length) {
          block.push(...entry.lines);
        } else if (entry && entry.key != null) {
          block.push(' '.repeat(childIndent) + formatKey(entry.key) + ': {}');
        }
      }
      if (found) {
        const oldEnd = blockEnd(lines, found.index, found.indent);
        lines.splice(found.index, oldEnd - found.index, ...block);
      } else {
        let insertAt = (p === 0) ? lines.length : end;
        while (insertAt > start + 1 && isIgnorable(lines[insertAt - 1])) insertAt--;
        lines.splice(insertAt, 0, ...block);
      }
      return lines.join(eol) + (hadTrailingNewline ? eol : '');
    }
    if (!found) {
      const keyLine = ' '.repeat(targetIndent) + part + ':';
      let insertAt = (p === 0) ? lines.length : end;
      while (insertAt > start + 1 && isIgnorable(lines[insertAt - 1])) insertAt--;
      lines.splice(insertAt, 0, keyLine);
      start = insertAt;
      end = insertAt + 1;
      indent = targetIndent;
      continue;
    }
    indent = found.indent;
    start = found.index;
    end = blockEnd(lines, found.index, indent);
  }
  return lines.join(eol) + (hadTrailingNewline ? eol : '');
}

module.exports = { getScalar, setScalar, getMappingEntries, getMappingKeys, setMappingEntries, formatKey };


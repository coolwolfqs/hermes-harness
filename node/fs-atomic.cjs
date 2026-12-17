'use strict';

/**
 * Cross-platform atomic file write.
 * Writes a sibling temp file with the requested mode, then renames over the
 * destination. On Windows, rename may briefly fail with EPERM/EACCES/EBUSY
 * while antivirus or an indexer holds the destination; retry a few times.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

function writeFileAtomicSync(file, data, options) {
  const opts = options || {};
  const mode = typeof opts.mode === 'number' ? opts.mode : 0o600;
  const dir = path.dirname(file);
  if (opts.mkdir !== false) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(tmp, data, { mode });
    try { fs.chmodSync(tmp, mode); } catch { /* best effort */ }
    let lastError = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        fs.renameSync(tmp, file);
        lastError = null;
        break;
      } catch (e) {
        lastError = e;
        const retryable = e && ['EPERM', 'EACCES', 'EBUSY'].includes(e.code);
        if (!retryable || attempt === 4) throw e;
        sleepSync(15 * (attempt + 1));
      }
    }
    if (lastError) throw lastError;
    try { fs.chmodSync(file, mode); } catch { /* best effort */ }
    return true;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

module.exports = { writeFileAtomicSync };

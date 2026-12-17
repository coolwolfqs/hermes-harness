'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const history = require('../node/diagnostics-history.cjs');

test('diagnostics history keeps 10 newest redacted records and clears safely', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-diag-history-'));
  const file = path.join(dir, 'diagnostics-history.json');
  const base = 1800000000000;
  for (let i = 0; i < 13; i++) {
    history.record({
      at: base + i,
      ok: i % 2 === 0,
      mode: 'local',
      target: 'profile work',
      pluginVersion: '1.10.0',
      issueCount: i % 3,
      suggestionCount: i % 2,
      error: i % 2 ? 'Authorization: Bearer topsecret token=leak-me' : '',
      report: 'Hermes Harness diagnostics\nmode: local\nstatus: token=leak-me',
      extra: 'drop-me',
    }, { historyFile: file });
  }
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('topsecret'));
  assert.ok(!raw.includes('leak-me'));
  assert.ok(!raw.includes('drop-me'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const entries = history.list({ historyFile: file });
  assert.equal(entries.length, history.MAX_ENTRIES);
  assert.equal(entries[0].at, base + 12);
  assert.equal(entries[entries.length - 1].at, base + 3);
  assert.equal(entries[0].extra, undefined);
  assert.ok(!entries[0].report.includes('leak-me'));
  const cleared = history.clear({ historyFile: file });
  assert.equal(cleared.ok, true);
  assert.deepEqual(history.list({ historyFile: file }), []);
});

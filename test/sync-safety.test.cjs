'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const history = require('../node/sync-history.cjs');
const backups = require('../node/yaml-backup.cjs');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-sync-safety-'));
}

test('sync history keeps 20 newest redacted entries atomically', () => {
  const dir = tempDir();
  const file = path.join(dir, 'sync-history.json');
  const base = 1800000000000;
  for (let i = 0; i < 25; i++) {
    history.recordSync({
      at: base + i,
      ok: i % 2 === 0,
      providerId: 'newapi',
      profile: 'work',
      scope: 'url+models',
      changed: i % 3 === 0,
      changesCount: i % 4,
      warnings: ['no-models-in-source'],
      auto: true,
      autoSource: 'hermes-profile',
      baseUrl: 'https://api.example/v1',
      error: i % 2 === 0 ? '' : 'Authorization: Bearer toolongsecret token=leak-me',
      backup: '20261217-150000-123-abcdef.yaml',
      durationMs: 12 + i,
      extraSecret: 'must-not-be-stored',
    }, { historyFile: file });
  }
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes('toolongsecret'));
  assert.ok(!raw.includes('leak-me'));
  assert.ok(!raw.includes('must-not-be-stored'));
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  const entries = history.listHistory({ historyFile: file });
  assert.equal(entries.length, history.MAX_ENTRIES);
  assert.equal(entries[0].at, base + 24);
  assert.equal(entries[entries.length - 1].at, base + 5);
  assert.equal(entries[0].ok, true);
  assert.equal(entries[1].error, 'Authorization: [REDACTED] token=[REDACTED]');
  assert.equal(entries[0].backup, '20261217-150000-123-abcdef.yaml');
  assert.equal(entries[0].extraSecret, undefined);

  history.clearHistory({ historyFile: file });
  assert.deepEqual(history.listHistory({ historyFile: file }), []);

  fs.writeFileSync(file, '{broken');
  assert.deepEqual(history.listHistory({ historyFile: file }), []);
});

test('yaml backups roll, validate names and read exact content', () => {
  const dir = tempDir();
  const options = { dataDir: dir };
  assert.equal(backups.backupsRoot('bad name', options), null);
  const created = backups.createBackup('work', 'model:\n  base_url: https://old.example/v1\n', Object.assign({}, options, { now: new Date(2026, 11, 17, 9, 59, 0) }));
  assert.equal(created.ok, true);
  assert.match(created.name, /^\d{8}-\d{6}-\d{3}-[a-f0-9]{6}\.yaml$/);
  const file = path.join(backups.backupsRoot('work', options), created.name);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'model:\n  base_url: https://old.example/v1\n');

  for (let i = 0; i < 12; i++) {
    const made = backups.createBackup('work', 'config-' + i + '\n', Object.assign({}, options, {
      now: new Date(2026, 11, 17, 10, 0, i),
    }));
    assert.equal(made.ok, true);
  }
  const listed = backups.listBackups('work', options);
  assert.equal(listed.ok, true);
  assert.equal(listed.backups.length, backups.MAX_BACKUPS);
  assert.ok(listed.backups.every((b) => /^\d{8}-\d{6}-\d{3}-[a-f0-9]{6}\.yaml$/.test(b.name)));
  assert.ok(listed.backups[0].name >= listed.backups[listed.backups.length - 1].name);

  const read = backups.readBackup('work', listed.backups[0].name, options);
  assert.equal(read.ok, true);
  assert.ok(read.text.startsWith('config-'));

  assert.equal(backups.readBackup('work', '../escape.yaml', options).error, 'invalid-backup');
  assert.equal(backups.readBackup('work', '20261217-100000-000-abcdef.yaml', options).error, 'backup-not-found');
  assert.equal(backups.readBackup('../bad', listed.backups[0].name, options).error, 'invalid-profile');
  assert.equal(backups.createBackup('work', '', Object.assign({}, options, { maxBackups: 1 })).ok, true);
  assert.equal(backups.listBackups('work', options).backups.length, 1);
});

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

test('sync history merges consecutive unchanged successes and keeps notable entries', () => {
  const dir = tempDir();
  const file = path.join(dir, 'sync-history.json');
  const base = 1800000000000;
  const unchanged = (at, extra) => Object.assign({
    at, ok: true, providerId: 'newapi', profile: 'work', scope: 'url',
    changed: false, changesCount: 0, auto: true, autoSource: 'hermes-profile',
    baseUrl: 'https://api.example/v1', durationMs: 10,
  }, extra || {});

  for (let i = 0; i < 30; i++) {
    history.recordSync(unchanged(base + i * 60000, { operationId: 'sync-' + i, durationMs: 10 + i }), { historyFile: file });
  }
  let entries = history.listHistory({ historyFile: file });
  assert.equal(entries.length, 1);
  assert.equal(entries[0].repeatCount, 30);
  assert.equal(entries[0].firstAt, base);
  assert.equal(entries[0].lastAt, base + 29 * 60000);
  assert.equal(entries[0].at, base + 29 * 60000);
  assert.equal(entries[0].operationId, 'sync-29');
  assert.equal(entries[0].durationMs, 39);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, history.HISTORY_VERSION);

  // Failures, changes, warnings/backups and signature changes are never merged.
  history.recordSync(unchanged(base + 30 * 60000, { ok: false, error: 'sync-failed' }), { historyFile: file });
  entries = history.listHistory({ historyFile: file });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].ok, false);
  assert.equal(entries[0].repeatCount, 1);

  history.recordSync(unchanged(base + 31 * 60000, { operationId: 'sync-a' }), { historyFile: file });
  history.recordSync(unchanged(base + 32 * 60000, { operationId: 'sync-b' }), { historyFile: file });
  entries = history.listHistory({ historyFile: file });
  assert.equal(entries.length, 3);
  assert.equal(entries[0].repeatCount, 2);
  assert.equal(entries[0].firstAt, base + 31 * 60000);
  assert.equal(entries[0].operationId, 'sync-b');

  history.recordSync(unchanged(base + 33 * 60000, { changed: true, changesCount: 2, backup: '20261217-150000-123-abcdef.yaml' }), { historyFile: file });
  history.recordSync(unchanged(base + 34 * 60000, { baseUrl: 'https://other.example/v1' }), { historyFile: file });
  history.recordSync(unchanged(base + 35 * 60000, { baseUrl: 'https://other.example/v1' }), { historyFile: file });
  entries = history.listHistory({ historyFile: file });
  assert.equal(entries.length, 5);
  assert.equal(entries[0].repeatCount, 2);
  assert.equal(entries[0].baseUrl, 'https://other.example/v1');
  assert.equal(entries[1].changed, true);
  assert.equal(entries[1].repeatCount, 1);
  assert.equal(entries[1].backup, '20261217-150000-123-abcdef.yaml');
  assert.equal(entries[2].repeatCount, 2);

  // Material records keep rolling at 20 entries without no-change noise.
  for (let i = 0; i < 25; i++) {
    history.recordSync(unchanged(base + (40 + i) * 60000, { changed: true, changesCount: 1 }), { historyFile: file });
  }
  entries = history.listHistory({ historyFile: file });
  assert.equal(entries.length, history.MAX_ENTRIES);
  assert.ok(entries.every((entry) => entry.changed === true));
  assert.equal(entries[0].at, base + 64 * 60000);

  // Version 1 files are read with defaults and upgraded to version 2 on write.
  const legacyFile = path.join(dir, 'legacy-sync-history.json');
  const legacyEntry = {
    ok: true, providerId: 'newapi', profile: 'work', scope: 'url',
    changed: false, changesCount: 0, auto: true, autoSource: 'hermes-profile', baseUrl: 'https://api.example/v1',
  };
  fs.writeFileSync(legacyFile, JSON.stringify({
    version: 1,
    entries: [Object.assign({ at: base + 60000 }, legacyEntry), Object.assign({ at: base }, legacyEntry)],
  }));
  const migrated = history.listHistory({ historyFile: legacyFile });
  assert.equal(migrated.length, 1);
  assert.equal(migrated[0].repeatCount, 2);
  assert.equal(migrated[0].firstAt, base);
  assert.equal(migrated[0].lastAt, base + 60000);
  history.recordSync(unchanged(base + 120000), { historyFile: legacyFile });
  const stored = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
  assert.equal(stored.version, history.HISTORY_VERSION);
  assert.equal(stored.entries.length, 1);
  assert.equal(stored.entries[0].repeatCount, 3);

  // Oversized files fall back to empty and are rewritten on the next record.
  const bigFile = path.join(dir, 'big-sync-history.json');
  const bigEntries = [];
  for (let i = 0; i < 1500; i++) bigEntries.push({ at: base + i, ok: true, providerId: 'newapi', error: 'x'.repeat(190) });
  fs.writeFileSync(bigFile, JSON.stringify({ version: 2, entries: bigEntries }));
  assert.ok(fs.statSync(bigFile).size > history.MAX_FILE_BYTES);
  assert.deepEqual(history.listHistory({ historyFile: bigFile }), []);
  history.recordSync(unchanged(base), { historyFile: bigFile });
  const rewritten = JSON.parse(fs.readFileSync(bigFile, 'utf8'));
  assert.equal(rewritten.version, history.HISTORY_VERSION);
  assert.equal(rewritten.entries.length, 1);
});

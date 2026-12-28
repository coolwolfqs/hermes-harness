'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const diff = require('../node/yaml-diff.cjs');

test('yaml diff handles unchanged content, line endings and bounded redacted previews', () => {
  const same = diff.diffYaml('model:\n  provider: acme\n', 'model:\n  provider: acme\n');
  assert.equal(same.changed, false);
  assert.equal(same.added, 0);
  assert.equal(same.removed, 0);
  assert.deepEqual(same.preview, []);

  const eol = diff.diffYaml('model:\r\n  provider: acme\r\n', 'model:\n  provider: acme\n');
  assert.equal(eol.changed, true);
  assert.equal(eol.lineEndingsOnly, true);
  assert.equal(eol.added, 0);
  assert.equal(eol.removed, 0);
  assert.deepEqual(eol.preview, []);

  const changed = diff.diffYaml(
    'model:\n  provider: acme\n  api_key: old-secret-value\n  base_url: https://user:pw@example.test/v1\n',
    'model:\n  provider: acme\n  api_key: new-secret-value\n  base_url: https://user2:newpw@example.test/v1\n  added: 1\n'
  );
  assert.equal(changed.changed, true);
  assert.equal(changed.added, 3);
  assert.equal(changed.removed, 2);
  assert.ok(changed.preview.some((line) => line.startsWith('+ ')));
  assert.ok(changed.preview.some((line) => line.startsWith('- ')));
  const previewText = changed.preview.join('\n');
  assert.ok(!previewText.includes('old-secret-value'));
  assert.ok(!previewText.includes('new-secret-value'));
  assert.ok(!previewText.includes('user:pw@'));
  assert.ok(!previewText.includes('user2:newpw@'));
  assert.ok(previewText.includes('https://[REDACTED]@example.test/v1'));
  assert.match(previewText, /api_key: \[REDACTED\]/);

  const many = [];
  const manyBackup = [];
  for (let i = 0; i < 120; i++) {
    many.push('line-' + i + ': old');
    manyBackup.push('line-' + i + ': new');
  }
  const truncated = diff.diffYaml(many.join('\n'), manyBackup.join('\n'));
  assert.equal(truncated.previewTruncated, true);
  assert.equal(truncated.truncated, false);
  assert.ok(truncated.preview.length <= diff.MAX_PREVIEW_LINES);

  const huge = Array.from({ length: diff.MAX_DIFF_LINES + 5 }, (_, i) => 'k' + i + ': v').join('\n');
  const capped = diff.diffYaml(huge, huge + '\nextra: 1\n');
  assert.equal(capped.truncated, true);
});

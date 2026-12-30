'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('settings page defines responsive, theme-aware layout and accessible buttons', () => {
  const html = fs.readFileSync(path.join(ROOT, 'settings.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'settings.js'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/);
  assert.match(html, /@media \(max-width: 480px\)/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  for (const variable of ['--text-primary', '--text-secondary', '--border-default', '--surface-chip', '--status-success', '--status-warning', '--error-fg', '--focus-ring']) {
    assert.ok(html.includes('var(' + variable), 'missing theme variable usage: ' + variable);
  }
  assert.match(html, /overflow-wrap: anywhere/);
  assert.match(html, /\[hidden\] \{ display: none !important; \}/);
  assert.match(html, /id="status-badge"[^>]*role="status"/);
  assert.match(html, /id="health-state"[^>]*role="status"/);
  assert.match(html, /id="message"[^>]*aria-live="polite"/);
  assert.match(html, /id="health-summary"[^>]*aria-live="polite"/);
  assert.match(html, /id="health-history"[^>]*aria-live="polite"/);
  assert.match(html, /id="diagnostics-history"[^>]*aria-live="polite"/);
  assert.match(html, /id="sync-history"[^>]*aria-live="polite"/);

  const buttonTags = html.match(/<button\b[^>]*>/g) || [];
  assert.ok(buttonTags.length >= 13);
  for (const tag of buttonTags) {
    assert.match(tag, /type="button"/, 'button missing type: ' + tag);
    const id = (tag.match(/id="([^"]+)"/) || [])[1];
    assert.ok(id, 'button missing id: ' + tag);
    assert.ok(js.includes("$('" + id + "').addEventListener("), 'button has no handler: ' + id);
  }
  assert.ok(pkg.scripts['release-check']);
  assert.ok(pkg.scripts.verify.includes('release-check'));
});

test('all four READMEs stay synchronized on document structure and technical markers', () => {
  const files = ['README.md', 'README.zh-CN.md', 'README.ja.md', 'README.ko.md'];
  const markers = ['hermes_status', 'config.yaml', 'model-cache.json', 'sync-history.json', 'diagnostics-history.json', 'backups/<profile>/', '/app-context', 'npm run release-check'];
  const counts = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const marker of markers) assert.ok(text.includes(marker), file + ' missing ' + marker);
    const headings = (text.match(/^## /gm) || []).length;
    assert.ok(headings >= 6, file + ' has too few sections');
    counts.push(headings);
  }
  assert.equal(new Set(counts).size, 1, 'README section counts differ: ' + counts.join(','));
});

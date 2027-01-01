const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sampleManifest } = require('./check-sample.cjs');

const entry = '_expo/static/js/web/entry-' + '0'.repeat(32) + '.js';
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nforce-sample-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, data) => {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), data);
  };
  write('index.html', `<title>NForce</title><script src="/${entry}" defer></script>`);
  write(entry, 'Demo · Sample data only · Records reset on reload');
  return { root, write };
}

test('sample manifest contains verifiable static assets and requires an entry and warning', (t) => {
  const { root, write } = fixture(t);
  const files = sampleManifest(root);
  assert.deepEqual(files.map(f => f.file), ['public/' + entry, 'public/index.html']);
  assert.match(files[0].sha, /^[a-f0-9]{40}$/);
  assert.ok(files[0].size > 10);
  write(entry, 'No warning here');
  assert.throws(() => sampleManifest(root));
  write(entry, 'Sample data only');
  write('index.html', '<script src="https://example.invalid/app.js"></script>');
  assert.throws(() => sampleManifest(root));
});

test('sample release refuses configured backends, keys and source maps without echoing them', (t) => {
  const { root, write } = fixture(t);
  for (const value of [
    'https://tenant.supabase.co', 'sb_publishable_' + 'a'.repeat(25),
    'sb_secret_' + 'x'.repeat(26), 'eyJhbGci' + 'z'.repeat(24),
    '//# sourceMappingURL=data:application/json', '-----BEGIN PRIVATE KEY-----',
  ]) {
    write('_expo/static/js/web/split-' + '1'.repeat(32) + '.js', value);
    assert.throws(() => sampleManifest(root), error => !error.message.includes(value));
  }
});

test('sample release refuses extra source, hidden files, maps and symbolic links', (t) => {
  const { root, write } = fixture(t);
  for (const file of ['.env', 'users.json', 'src/app.js', entry + '.map', 'notes.sql']) {
    write(file, 'private');
    assert.throws(() => sampleManifest(root));
    fs.unlinkSync(path.join(root, file));
  }
  fs.symlinkSync(path.join(root, 'index.html'), path.join(root, 'favicon.ico'));
  assert.throws(() => sampleManifest(root));
});

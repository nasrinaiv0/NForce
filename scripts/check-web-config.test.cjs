const assert = require('node:assert/strict');
const test = require('node:test');
const { webMode } = require('./check-web-config.cjs');

const url = 'https://example.supabase.co';
const publishable = 'sb_publishable_' + 'a'.repeat(24);
const mode = (host, key) => webMode({ EXPO_PUBLIC_SUPABASE_URL: host, EXPO_PUBLIC_SUPABASE_KEY: key });
const legacy = (role, ref = 'example') =>
  'fixture.' + Buffer.from(JSON.stringify({ iss: 'supabase', role, ref })).toString('base64url') + '.fixture';

test('demo requires both settings to be absent', () => {
  assert.equal(webMode({}), 'demo');
  assert.throws(() => mode(url));
  assert.throws(() => mode('', publishable));
  assert.throws(() => mode('http://example.supabase.co', publishable));
  assert.throws(() => mode(url + '.invalid', publishable));
});

test('accepts hosted projects and public client key formats', () => {
  assert.equal(mode(url + '/', publishable), 'live');
  assert.equal(mode(url, legacy('anon')), 'live');
});

test('rejects private, malformed and mismatched keys without echoing values', () => {
  for (const key of ['sb_secret_' + 'z'.repeat(24), 'unknown', 'x.invalid.y', legacy('service_role'), legacy('anon', 'other')]) {
    assert.throws(() => mode(url, key), error => !error.message.includes(key));
  }
});

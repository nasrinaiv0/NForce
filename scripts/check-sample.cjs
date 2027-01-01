const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Check the actual directory selected for the public demo, even if the last
// Expo command produced a different build. Never print matched bytes or keys.
const forbidden =
  /nforce-synthetic|sb_(?:secret|publishable)_[\w-]{10,}|eyJhbGci[\w-]{20,}|sourceMappingURL\s*=|[\w-]+\.supabase\.co\b|BEGIN (?:RSA |EC |OPENSSH |)PRIVATE KEY|gh[pousr]_[a-z0-9]{30,}/i;
const bundle = /^_expo\/static\/js\/web\/[\w.[\]-]+-[a-f0-9]{32}\.js$/;
const style = /^_expo\/static\/css\/[\w.-]+-[a-f0-9]{32}\.css$/;
const asset = /^assets\/(?:assets\/brand\/logo|__node_modules\/(?:@expo-google-fonts|expo-router)\/[\w./-]+)\.[a-f0-9]{32}(?:@\dx)?\.(?:png|ttf)$/;
const refuse = () => {
  throw new Error('The export failed the NForce sample-only release check. Rebuild in demo mode and inspect the output.');
};

function sampleManifest(root) {
  const files = [];
  let html = '';
  const notices = new Set();
  function visit(relative) {
    const absolute = path.join(root, relative);
    const info = fs.lstatSync(absolute);
    if (info.isDirectory()) {
      for (const name of fs.readdirSync(absolute).sort()) {
        if (name.startsWith('.')) return refuse();
        visit(relative ? relative + '/' + name : name);
      }
      return;
    }
    if (!info.isFile() || !info.size || info.size > 15 * 1024 ** 2) return refuse();
    if (!['index.html', 'metadata.json', 'favicon.ico'].includes(relative) &&
      !bundle.test(relative) && !style.test(relative) && !asset.test(relative)) return refuse();
    const bytes = fs.readFileSync(absolute);
    const text = bytes.toString('latin1');
    if (forbidden.test(text)) return refuse();
    if (relative === 'index.html') html = text;
    if (relative === 'metadata.json' && !/^{"version":0,"bundler":"metro","fileMetadata":{}}$/.test(text.trim())) return refuse();
    if (bundle.test(relative) && text.includes('Sample data only') && text.includes('Records reset on reload')) notices.add(relative);
    // The Vercel static upload protocol uses a SHA-1 file identifier.
    files.push({ file: 'public/' + relative, size: bytes.length, sha: createHash('sha1').update(bytes).digest('hex') });
  }
  visit('');
  const paths = new Set(files.map(f => f.file.slice('public/'.length)));
  const scripts = [...html.matchAll(/<script src="\/([^"]+)" defer><\/script>/g)].map(m => m[1]);
  if (!html.includes('<title>NForce</title>') ||
    scripts.length !== (html.match(/<script\b/gi) || []).length ||
    !scripts.every(s => bundle.test(s) && paths.has(s)) ||
    !scripts.some(s => /\/entry-[a-f0-9]{32}\.js$/.test(s)) ||
    !scripts.some(s => notices.has(s))) return refuse();
  for (const [, src] of html.matchAll(/\b(?:href|src)="([^"]+)"/gi)) {
    if (!src.startsWith('/') || !paths.has(src.slice(1))) return refuse();
  }
  return files;
}

if (require.main === module) {
  const files = sampleManifest(process.argv[2] || path.join(__dirname, '../apps/mobile/dist'));
  console.log('NForce sample export verified. ' + files.length + ' files, ' + files.reduce((n, f) => n + f.size, 0) + ' bytes.');
}
module.exports = { sampleManifest };

const path = require('node:path');

// The client key is bundled into public JavaScript. Check its kind, never print it.
// This is a packaging check. Supabase still authenticates and authorizes each call.
function isPublicKey(key, project) {
  if (/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(key)) return true;
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(key)) return false;
  try {
    const info = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString());
    return info.role === 'anon' && info.ref === project && info.iss === 'supabase';
  } catch {
    return false;
  }
}

function webMode(env) {
  const url = (env.EXPO_PUBLIC_SUPABASE_URL ?? '').trim();
  const key = (env.EXPO_PUBLIC_SUPABASE_KEY ?? '').trim();
  if (!url && !key) return 'demo';
  const project = /^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/.exec(url)?.[1];
  if (!project || !isPublicKey(key, project)) {
    throw new Error('Provide the hosted Supabase URL and matching public client key, or omit both for the sample demo.');
  }
  return 'live';
}

if (require.main === module) {
  process.env.NODE_ENV ||= 'production';
  require('@expo/env').loadProjectEnv(path.resolve(__dirname, '../apps/mobile'));
  console.log(webMode(process.env) === 'demo' ? 'NForce demo build — sample data only' : 'NForce Supabase client build');
}

module.exports = { webMode };

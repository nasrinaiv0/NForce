import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';

import './polyfills';
import { consumeWebCallback } from './recovery';
import { nativeSessionStorage } from './nativeSessionStorage';

/**
 * Supabase connection. Both values are public by design: the URL and the
 * publishable (anon) key only allow what row-level security and the
 * SECURITY DEFINER functions permit for the signed-in user. Never put a
 * secret or service-role key here.
 *
 * Set them as EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_KEY (in
 * `apps/mobile/.env.local` for development, and in the hosting provider's
 * environment for web builds). Omit both for the public demo.
 */
export const SUPABASE_URL = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').trim().replace(/\/$/, '');
export const SUPABASE_KEY = (process.env.EXPO_PUBLIC_SUPABASE_KEY ?? '').trim();
export const liveConfigured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(SUPABASE_URL) && SUPABASE_KEY.length > 20;

let client: SupabaseClient | undefined;

export function supabase(): SupabaseClient {
  if (!liveConfigured) throw new Error('Supabase is not configured.');
  client ??= createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      // Native uses the OS vault. Web remains memory-only; no insecure fallback.
      persistSession: nativeSessionStorage !== undefined,
      ...(nativeSessionStorage !== undefined ? { storage: nativeSessionStorage } : {}),
      autoRefreshToken: true,
      flowType: Platform.OS === 'web' ? 'implicit' : 'pkce',
      // Email confirmation links land on the web app with the session in the URL.
      detectSessionInUrl: Platform.OS === 'web'
        ? (url,params)=>consumeWebCallback(url,params,path=>window.history.replaceState(window.history.state,'',path))
        : false,
    },
  });
  return client;
}

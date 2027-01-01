export const recoveryRedirect = 'nforce://reset-password';

/** Supabase has already copied the callback parameters when this predicate
 * runs. Remove the transient fragment from this history entry even if the
 * link is incomplete, rejected by the service, or later cancelled. */
export function consumeWebCallback(
  url: URL, params: Record<string,string>, replace: (path:string)=>void,
):boolean {
  const fragment=new URLSearchParams(url.hash.slice(1));
  const fields=['access_token','refresh_token','token_type','expires_in','expires_at','type','error','error_code','error_description'];
  const callback=!!(params.access_token||params.error||params.error_description||params.error_code);
  if (!fields.some(k=>fragment.has(k)&&k!=='type') && !fragment.getAll('type').includes('recovery')) return callback;
  replace(url.pathname+url.search);
  // A mixed or duplicate callback must never turn a reset into regular sign-in.
  if(fields.some(k=>fragment.getAll(k).length>1||url.searchParams.has(k)))return false;
  return callback;
}

export function nativeRecovery(value: string): { code: string } | { expired: true } | undefined {
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'nforce:' ||
      url.host !== 'reset-password' ||
      url.username ||
      url.password ||
      (url.pathname !== '' && url.pathname !== '/')
    )
      return;
    const codes = url.searchParams.getAll('code');
    if (!url.hash && !url.searchParams.has('error') && codes.length === 1 && codes[0]) return { code: codes[0] };
    return { expired: true };
  } catch {
    return;
  }
}

interface RecoveryAuth {
  getSession(): Promise<{ data: { session: { user: { id: string } } | null } }>;
  updateUser(change: { password: string }): Promise<{ error: unknown }>;
}

export async function changeRecoveredPassword(auth: RecoveryAuth, account: string, password: string, confirmation: string) {
  if (!account || password.length < 8 || password !== confirmation || (await auth.getSession()).data.session?.user.id !== account)
    throw new Error('Invalid recovery');
  const { error } = await auth.updateUser({ password });
  if (error) throw error;
}

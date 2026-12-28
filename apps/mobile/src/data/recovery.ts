export const recoveryRedirect = 'nforce://reset-password';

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

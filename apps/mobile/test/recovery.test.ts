import { describe, expect, it, vi } from 'vitest';
import { changeRecoveredPassword, nativeRecovery } from '@/data/recovery';

describe('password recovery', () => {
  it('accepts only one PKCE code on the registered native return', () => {
    expect(nativeRecovery('nforce://reset-password?code=abc')).toEqual({ code: 'abc' });
    expect(nativeRecovery('nforce://reset-password?error=expired')).toEqual({ expired: true });
    expect(nativeRecovery('nforce://reset-password?code=a&code=b')).toEqual({ expired: true });
    expect(nativeRecovery('nforce://reset-password#access_token=unused')).toEqual({ expired: true });
    for (const url of ['https://example.org?code=x', 'nforce://other?code=x', 'nforce://reset-password.example?code=x', 'invalid'])
      expect(nativeRecovery(url)).toBeUndefined();
  });
  it('requires matching passwords and the same recovery session', async () => {
    const update = vi.fn(async () => ({ error: null }));
    const auth = { getSession: async () => ({ data: { session: { user: { id: 'one' } } } }), updateUser: update };
    for (const args of [
      ['two', 'new-value', 'new-value'],
      ['one', 'short', 'short'],
      ['one', 'new-value', 'typo'],
    ] as const)
      await expect(changeRecoveredPassword(auth, args[0], args[1], args[2])).rejects.toThrow();
    expect(update).not.toHaveBeenCalled();
    await changeRecoveredPassword(auth, 'one', 'new-value', 'new-value');
    expect(update).toHaveBeenCalledWith({ password: 'new-value' });
  });
});

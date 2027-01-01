import { describe, expect, it, vi } from 'vitest';
import { changeRecoveredPassword, consumeWebCallback, nativeRecovery } from '@/data/recovery';

describe('password recovery', () => {
  it('accepts only one PKCE code on the registered native return', () => {
    expect(nativeRecovery('nforce://reset-password?code=abc')).toEqual({ code: 'abc' });
    expect(nativeRecovery('nforce://reset-password?error=expired')).toEqual({ expired: true });
    expect(nativeRecovery('nforce://reset-password?code=a&code=b')).toEqual({ expired: true });
    expect(nativeRecovery('nforce://reset-password#access_token=unused')).toEqual({ expired: true });
    for (const url of ['https://example.org?code=x', 'nforce://other?code=x', 'nforce://reset-password.example?code=x', 'invalid'])
      expect(nativeRecovery(url)).toBeUndefined();
  });
  it('removes callback fragments while preserving ordinary navigation',()=>{
    const replace=vi.fn();
    const flow=(part:string)=>consumeWebCallback(new URL('https://app.example/return?lang=en'+part),
      Object.fromEntries(new URLSearchParams(part.slice(1))),replace);
    expect(flow('#team')).toBe(false);
    expect(replace).not.toHaveBeenCalled();
    expect(flow('#type=recovery&access_token=fixture')).toBe(true);
    expect(flow('#type=recovery')).toBe(false);
    expect(flow('#error_code=otp_expired')).toBe(true);
    expect(flow('#type=recovery&type=signup&access_token=fixture')).toBe(false);
    expect(flow('#type=signup&access_token=fixture')).toBe(true);
    expect(replace.mock.calls).toEqual(Array(5).fill(['/return?lang=en']));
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

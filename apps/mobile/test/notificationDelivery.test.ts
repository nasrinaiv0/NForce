import { describe, expect, it } from 'vitest';
import { sampleDelivery, readDelivery, confirmedDelivery, deliveryArguments } from '@/data/notificationDelivery';
const admin = { organizationId: 'org', actor: 'owner', admin: true },
  lead = { ...admin, actor: 'lead', admin: false };
const personal = { scope: 'personal', version: 0, email: true, push: false, invitations: false } as const;
const enable = { ...personal, scope: 'organization', push: true, invitations: true } as const;
describe('notification consent', () => {
  it('isolates the organization channel switches, employee consent and addresses', () => {
    const sample = sampleDelivery();
    const before = sample.read(admin);
    expect(before.canEmail).toBe(false);
    expect(() => sample.save(lead, personal)).toThrow();
    expect(() => sample.save(lead, enable)).toThrow();
    const active = sample.save(admin, enable);
    expect(active.email).toBe(false);
    expect(sample.read(lead)).toMatchObject({ admin: null, email: false, canEmail: true });
    expect(sample.read({ ...lead, organizationId: 'other' }).canEmail).toBe(false);
    const after = sample.save(lead, personal);
    expect(after.email).toBe(true);
    expect(sample.read(admin).email).toBe(false);
    expect(() => sample.save(lead, personal)).toThrow();
    expect(() => sample.save(lead, { ...personal, version: 1, invitations: true })).toThrow();
    sample.save(admin, { ...enable, version: 1, email: false, push: false });
    expect(sample.read(lead)).toMatchObject({ email: true, canEmail: false });
    expect(sample.save(lead, { ...personal, version: 1, email: false }).email).toBe(false);
  });
  it('allows only the server-bound viewer and version without a supplied email, endpoint or provider key', () => {
    const sample = sampleDelivery();
    const current = sample.read(admin);
    const args = deliveryArguments(admin, current, enable);
    expect(args).toEqual({
      p_organization_id: 'org',
      p_actor: 'owner',
      p_version: 0,
      p_scope: 'organization',
      p_email: true,
      p_push: true,
      p_invitations: true,
    });
    for (const patch of [
      { actor: 'other' },
      { organizationId: 'other' },
      { admin: null },
      { destination: 'other@example.test' },
      { admin: { ...current.admin, endpoint: 'http://another.org' } },
    ])
      expect(() => readDelivery({ ...current, ...patch }, admin)).toThrow();
    for (const patch of [{ version: 2 }, { provider: 'other' }, { token: 'fake' }, { scope: 'any' }])
      expect(() => deliveryArguments(admin, current, { ...enable, ...patch } as typeof enable)).toThrow();
    const result = sample.save(admin, enable);
    expect(confirmedDelivery(result, admin, enable)).toEqual(result);
    expect(() => confirmedDelivery(current, admin, enable)).toThrow();
    expect(() => confirmedDelivery({ ...result, admin: { ...result.admin, push: false } }, admin, enable)).toThrow();
  });
});

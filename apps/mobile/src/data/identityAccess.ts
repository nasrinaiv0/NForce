import { ROLE_TEMPLATES, type RoleTemplate } from '@nforce/core';
import { z } from 'zod';

import { ApiError } from './types';

export type IdentityViewer = {
  backend: 'demo' | 'live';
  organizationId: string;
  userId: string;
  role: RoleTemplate;
};
export type IdentityFailure = 'unavailable' | 'forbidden' | 'stale' | 'invalid' | 'code' | 'sso' | 'verify' | 'expired';
export class IdentityError extends ApiError {
  constructor(override readonly code: IdentityFailure) {
    super(code, code);
  }
}

const domain = z
  .string()
  .max(253)
  .regex(/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
const origin = z.string().refine((value) => value.startsWith('https://') && domain.safeParse(value.slice(8)).success);
const brand = z.strictObject({
  name: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9 &.,'()-]+$/)
    .refine((v) => v.trim() === v),
  color: z.enum(['navy', 'teal', 'plum', 'forest', 'slate']),
});
const loginSchema = z.strictObject({
  domain,
  brand: brand.nullable(),
  sso: z
    .strictObject({ providerId: z.uuid().nullable(), idpOrigin: origin, webOrigin: origin, required: z.boolean() })
    .nullable(),
});
export type IdentityLogin = z.infer<typeof loginSchema>;
export type IdentityBrand = z.infer<typeof brand>;

/** Accept a host or a complete address. Never send the local part for discovery. */
export function identityDomain(input: string): string | undefined {
  if (input.length > 512) return;
  const value = input.trim();
  if (!/^[\x21-\x7e]+$/.test(value)) return;
  const fields = value.split('@');
  if (fields.length > 2 || (fields.length === 2 && !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(fields[0] ?? ''))) return;
  const parsed = domain.safeParse(fields.at(-1)?.toLowerCase());
  return parsed.success ? parsed.data : undefined;
}

export function parseIdentityLogin(requested: string, input: unknown): IdentityLogin | null {
  if (input === null) return null;
  const value = loginSchema.safeParse(input);
  if (!value.success || value.data.domain !== requested || (!value.data.brand && !value.data.sso))
    throw new IdentityError('unavailable');
  return value.data;
}

export const identityPolicySchema = z.strictObject({
  mfa: z.enum(['optional', 'admins', 'all']),
  sso: z.enum(['off', 'optional', 'required']),
  hours: z.literal([0, 8, 24, 168]),
  branding: z.boolean(),
});
export type IdentityPolicy = z.infer<typeof identityPolicySchema>;
const timestamp = z.iso.datetime({ offset: true });
const revision = z.number().int().nonnegative().max(2147483647);
const statusSchema = z
  .strictObject({
    userId: z.string().min(1),
    organizationId: z.string().min(1),
    role: z.enum(ROLE_TEMPLATES),
    access: z.enum(['ready', 'verify', 'sso', 'expired']),
    level: z.enum(['aal1', 'aal2']),
    enrolled: z.boolean(),
    requiresMfa: z.boolean(),
    sso: z.boolean(),
    expiresAt: timestamp.nullable(),
  })
  .refine(
    (s) =>
      (!s.enrolled || s.requiresMfa) &&
      (s.level !== 'aal2' || s.enrolled) &&
      (s.access !== 'ready' || !s.requiresMfa || s.level === 'aal2'),
  );
export type IdentityStatus = z.infer<typeof statusSchema>;
const deviceSchema = z.strictObject({
  current: z.boolean(),
  started: timestamp,
  updated: timestamp,
  platform: z.enum(['android', 'ios', 'windows', 'mac', 'linux', 'other']),
  browser: z.enum(['edge', 'firefox', 'chrome', 'safari', 'other']),
});
export type IdentityDevice = z.infer<typeof deviceSchema>;
const managementSchema = z.strictObject({
  version: revision,
  canEdit: z.boolean(),
  policy: identityPolicySchema,
  domain: brand.extend({ domain, provider: z.boolean(), validUntil: timestamp }).nullable(),
  history: z.array(identityPolicySchema.extend({ at: timestamp, version: revision })).max(5),
});
export type IdentityManagement = z.infer<typeof managementSchema>;
const overviewSchema = z.strictObject({
  status: statusSchema,
  admin: managementSchema.nullable(),
  sessionCount: z.number().int().nonnegative(),
  sessions: z.array(deviceSchema).max(50),
});
export type IdentityOverview = z.infer<typeof overviewSchema>;

export function parseIdentityStatus(viewer: IdentityViewer, input: unknown): IdentityStatus {
  const result = statusSchema.safeParse(input);
  if (!result.success) throw new IdentityError('unavailable');
  const s = result.data;
  if (s.userId !== viewer.userId || s.organizationId !== viewer.organizationId || s.role !== viewer.role)
    throw new IdentityError('forbidden');
  if (s.expiresAt && Date.parse(s.expiresAt) <= Date.now() && viewer.backend === 'live') return { ...s, access: 'expired' };
  return s;
}
export function requireReady(s: IdentityStatus) {
  if (s.access !== 'ready') throw new IdentityError(s.access);
  return s;
}
export function parseIdentityOverview(viewer: IdentityViewer, input: unknown): IdentityOverview {
  const result = overviewSchema.safeParse(input);
  if (!result.success) throw new IdentityError('unavailable');
  const { admin, status, sessions, sessionCount } = result.data;
  requireReady(parseIdentityStatus(viewer, status));
  if (admin && viewer.role !== 'owner' && (viewer.role !== 'org_admin' || admin.canEdit)) throw new IdentityError('forbidden');
  if (sessions.length !== Math.min(sessionCount, 50) || (sessionCount && sessions.filter((s) => s.current).length !== 1))
    throw new IdentityError('unavailable');
  return result.data;
}

export function validateIdentityChange(version: number, policy: IdentityPolicy): IdentityPolicy {
  const parsed = identityPolicySchema.safeParse(policy);
  if (!revision.safeParse(version).success || !parsed.success) throw new IdentityError('invalid');
  return parsed.data;
}

export type IdentityFactor = { id: string; created?: string };
/** Only passed directly to the transient verification form. Never a query or mutation result. */
export type IdentityChallenge = { factors: IdentityFactor[] } & (
  | { kind: 'setup'; secret: string }
  | { kind: 'challenge' }
  | { kind: 'demo'; enrolling: boolean }
);
export interface IdentityAdapter {
  viewer: IdentityViewer;
  status(): Promise<IdentityStatus>;
  overview(): Promise<IdentityOverview>;
  save(version: number, policy: IdentityPolicy): Promise<IdentityOverview>;
  start(): Promise<IdentityChallenge>;
  verify(factorId: string, code: string): Promise<IdentityStatus>;
  cancel(): Promise<void>;
  signOut(scope: 'others' | 'local'): Promise<void>;
  simulateSignIn?(sso: boolean): Promise<void>;
}

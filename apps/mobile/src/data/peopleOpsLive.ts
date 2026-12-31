import type { SupabaseClient } from '@supabase/supabase-js';
import {
  detailRef,
  detailSchema,
  fail,
  guardCommand,
  parseChange,
  parseSnapshot,
  type PeopleOpsApi,
  type Viewer,
} from './peopleOps';

/** No raw server messages or validation dumps can reach the query logger. */
function reject(code: string, message: string): never {
  if (code === '42501') fail('forbidden');
  if (code === '40001') fail('stale');
  if (code === '23505') fail('duplicate');
  if (code === '22023') {
    if (message === 'ineligible' || message === 'incomplete' || message === 'unread') fail(message);
    fail('invalid');
  }
  fail('unavailable');
}

export function livePeopleOps(client: Pick<SupabaseClient, 'rpc'>, viewer: Viewer, isCurrent: () => boolean): PeopleOpsApi {
  const rpc = async (name: string, args: Record<string, unknown> = {}) => {
    if (!isCurrent()) fail('forbidden');
    const result = await Promise.resolve(
      client.rpc(name, {
        p_organization_id: viewer.organization,
        p_viewer: viewer.viewer,
        p_access: viewer.access,
        ...args,
      }),
    ).catch(() => fail('unavailable'));
    if (!isCurrent()) fail('forbidden');
    if (result.error) reject(result.error.code, result.error.message);
    return result.data as unknown;
  };
  return {
    read: async () => parseSnapshot(await rpc('people_ops_workspace'), viewer),
    detail: async (input) => {
      const ref = detailRef.safeParse(input);
      if (!ref.success) fail('invalid');
      if (ref.data.kind === 'case' && viewer.access !== 'hr') fail('forbidden');
      const parsed = detailSchema.safeParse(await rpc('people_ops_detail', { p_request: ref.data }));
      if (!parsed.success) fail('unavailable');
      const d = parsed.data;
      if (d.id !== ref.data.id || d.version !== ref.data.version || d.kind !== ref.data.kind) fail('stale');
      return d;
    },
    save: async (input) => {
      const c = parseChange(input);
      guardCommand(viewer, c);
      return parseSnapshot(await rpc('people_ops_save', { p_change: c }), viewer);
    },
  };
}

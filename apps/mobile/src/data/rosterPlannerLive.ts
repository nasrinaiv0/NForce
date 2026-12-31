import type { SupabaseClient } from '@supabase/supabase-js';
import {
  checkRange,
  fail,
  guard,
  parseCommand,
  parseSnapshot,
  type PlannerApi,
  type PlannerRange,
  type PlannerViewer,
} from './rosterPlanner';

/** Accept only documented RPC responses and error codes. Never log transport payloads. */
export function liveRosterPlanner(
  client: Pick<SupabaseClient, 'rpc'>,
  viewer: PlannerViewer,
  current: () => boolean,
): PlannerApi {
  async function call(name: string, r: PlannerRange, args: Record<string, unknown> = {}): Promise<unknown> {
    checkRange(r);
    if (!current()) fail('forbidden');
    const response = await Promise.resolve()
      .then(() =>
        client.rpc(name, {
          p_organization_id: viewer.organization,
          p_viewer: viewer.viewer,
          p_role: viewer.role,
          p_from: r.from,
          p_days: r.days,
          ...args,
        }),
      )
      .catch(() => fail('unavailable'));
    if (!current()) fail('forbidden');
    if (response.error) {
      const { code, message } = response.error;
      if (code === '42501') fail('forbidden');
      if (code === '40001') fail('stale');
      if (code === '23505') fail('duplicate');
      if (code === '22023') {
        if (
          message === 'future' ||
          message === 'overlap' ||
          message === 'rest' ||
          message === 'absence' ||
          message === 'timezone' ||
          message === 'partner'
        )
          fail(message);
        fail('invalid');
      }
      fail('unavailable');
    }
    return response.data;
  }
  return {
    read: async (r) => parseSnapshot(await call('roster_planner', r), viewer, r),
    async save(edit, raw) {
      const change = parseCommand(raw);
      guard(viewer, change);
      if (!Number.isSafeInteger(edit.version) || edit.version < 0 || !edit.basis) fail('stale');
      const result = await call('save_roster_plan', edit, { p_version: edit.version, p_basis: edit.basis, p_change: change });
      if (result !== edit.version + 1) fail('unavailable');
      return result;
    },
  };
}

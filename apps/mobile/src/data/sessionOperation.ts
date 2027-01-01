import { ApiError } from './types';

export type SessionView = readonly ['demo' | 'live', string | undefined, string | undefined, string | undefined];
export interface ActiveView {
  view: SessionView;
  membership?: string;
  generation: number;
}

/** Bind actions to the session that rendered the form. A queued action must
 * not silently switch tenants, or populate a new session's cache on arrival. */
export function sessionOperation<T>(expected: SessionView | undefined, current: () => ActiveView, client: () => T) {
  const origin = current();
  const view = expected ?? origin.view;
  const check = () => {
    const now = current();
    if (
      !view[1] ||
      !view[2] ||
      !view[3] ||
      origin.generation !== now.generation ||
      origin.membership !== now.membership ||
      view.some((v, i) => v !== now.view[i] || v !== origin.view[i])
    )
      throw new ApiError('forbidden', 'Your workspace changed. Reopen this view.');
  };
  return async <R>(operation: (source: T) => Promise<R>): Promise<R> => {
    check();
    try {
      return await operation(client());
    } finally {
      check();
    }
  };
}

/** Fixed diagnostic labels only. Do not pass an Error, URL, query key, input
 * value, server message or stack to a browser console or log collector. */
export function failureKind(error: unknown) {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'server_error':
        return 'service';
      case 'clock_storage':
        return 'local-storage';
      case 'too_large':
        return 'record-limit';
      default:
        return null;
    }
  }
  if (error instanceof TypeError) return 'transport-or-type';
  return 'unexpected';
}

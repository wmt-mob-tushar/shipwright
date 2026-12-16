import type { Health } from '@shipwright/shared';

/**
 * Account and key health (OmniRoute's 3-layer idea, applied per account):
 * Healthy → (429) Cooling with exponential backoff → Retrying → Healthy; 401 → Expired (terminal).
 */
export interface HealthState {
  health: Health;
  coolingUntil: string | null;
  failures: number;
}

const BASE_MS = { login: 5_000, key: 3_000 };
const MAX_MS = 5 * 60_000;

export type HealthSignal =
  | { kind: 'rate_limited'; retryAfterMs?: number; resetsAt?: string | null }
  | { kind: 'auth_failed' }
  | { kind: 'server_error' }
  | { kind: 'success' };

export function nextHealth(state: HealthState, signal: HealthSignal, isLogin: boolean, now = Date.now()): HealthState {
  switch (signal.kind) {
    case 'success':
      return { health: 'healthy', coolingUntil: null, failures: 0 };
    case 'auth_failed':
      return { health: 'expired', coolingUntil: null, failures: state.failures + 1 };
    case 'rate_limited': {
      const failures = state.failures + 1;
      const backoff = Math.min(MAX_MS, (isLogin ? BASE_MS.login : BASE_MS.key) * 2 ** (failures - 1));
      // A plan window that reports its reset time cools until then.
      const until = signal.resetsAt
        ? Date.parse(signal.resetsAt)
        : now + (signal.retryAfterMs && signal.retryAfterMs > 0 ? signal.retryAfterMs : backoff);
      return { health: 'cooling', coolingUntil: new Date(until).toISOString(), failures };
    }
    case 'server_error': {
      const failures = state.failures + 1;
      // Pause the account after a streak (8 for logins, 12 for keys), then one probe after 60/30 s.
      const limit = isLogin ? 8 : 12;
      if (failures >= limit)
        return {
          health: 'cooling',
          coolingUntil: new Date(now + (isLogin ? 60_000 : 30_000)).toISOString(),
          failures,
        };
      return { ...state, failures };
    }
  }
}

/** Effective health right now: a cooling account whose time has passed is retrying. */
export function effectiveHealth(state: HealthState, now = Date.now()): Health {
  if (state.health === 'cooling' && state.coolingUntil && Date.parse(state.coolingUntil) <= now) return 'retrying';
  return state.health;
}

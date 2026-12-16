import { useCallback, useSyncExternalStore } from 'react';

/**
 * Open session tabs of the Agents page, like editor tabs. One list per scope ("global" for /agents, the app id for
 * /apps/$appId/agents), kept in localStorage so they survive a restart. At most MAX_TABS: opening one more closes the
 * oldest.
 */
export const MAX_TABS = 8;
const KEY = (scope: string) => `sw.sessionTabs.${scope}`;
const EVENT = 'sw:session-tabs';

const cache = new Map<string, string[]>();

function read(scope: string): string[] {
  const hit = cache.get(scope);
  if (hit) return hit;
  let list: string[] = [];
  try {
    const raw = JSON.parse(localStorage.getItem(KEY(scope)) ?? '[]');
    if (Array.isArray(raw)) list = raw.filter((x): x is string => typeof x === 'string').slice(-MAX_TABS);
  } catch {
    /* a broken entry starts empty */
  }
  cache.set(scope, list);
  return list;
}

function write(scope: string, list: string[]) {
  cache.set(scope, list);
  try {
    localStorage.setItem(KEY(scope), JSON.stringify(list));
  } catch {
    /* storage full or blocked: the tabs still work for this run */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function openSessionTab(scope: string, id: string) {
  const list = read(scope);
  if (list.includes(id)) return;
  write(scope, [...list, id].slice(-MAX_TABS));
}

/** Removes a tab and returns the id to show instead (the right neighbour, else the left one, else null). */
export function closeSessionTab(scope: string, id: string): string | null {
  const list = read(scope);
  const i = list.indexOf(id);
  if (i < 0) return null;
  const next = list.filter((x) => x !== id);
  write(scope, next);
  return next[i] ?? next[i - 1] ?? null;
}

const subscribe = (cb: () => void) => {
  const onStorage = (e: StorageEvent) => {
    if (e.key?.startsWith('sw.sessionTabs.')) {
      cache.clear();
      cb();
    }
  };
  window.addEventListener(EVENT, cb);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener('storage', onStorage);
  };
};

export function useSessionTabs(scope: string) {
  const tabs = useSyncExternalStore(subscribe, () => read(scope));
  const open = useCallback((id: string) => openSessionTab(scope, id), [scope]);
  const close = useCallback((id: string) => closeSessionTab(scope, id), [scope]);
  return { tabs, open, close };
}

/** The list screen (board or sessions) last shown per scope, so Esc in a session goes back to it. */
const lastList = new Map<string, 'board' | 'sessions'>();
export const rememberList = (scope: string, list: 'board' | 'sessions'): void => {
  lastList.set(scope, list);
};
export const lastListOf = (scope: string) => lastList.get(scope) ?? 'board';

export const scopeKey = (appId?: string) => appId ?? 'global';

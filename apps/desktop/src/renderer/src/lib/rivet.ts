import { useSyncExternalStore } from 'react';

/**
 * The Ask Rivet slide-over (Ctrl/Cmd+J, the top-bar button, an app's "Ask Rivet", the ⌘K "Ask Rivet: …" item).
 * `draft` pre-fills the composer; `send` sends it at once.
 */
export interface RivetPanelState {
  open: boolean;
  draft: string;
  send: boolean;
  /** Force a scope (an app's header opens its own chat). */
  appId: string | null;
  /** Bumped on every open, so the panel re-reads draft/send. */
  nonce: number;
}

let state: RivetPanelState = { open: false, draft: '', send: false, appId: null, nonce: 0 };
const listeners = new Set<() => void>();
const set = (next: Partial<RivetPanelState>) => {
  state = { ...state, ...next };
  for (const l of listeners) l();
};

export function openRivet(opts: { draft?: string; send?: boolean; appId?: string | null } = {}) {
  set({ open: true, draft: opts.draft ?? '', send: !!opts.send, appId: opts.appId ?? null, nonce: state.nonce + 1 });
}
export const closeRivet = () => set({ open: false, send: false });
export const toggleRivet = () => (state.open ? closeRivet() : openRivet());

export function useRivetPanel(): RivetPanelState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}

/** Page context from the current route: which app, session, step or document you are looking at. */
export function pageContext(path: string, search: Record<string, unknown>) {
  const appId = /^\/apps\/(app_[^/]+)/.exec(path)?.[1] ?? (typeof search.app === 'string' ? search.app : null);
  const sessionId =
    /\/session\/(ses_[^/?]+)/.exec(path)?.[1] ??
    (typeof search.id === 'string' && search.id.startsWith('ses_') ? search.id : null);
  const doc = typeof search.file === 'string' ? search.file : null;
  const step = typeof search.step === 'string' ? search.step : null;
  const query = new URLSearchParams(
    Object.entries(search)
      .filter(([, v]) => typeof v === 'string' || typeof v === 'number')
      .map(([k, v]) => [k, String(v)]),
  ).toString();
  return { route: `${path}${query ? `?${query}` : ''}`, appId, sessionId, step, doc };
}

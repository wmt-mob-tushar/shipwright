import type { inferRouterOutputs } from '@trpc/server';
import { useCallback, useEffect, useState } from 'react';
import type { AppRouter } from '../../../lib/trpc';

type Out = inferRouterOutputs<AppRouter>['workspace'];
export type WsRoot = Out['roots']['roots'][number];
export type WsEntry = Out['list'][number];
export type WsChange = Out['status'][number];
export type WsFile = Out['read'];
export type WsCommit = Out['log']['commits'][number];
export type Lane = inferRouterOutputs<AppRouter>['pipeline']['view']['phases'][number]['lanes'][number];

export type Tab =
  | { kind: 'file'; root: string; path: string }
  | { kind: 'commit'; root: string; hash: string; subject: string };

export const tabKey = (t: Tab) => (t.kind === 'file' ? `f:${t.root}:${t.path}` : `c:${t.root}:${t.hash}`);
export const baseName = (p: string) => p.split('/').pop() || p;
export const dirName = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const ancestors = (p: string) => {
  const parts = p.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
};

export const fmtSize = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : n >= 1000 ? `${Math.round(n / 1000)} KB` : `${n} B`;

export const ago = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d ago`;
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

/** M amber, A / ? green, D red: the same meaning as the docs tree and the diff colours. */
export const CHANGE_TONE: Record<string, string> = {
  M: 'text-research',
  A: 'text-qa',
  '?': 'text-qa',
  D: 'text-dev',
  R: 'text-plan',
};
export const CHANGE_LABEL: Record<string, string> = {
  M: 'modified',
  A: 'added',
  '?': 'new, not committed',
  D: 'deleted',
  R: 'renamed',
};

/** The module's Build lane as a chip: merged, blocked, debugger, strikes, else building. */
export function laneChip(l: Lane | undefined): { label: string; tone: 'qa' | 'dev' | 'research' | 'plan' } | null {
  if (!l) return null;
  if (l.merged) return { label: 'merged', tone: 'qa' };
  if (l.blocked) return { label: 'blocked', tone: 'dev' };
  if (l.debugger) return { label: 'debugger', tone: 'research' };
  if (l.strikes > 0) return { label: `strike ${l.strikes}`, tone: 'research' };
  return { label: 'building', tone: 'plan' };
}

interface Saved {
  tabs: Tab[];
  active: string | null;
  root: string;
}
const EMPTY: Saved = { tabs: [], active: null, root: 'main' };

const load = (key: string): Saved => {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Saved> | null;
    if (!v || !Array.isArray(v.tabs)) return EMPTY;
    const tabs = v.tabs.filter(
      (t): t is Tab =>
        !!t &&
        typeof t.root === 'string' &&
        ((t.kind === 'file' && typeof t.path === 'string') || (t.kind === 'commit' && typeof t.hash === 'string')),
    );
    const active = typeof v.active === 'string' && tabs.some((t) => tabKey(t) === v.active) ? v.active : null;
    return { tabs, active, root: typeof v.root === 'string' ? v.root : 'main' };
  } catch {
    return EMPTY;
  }
};

/** Open tabs, the active one and the explorer's root, kept per app in localStorage. */
export function useWorkspaceState(appId: string) {
  const key = `shipwright.workspace.${appId}`;
  const [state, setState] = useState<Saved>(() => load(key));
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      // Storage full or disabled: tabs just don't survive a reload.
    }
  }, [key, state]);

  const open = useCallback((t: Tab) => {
    setState((s) => {
      const k = tabKey(t);
      const tabs = s.tabs.some((x) => tabKey(x) === k) ? s.tabs : [...s.tabs, t].slice(-24);
      return { ...s, tabs, active: k };
    });
  }, []);
  const close = useCallback((k: string) => {
    setState((s) => {
      const i = s.tabs.findIndex((x) => tabKey(x) === k);
      if (i < 0) return s;
      const tabs = s.tabs.filter((_, j) => j !== i);
      const next = tabs[Math.min(i, tabs.length - 1)];
      return { ...s, tabs, active: s.active === k ? (next ? tabKey(next) : null) : s.active };
    });
  }, []);
  const activate = useCallback((k: string) => setState((s) => ({ ...s, active: k })), []);
  const setRoot = useCallback((root: string) => setState((s) => (s.root === root ? s : { ...s, root })), []);
  const active = state.tabs.find((t) => tabKey(t) === state.active) ?? null;
  return { tabs: state.tabs, active, root: state.root, open, close, activate, setRoot };
}

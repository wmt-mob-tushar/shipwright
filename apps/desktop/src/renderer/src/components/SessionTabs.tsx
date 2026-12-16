import { useQuery } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { type MouseEvent, useCallback, useEffect, useRef } from 'react';
import { cx } from '../lib/format';
import { scopeKey, useSessionTabs } from '../lib/sessionTabs';
import { useTRPC } from '../lib/trpc';
import { PULSING, stateOf } from './SessionDetail';
import { Mascot } from './ui';

/** Navigation between the Agents lists and the full session view, for all apps (`appId` undefined) or one app. */
export function useSessionNav(appId?: string) {
  const navigate = useNavigate();
  const toSession = useCallback(
    (sessionId: string) =>
      void (appId
        ? navigate({ to: '/apps/$appId/agents/session/$sessionId', params: { appId, sessionId } })
        : navigate({ to: '/agents/session/$sessionId', params: { sessionId } })),
    [appId, navigate],
  );
  const toList = useCallback(
    (list: 'board' | 'sessions' = 'board') =>
      void (appId
        ? navigate({
            to: list === 'board' ? '/apps/$appId/agents' : '/apps/$appId/agents/sessions',
            params: { appId },
          })
        : navigate({ to: list === 'board' ? '/agents' : '/agents/sessions' })),
    [appId, navigate],
  );
  return { toSession, toList };
}

/** The session shown at the current URL, if it is a session view. */
export function useActiveSessionId(): string | undefined {
  const path = useRouterState({ select: (s) => s.location.pathname });
  return /\/agents\/session\/([^/]+)$/.exec(path)?.[1];
}

/** Last part of "P5 Build · Plant scanner". */
const taskTail = (task: string) => task.split(' · ').filter(Boolean).pop() ?? task;

/**
 * Open sessions as editor-like tabs after "Live board · Sessions · Usage": a small avatar with a state dot (pulsing
 * while the agent works), a short label and a close button. Middle-click closes. The strip scrolls sideways without
 * a visible scrollbar. `look` follows the row it sits in: underlined (all apps) or pill (one app).
 */
export function SessionTabs({ appId, look }: { appId?: string; look: 'underline' | 'pill' }) {
  const trpc = useTRPC();
  const scope = scopeKey(appId);
  const { tabs, close } = useSessionTabs(scope);
  const active = useActiveSessionId();
  const { toSession, toList } = useSessionNav(appId);
  const { data: all = [], isSuccess } = useQuery({
    ...trpc.sessions.list.queryOptions({}),
    refetchInterval: 5000,
  });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const stripRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    const el = stripRef.current?.querySelector<HTMLElement>(`[data-session-tab="${active}"]`);
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  // Drop tabs of sessions that no longer exist (another machine home, a wiped database). The one on screen stays: its
  // view says it is gone.
  useEffect(() => {
    if (!isSuccess) return;
    for (const t of tabs) if (t !== active && !all.some((x) => x.id === t)) close(t);
  }, [isSuccess, all, tabs, active, close]);

  if (tabs.length === 0) return null;

  const shut = (id: string, e?: MouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    const next = close(id);
    if (id !== active) return;
    if (next) toSession(next);
    else toList('board');
  };

  return (
    <div
      ref={stripRef}
      role="tablist"
      aria-label="Open sessions"
      onWheel={(e) => {
        if (e.deltaY && stripRef.current) stripRef.current.scrollLeft += e.deltaY;
      }}
      className={cx(
        'flex min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
        look === 'underline' ? '-mb-px items-end gap-1 pl-1' : 'items-center gap-1 border-l border-border pl-3',
      )}
    >
      {tabs.map((id) => {
        const s = all.find((x) => x.id === id);
        const r = s ? roles.find((x) => x.role === s.role) : undefined;
        const label = s ? `${r?.label ?? s.role} · ${taskTail(s.task)}` : id.replace(/^ses_/, '').slice(0, 6);
        const on = id === active;
        const state = s?.state ?? 'ended';
        return (
          <div
            key={id}
            data-session-tab={id}
            className={cx(
              'group flex shrink-0 items-center gap-0.5 text-sm',
              look === 'underline'
                ? cx('border-b-2 pb-[5px]', on ? 'border-ink' : 'border-transparent')
                : cx('rounded-md', on ? 'bg-sunken' : 'hover:bg-sunken/60'),
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={on}
              title={s ? `${r?.label ?? s.role} · ${s.task} · ${stateOf(state)[0]}` : id}
              onClick={() => toSession(id)}
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => e.button === 1 && shut(id, e)}
              className={cx(
                'flex max-w-[230px] items-center gap-1.5 whitespace-nowrap rounded-md py-[3px] pr-0.5 pl-1.5',
                on ? 'font-semibold text-ink' : 'font-medium text-ink-2 hover:text-ink',
                look === 'underline' && !on && 'hover:bg-sunken/60',
              )}
            >
              <TabAvatar team={r?.team ?? 'rivet'} state={state} />
              <span className="truncate">{label}</span>
            </button>
            <button
              type="button"
              aria-label={`Close ${label}`}
              title="Close (middle-click)"
              onClick={(e) => shut(id, e)}
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onAuxClick={(e) => e.button === 1 && shut(id, e)}
              className={cx(
                'mr-0.5 inline-flex size-[18px] shrink-0 items-center justify-center rounded-sm text-ink-3 hover:bg-border hover:text-ink',
                !on && 'opacity-60 group-hover:opacity-100',
              )}
            >
              <X size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function TabAvatar({ team, state }: { team: string; state: string }) {
  const dot = stateOf(state)[1];
  return (
    <span className="relative flex size-[18px] shrink-0">
      <Mascot team={team} size={18} />
      <span className="absolute -right-0.5 -bottom-0.5 flex size-2">
        {PULSING.includes(state) && (
          <span className={cx('absolute inline-flex size-full animate-ping rounded-full opacity-70', dot)} />
        )}
        <span className={cx('relative inline-flex size-2 rounded-full ring-[1.5px] ring-bg', dot)} />
      </span>
    </span>
  );
}

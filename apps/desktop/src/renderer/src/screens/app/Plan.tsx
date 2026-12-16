import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronRight, Circle, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { AppHeader } from '../../components/AppHeader';
import { Empty, Panel, PanelHeader, Tag } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import { useAppId, usePhaseTag } from './publish/shared';

type Kind = 'stage' | 'ac' | 'screen' | 'file';
const GROUPS: { kind: Kind; label: string }[] = [
  { kind: 'stage', label: 'Build stages' },
  { kind: 'ac', label: 'Acceptance criteria' },
  { kind: 'screen', label: 'Screens' },
  { kind: 'file', label: 'Files' },
];

const STATE: Record<string, { label: string; tone: 'neutral' | 'research' | 'plan' | 'dev' | 'qa' }> = {
  todo: { label: 'Not started', tone: 'neutral' },
  building: { label: 'Building', tone: 'dev' },
  review: { label: 'In review', tone: 'plan' },
  merged: { label: 'Merged · gaps', tone: 'research' },
  done: { label: 'Done', tone: 'qa' },
};

/**
 * Modules tab: every module of docs/05-modules with its checklist (build stages, acceptance criteria, screens, files),
 * ticked from the code itself (tests that name each AC id, git merges, files present), never from an agent's say-so.
 */
export function Plan() {
  const appId = useAppId();
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { tag } = usePhaseTag(appId);
  const opts = trpc.pipeline.checklist.queryOptions({ appId });
  const { data, isFetching } = useQuery({ ...opts, refetchInterval: 30_000 });
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const recheck = async () => {
    setBusy(true);
    try {
      const fresh = await qc.fetchQuery(trpc.pipeline.checklist.queryOptions({ appId, refresh: true }));
      qc.setQueryData(opts.queryKey, fresh);
    } finally {
      setBusy(false);
    }
  };
  const pct = data && data.total ? Math.round((data.done / data.total) * 100) : 0;
  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="modules"
        tag={tag}
        sub={
          data
            ? `${data.modules.length} modules · ${data.done}/${data.total} checklist items done (${pct}%) · checked against ${data.main}`
            : 'Loading…'
        }
      />
      <Panel>
        <PanelHeader
          title="Modules"
          count={data?.modules.length}
          actions={
            <button
              type="button"
              onClick={recheck}
              disabled={busy}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-2 hover:text-ink disabled:opacity-50"
            >
              <RefreshCw size={12} className={cx((busy || isFetching) && 'animate-spin')} />
              Re-check the code
            </button>
          }
          divider
        />
        {data && !data.modules.length && (
          <Empty
            title="No modules yet"
            body="The plan phase writes one file per module in docs/05-modules/. Each becomes a checklist here."
          />
        )}
        {data?.modules.map((m) => {
          const expanded = open[m.id] ?? false;
          const s = STATE[m.state] ?? STATE.todo!;
          const mp = m.total ? Math.round((m.done / m.total) * 100) : 0;
          const ac = m.items.filter((i) => i.kind === 'ac');
          const acDone = ac.filter((i) => i.done).length;
          return (
            <div key={m.id} className="border-b border-border last:border-b-0" data-testid="plan-module">
              <button
                type="button"
                onClick={() => setOpen({ ...open, [m.id]: !expanded })}
                aria-expanded={expanded}
                className="flex w-full items-center gap-3 px-[18px] py-3 text-left hover:bg-hover"
              >
                {expanded ? (
                  <ChevronDown size={14} className="shrink-0 text-ink-3" />
                ) : (
                  <ChevronRight size={14} className="shrink-0 text-ink-3" />
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-ink">{m.title || m.id}</span>
                    <Tag tone={s.tone}>{s.label}</Tag>
                    {m.depends.length > 0 && <span className="text-xs text-ink-3">after {m.depends.join(', ')}</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="h-1.5 w-full max-w-[280px] overflow-hidden rounded-full bg-sunken">
                      <div
                        className={cx('h-full rounded-full', m.state === 'done' ? 'bg-qa' : 'bg-plan')}
                        style={{ width: `${mp}%` }}
                      />
                    </div>
                    <span className="font-mono text-xs text-ink-2 tabular-nums">
                      {m.done}/{m.total}
                    </span>
                    {ac.length > 0 && (
                      <span className="text-xs text-ink-3">
                        · {acDone}/{ac.length} criteria proven by a test
                      </span>
                    )}
                  </div>
                </div>
                {m.merged && <span className="font-mono text-xs text-ink-3">merged {m.merged}</span>}
              </button>
              {expanded && (
                <div className="flex flex-col gap-4 px-[18px] pb-4 pl-[44px]">
                  {GROUPS.map((g) => {
                    const items = m.items.filter((i) => i.kind === g.kind);
                    if (!items.length) return null;
                    return (
                      <div key={g.kind} className="flex flex-col gap-1">
                        <div className="text-xs font-semibold tracking-wide text-ink-3 uppercase">
                          {g.label} · {items.filter((i) => i.done).length}/{items.length}
                        </div>
                        <ul className="m-0 flex list-none flex-col gap-1 p-0">
                          {items.map((i) => (
                            <li key={i.id} className="flex items-start gap-2 text-sm leading-[18px]">
                              {i.done ? (
                                <Check size={14} className="mt-0.5 shrink-0 text-qa" aria-label="done" />
                              ) : (
                                <Circle size={12} className="mt-[3px] shrink-0 text-ink-3" aria-label="open" />
                              )}
                              <span className={cx('min-w-0 flex-1', i.done ? 'text-ink-2' : 'text-ink')}>
                                {i.kind === 'ac' && <span className="mr-1.5 font-mono text-xs text-ink-3">{i.id}</span>}
                                {i.text}
                              </span>
                              {i.evidence && (
                                <span className="max-w-[40%] truncate font-mono text-xs text-ink-3" title={i.evidence}>
                                  {i.evidence}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </Panel>
    </div>
  );
}

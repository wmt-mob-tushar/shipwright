import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CircleCheck, CircleX, Copy, Plug } from 'lucide-react';
import { toast } from 'sonner';
import { cx } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { Button, Panel, Tag } from './ui';

const PHASES = ['P2', 'P3', 'P4', 'P5', 'P6', 'P7'] as const;
type PhaseId = (typeof PHASES)[number];

const KIND_LABEL: Record<string, string> = { install: 'Install', 'sign-in': 'Sign in', connect: 'Connect' };

/**
 * What the next phase (or every phase still ahead) needs on this machine: model → harness → login → MCP tools →
 * outside services (main/requirements.ts). Required items stop a step from running and also land in Needs you;
 * optional ones are "optional · not connected" and the step runs without them.
 */
export function RequirementsStrip({
  appId,
  phase,
  className,
}: {
  appId: string;
  /** One phase (Pipeline: the next one), or null for every phase not yet approved (Build plan). */
  phase: string | null;
  className?: string;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const p = PHASES.includes(phase as PhaseId) ? (phase as PhaseId) : null;
  const q = useQuery({
    ...trpc.requirements.forApp.queryOptions({ appId, phase: p }),
    refetchInterval: 30_000,
  });
  const r = q.data;
  if (!r) return null;
  const scope = p ? p : r.phases.length ? r.phases.join(' · ') : 'nothing left';
  const required = r.items.filter((i) => i.required);
  const optional = r.items.filter((i) => !i.required);

  return (
    <Panel className={cx('flex flex-col', className)}>
      <header
        data-testid="requirements-strip"
        className={cx(
          'flex flex-wrap items-center gap-x-3 gap-y-1 px-[18px] py-[12px]',
          r.items.length > 0 && 'border-b border-border',
        )}
      >
        {required.length ? <CircleX size={16} className="text-dev" /> : <CircleCheck size={16} className="text-qa" />}
        <h3 className="m-0 text-sm font-semibold text-ink">Requirements</h3>
        <span className="font-mono text-xs text-ink-3">{scope}</span>
        <span className="min-w-0 flex-1 text-xs text-ink-2">
          {required.length
            ? `${required.length} required ${required.length === 1 ? 'item is' : 'items are'} missing: the steps that need ${required.length === 1 ? 'it' : 'them'} can't run yet.`
            : 'Every role has a model it can run on: harness installed and signed in.'}
          {optional.length ? ` ${optional.length} optional, not connected: steps run without them.` : ''}
        </span>
        {required.length > 0 && <Tag tone="dev">{required.length} required</Tag>}
        {optional.length > 0 && <Tag tone="outline">{optional.length} optional</Tag>}
        {!r.items.length && <Tag tone="qa">Ready</Tag>}
      </header>
      {[...required, ...optional].map((i) => (
        <div
          key={i.id}
          data-req={i.id}
          className="flex w-full flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-border px-[18px] py-2 last:border-b-0"
        >
          {i.required ? (
            <CircleX size={14} className="shrink-0 text-dev" />
          ) : (
            <Plug size={14} className="shrink-0 text-ink-3" />
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-medium text-ink">{i.title}</span>
              {i.required ? <Tag tone="dev">required</Tag> : <Tag tone="outline">optional · not connected</Tag>}
              {i.phases.length > 0 && <span className="font-mono text-2xs text-ink-3">{i.phases.join(' · ')}</span>}
            </div>
            <span className="text-xs leading-[15px] text-ink-2">
              {i.fix}
              {i.roles.length ? ` Needed by ${i.roles.join(', ')}.` : ''}
            </span>
          </div>
          {i.command && (
            <Button
              title={i.command}
              onClick={() =>
                void navigator.clipboard.writeText(i.command ?? '').then(() => toast.success('Command copied'))
              }
            >
              <Copy size={13} />
              Copy command
            </Button>
          )}
          <Button kind={i.required ? 'primary' : 'secondary'} onClick={() => void navigate({ to: i.link })}>
            {KIND_LABEL[i.kind] ?? 'Open'} · {i.linkLabel}
          </Button>
        </div>
      ))}
    </Panel>
  );
}

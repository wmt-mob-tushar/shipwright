import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ChevronDown, CircleCheck, CircleX, Copy, Plug } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { useTRPC } from '../lib/trpc';
import { Button, Panel, Tag } from './ui';

const KIND_LABEL: Record<string, string> = { install: 'Install', 'sign-in': 'Sign in', connect: 'Connect' };

/**
 * Home: what every app still needs on this machine (main/requirements.ts `requirements.all`), merged by item.
 * Required items stop steps from running; optional ones never hold anything up and are folded away.
 */
export function RequirementsBoard() {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const { data } = useQuery({ ...trpc.requirements.all.queryOptions(), refetchInterval: 60_000 });
  const [showOptional, setShowOptional] = useState(false);
  if (!data?.apps) return null;
  const required = data.items.filter((i) => i.required);
  const optional = data.items.filter((i) => !i.required);
  const shown = showOptional ? [...required, ...optional] : required;

  return (
    <Panel className="flex flex-col" data-testid="home-requirements">
      <header className="flex items-center gap-2 border-b border-border px-4 py-[14px]">
        {required.length ? <CircleX size={16} className="text-dev" /> : <CircleCheck size={16} className="text-qa" />}
        <h3 className="m-0 flex-1 text-base font-semibold text-ink">Requirements</h3>
        {required.length > 0 ? <Tag tone="dev">{required.length} required</Tag> : <Tag tone="qa">Ready</Tag>}
      </header>
      {shown.length === 0 && (
        <p className="m-0 px-4 py-3 text-xs text-ink-2">
          Every role in every app has a model it can run on. {optional.length} optional service
          {optional.length === 1 ? '' : 's'} not connected; steps run without them.
        </p>
      )}
      {shown.map((i) => (
        <div
          key={i.id}
          data-req={i.id}
          className="flex flex-col gap-1.5 border-b border-border px-4 py-2.5 last:border-b-0"
        >
          <div className="flex items-start gap-2">
            {i.required ? (
              <CircleX size={14} className="mt-0.5 shrink-0 text-dev" />
            ) : (
              <Plug size={14} className="mt-0.5 shrink-0 text-ink-3" />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm font-medium text-ink">{i.title}</span>
              <span className="text-xs leading-[15px] text-ink-2">{i.fix}</span>
              <span className="flex flex-wrap gap-1 pt-0.5">
                {i.apps.map((a) => (
                  <Tag key={a.id} tone="outline">
                    {a.name}
                    {a.held ? ' · on hold' : ''}
                  </Tag>
                ))}
                {i.phases.length > 0 && <span className="font-mono text-2xs text-ink-3">{i.phases.join(' · ')}</span>}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 pl-[22px]">
            <Button kind={i.required ? 'primary' : 'secondary'} onClick={() => void navigate({ to: i.link })}>
              {KIND_LABEL[i.kind] ?? 'Open'} · {i.linkLabel}
            </Button>
            {i.command && (
              <Button
                title={i.command}
                onClick={() =>
                  void navigator.clipboard.writeText(i.command ?? '').then(() => toast.success('Command copied'))
                }
              >
                <Copy size={12} /> Copy
              </Button>
            )}
          </div>
        </div>
      ))}
      {optional.length > 0 && (
        <button
          type="button"
          onClick={() => setShowOptional((v) => !v)}
          className="flex items-center gap-1 border-t border-border px-4 py-2 text-left text-xs text-ink-3 hover:text-ink"
        >
          <ChevronDown size={12} className={showOptional ? 'rotate-180' : ''} />
          {showOptional ? 'Hide' : 'Show'} {optional.length} optional, not connected
        </button>
      )}
    </Panel>
  );
}

import { Check } from 'lucide-react';
import { useState } from 'react';
import { Button, Modal } from '../../components/ui';
import { cx } from '../../lib/format';
import { type ChatData, type Part, useApply } from './parts';

type NamesP = Extract<Part, { type: 'names' }>;
type Item = NamesP['items'][number];

const BADGE: Record<string, { label: string; cls: string }> = {
  clear: { label: 'clear', cls: 'border-qa/40 text-qa' },
  available: { label: 'free', cls: 'border-qa/40 text-qa' },
  similar: { label: 'similar', cls: 'border-research/40 text-research' },
  taken: { label: 'taken', cls: 'border-dev/40 text-dev' },
  'not-checked': { label: 'not checked', cls: 'border-border-strong text-ink-3' },
};
const scoreCls = (n: number) => (n >= 75 ? 'text-qa' : n >= 55 ? 'text-plan' : n >= 40 ? 'text-research' : 'text-dev');

function Badge({ label, status }: { label: string; status: string }) {
  const b = BADGE[status] ?? BADGE['not-checked']!;
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs', b.cls)}>
      <span className="text-ink-2">{label}</span>
      <span className="font-medium">{b.label}</span>
    </span>
  );
}

/** suggest_names in the chat: ranked name cards, each with a "Pick this name" button (confirmed first). */
export function NamesPart({ part, data }: { part: NamesP; data: ChatData }) {
  const apply = useApply(() => setConfirm(null));
  const [confirm, setConfirm] = useState<Item | null>(null);
  const picked = part.items.find((i) => data.proposals[i.proposalId]?.status === 'applied');
  return (
    <div className="flex flex-col gap-2" data-testid="chat-names">
      <div className="text-md font-semibold text-ink">
        {picked ? `Picked: ${picked.name}` : `${part.items.length} name ideas, best first`}
        {part.checking && <span className="ml-2 text-xs font-normal text-ink-3">store and domain checks running</span>}
      </div>
      {part.items.map((i, n) => {
        const status = data.proposals[i.proposalId]?.status ?? 'open';
        return (
          <div
            key={i.proposalId}
            className={cx(
              'flex flex-col gap-1.5 rounded-lg border bg-bg px-3 py-2.5',
              status === 'applied' ? 'border-mkt' : 'border-border',
            )}
            data-testid="chat-name-card"
          >
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs text-ink-3">#{n + 1}</span>
              <span className="text-md font-semibold text-ink">{i.name}</span>
              <span className="text-xs text-ink-3">{i.style}</span>
              <span className={cx('ml-auto text-lg font-semibold tabular-nums', scoreCls(i.score))}>{i.score}</span>
            </div>
            {i.tagline && <span className="text-sm italic text-ink-2">“{i.tagline}”</span>}
            {i.positioning && <span className="text-xs text-ink-3">{i.positioning}</span>}
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge label="App Store" status={i.appStore} />
              <Badge label="Google Play" status={i.play} />
              {i.domains.map((d) => (
                <Badge key={d.tld} label={`.${d.tld}`} status={d.status} />
              ))}
              {i.competitor && <span className="text-xs text-research">close to {i.competitor}</span>}
              {i.capped && <span className="text-xs text-dev">capped: {i.capped}</span>}
              <span className="ml-auto">
                {status === 'open' ? (
                  <Button kind="primary" onClick={() => setConfirm(i)}>
                    <Check size={13} />
                    Pick this name
                  </Button>
                ) : status === 'applied' ? (
                  <span className="rounded-md bg-qa-soft px-2 py-0.5 text-xs font-medium text-qa">Picked</span>
                ) : null}
              </span>
            </div>
          </div>
        );
      })}
      <Modal
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm ? `Pick ${confirm.name}?` : ''}
        sub={
          part.appId
            ? 'Renames the app, writes the name into docs/00-intake.md, and the store listing drafts use it.'
            : 'Sets the name in the new app brief; the app is created with it.'
        }
        width={480}
        footer={
          <>
            <Button
              kind="primary"
              disabled={apply.isPending}
              onClick={() => confirm && apply.mutate({ proposalId: confirm.proposalId })}
            >
              <Check size={14} />
              Pick this name
            </Button>
            <Button kind="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
          </>
        }
      >
        <p className="m-0 text-sm text-ink-2">
          Score {confirm?.score} of 100{confirm?.tagline ? ` · “${confirm.tagline}”` : ''}
        </p>
      </Modal>
    </div>
  );
}

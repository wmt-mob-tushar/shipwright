import { useMutation, useQuery } from '@tanstack/react-query';
import { CircleQuestionMark } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Avatar, Switch } from '../../components/ui';
import { cx } from '../../lib/format';
import { paletteOf } from '../../lib/palette';
import { useTRPC } from '../../lib/trpc';
import { type ChatData, type Part, TeamAvatars, UndoButton, useChatRefresh } from './parts';

type P<T extends Part['type']> = Extract<Part, { type: T }>;

function Card({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  return (
    <section
      data-testid={testId}
      className={cx('flex flex-col gap-3.5 rounded-xl border border-border bg-surface p-4', className)}
    >
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">{label}</div>
      <div className="text-md leading-[18px] text-ink">{children}</div>
    </div>
  );
}

/** Right rail of a new-app (or one-app) chat: the brief Rivet is building and where your files go. */
export function BriefRail({ data }: { data: ChatData }) {
  const trpc = useTRPC();
  const refresh = useChatRefresh();
  const b = data.chat.brief;
  const setBrand = useMutation(trpc.chat.setBrand.mutationOptions({ onSuccess: refresh }));
  // Brand swatches: Rivet's (from draft_intake), else read from the attached brand image here.
  const brandImage = data.files.find((f) => f.kind === 'image' && f.to.some((t) => t.includes('tokens.json')));
  const img = useQuery({
    ...trpc.chat.image.queryOptions({ chatId: data.chat.id, name: brandImage?.name ?? '' }),
    enabled: !!brandImage && !b.brand?.length,
  });
  const tried = useRef('');
  useEffect(() => {
    if (!img.data || !brandImage || b.brand?.length || tried.current === brandImage.name) return;
    tried.current = brandImage.name;
    void paletteOf(img.data).then((colors) => {
      if (colors.length) setBrand.mutate({ chatId: data.chat.id, colors, from: brandImage.name });
    });
  }, [img.data, brandImage, b.brand, data.chat.id, setBrand]);
  const has = Object.keys(b).length > 0;
  return (
    <div className="flex flex-col gap-4">
      <Card testId="brief-rail">
        <div className="flex items-center gap-2.5">
          <Avatar team="rivet" size={28} />
          <span className="flex-1 text-base font-semibold text-ink">Brief Rivet is building</span>
          {(data.busy || has) && (
            <span className="rounded-md bg-qa-soft px-1.5 py-px text-xs font-medium text-qa">
              {data.busy ? 'live' : 'draft'}
            </span>
          )}
        </div>
        {!has && (
          <div className="text-sm text-ink-3">
            Rivet fills this in as you talk: idea, audience, must-haves, money and brand.
          </div>
        )}
        {b.idea && <Field label="Idea">{b.idea}</Field>}
        {b.audience && <Field label="Audience">{b.audience}</Field>}
        {!!b.mustHave?.length && <Field label="Must-have">{b.mustHave.join(' · ')}</Field>}
        {b.money && <Field label="Money">{b.money}</Field>}
        {!!b.brand?.length && (
          <Field label={`Brand${b.brandFrom ? ` · from ${b.brandFrom}` : ''}`}>
            <div className="mt-1 flex gap-2">
              {b.brand.map((c) => (
                <span key={c} title={c} className="size-7 rounded-md border border-border" style={{ background: c }} />
              ))}
            </div>
          </Field>
        )}
        {b.question && (
          <div className="flex gap-2 rounded-lg bg-research-soft px-3 py-2.5 text-sm leading-[18px] text-research-ink">
            <CircleQuestionMark size={14} className="mt-0.5 shrink-0" />
            <span>{b.question}</span>
          </div>
        )}
      </Card>
      {data.files.length > 0 && (
        <Card testId="files-rail">
          <div className="text-base font-semibold text-ink">Where your files go</div>
          {data.files.map((f) => (
            <div key={f.name} className="flex flex-col gap-0.5">
              <span className="font-mono text-sm text-ink">{f.name}</span>
              <span className="font-mono text-xs text-ink-3">→ {f.to.join(', ')}</span>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

/** The chat's latest change set (17 Change all apps). */
export function latestChangeSet(data: ChatData): P<'changeset'> | null {
  for (const m of [...data.messages].reverse()) for (const p of m.parts) if (p.type === 'changeset') return p;
  return null;
}

/** Right rail of an all-apps chat: the change set, global defaults, "Also apply to new apps", undo. */
export function ChangeSetRail({ data, cs }: { data: ChatData; cs: P<'changeset'> }) {
  const trpc = useTRPC();
  const refresh = useChatRefresh();
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const also = useMutation(trpc.chat.setAlsoNewApps.mutationOptions({ onSuccess: refresh }));
  const p = data.proposals[cs.proposalId];
  const input = (
    p?.payload as {
      input?: { defaults?: { key: string; label: string; value: string }[]; rows?: { phase: string | null }[] };
    }
  )?.input;
  const defaults = input?.defaults ?? [];
  const gates = (input?.rows ?? []).filter((r) => r.phase).length;
  const teams = [...new Set(cs.rows.flatMap((r) => r.teams))];
  const labels = [...new Set(cs.rows.flatMap((r) => r.roles))].map((r) => roles.find((x) => x.role === r)?.label ?? r);
  return (
    <div className="flex flex-col gap-4">
      <Card testId="changeset-rail">
        <div className="text-base font-semibold text-ink">Change set</div>
        <div className="grid grid-cols-3 gap-2">
          {[
            [String(cs.rows.length), 'apps'],
            [`~$${cs.usd.toFixed(2)}`, 'tokens'],
            [String(gates), 'gates re-run'],
          ].map(([v, l]) => (
            <div key={l} className="flex flex-col">
              <span className="text-[18px] font-semibold text-ink">{v}</span>
              <span className="text-xs text-ink-3">{l}</span>
            </div>
          ))}
        </div>
        {teams.length > 0 && <TeamAvatars teams={teams} size={28} />}
        {labels.length > 0 && (
          <div className="text-sm leading-[18px] text-ink-2">Agents woken: {labels.join(', ')}.</div>
        )}
      </Card>
      {defaults.length > 0 && (
        <Card testId="defaults-rail">
          <div className="text-base font-semibold text-ink">Global defaults changed</div>
          <div className="flex flex-col gap-2">
            {defaults.map((d) => (
              <div key={d.key} className="grid grid-cols-[100px_minmax(0,1fr)] gap-2 text-sm">
                <span className="text-ink-3">{d.label}</span>
                <span className="font-medium text-ink">{d.value}</span>
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between text-sm text-ink">
            Also apply to new apps
            <Switch checked={data.alsoNewApps} onChange={(on) => also.mutate({ on })} label="Also apply to new apps" />
          </div>
          <UndoButton proposalId={cs.proposalId} disabled={p?.status !== 'applied'} />
        </Card>
      )}
      {defaults.length === 0 && p?.status === 'applied' && <UndoButton proposalId={cs.proposalId} />}
    </div>
  );
}

const EXAMPLES = [
  'What needs me today?',
  'Why is research slow on my newest app?',
  'Which accounts are close to their limits?',
  'Pause everything on apps that are over 80% of budget',
];

/** Right rail when there is nothing to show yet: what Rivet can do. */
export function TipsRail({ onPick }: { onPick: (s: string) => void }) {
  return (
    <Card testId="tips-rail">
      <div className="flex items-center gap-2.5">
        <Avatar team="rivet" size={28} />
        <span className="text-base font-semibold text-ink">Ask Rivet anything</span>
      </div>
      <div className="text-sm leading-[18px] text-ink-2">
        Rivet reads live data from every app, phase, agent, account and device, and offers buttons for what to do.
        Nothing changes until you click.
      </div>
      <div className="flex flex-col gap-1.5">
        {EXAMPLES.map((e) => (
          <button
            key={e}
            type="button"
            onClick={() => onPick(e)}
            className="rounded-lg border border-border px-2.5 py-1.5 text-left text-sm text-ink hover:bg-sunken"
          >
            {e}
          </button>
        ))}
      </div>
    </Card>
  );
}

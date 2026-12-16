/**
 * Crew setup (06) additions: missing skills and agents with Find (team library → shared → personal → skills.sh) and
 * Generate (a crew-builder session), recommended essentials, how the crew maps onto big-team patterns, and the MCP
 * servers each role gets. Data: `crew.*` (apps/desktop/src/main/crewapi.ts).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { Bot, CircleCheck, CircleDashed, CircleX, ExternalLink, Search, Sparkles, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button, inputCls, Modal, Switch, Tag } from '../../components/ui';
import { cx } from '../../lib/format';
import { type AppRouter, useTRPC } from '../../lib/trpc';

type Out = inferRouterOutputs<AppRouter>;
type Overview = Out['crew']['overview'];
type Gap = Overview['gaps'][number];

const fmtInstalls = (n: number | null) =>
  n == null ? '' : n >= 1_000_000 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

const SOURCE_LABEL: Record<string, string> = {
  team: 'Team library',
  'built-in': 'Built in',
  shared: 'Shared',
  claude: 'Personal',
};

function Section({
  title,
  sub,
  right,
  children,
  testId,
}: {
  title: string;
  sub?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section data-testid={testId} className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface">
      <header className="flex items-center justify-between gap-3 border-border border-b px-[18px] py-[14px]">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="m-0 font-semibold text-base text-ink">{title}</h3>
          {sub && <span className="text-ink-3 text-xs">{sub}</span>}
        </div>
        {right}
      </header>
      {children}
    </section>
  );
}

/** Context7 on or off for developer roles, and the optional API key (kept in the keychain, never in a file). */
function Context7Controls({ on, keyStored, onDone }: { on: boolean; keyStored: boolean; onDone: () => void }) {
  const trpc = useTRPC();
  const [key, setKey] = useState('');
  const [editing, setEditing] = useState(false);
  const save = useMutation(
    trpc.crew.context7.mutationOptions({
      onSuccess: (r) => {
        setKey('');
        setEditing(false);
        toast.success(r.on ? `Context7 is on${r.keyStored ? ' with your API key' : ''}` : 'Context7 is off');
      },
      onError: (e) => toast.error(e.message),
      onSettled: onDone,
    }),
  );
  return (
    <div data-testid="context7-controls" className="flex shrink-0 items-center gap-2">
      {editing ? (
        <>
          <input
            type="password"
            aria-label="Context7 API key"
            className={cx(inputCls, 'h-7 w-44')}
            placeholder="ctx7sk-…"
            value={key}
            onChange={(ev) => setKey(ev.target.value)}
          />
          <Button
            size="sm"
            kind="primary"
            disabled={!key.trim() || save.isPending}
            onClick={() => save.mutate({ key })}
          >
            Save
          </Button>
          <Button size="sm" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          <Button size="sm" onClick={() => (keyStored ? save.mutate({ key: null }) : setEditing(true))}>
            {keyStored ? 'Remove API key' : 'Add API key'}
          </Button>
          <Switch checked={on} onChange={(v) => save.mutate({ on: v })} label="Context7 for developer roles" />
        </>
      )}
    </div>
  );
}

/** Missing skills/agents, essentials, patterns and MCP servers, below the role list. */
export function CrewGaps({ appId, appName }: { appId: string | null; appName: string | null }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data } = useQuery(trpc.crew.overview.queryOptions({ appId }, { refetchInterval: 15_000 }));
  const [open, setOpen] = useState<Gap | null>(null);
  const inv = () => {
    void qc.invalidateQueries({ queryKey: trpc.crew.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.library.pathKey() });
  };
  const setup = useMutation(
    trpc.crew.setupEssential.mutationOptions({
      onSuccess: (r) => (r.ok ? toast.success(r.message) : toast.error(r.message)),
      onError: (e) => toast.error(e.message),
      onSettled: inv,
    }),
  );
  if (!data) return null;
  const skills = data.gaps.filter((g) => g.kind === 'skill');
  const agents = data.gaps.filter((g) => g.kind === 'agent');

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 items-start gap-4 @min-[1240px]:grid-cols-2">
        <Section
          testId="missing-skills"
          title="Missing skills"
          sub={`Named by a rule for ${appName ?? 'the default stack'}, not found in any library`}
          right={<Tag tone={skills.length ? 'research' : 'qa'}>{skills.length || 'none'}</Tag>}
        >
          <GapList gaps={skills} onOpen={setOpen} empty="Every skill a rule names is in a library." />
          {agents.length > 0 && (
            <>
              <div className="border-border border-t px-[18px] pt-2.5 pb-1 font-semibold text-2xs text-ink-3 uppercase tracking-[0.6px]">
                Missing agents
              </div>
              <GapList gaps={agents} onOpen={setOpen} empty="" />
            </>
          )}
        </Section>

        <Section testId="essentials" title="Recommended essentials" sub="Set up once; every crew uses them">
          {data.essentials.map((e) => (
            <div key={e.id} className="flex items-center gap-3 border-border border-b px-[18px] py-2.5 last:border-b-0">
              <StatusIcon status={e.status} />
              <div className="flex min-w-0 flex-1 flex-col gap-px">
                <div className="flex items-center gap-2 font-medium text-ink text-sm">
                  {e.label}
                  <Tag tone={e.status === 'ready' ? 'qa' : e.status === 'off' ? 'neutral' : 'dev'}>{e.status}</Tag>
                </div>
                <div className="truncate text-ink-3 text-xs" title={e.detail}>
                  {e.what} · {e.detail}
                </div>
              </div>
              {e.id === 'context7' && e.status !== 'missing' ? (
                <Context7Controls on={!!e.on} keyStored={!!e.keyStored} onDone={inv} />
              ) : e.setup ? (
                <Button size="sm" disabled={setup.isPending} onClick={() => setup.mutate({ id: e.id })}>
                  {e.setup}
                </Button>
              ) : e.status === 'missing' ? (
                <a href={e.docs} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-plan text-xs">
                  How to install <ExternalLink size={12} />
                </a>
              ) : null}
            </div>
          ))}
        </Section>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 @min-[1240px]:grid-cols-2">
        <Section testId="patterns" title="Crew coverage" sub="Patterns big teams use, mapped onto your roles">
          {data.patterns.map((p) => (
            <div key={p.id} className="flex items-start gap-3 border-border border-b px-[18px] py-2.5 last:border-b-0">
              {p.covered ? (
                <CircleCheck size={14} className="mt-0.5 shrink-0 text-qa" />
              ) : (
                <CircleX size={14} className="mt-0.5 shrink-0 text-dev" />
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="font-medium text-ink text-sm">{p.label}</div>
                <div className="text-ink-2 text-xs">{p.how}</div>
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {p.roles.map((r) => (
                    <Tag key={r} tone="outline" className="font-mono">
                      {r}
                    </Tag>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </Section>

        <Section
          testId="mcp-servers"
          title="MCP servers"
          sub="Each launch gets only its role's servers; one no role uses is never started"
        >
          {data.mcp.map((m) => (
            <div
              key={m.name}
              className="flex items-start gap-3 border-border border-b px-[18px] py-2.5 last:border-b-0"
            >
              <StatusIcon status={!m.roles.length ? 'off' : m.available ? 'ready' : 'missing'} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex items-center gap-2 font-medium text-ink text-sm">
                  {m.label}
                  <span className="font-normal text-ink-3 text-xs">{m.purpose}</span>
                </div>
                <div className="text-ink-2 text-xs">
                  {!m.roles.length
                    ? 'Not used by any role: left out of every launch'
                    : `${m.roles.length} ${m.roles.length === 1 ? 'role' : 'roles'}${m.available ? '' : ' · not available on this machine, skipped at launch'}`}
                </div>
                {m.roles.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {m.roles.slice(0, 14).map((r) => (
                      <Tag key={r} tone="outline" className="font-mono">
                        {r}
                      </Tag>
                    ))}
                    {m.roles.length > 14 && <Tag>+{m.roles.length - 14}</Tag>}
                  </div>
                )}
              </div>
            </div>
          ))}
        </Section>
      </div>

      {open && <FindDialog gap={open} onClose={() => setOpen(null)} onDone={inv} />}
    </div>
  );
}

function StatusIcon({ status }: { status: 'ready' | 'off' | 'missing' }) {
  return status === 'ready' ? (
    <CircleCheck size={14} className="shrink-0 text-qa" />
  ) : status === 'off' ? (
    <CircleDashed size={14} className="shrink-0 text-ink-3" />
  ) : (
    <CircleX size={14} className="shrink-0 text-dev" />
  );
}

function GapList({ gaps, onOpen, empty }: { gaps: Gap[]; onOpen: (g: Gap) => void; empty: string }) {
  if (!gaps.length)
    return empty ? (
      <div className="flex items-center gap-2 px-[18px] py-3 text-ink-2 text-sm">
        <CircleCheck size={14} className="text-qa" />
        {empty}
      </div>
    ) : null;
  return (
    <>
      {gaps.map((g) => (
        <div
          key={`${g.kind}:${g.name}`}
          data-testid={`gap-${g.name}`}
          className="flex items-center gap-3 border-border border-b px-[18px] py-2 last:border-b-0"
        >
          {g.kind === 'agent' ? (
            <Bot size={14} className="shrink-0 text-dev" />
          ) : (
            <CircleX size={14} className="shrink-0 text-dev" />
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-px">
            <div className="truncate font-mono text-ink text-sm">{g.name}</div>
            <div className="truncate text-ink-3 text-xs">for {g.roles.join(', ')}</div>
          </div>
          {g.draft && !g.generating && (
            <Link to="/marketplace" search={{ tab: 'learned', item: `${g.kind}:${g.name}` } as never}>
              <Tag tone="research">Draft to review</Tag>
            </Link>
          )}
          {g.generating ? (
            <Tag tone="plan">generating…</Tag>
          ) : (
            <Button size="sm" onClick={() => onOpen(g)}>
              <Search size={13} /> Find or generate
            </Button>
          )}
        </div>
      ))}
    </>
  );
}

/** Find an existing item (library → shared → personal → skills.sh) or generate one with the crew builder. */
export function FindDialog({ gap, onClose, onDone }: { gap: Gap; onClose: () => void; onDone: () => void }) {
  const trpc = useTRPC();
  const { data, isFetching } = useQuery(trpc.crew.find.queryOptions({ kind: gap.kind, name: gap.name }));
  const [desc, setDesc] = useState('');
  const install = useMutation(
    trpc.crew.install.mutationOptions({
      onSuccess: (r) => {
        if (!r.ok) return void toast.error(r.message);
        toast.success(r.reconfigured.length ? `${r.message} Crews updated: ${r.reconfigured.join(', ')}` : r.message);
        onDone();
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const generate = useMutation(
    trpc.crew.generate.mutationOptions({
      onSuccess: (r) => {
        toast.success(
          `Crew builder started for ${gap.name}${r.reuse.length ? ` (reusing ${r.reuse.join(', ')})` : ''}`,
        );
        onDone();
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      title={`Find or generate ${gap.name}`}
      sub={`${gap.kind === 'skill' ? 'Skill' : 'Agent'} named by the rule for ${gap.roles.join(', ')}. Installs go to the shared folder, so every app gets it.`}
      width={720}
    >
      <div className="flex flex-col gap-4 px-5 py-4">
        <div className="flex flex-col gap-1.5">
          <div className="font-semibold text-2xs text-ink-3 uppercase tracking-[0.6px]">
            Close matches in your libraries
          </div>
          {isFetching && !data && <div className="text-ink-3 text-sm">Searching…</div>}
          {data && !data.local.length && (
            <div className="text-ink-3 text-sm">Nothing close in the team library, shared or personal skills.</div>
          )}
          {data?.local.map((i) => (
            <div
              key={`${i.source}:${i.name}`}
              className="flex items-center gap-3 rounded-lg border border-border px-3 py-2"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-px">
                <div className="flex items-center gap-2 font-mono text-ink text-sm">
                  {i.name} <Tag>{SOURCE_LABEL[i.source] ?? i.source}</Tag>
                </div>
                <div className="truncate text-ink-3 text-xs">{i.description}</div>
              </div>
              <Button
                size="sm"
                disabled={install.isPending || i.source === 'shared'}
                onClick={() =>
                  install.mutate({
                    target: 'shared',
                    item: { from: 'catalog', kind: i.kind, name: i.name, source: i.source },
                  })
                }
              >
                {i.source === 'shared' ? 'Shared' : 'Share'}
              </Button>
            </div>
          ))}
        </div>

        {gap.kind === 'skill' && (
          <div className="flex flex-col gap-1.5">
            <div className="font-semibold text-2xs text-ink-3 uppercase tracking-[0.6px]">skills.sh</div>
            {data && !data.remote.ok && (
              <div data-testid="skills-sh-offline" className="rounded-lg bg-sunken px-3 py-2 text-ink-2 text-sm">
                Can't reach skills.sh right now ({data.remote.error}). Nothing is shown rather than guessed.
              </div>
            )}
            {data?.remote.ok && !data.remote.items.length && (
              <div className="text-ink-3 text-sm">No skills.sh results for “{gap.name}”.</div>
            )}
            {data?.remote.items.slice(0, 6).map((r) => (
              <div key={r.id} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2">
                <div className="flex min-w-0 flex-1 flex-col gap-px">
                  <div className="font-mono text-ink text-sm">{r.name}</div>
                  <div className="truncate text-ink-3 text-xs">
                    {r.source} · {fmtInstalls(r.installs)} installs
                  </div>
                </div>
                <a href={r.url} target="_blank" rel="noreferrer" className="text-plan text-xs">
                  Source
                </a>
                <Button
                  size="sm"
                  disabled={install.isPending}
                  onClick={() => install.mutate({ target: 'shared', item: { from: 'skills.sh', ...r } })}
                >
                  Install
                </Button>
              </div>
            ))}
            <div className="text-2xs text-ink-3">
              Installing copies the skill folder only and checks its SKILL.md; scripts it ships are never run.
            </div>
          </div>
        )}

        <div className="flex flex-col gap-1.5 border-border border-t pt-3">
          <div className="flex items-center gap-1.5 font-semibold text-2xs text-ink-3 uppercase tracking-[0.6px]">
            <Sparkles size={12} /> Generate with the crew builder
          </div>
          <textarea
            className={cx(inputCls, 'h-20 py-2')}
            placeholder={`What ${gap.name} should do, and when it should load`}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
          />
          <div className="flex items-center justify-between gap-3">
            <span className="text-2xs text-ink-3">
              A crew-builder session writes it to the shared folder (as a draft), reusing close skills; the crews that
              need it are re-installed when it ends.
            </span>
            <Button
              kind="primary"
              size="sm"
              disabled={generate.isPending || desc.trim().length < 10}
              onClick={() =>
                generate.mutate({
                  kind: gap.kind,
                  name: gap.name,
                  description: desc.trim(),
                  team: 'rivet',
                  role: null,
                })
              }
            >
              <Wand2 size={13} /> Generate
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** The MCP servers one role gets, with on/off and why. */
export function RoleTools({ role }: { role: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data } = useQuery(trpc.crew.overview.queryOptions({ appId: null }));
  const set = useMutation(
    trpc.crew.setTool.mutationOptions({
      onError: (e) => toast.error(e.message),
      onSettled: () => void qc.invalidateQueries({ queryKey: trpc.crew.pathKey() }),
    }),
  );
  const rows = data?.tools[role] ?? [];
  return (
    <section data-testid="role-tools" className="overflow-hidden rounded-xl border border-border bg-surface">
      <header className="flex items-center justify-between gap-3 border-border border-b px-[18px] py-[14px]">
        <h3 className="m-0 font-semibold text-base text-ink">MCP servers for this role</h3>
        <span className="text-ink-3 text-xs">{rows.filter((r) => r.on).length} attached at launch</span>
      </header>
      {rows.map((r) => (
        <div key={r.name} className="flex items-center gap-3 border-border border-b px-[18px] py-2 last:border-b-0">
          <StatusIcon status={r.on ? 'ready' : r.wanted ? 'missing' : 'off'} />
          <div className="flex min-w-0 flex-1 flex-col gap-px">
            <div className="font-medium text-ink text-sm">{r.label}</div>
            <div className="truncate text-ink-3 text-xs" title={r.command ?? ''}>
              {r.note}
              {r.command ? ` · ${r.command}` : ''}
            </div>
          </div>
          <Switch
            label={`${r.label} for ${role}`}
            checked={r.wanted}
            onChange={(on) => set.mutate({ name: r.name, role, on })}
          />
        </div>
      ))}
    </section>
  );
}

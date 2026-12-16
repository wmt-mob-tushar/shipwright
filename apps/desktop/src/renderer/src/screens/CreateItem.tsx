/**
 * 09 Create agent (Pencil F4Mbs) and 10 Create skill (ixFZz). Describe it, a crew-builder session writes the draft
 * to <SHIPWRIGHT_HOME>/shared (reusing close skills first), then review and edit the file, check "Would it load?"
 * and evals, and publish. Data: `market.create / file / saveFile / item / wouldLoad / runEvals / publish`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Check, CircleCheck, CircleX, FileText, Folder, Sparkles, Wand2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { StickyHeader } from '../components/StickyHeader';
import { Avatar, Button, Field, inputCls, Select, Tag } from '../components/ui';
import { cx } from '../lib/format';
import { useTRPC } from '../lib/trpc';

const TEAMS = ['product', 'design', 'qa', 'mobile', 'backend', 'devops', 'marketing'] as const;
const SLUG = /^[a-z0-9][a-z0-9-]{1,63}$/;

type Kind = 'agent' | 'skill';

/** Describe step: name, team, what it does; shows close existing items to reuse instead. */
function Describe({ kind, onStarted }: { kind: Kind; onStarted: (name: string) => void }) {
  const trpc = useTRPC();
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const [name, setName] = useState('');
  const [team, setTeam] = useState<string>(kind === 'agent' ? 'mobile' : 'product');
  const [role, setRole] = useState('');
  const [desc, setDesc] = useState('');
  const { data: similar = [] } = useQuery({
    ...trpc.market.similar.queryOptions({ q: `${name.replace(/-/g, ' ')} ${desc}`.slice(0, 400), kind }),
    enabled: desc.trim().length >= 10 || name.length >= 4,
  });
  const create = useMutation(
    trpc.market.create.mutationOptions({
      onSuccess: (r) => {
        toast.success(`Crew builder is writing ${name}${r.reuse.length ? `, reusing ${r.reuse.join(', ')}` : ''}`);
        onStarted(name);
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const ok = SLUG.test(name) && desc.trim().length >= 10;
  return (
    <div className="grid grid-cols-1 items-start gap-4 @min-[1000px]:grid-cols-[1fr_340px]">
      <section className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-[18px]">
        <h3 className="m-0 font-semibold text-base text-ink">Describe the {kind}</h3>
        <Field label="Name" hint="lowercase-with-dashes; also the file name">
          <input
            aria-label="Name"
            className={inputCls}
            value={name}
            placeholder={kind === 'agent' ? 'flutter-developer-riverpod' : 'pricing-subscription'}
            onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))}
          />
        </Field>
        <Field label="Team · sets Rivet's outfit">
          <div className="flex flex-wrap gap-1.5">
            {TEAMS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTeam(t)}
                className={cx(
                  'flex items-center gap-1.5 rounded-lg border px-2 py-1 text-sm capitalize',
                  team === t ? 'border-plan bg-plan-soft text-ink' : 'border-border text-ink-2 hover:bg-sunken',
                )}
              >
                <Avatar team={t} size={20} /> {t}
              </button>
            ))}
          </div>
        </Field>
        {kind === 'agent' && (
          <Field label="Replaces role" hint="Leave empty for a helper agent">
            <Select aria-label="Replaces role" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">None (helper)</option>
              {roles.map((r) => (
                <option key={r.role} value={r.role}>
                  {r.label} ({r.role})
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field
          label="What it is for"
          hint={
            kind === 'skill' ? 'Say what it does and when it should load' : 'What it builds or checks, for which apps'
          }
        >
          <textarea
            aria-label="Description"
            className={cx(inputCls, 'h-28 py-2')}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
          />
        </Field>
        <div className="flex items-center justify-between gap-3">
          <span className="text-2xs text-ink-3">
            Generation reads your skills list first; a crew-builder session writes the draft to the shared folder.
          </span>
          <Button
            kind="primary"
            size="md"
            disabled={!ok || create.isPending}
            onClick={() =>
              create.mutate({ kind, name, description: desc.trim(), team, role: role || null, basedOn: null })
            }
          >
            <Wand2 size={14} /> Generate
          </Button>
        </div>
      </section>
      <section className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-[18px]">
        <h3 className="m-0 font-semibold text-base text-ink">Reuse first</h3>
        <div className="text-ink-3 text-xs">
          Close {kind}s you already have. Generation points at them instead of copying.
        </div>
        {similar.length === 0 ? (
          <div className="text-ink-3 text-sm">Nothing close yet.</div>
        ) : (
          similar.map((s) => (
            <div
              key={`${s.source}:${s.name}`}
              className="flex flex-col gap-0.5 rounded-lg border border-border px-2.5 py-2"
            >
              <div className="flex items-center gap-1.5 font-mono text-ink text-sm">
                {s.name} <Tag>{s.source}</Tag>
              </div>
              <div className="line-clamp-2 text-ink-3 text-xs">{s.description}</div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

/** The draft's file with a plain editor (line numbers), saved back to the shared folder. */
function Editor({ kind, name, rel }: { kind: Kind; name: string; rel: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: text } = useQuery(trpc.market.file.queryOptions({ kind, name, rel }, { refetchInterval: 5000 }));
  const [draft, setDraft] = useState<string | null>(null);
  const save = useMutation(
    trpc.market.saveFile.mutationOptions({
      onSuccess: () => {
        toast.success('Saved');
        setDraft(null);
        void qc.invalidateQueries({ queryKey: trpc.market.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const value = draft ?? text ?? '';
  const lines = value.split('\n').length;
  return (
    <section
      data-testid="draft-editor"
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface"
    >
      <header className="flex items-center justify-between gap-3 border-border border-b px-[14px] py-2.5">
        <span className="flex items-center gap-1.5 font-mono text-ink text-sm">
          <FileText size={13} /> {rel || (kind === 'skill' ? 'SKILL.md' : `${name}.md`)}
        </span>
        <span className="flex items-center gap-2">
          <span className="text-ink-3 text-xs">~{Math.round(value.length / 4 / 100) / 10}k tokens</span>
          <Button
            size="sm"
            disabled={draft === null || save.isPending}
            onClick={() => save.mutate({ kind, name, rel, text: value })}
          >
            Save draft
          </Button>
        </span>
      </header>
      {text === null ? (
        <div className="px-[14px] py-6 text-ink-3 text-sm">No file yet.</div>
      ) : (
        <div className="flex max-h-[560px] min-h-[320px] overflow-auto font-mono text-xs leading-5">
          <div className="select-none bg-sunken px-2 text-right text-ink-3">
            {Array.from({ length: lines }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: line numbers
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          <textarea
            aria-label="File contents"
            spellCheck={false}
            className="min-w-0 flex-1 resize-none bg-surface px-3 text-ink outline-none"
            style={{ height: `${Math.max(lines, 16) * 20}px` }}
            value={value}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
      )}
    </section>
  );
}

function useDraft(kind: Kind, name: string | undefined) {
  const trpc = useTRPC();
  const { data } = useQuery({
    ...trpc.market.item.queryOptions({ kind, name: name ?? '', source: 'shared' }),
    enabled: !!name,
    refetchInterval: 5000,
  });
  const { data: list = [] } = useQuery(trpc.market.list.queryOptions());
  const meta = list.find((i) => i.kind === kind && i.source === 'shared' && i.name === name) ?? null;
  return { detail: data, meta };
}

function Header({
  kind,
  name,
  meta,
  actions,
}: {
  kind: Kind;
  name: string | undefined;
  meta: { status: string; team: string; version: string | null; description: string } | null;
  actions?: React.ReactNode;
}) {
  return (
    <StickyHeader className="flex flex-wrap items-center gap-3 pb-3">
      <Avatar
        team={meta?.team && TEAMS.includes(meta.team as (typeof TEAMS)[number]) ? meta.team : 'rivet'}
        size={40}
      />
      <div className="flex min-w-[240px] flex-1 flex-col gap-0.5">
        <div className="flex items-center gap-2">
          <h1 className="m-0 font-mono font-semibold text-ink text-xl">{name ?? `New ${kind}`}</h1>
          {meta && (
            <Tag tone={meta.status === 'draft' ? 'research' : 'qa'}>
              {meta.status === 'draft' ? 'Draft' : 'Published'}
            </Tag>
          )}
        </div>
        <div className="text-ink-2 text-sm">
          {kind === 'agent' ? 'Agent' : 'Skill'}
          {meta
            ? ` · ${meta.team} team${meta.version ? ` · v${meta.version}` : ''}`
            : ' · saved to the shared folder as a draft'}
        </div>
      </div>
      {actions}
    </StickyHeader>
  );
}

function PublishButton({
  kind,
  name,
  disabled,
  label,
}: {
  kind: Kind;
  name: string;
  disabled?: boolean;
  label: string;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const publish = useMutation(
    trpc.market.publish.mutationOptions({
      onSuccess: (r) => toast.success(r.message),
      onError: (e) => toast.error(e.message),
      onSettled: () => void qc.invalidateQueries({ queryKey: trpc.market.pathKey() }),
    }),
  );
  return (
    <Button
      kind="primary"
      size="md"
      disabled={disabled || publish.isPending}
      onClick={() => publish.mutate({ kind, name })}
    >
      <Check size={14} /> {label}
    </Button>
  );
}

// ------------------------------------------------------------------ 10 Create skill

export function CreateSkill({ name }: { name?: string }) {
  const trpc = useTRPC();
  const nav = useNavigate();
  const { detail, meta } = useDraft('skill', name);
  const [rel, setRel] = useState('');
  const [prompts, setPrompts] = useState<string[]>([]);
  const [newPrompt, setNewPrompt] = useState('');
  useEffect(() => {
    if (meta && !prompts.length) setPrompts(detail?.cases.map((c) => c.prompt).slice(0, 4) ?? []);
  }, [meta, detail, prompts.length]);
  const { data: loads = [] } = useQuery({
    ...trpc.market.wouldLoad.queryOptions({ name: name ?? '', description: meta?.description ?? '', prompts }),
    enabled: !!meta && prompts.length > 0,
  });
  const evals = useMutation(
    trpc.market.runEvals.mutationOptions({
      onSuccess: () => toast.success('Evals are running in a crew-builder session'),
      onError: (e) => toast.error(e.message),
    }),
  );
  const pass = detail?.results.filter((r) => r.pass).length ?? 0;
  const allPass =
    !!detail?.cases.length && detail.results.length === detail.cases.length && pass === detail.cases.length;

  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      <Header
        kind="skill"
        name={name}
        meta={meta}
        actions={
          name && meta ? (
            <>
              <Button
                size="md"
                disabled={!detail?.cases.length || evals.isPending}
                onClick={() => evals.mutate({ name })}
              >
                Run evals
              </Button>
              <PublishButton
                kind="skill"
                name={name}
                disabled={!allPass || meta.status !== 'draft'}
                label={`Publish v${meta.version ?? '0.1.0'}`}
              />
            </>
          ) : null
        }
      />
      {!name ? (
        <Describe kind="skill" onStarted={(n) => void nav({ to: '/marketplace/new-skill', search: { name: n } })} />
      ) : !meta ? (
        <Waiting name={name} />
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 @min-[1150px]:grid-cols-[200px_1fr_320px]">
          <section className="flex flex-col gap-0.5 rounded-xl border border-border bg-surface p-2.5">
            <div className="px-1.5 pb-1 font-mono text-ink-2 text-xs">{name}/</div>
            {(detail?.files ?? []).map((f) => (
              <button
                key={f.path}
                type="button"
                disabled={f.dir}
                onClick={() => setRel(f.path === 'SKILL.md' ? '' : f.path)}
                className={cx(
                  'flex items-center gap-1.5 rounded-md px-1.5 py-1 text-left font-mono text-xs',
                  (rel || 'SKILL.md') === f.path ? 'bg-sunken text-ink' : 'text-ink-2 hover:bg-sunken/60',
                )}
                style={{ paddingLeft: `${6 + (f.path.split('/').length - 1) * 12}px` }}
              >
                {f.dir ? <Folder size={12} /> : <FileText size={12} />}
                {f.path.split('/').at(-1)}
              </button>
            ))}
          </section>
          <Editor kind="skill" name={name} rel={rel} />
          <div className="flex flex-col gap-4">
            {detail?.notes.length ? (
              <section className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-[14px]">
                <div className="flex items-center gap-2 font-semibold text-ink text-sm">
                  <Avatar team="rivet" size={20} /> Notes from Rivet
                </div>
                {detail.notes.map((n) => (
                  <div key={`${n.line}-${n.text}`} className="text-ink-2 text-xs">
                    <span className="font-mono text-ink-3">Line {n.line}</span> · {n.text}
                  </div>
                ))}
              </section>
            ) : null}
            <section
              data-testid="would-load"
              className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-[14px]"
            >
              <div className="font-semibold text-ink text-sm">Would it load?</div>
              <div className="text-2xs text-ink-3">
                A keyword check against the description; the model makes the real call.
              </div>
              {loads.map((l, i) => (
                <div key={l.prompt} className="flex items-center gap-2 text-xs">
                  <span className="min-w-0 flex-1 truncate text-ink-2">“{l.prompt}”</span>
                  <Tag tone={l.loads ? 'qa' : 'neutral'}>{l.loads ? 'loads' : 'skips'}</Tag>
                  <button
                    type="button"
                    aria-label="Remove prompt"
                    onClick={() => setPrompts(prompts.filter((_, j) => j !== i))}
                  >
                    <X size={12} className="text-ink-3" />
                  </button>
                </div>
              ))}
              <form
                className="flex gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (newPrompt.trim()) setPrompts([...prompts, newPrompt.trim()]);
                  setNewPrompt('');
                }}
              >
                <input
                  aria-label="Test prompt"
                  className={cx(inputCls, 'min-w-0 flex-1')}
                  placeholder="Try a prompt"
                  value={newPrompt}
                  onChange={(e) => setNewPrompt(e.target.value)}
                />
                <Button type="submit">Check</Button>
              </form>
            </section>
            <section className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-[14px]">
              <div className="flex items-center justify-between font-semibold text-ink text-sm">
                Evals
                {detail?.cases.length ? (
                  <Tag tone={allPass ? 'qa' : 'research'}>
                    {detail.results.length
                      ? `${pass} of ${detail.cases.length} pass`
                      : `${detail.cases.length} cases, not run`}
                  </Tag>
                ) : null}
              </div>
              {!detail?.cases.length && <div className="text-ink-3 text-xs">No evals/cases.json yet.</div>}
              {detail?.cases.map((c) => {
                const r = detail.results.find((x) => x.name === c.name);
                return (
                  <div key={c.name} className="flex items-start gap-2 text-xs">
                    {r ? (
                      r.pass ? (
                        <CircleCheck size={13} className="mt-px shrink-0 text-qa" />
                      ) : (
                        <CircleX size={13} className="mt-px shrink-0 text-dev" />
                      )
                    ) : (
                      <span className="mt-1 size-2 shrink-0 rounded-full bg-border-strong" />
                    )}
                    <span className="text-ink-2">{c.name}</span>
                  </div>
                );
              })}
              <div className="text-2xs text-ink-3">
                Publishing to the team needs every eval passing; until then it stays a draft.
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

function Waiting({ name }: { name: string }) {
  return (
    <section className="flex items-center gap-3 rounded-xl border border-border bg-surface px-[18px] py-4 text-ink-2 text-sm">
      <Avatar team="rivet" size={28} />
      <span className="flex-1">
        Waiting for <span className="font-mono">{name}</span> in the shared folder. The crew builder's session is on the{' '}
        <Link to="/agents" className="text-plan">
          Agents board
        </Link>
        .
      </span>
      <Sparkles size={14} className="animate-pulse text-plan" />
    </section>
  );
}

// ------------------------------------------------------------------ 09 Create agent

const STEPS = ['Describe', 'Generate', 'Review', 'Test', 'Publish'] as const;

export function CreateAgent({ name }: { name?: string }) {
  const nav = useNavigate();
  const { meta, detail } = useDraft('agent', name);
  const step = !name ? 0 : !meta ? 1 : meta.status === 'draft' ? 2 : 4;
  const fm = (detail?.text ?? '').match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
  const get = (k: string) => fm.match(new RegExp(`^${k}:\\s*(.*)$`, 'm'))?.[1]?.trim() ?? null;
  const skills = (get('skills') ?? '')
    .replace(/[[\]]/g, '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      <Header
        kind="agent"
        name={name}
        meta={meta}
        actions={
          name && meta ? (
            <PublishButton kind="agent" name={name} disabled={meta.status !== 'draft'} label="Save and publish" />
          ) : null
        }
      />
      <ol className="flex flex-wrap items-center gap-2" aria-label="Steps">
        {STEPS.map((s, i) => (
          <li
            key={s}
            className={cx(
              'flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-sm',
              i === step ? 'bg-ink text-on-ink' : i < step ? 'bg-qa-soft text-qa' : 'bg-sunken text-ink-3',
            )}
          >
            <span className="font-semibold tabular-nums">{i < step ? <Check size={12} /> : i + 1}</span> {s}
          </li>
        ))}
      </ol>
      {!name ? (
        <Describe kind="agent" onStarted={(n) => void nav({ to: '/marketplace/new-agent', search: { name: n } })} />
      ) : !meta ? (
        <Waiting name={name} />
      ) : (
        <div className="grid grid-cols-1 items-start gap-4 @min-[1100px]:grid-cols-[1fr_340px]">
          <Editor kind="agent" name={name} rel="" />
          <div className="flex flex-col gap-4">
            <section className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-[14px]">
              <div className="font-semibold text-ink text-sm">Identity and model</div>
              {(
                [
                  ['Team', get('team')],
                  ['Replaces role', get('replaces') ?? 'none (helper)'],
                  ['Model', get('model') ?? 'role default'],
                  ['Tools', get('tools') ?? get('allowedTools') ?? 'role default'],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 text-xs">
                  <span className="text-ink-3">{k}</span>
                  <span className="truncate text-right font-mono text-ink-2">{v ?? '—'}</span>
                </div>
              ))}
            </section>
            <section className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-[14px]">
              <div className="font-semibold text-ink text-sm">Skills · {skills.length} attached</div>
              {skills.length ? (
                skills.map((s) => (
                  <div key={s} className="flex items-center gap-1.5 font-mono text-ink-2 text-xs">
                    <CircleCheck size={12} className="text-qa" /> {s}
                  </div>
                ))
              ) : (
                <div className="text-ink-3 text-xs">None: its rules live in the body.</div>
              )}
            </section>
            <section className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface p-[14px]">
              <div className="font-semibold text-ink text-sm">Test</div>
              <div className="text-ink-3 text-xs">
                Install it into one app from the Marketplace and run a module there; a dry run on a copy of an app is
                not built yet.
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

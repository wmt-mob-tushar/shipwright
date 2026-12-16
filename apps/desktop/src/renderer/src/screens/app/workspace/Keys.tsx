import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  FileText,
  KeyRound,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button, inputCls, Panel, PanelHeader, Pill, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';

type Env = 'development' | 'production';
const ENVS: Env[] = ['development', 'production'];
const ENV_LABEL: Record<Env, string> = { development: 'Dev', production: 'Prod' };

interface DecisionView {
  id: string;
  question: string;
  why: string;
  recommended: string | null;
  options: { id: string; label: string; effect: string }[];
  answer: string | null;
  note: string | null;
  usedFor: string;
  required: boolean;
  modules: string[];
}

const LETTERS = 'ABCDEFGH';

const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

/**
 * Workspace › Keys and secrets: what the app needs before Build. An overview of decisions, keys and accounts; the
 * owner's decisions (the backend stack first, each with the recommended option, or your own answer); every key the
 * app reads per environment (values go to the OS keychain and the gitignored .env files, never back to the screen);
 * the accounts to create. Development waits until the decisions and the development keys are in.
 */
export function Keys({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const state = useQuery({ ...trpc.readiness.state.queryOptions({ appId }), refetchInterval: 15_000 });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: trpc.readiness.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.pipeline.pathKey() });
  };
  const onError = (e: { message: string }) => toast.error(e.message);
  const skip = useMutation(trpc.readiness.skipKey.mutationOptions({ onSuccess: refresh, onError }));
  const account = useMutation(trpc.readiness.account.mutationOptions({ onSuccess: refresh, onError }));
  const writeEnv = useMutation(
    trpc.readiness.writeEnv.mutationOptions({
      onSuccess: () => {
        toast.success('Env files written');
        refresh();
      },
      onError,
    }),
  );
  const recommended = useMutation(
    trpc.readiness.answerRecommended.mutationOptions({
      onSuccess: (r) => {
        toast.success(`${r.answered} decision${r.answered === 1 ? '' : 's'} answered with the recommended option`);
        refresh();
      },
      onError,
    }),
  );

  const [mod, setMod] = useState<string | null>(null);
  const s = state.data;
  if (!s)
    return (
      <Panel>
        <div className="flex h-[300px] items-center justify-center gap-2 text-sm text-ink-3">
          <Loader2 size={14} className="animate-spin" /> Reading what the app needs…
        </div>
      </Panel>
    );
  if (!s.file)
    return (
      <Panel>
        <div className="flex flex-col gap-1 p-6 text-sm text-ink-2" data-testid="keys-empty">
          <span className="font-medium text-ink">Nothing listed yet</span>
          The tech lead writes this list (decisions, keys, accounts) before development starts: at the end of Plan, or
          as the first Build step for an app planned earlier. It appears here as soon as it is written.
        </div>
      </Panel>
    );

  const answered = s.decisions.filter((d) => d.answer).length;
  // Release keys (store, signing) are asked at Release: not counted for development.
  const devKeys = s.keys.filter((k) => k.active && k.stage !== 'release' && k.envs.includes('development'));
  const keysDone = devKeys.filter((k) => k.stored.development || k.skipped || !k.required).length;
  const accountsDone = s.accounts.filter((a) => a.done).length;
  const openWithRec = s.decisions.filter((d) => !d.answer && d.recommended).length;
  const title = (id: string) => s.modules.find((m) => m.id === id)?.title ?? id;
  const inMod = (mods: string[]) => !mod || (mod === '*' ? mods.length === 0 : mods.includes(mod));
  const decisions = s.decisions.filter((d) => inMod(d.modules));
  const keys = s.keys.filter((k) => inMod(k.modules)).sort((a, b) => Number(b.active) - Number(a.active));
  const chips = [
    { id: null, label: 'Everything', n: s.decisions.length + s.keys.length },
    ...s.modules.map((m) => ({
      id: m.id,
      label: m.title,
      n:
        s.decisions.filter((d) => d.modules.includes(m.id)).length +
        s.keys.filter((k) => k.modules.includes(m.id)).length,
    })),
    {
      id: '*',
      label: 'Whole app',
      n: s.decisions.filter((d) => !d.modules.length).length + s.keys.filter((k) => !k.modules.length).length,
    },
  ].filter((c) => c.n > 0 || c.id === null);

  return (
    <div className="flex flex-col gap-4" data-testid="ws-keys">
      {/* Overview: where Build stands and what is left, each tile jumps to its section. */}
      <Panel className="shrink-0">
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
          {s.ready ? (
            <Pill tone="qa" dot>
              Ready for Build
            </Pill>
          ) : (
            <Pill tone="dev" dot>
              Build waits
            </Pill>
          )}
          <span className="min-w-0 flex-1 text-sm text-ink-2">
            {s.ready
              ? s.waiting
                ? `Questions answered. ${s.waiting.label} is waiting for ${s.waiting.names.length} key${s.waiting.names.length === 1 ? '' : 's'}.`
                : 'Questions answered. Keys are asked when the module that uses them starts.'
              : 'Development starts once every question is answered. Keys are asked later, when a module needs them.'}
          </span>
          <span className="flex items-center gap-1.5 text-xs text-ink-3">
            <FileText size={12} /> {s.envFiles.length ? s.envFiles.join(' · ') : 'No env files yet'}
          </span>
          <Button disabled={writeEnv.isPending} onClick={() => writeEnv.mutate({ appId })}>
            Write env files
          </Button>
        </div>
        <div className="grid grid-cols-1 divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <Tile
            label="Decisions"
            done={answered}
            total={s.decisions.length}
            sub={answered === s.decisions.length ? 'All answered' : `${s.decisions.length - answered} open`}
            onClick={() => scrollTo('keys-decisions')}
          />
          <Tile
            label="Development keys"
            done={keysDone}
            total={devKeys.length}
            sub={
              keysDone === devKeys.length
                ? 'All stored or skipped'
                : `${devKeys.length - keysDone} to add, each when its module starts${s.keys.some((k) => !k.active) ? ` · ${s.keys.filter((k) => !k.active).length} not used` : ''}`
            }
            onClick={() => scrollTo('keys-keys')}
          />
          <Tile
            label="Accounts"
            done={accountsDone}
            total={s.accounts.length}
            sub="A checklist · Build doesn't wait for it"
            onClick={() => scrollTo('keys-accounts')}
          />
        </div>
        {s.modules.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-1.5 border-t border-border px-4 py-2.5"
            data-testid="keys-modules"
          >
            <span className="mr-1 text-xs text-ink-3">By module</span>
            {chips.map((c) => (
              <button
                key={c.id ?? 'all'}
                type="button"
                aria-pressed={mod === c.id}
                onClick={() => setMod(c.id)}
                className={cx(
                  'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                  mod === c.id ? 'border-ink bg-ink text-surface' : 'border-border text-ink-2 hover:border-ink-3',
                )}
              >
                {c.label} <span className="tabular-nums opacity-70">{c.n}</span>
              </button>
            ))}
          </div>
        )}
      </Panel>

      {decisions.length > 0 && (
        <Panel className="shrink-0">
          <div id="keys-decisions" className="scroll-mt-4" />
          <PanelHeader
            divider
            title="Decisions"
            count={answered}
            sub={`of ${s.decisions.length} answered · your answers win over every document`}
            actions={
              openWithRec > 0 ? (
                <Button disabled={recommended.isPending} onClick={() => recommended.mutate({ appId })}>
                  <Sparkles size={13} /> Use recommended for {openWithRec} open
                </Button>
              ) : undefined
            }
          />
          <div className="flex flex-col">
            {decisions.map((d) => (
              <DecisionRow
                key={d.id}
                appId={appId}
                n={s.decisions.indexOf(d) + 1}
                d={d}
                moduleTitle={title}
                onSaved={refresh}
              />
            ))}
          </div>
        </Panel>
      )}

      <Panel className="shrink-0">
        <div id="keys-keys" className="scroll-mt-4" />
        <PanelHeader
          divider
          title="Keys and secrets"
          count={s.keys.filter((k) => k.stored.development || k.skipped).length}
          sub={`of ${s.keys.length} · stored in the OS keychain, written to .env.development / .env.production (gitignored)`}
        />
        <div className="flex flex-col">
          {keys.length === 0 && (
            <span className="px-4 py-3 text-sm text-ink-3">
              {mod ? 'No keys for this module.' : 'The app reads no keys.'}
            </span>
          )}
          {keys.map((k) => (
            <KeyRow
              key={k.name}
              appId={appId}
              k={k}
              moduleTitle={title}
              onSkip={(v) => skip.mutate({ appId, name: k.name, skip: v })}
              onSaved={refresh}
            />
          ))}
        </div>
      </Panel>

      {s.accounts.length > 0 && (
        <Panel className="shrink-0">
          <div id="keys-accounts" className="scroll-mt-4" />
          <PanelHeader
            divider
            title="Accounts to create"
            count={accountsDone}
            sub={`of ${s.accounts.length} · in the order they are needed`}
          />
          <div className="flex flex-col">
            {s.accounts.map((a) => (
              <label
                key={a.name}
                className="flex cursor-pointer items-start gap-3 border-b border-border px-4 py-2.5 last:border-b-0"
              >
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={a.done}
                  onChange={(e) => account.mutate({ appId, name: a.name, done: e.target.checked })}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className={cx('text-sm', a.done ? 'text-ink-3 line-through' : 'text-ink')}>{a.name}</span>
                  {a.why && <span className="text-xs text-ink-3">{a.why}</span>}
                </span>
                {a.url && (
                  <a
                    href={a.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-plan no-underline hover:underline"
                  >
                    <ExternalLink size={12} /> Open
                  </a>
                )}
              </label>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}

/**
 * Pipeline: the questions Build waits for, asked where you are. The open required decisions as multiple choice and
 * the required development keys still missing; the rest (optional ones, production keys, accounts) stay in
 * Workspace › Keys and secrets. Hidden when nothing is open.
 */
export function BeforeBuild({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const state = useQuery({ ...trpc.readiness.state.queryOptions({ appId }), refetchInterval: 15_000 });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: trpc.readiness.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.pipeline.pathKey() });
  };
  const skip = useMutation(trpc.readiness.skipKey.mutationOptions({ onSuccess: refresh }));
  const recommended = useMutation(
    trpc.readiness.answerRecommended.mutationOptions({
      onSuccess: (r) => {
        toast.success(`${r.answered} answered with the recommended option`);
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  // The question on screen, by id, so answering one doesn't shift what you look at.
  const [at, setAt] = useState<string | null>(null);
  const s = state.data;
  if (!s?.file) return null;
  // Every question, required ones first: no module starts with one open.
  const required = [...s.decisions].sort((a, b) => Number(b.required) - Number(a.required));
  const open = required.filter((d) => !d.answer);
  // Only the keys a step is waiting for now; the rest are asked when their module starts.
  const keys = s.waiting
    ? s.keys.filter(
        (k) =>
          s.waiting?.names.includes(k.name) &&
          k.active &&
          !k.skipped &&
          !k.stored[k.stage === 'release' && k.envs.includes('production') ? 'production' : 'development'],
      )
    : [];
  if (!open.length && !keys.length) return null;
  const title = (id: string) => s.modules.find((m) => m.id === id)?.title ?? id;
  const current = required.find((d) => d.id === at) ?? open[0] ?? null;
  const idx = current ? required.indexOf(current) : -1;
  const go = (step: number) => setAt(required[idx + step]?.id ?? null);
  const nextOpen = (fromId: string) => {
    const from = required.findIndex((d) => d.id === fromId);
    return [...required.slice(from + 1), ...required.slice(0, from)].find((d) => !d.answer && d.id !== fromId) ?? null;
  };
  const optional = s.decisions.filter((d) => !d.required && !d.answer).length;
  const answered = required.length - open.length;
  return (
    <Panel className="shrink-0" data-testid="before-build">
      <PanelHeader
        divider
        title={
          open.length
            ? s.keys.length
              ? 'Before Build: your answers'
              : 'Before the plan: architecture questions'
            : `Keys for ${s.waiting?.label ?? 'the next step'}`
        }
        count={open.length ? `${answered} / ${required.length} answered` : `${keys.length} needed now`}
        sub={
          open.length
            ? `${s.keys.length ? 'Development' : 'The architecture'} waits for these. Each question says what it is for; pick an option or write your own.`
            : `${s.waiting?.step ?? 'The next step'} starts once these are added or skipped.`
        }
        actions={
          <>
            {open.some((d) => d.recommended) && (
              <Button disabled={recommended.isPending} onClick={() => recommended.mutate({ appId })}>
                <Sparkles size={13} /> Use recommended for all {open.length}
              </Button>
            )}
            <Link
              to="/apps/$appId/workspace"
              params={{ appId }}
              search={{ view: 'keys' }}
              className="text-xs font-medium text-plan no-underline hover:underline"
            >
              See all in Keys and secrets{optional ? ` · ${optional} optional` : ''}
            </Link>
          </>
        }
      />
      {current && open.length > 0 && (
        <>
          {/* Progress: one dot per required question; click one to jump to it. */}
          <div className="flex flex-wrap items-center gap-1 px-4 pt-3" data-testid="before-build-dots">
            {required.map((d, i) => (
              <button
                key={d.id}
                type="button"
                aria-label={`Question ${i + 1}${d.answer ? ' (answered)' : ''}`}
                aria-current={d.id === current.id}
                onClick={() => setAt(d.id)}
                className={cx(
                  'h-1.5 w-6 rounded-full transition-colors',
                  d.id === current.id ? 'bg-plan' : d.answer ? 'bg-qa' : 'bg-sunken hover:bg-border-strong',
                )}
              />
            ))}
          </div>
          <DecisionRow
            key={current.id}
            appId={appId}
            n={idx + 1}
            of={required.length}
            d={current}
            defaultOpen
            onBack={idx > 0 ? () => go(-1) : null}
            left={open.length}
            moduleTitle={title}
            onSaved={() => {
              setAt(nextOpen(current.id)?.id ?? null);
              refresh();
            }}
          />
        </>
      )}
      {!open.length && keys.length > 0 && (
        <div>
          <div className="px-4 pt-3 pb-1 text-xs font-medium text-ink-2">Needed now · each says how to get it</div>
          {keys.map((k) => (
            <KeyRow
              key={k.name}
              appId={appId}
              k={k}
              moduleTitle={title}
              onSkip={(v) => skip.mutate({ appId, name: k.name, skip: v })}
              onSaved={refresh}
            />
          ))}
        </div>
      )}
    </Panel>
  );
}

function Tile({
  label,
  done,
  total,
  sub,
  onClick,
}: {
  label: string;
  done: number;
  total: number;
  sub: string;
  onClick: () => void;
}) {
  const pct = total ? (done / total) * 100 : 100;
  const complete = done === total;
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex flex-col gap-2 px-4 py-3 text-left transition-colors hover:bg-sunken"
      data-testid="keys-tile"
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-ink-2">{label}</span>
        <span className="text-sm font-semibold tabular-nums text-ink">
          {done}
          <span className="font-normal text-ink-3"> / {total}</span>
        </span>
      </span>
      <span className="h-1.5 w-full rounded-full bg-sunken">
        <span
          className={cx('block h-1.5 rounded-full', complete ? 'bg-qa' : 'bg-research')}
          style={{ width: `${pct}%` }}
        />
      </span>
      <span className="text-xs text-ink-3">{sub}</span>
    </button>
  );
}

/**
 * One decision as a multiple-choice question: what it is for, Required or Optional, the modules it affects, lettered
 * options with their effect, and your own answer below. Answered questions fold to their answer; click to change.
 */
function DecisionRow({
  appId,
  n,
  d,
  moduleTitle,
  onSaved,
  defaultOpen = false,
  of,
  onBack,
  left,
}: {
  appId: string;
  n: number;
  d: DecisionView;
  moduleTitle: (id: string) => string;
  onSaved: () => void;
  defaultOpen?: boolean;
  /** "Question n of N" in the Pipeline's one-at-a-time view. */
  of?: number;
  /** The Pipeline's view: back to the question before (null on the first). */
  onBack?: (() => void) | null;
  /** The Pipeline's view: questions still open. */
  left?: number;
}) {
  const trpc = useTRPC();
  const [open, setOpen] = useState(defaultOpen && !d.answer);
  const [other, setOther] = useState(d.note ?? '');
  // Picking only selects; Submit saves. 'other' is your own answer in the box below the options.
  const [sel, setSel] = useState<string | null>(d.answer);
  const answer = useMutation(
    trpc.readiness.answer.mutationOptions({
      onSuccess: (_, v) => {
        if (v.option) {
          const label = v.option === 'other' ? 'your own answer' : d.options.find((o) => o.id === v.option)?.label;
          toast.success(`Saved: ${label ?? v.option}`);
          setOpen(false);
        } else setSel(null);
        onSaved();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const note = other.trim();
  const changed = sel !== d.answer || (sel === 'other' && note !== (d.note ?? ''));
  const canSubmit = !!sel && (sel !== 'other' || !!note) && changed && !answer.isPending;
  const submit = () => {
    if (canSubmit && sel) answer.mutate({ appId, id: d.id, option: sel, note: sel === 'other' ? note : null });
  };
  const clear = () => answer.mutate({ appId, id: d.id, option: null, note: null });
  const chosen = d.options.find((o) => o.id === d.answer);
  const letter = (id: string) => LETTERS[d.options.findIndex((o) => o.id === id)] ?? '';
  return (
    <section className={cx('border-b border-border last:border-b-0', !!of && 'sw-enter')} data-testid="keys-decision">
      <div className="px-4 py-4">
        <div className="flex items-start gap-3">
          <span
            className={cx(
              'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums',
              d.answer ? 'bg-qa-soft text-qa' : 'bg-sunken text-ink-2',
            )}
          >
            {d.answer ? <CheckCircle2 size={14} /> : n}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {of && (
                <span className="mr-1 text-xs font-medium text-ink-3 tabular-nums">
                  Question {n} of {of}
                </span>
              )}
              <Tag tone={d.required ? 'dev' : 'neutral'}>{d.required ? 'Required' : 'Optional'}</Tag>
              {d.modules.length ? (
                d.modules.map((m) => (
                  <Tag key={m} tone="outline">
                    {moduleTitle(m)}
                  </Tag>
                ))
              ) : (
                <Tag tone="outline">Whole app</Tag>
              )}
            </div>
            <h4 className="m-0 text-sm font-semibold leading-snug text-ink">
              <button type="button" onClick={() => setOpen(!open)} className="text-left hover:underline">
                {d.question}
              </button>
            </h4>
            {(d.usedFor || d.why) && (
              <p className="m-0 max-w-[900px] text-xs leading-relaxed text-ink-2">
                <span className="font-medium text-ink">What it's for: </span>
                {d.usedFor || d.why}
              </p>
            )}
            {!open && !d.answer && (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-ink-3">
                  {d.recommended
                    ? `Recommended: ${letter(d.recommended)}. ${d.options.find((o) => o.id === d.recommended)?.label ?? ''}`
                    : 'Not answered'}
                </span>
                <button
                  type="button"
                  onClick={() => setOpen(true)}
                  className="text-xs font-medium text-plan hover:underline"
                >
                  Answer
                </button>
              </div>
            )}
            {!open && d.answer && (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-ink-3">Your answer:</span>
                <span className="font-medium text-ink">
                  {d.answer === 'other' ? d.note : `${letter(d.answer)}. ${chosen?.label ?? d.answer}`}
                </span>
                <button
                  type="button"
                  onClick={() => setOpen(true)}
                  className="text-xs font-medium text-plan hover:underline"
                >
                  Change
                </button>
              </div>
            )}
            {open && (
              <fieldset className="m-0 mt-1 flex min-w-0 flex-col gap-1.5 border-0 p-0" aria-label={d.question}>
                {d.options.map((o, i) => (
                  <OptionRow
                    key={o.id}
                    letter={LETTERS[i] ?? ''}
                    label={o.label}
                    effect={o.effect}
                    recommended={d.recommended === o.id}
                    picked={sel === o.id}
                    saved={d.answer === o.id}
                    disabled={answer.isPending}
                    onPick={() => setSel(o.id)}
                  />
                ))}
                {/* Your own answer, below the choices: typing in it selects it. */}
                <div
                  className={cx(
                    'mt-1 flex flex-col gap-1.5 rounded-lg border border-dashed px-3 py-2.5 transition-colors',
                    sel === 'other' ? 'border-plan bg-plan-soft' : 'border-border-strong',
                  )}
                >
                  <label className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-ink-2">
                      None of these? Write your own answer (agents follow it as written)
                    </span>
                    <textarea
                      rows={2}
                      placeholder="For example: use Supabase, but keep the admin panel out of the first release"
                      className={cx(inputCls, 'h-auto min-h-[56px] w-full resize-y py-1.5 leading-relaxed')}
                      value={other}
                      onFocus={() => setSel('other')}
                      onChange={(e) => {
                        setOther(e.target.value);
                        setSel('other');
                      }}
                    />
                  </label>
                </div>
              </fieldset>
            )}
          </div>
        </div>
      </div>
      {open && (
        <div
          className={cx(
            'flex items-center gap-2 px-4 py-2.5',
            of ? 'justify-between border-t border-border bg-bg' : 'justify-end pt-0 pl-[52px]',
          )}
        >
          {of ? (
            <Button disabled={!onBack} onClick={() => onBack?.()}>
              Back
            </Button>
          ) : null}
          {of ? (
            <span className="text-xs text-ink-3">
              {sel ? 'Selected. Submit to save it.' : 'Pick an option or write your own.'}
              {left ? ` · ${left} still open` : ''}
            </span>
          ) : null}
          <span className="flex items-center gap-2">
            {d.answer && (
              <Button kind="ghost" disabled={answer.isPending} onClick={clear}>
                Clear answer
              </Button>
            )}
            {!of && d.answer && (
              <Button kind="ghost" onClick={() => setOpen(false)}>
                Close
              </Button>
            )}
            <Button
              kind="primary"
              disabled={!canSubmit}
              onClick={submit}
              className="group min-w-[104px] justify-center transition-[transform,background-color,opacity] active:scale-95"
              data-testid="decision-submit"
            >
              {answer.isPending ? (
                <>
                  <Loader2 size={13} className="animate-spin" /> Saving
                </>
              ) : (
                <>
                  Submit
                  <ArrowRight size={13} className="transition-transform group-enabled:group-hover:translate-x-0.5" />
                </>
              )}
            </Button>
          </span>
        </div>
      )}
    </section>
  );
}

function OptionRow({
  letter,
  label,
  effect,
  recommended,
  picked,
  saved,
  disabled,
  onPick,
}: {
  letter: string;
  label: string;
  effect: string;
  recommended: boolean;
  picked: boolean;
  /** The answer already saved (picked is the current selection). */
  saved: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const [more, setMore] = useState(false);
  const long = effect.length > 240;
  return (
    <div
      className={cx(
        'rounded-lg border transition-colors',
        'transition-[transform,background-color,border-color,box-shadow] duration-150 active:scale-[0.99]',
        picked
          ? 'border-plan bg-plan-soft shadow-[0_0_0_1px_var(--color-plan)]'
          : 'border-border hover:-translate-y-px hover:border-border-strong hover:bg-sunken/50',
      )}
      data-testid="keys-option"
    >
      {/* The whole card picks the option. */}
      <button
        type="button"
        aria-pressed={picked}
        aria-label={`${letter}. ${label}${recommended ? ' (recommended)' : ''}`}
        disabled={disabled}
        onClick={onPick}
        className="flex w-full cursor-pointer items-start gap-3 px-3 py-2.5 text-left disabled:cursor-wait"
      >
        <span
          className={cx(
            'mt-px flex size-6 shrink-0 items-center justify-center rounded-md border text-xs font-semibold transition-colors',
            picked ? 'border-plan bg-plan text-on-ink' : 'border-border-strong text-ink-2',
          )}
        >
          {picked ? <CheckCircle2 key="on" size={13} className="sw-pop" /> : letter}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-ink">{label}</span>
            {recommended && <Tag tone="plan">recommended</Tag>}
            {picked && (
              <span className="sw-pop text-xs font-medium text-plan">{saved ? 'Your answer' : 'Selected'}</span>
            )}
          </span>
          {effect && (
            <span className={cx('text-xs leading-relaxed text-ink-2', !more && long && 'line-clamp-2')}>{effect}</span>
          )}
        </span>
      </button>
      {long && (
        <button
          type="button"
          onClick={() => setMore(!more)}
          className="mb-2 ml-[48px] text-xs font-medium text-plan hover:underline"
        >
          {more ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}

interface KeyView {
  name: string;
  holds: string;
  target: 'client' | 'server' | 'ci';
  options: string[];
  recommended: { development?: string; production?: string } | null;
  sameAs: string | null;
  picked: { development: string | null; production: string | null } | null;
  envs: Env[];
  secret: boolean;
  required: boolean;
  how: string;
  url: string | null;
  module: string | null;
  modules: string[];
  file: { dest: string | null; accept: string } | null;
  fileNames: Record<Env, string | null>;
  same: boolean;
  stored: Record<Env, boolean>;
  skipped: boolean;
  active: boolean;
  stage: 'build' | 'release' | null;
  inactiveWhy: string | null;
}

const MAX_FILE = 512 * 1024;
/** Reads a picked file as base64 (no data: prefix). */
const readBase64 = (f: File) =>
  new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => fail(r.error);
    r.readAsDataURL(f);
  });

type Slot = Env | 'both';
const SLOT_LABEL: Record<Slot, string> = {
  both: 'Development and production',
  development: 'Development',
  production: 'Production',
};

function KeyRow({
  appId,
  k,
  moduleTitle,
  onSkip,
  onSaved,
}: {
  appId: string;
  k: KeyView;
  moduleTitle: (id: string) => string;
  onSkip: (v: boolean) => void;
  onSaved: () => void;
}) {
  const trpc = useTRPC();
  const [open, setOpen] = useState(false);
  const both = k.envs.includes('development') && k.envs.includes('production');
  // One value for both environments unless they already differ.
  const rec = k.recommended ?? {};
  const recDiffers = !!rec.development && !!rec.production && rec.development !== rec.production;
  const [same, setSame] = useState(both && (k.same || (!k.stored.production && !recDiffers)));
  const recFor = (slot: Slot) => (slot === 'both' ? (rec.development ?? rec.production) : rec[slot]);
  // Option keys: a click only selects; Submit saves. Starts at the saved value, else the recommended one.
  const savedFor = (slot: Slot) =>
    slot === 'both'
      ? k.picked?.development && k.picked.development === k.picked.production
        ? k.picked.development
        : null
      : (k.picked?.[slot] ?? null);
  const [pick, setPick] = useState<Partial<Record<Slot, string>>>({});
  const pickFor = (slot: Slot) => pick[slot] ?? savedFor(slot) ?? recFor(slot) ?? null;
  const [values, setValues] = useState<Record<Slot, string>>({ both: '', development: '', production: '' });
  const set = useMutation(
    trpc.readiness.setKey.mutationOptions({
      onSuccess: (_, v) => {
        toast.success(`${v.name} saved for ${SLOT_LABEL[v.env].toLowerCase()}`);
        setValues((x) => ({ ...x, [v.env]: '' }));
        onSaved();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const remove = useMutation(trpc.readiness.removeKey.mutationOptions({ onSuccess: onSaved }));
  const waiting =
    k.active &&
    k.required &&
    !k.skipped &&
    k.stage !== 'release' &&
    k.envs.includes('development') &&
    !k.stored.development;
  const slots: Slot[] = same ? ['both'] : ENVS.filter((e) => k.envs.includes(e));
  const storedIn = (slot: Slot) => (slot === 'both' ? k.stored.development && k.stored.production : k.stored[slot]);
  const fileIn = (slot: Slot) => (slot === 'both' ? k.fileNames.development : k.fileNames[slot]);
  const pickFile = async (slot: Slot, f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE) return toast.error(`${f.name} is larger than 512 KB`);
    set.mutate({ appId, name: k.name, env: slot, file: { name: f.name, base64: await readBase64(f) } });
  };
  return (
    <div className={cx('border-b border-border last:border-b-0', !k.active && 'opacity-60')} data-testid="keys-row">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
        {k.file ? (
          <FileText size={14} className={k.stored.development ? 'text-qa' : waiting ? 'text-dev' : 'text-ink-3'} />
        ) : (
          <KeyRound size={14} className={k.stored.development ? 'text-qa' : waiting ? 'text-dev' : 'text-ink-3'} />
        )}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-w-0 items-center gap-1.5 text-left"
        >
          <span className="font-mono text-sm text-ink">{k.name}</span>
          <ChevronDown size={13} className={cx('text-ink-3 transition-transform', open && 'rotate-180')} />
        </button>
        <Tag tone={k.required ? 'dev' : 'neutral'}>{k.required ? 'required' : 'optional'}</Tag>
        <Tag tone={k.target === 'client' ? 'plan' : k.target === 'server' ? 'backend' : 'neutral'}>{k.target}</Tag>
        {k.file && <Tag tone="outline">file</Tag>}
        {k.modules.map((m) => (
          <Tag key={m} tone="outline">
            {moduleTitle(m)}
          </Tag>
        ))}
        {k.stage === 'release' && <Tag tone="outline">at release</Tag>}
        {k.skipped && <Tag tone="outline">skipped · uses a mock</Tag>}
        {!k.active && (
          <Tag tone="outline">{k.inactiveWhy?.startsWith('Not used') ? 'not used' : 'after an answer'}</Tag>
        )}
        <span className="min-w-[160px] flex-1 truncate text-xs text-ink-3">{k.holds}</span>
        {ENVS.filter((e) => k.envs.includes(e)).map((e) => (
          <span
            key={e}
            className={cx(
              'text-xs font-medium tabular-nums',
              k.stored[e] ? 'text-qa' : e === 'development' && waiting ? 'text-dev' : 'text-ink-3',
            )}
          >
            {ENV_LABEL[e]} {k.stored[e] ? '✓' : '—'}
          </span>
        ))}
      </div>
      {open && !k.active && (
        <div className="border-t border-border bg-bg px-4 py-3 pl-[42px] text-sm text-ink-2">{k.inactiveWhy}</div>
      )}
      {open && k.active && (
        <div className="flex flex-col gap-3 border-t border-border bg-bg px-4 py-3 pl-[42px]">
          {(k.how || k.url) && (
            <div className="flex flex-col gap-1 text-sm text-ink-2">
              {k.how && <span>{k.how}</span>}
              {k.url && (
                <a
                  href={k.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex w-fit items-center gap-1 text-xs font-medium text-plan no-underline hover:underline"
                >
                  <ExternalLink size={12} /> Where to get it
                </a>
              )}
            </div>
          )}
          {k.file && (
            <span className="text-xs text-ink-3">
              {k.file.dest
                ? `Pick the file. It is kept in the OS keychain and written to ${k.file.dest} in the app (gitignored).`
                : 'Pick the file. It is kept in the OS keychain and passed to the app in base64.'}
            </span>
          )}
          {both && (
            <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-ink-2">
              <input type="checkbox" checked={same} onChange={(e) => setSame(e.target.checked)} />
              Same value for development and production
            </label>
          )}
          {slots.map((slot) => (
            <div key={slot} className="flex flex-wrap items-center gap-2">
              <span className="w-[190px] text-xs font-medium text-ink-2">{SLOT_LABEL[slot]}</span>
              {k.file ? (
                <>
                  <label
                    className={cx(
                      'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 text-sm text-ink hover:border-ink-3',
                      set.isPending && 'pointer-events-none opacity-60',
                    )}
                  >
                    <FileText size={13} /> {storedIn(slot) ? 'Replace file' : 'Choose file'}
                    <input
                      type="file"
                      className="sr-only"
                      accept={k.file.accept || undefined}
                      aria-label={`${k.name} file for ${SLOT_LABEL[slot].toLowerCase()}`}
                      onChange={(e) => {
                        void pickFile(slot, e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                  <span className="text-xs text-ink-3">
                    {fileIn(slot) ?? (storedIn(slot) ? 'Stored' : 'No file yet')}
                  </span>
                </>
              ) : (
                <>
                  {k.options.length > 0 && (
                    <fieldset
                      className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0"
                      aria-label={`${k.name} value`}
                    >
                      {k.options.map((o) => (
                        <button
                          key={o}
                          type="button"
                          disabled={set.isPending}
                          aria-pressed={pickFor(slot) === o}
                          onClick={() => setPick((x) => ({ ...x, [slot]: o }))}
                          className={cx(
                            'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 font-mono text-sm',
                            pickFor(slot) === o
                              ? 'border-plan bg-plan-soft text-ink'
                              : 'border-border-strong bg-surface text-ink hover:border-ink-3',
                          )}
                        >
                          {o}
                          {recFor(slot) === o && <span className="font-sans text-xs text-qa">Recommended</span>}
                          {savedFor(slot) === o && <span className="font-sans text-xs text-ink-3">saved</span>}
                        </button>
                      ))}
                      <Button
                        kind="primary"
                        type="button"
                        disabled={!pickFor(slot) || pickFor(slot) === savedFor(slot) || set.isPending}
                        onClick={() => {
                          const v = pickFor(slot);
                          if (v) set.mutate({ appId, name: k.name, env: slot, value: v });
                        }}
                      >
                        Submit
                      </Button>
                    </fieldset>
                  )}
                  {k.sameAs && (
                    <Button
                      type="button"
                      disabled={set.isPending}
                      onClick={() => set.mutate({ appId, name: k.name, env: slot, from: k.sameAs as string })}
                    >
                      Use {k.sameAs}'s value
                    </Button>
                  )}
                  <form
                    className="flex flex-wrap items-center gap-2"
                    onSubmit={(ev) => {
                      ev.preventDefault();
                      if (values[slot]) set.mutate({ appId, name: k.name, env: slot, value: values[slot] });
                    }}
                  >
                    <input
                      type={k.secret ? 'password' : 'text'}
                      autoComplete="off"
                      aria-label={`${k.name} for ${SLOT_LABEL[slot].toLowerCase()}`}
                      placeholder={
                        storedIn(slot)
                          ? 'Stored · type to replace'
                          : k.options.length || k.sameAs
                            ? 'Or type another value'
                            : 'Paste the value'
                      }
                      className={cx(inputCls, 'w-[340px] font-mono')}
                      value={values[slot]}
                      onChange={(ev) => setValues((x) => ({ ...x, [slot]: ev.target.value }))}
                    />
                    <Button kind="primary" type="submit" disabled={!values[slot] || set.isPending}>
                      Save
                    </Button>
                  </form>
                </>
              )}
              {storedIn(slot) && (
                <Button
                  type="button"
                  onClick={() => {
                    for (const e of slot === 'both' ? ENVS : [slot]) remove.mutate({ appId, name: k.name, env: e });
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
          ))}
          <label className="flex w-fit cursor-pointer items-center gap-2 text-xs text-ink-2">
            <input type="checkbox" checked={k.skipped} onChange={(ev) => onSkip(ev.target.checked)} />
            Skip for now: the code uses a mock for it and Build doesn't wait
          </label>
        </div>
      )}
    </div>
  );
}

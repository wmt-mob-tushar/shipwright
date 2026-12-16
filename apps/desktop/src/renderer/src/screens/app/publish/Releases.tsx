import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  ArrowRight,
  ChevronRight,
  CircleCheck,
  CircleMinus,
  CirclePause,
  CircleX,
  Download,
  Flame,
  LoaderCircle,
  Play,
  Send,
  Store as StoreIcon,
} from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { AppHeader } from '../../../components/AppHeader';
import { Avatar, Button, Empty, Field, inputCls, Modal, Panel, PanelHeader, Tag } from '../../../components/ui';
import { cx, fmtTokens } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import { MarkdownView } from '../documents/markdown';
import { mins, type Step, stepState } from '../pipeline/model';
import { stepTitle } from '../pipeline/StepRow';
import { SourceControlCard } from '../workspace/GitHubPanel';
import { SecretDialog } from './Store';
import { Box, bytes, shortDay, useAppId, usePhaseTag } from './shared';

/** Screen 32: P6 Release. The steps, the tester notes, tester groups and earlier releases; G6 sends to testers. */
export function Releases() {
  const appId = useAppId();
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { tag, view } = usePhaseTag(appId);
  const { data: rel } = useQuery({ ...trpc.publish.release.queryOptions({ appId }), refetchInterval: 15_000 });
  const [hold, setHold] = useState(false);
  const [connect, setConnect] = useState(false);
  const [note, setNote] = useState('');

  const invalidate = () => {
    for (const k of [trpc.pipeline.pathKey(), trpc.publish.pathKey(), trpc.needs.pathKey()])
      void qc.invalidateQueries({ queryKey: k });
  };
  const decide = useMutation(
    trpc.pipeline.decide.mutationOptions({
      onSuccess: (_v, i) => {
        toast.success(i.decision === 'approved' ? 'G6 approved' : 'Release held: it runs again from your note');
        setHold(false);
        invalidate();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const start = useMutation(
    trpc.pipeline.start.mutationOptions({
      onSuccess: () => {
        toast.success('Release started');
        invalidate();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const show = useMutation(trpc.publish.showArtifact.mutationOptions({ onError: (e) => toast.error(e.message) }));

  const p6 = view?.phases.find((p) => p.id === 'P6');
  const name = view?.app.name ?? 'App';
  const r = rel?.release;
  const fb = rel?.firebase;
  const apk = rel?.artifacts.find((a) => a.kind === 'apk');
  const testers = (r?.groups ?? []).reduce((n, g) => n + (Number(g.testers) || 0), 0);
  const atGate = p6?.status === 'gate';
  const version = r?.version ? `v${r.version}` : 'this build';
  const sub = [
    r?.version ? `${version}${r.build ? ` (${r.build})` : ''}` : null,
    rel?.history[0]
      ? `last sent ${rel.history[0].version} on ${shortDay(rel.history[0].at)}`
      : 'not sent to testers yet',
    fb?.connected ? 'Firebase App Distribution connected' : 'Firebase not connected',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="releases"
        tag={tag}
        sub={sub}
        actions={
          <Button onClick={() => setConnect(true)}>
            <Flame size={13} />
            {fb?.connected ? 'Firebase settings' : 'Connect Firebase'}
          </Button>
        }
      />

      <Box className="flex flex-wrap items-center gap-4 border-border-strong px-5 py-4" data-testid="g6-card">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-sunken font-mono text-sm font-semibold text-ink">
          G6
        </div>
        <div className="flex min-w-[260px] flex-1 flex-col gap-1">
          <h2 className="m-0 text-[17px] font-semibold tracking-[-0.2px] text-ink">
            {atGate
              ? `Send ${name} ${version}${testers ? ` to ${testers} testers` : ' to testers'}`
              : p6?.status === 'approved'
                ? `G6 approved · ${shortDay(p6.decision?.at)}`
                : p6?.status === 'running'
                  ? `Release is running`
                  : p6?.status === 'blocked'
                    ? 'Release is blocked'
                    : 'Release has not started'}
          </h2>
          <p className="m-0 text-sm text-ink-2">
            {atGate
              ? fb?.connected
                ? 'Every step passed. Approving runs firebase appdistribution:distribute with the notes below and notifies the selected groups.'
                : 'Every step passed. Firebase is not connected, so approving signs the release off without sending it: connect Firebase to send builds to testers.'
              : p6?.status === 'approved'
                ? 'Signed off. Store (P7) runs next.'
                : p6?.status === 'running'
                  ? 'Tests, release builds and tester notes are running. G6 opens when they finish.'
                  : p6?.status === 'blocked'
                    ? 'A step failed. Open the Pipeline to see why and retry the failed steps.'
                    : 'Release runs after G5: the full test suite, release builds and tester notes.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {apk && (
            <Button
              size="md"
              title={`${apk.path} · ${bytes(apk.bytes)}`}
              onClick={() => show.mutate({ appId, path: apk.path })}
            >
              <Download size={14} />
              Download APK
            </Button>
          )}
          {atGate && (
            <>
              <Button size="md" onClick={() => setHold(true)}>
                Hold release
              </Button>
              <Button
                kind="primary"
                size="md"
                disabled={decide.isPending}
                onClick={() => decide.mutate({ appId, phase: 'P6', decision: 'approved', comment: null })}
              >
                <Send size={14} />
                {fb?.connected ? 'Send to testers' : 'Approve G6'}
              </Button>
            </>
          )}
          {view?.next === 'P6' && p6?.status !== 'running' && (
            <Button
              kind="primary"
              size="md"
              disabled={start.isPending}
              onClick={() => start.mutate({ appId, phase: 'P6' })}
            >
              <Play size={14} />
              {p6?.status === 'blocked' ? 'Retry failed steps' : 'Start Release'}
            </Button>
          )}
        </div>
      </Box>

      <div className="grid w-full grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-5">
          <Steps steps={p6?.steps ?? []} spend={p6?.spend} />
          <Notes appId={appId} notes={rel?.notes ?? null} />
        </div>
        <div className="flex flex-col gap-5">
          <Groups
            release={r ?? null}
            firebaseGroups={fb?.groups ?? []}
            onConnect={() => setConnect(true)}
            connected={!!fb?.connected}
          />
          <SourceControlCard appId={appId} />
          <History history={rel?.history ?? []} />
          <Link
            to="/apps/$appId/store"
            params={{ appId }}
            className="flex items-center gap-3 rounded-xl border border-border bg-sunken px-4 py-3 text-sm text-ink-2 no-underline hover:text-ink"
          >
            <StoreIcon size={16} className="shrink-0" />
            <span className="flex-1">
              P7 Store comes next: guideline pre-check, listing and privacy drafts. Store connect is off, so you submit.
            </span>
            <ArrowRight size={14} />
          </Link>
        </div>
      </div>

      <Modal
        open={hold}
        onClose={() => setHold(false)}
        title="Hold this release"
        sub="Say what to change. Release runs again from your note; nothing is sent."
        width={560}
        footer={
          <>
            <span className="flex-1" />
            <Button onClick={() => setHold(false)}>Cancel</Button>
            <Button
              kind="primary"
              disabled={!note.trim() || decide.isPending}
              onClick={() => decide.mutate({ appId, phase: 'P6', decision: 'rejected', comment: note.trim() })}
            >
              Hold and re-run
            </Button>
          </>
        }
      >
        <textarea className={cx(inputCls, 'h-24 w-full py-2')} value={note} onChange={(e) => setNote(e.target.value)} />
      </Modal>
      <FirebaseDialog open={connect} onClose={() => setConnect(false)} appId={appId} firebase={fb ?? null} />
    </div>
  );
}

function StepIcon({ s }: { s: Step }) {
  const st = stepState(s);
  if (s.atGate && !s.run) return <CirclePause size={16} className="text-ink-2" />;
  if (st === 'done') return <CircleCheck size={16} className="text-qa" />;
  if (st === 'skipped') return <CircleMinus size={16} className="text-ink-3" />;
  if (st === 'running') return <LoaderCircle size={16} className="animate-spin text-plan motion-reduce:animate-none" />;
  if (st === 'failed' || st === 'blocked') return <CircleX size={16} className="text-dev" />;
  return <CircleMinus size={16} className="text-border-strong" />;
}

function stepLine(s: Step): string {
  if (s.atGate && !s.run) return 'Waits for you at G6';
  if (s.session) return `${s.label} · ${s.session.state === 'ended' ? 'done' : s.session.state}`;
  if (s.run?.reason)
    return `${s.run.status === 'failed' ? 'Failed' : s.run.status === 'skipped' ? 'Skipped' : s.run.status} · ${s.run.reason}`;
  if (s.run) return s.run.status === 'passed' ? 'Passed' : s.run.status;
  return s.kind === 'agent' ? `${s.label} · not started` : 'Not started';
}

function Steps({ steps, spend }: { steps: Step[]; spend?: { freshTokens: number; minutes: number } }) {
  return (
    <Box data-testid="release-steps">
      <PanelHeader
        title={
          <span className="flex items-center gap-2.5">
            <Avatar team="devops" size={28} />
            Release steps
          </span>
        }
        sub={<span className="font-mono">{spend ? `${fmtTokens(spend.freshTokens)} tokens` : ''}</span>}
        actions={spend ? <span className="font-mono text-xs text-ink-2">{mins(spend.minutes)}</span> : null}
        divider
      />
      {steps.length === 0 && <Empty title="No release steps" />}
      {steps.map((s) => (
        <div
          key={s.id}
          className="flex items-center gap-3 border-b border-border px-[18px] py-2.5 last:border-b-0"
          data-testid={`release-step-${s.id}`}
        >
          <StepIcon s={s} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className={cx('text-sm text-ink', s.kind !== 'agent' && 'font-mono')}>{stepTitle(s)}</span>
            <span className="truncate text-xs text-ink-3">{stepLine(s)}</span>
          </div>
          {s.kind !== 'agent' && <span className="font-mono text-2xs text-ink-3">no tokens</span>}
        </div>
      ))}
    </Box>
  );
}

function Notes({ appId, notes }: { appId: string; notes: { path: string; body: string } | null }) {
  return (
    <Panel>
      <PanelHeader
        title={
          <span className="flex items-center gap-2.5">
            <Avatar team="devops" size={28} />
            Tester notes
          </span>
        }
        count="09-releases/notes.md"
        actions={
          notes ? (
            <Link
              to="/apps/$appId/docs"
              params={{ appId }}
              search={{ file: notes.path }}
              className="text-xs text-ink-2 hover:text-ink"
            >
              Written by the release manager · edit in Documents
            </Link>
          ) : null
        }
        divider
      />
      {notes ? (
        <div className="px-[18px] py-4">
          <MarkdownView body={notes.body} resolve={() => null} onOpen={() => {}} />
        </div>
      ) : (
        <Empty
          title="No tester notes yet"
          body="The release manager writes docs/09-releases/notes.md (What's new, What to test) when Release runs."
        />
      )}
    </Panel>
  );
}

function Groups({
  release,
  firebaseGroups,
  connected,
  onConnect,
}: {
  release: { groups?: { name?: string; testers?: number; note?: string }[] } | null;
  firebaseGroups: string[];
  connected: boolean;
  onConnect: () => void;
}) {
  const planned = release?.groups ?? [];
  const names = [...new Set([...firebaseGroups, ...planned.map((g) => g.name ?? '').filter(Boolean)])];
  const total = planned.reduce((n, g) => n + (Number(g.testers) || 0), 0);
  return (
    <Box className="flex flex-col gap-2.5 p-4" data-testid="tester-groups">
      <h3 className="m-0 text-base font-semibold text-ink">Tester groups</h3>
      {!names.length && (
        <span className="text-xs text-ink-3">
          No groups yet. The release manager plans them in docs/09-releases/release.json; set the Firebase group aliases
          in Firebase settings.
        </span>
      )}
      {names.map((n) => {
        const g = planned.find((x) => x.name === n);
        const on = firebaseGroups.includes(n);
        return (
          <div
            key={n}
            className={cx(
              'flex items-start gap-2.5 rounded-lg border px-3 py-2.5',
              on ? 'border-ink' : 'border-border',
            )}
          >
            <span
              className={cx(
                'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border',
                on ? 'border-ink bg-ink text-on-ink' : 'border-border-strong',
              )}
            >
              {on && <CircleCheck size={10} />}
            </span>
            <div className="flex min-w-0 flex-col">
              <span className="text-sm font-medium text-ink">{n}</span>
              <span className="text-xs text-ink-3">
                {[
                  g?.testers ? `${g.testers} testers` : null,
                  g?.note,
                  on ? 'gets this build' : 'planned, not in Firebase settings',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
          </div>
        );
      })}
      <div className="flex items-center justify-between pt-1 text-xs">
        {connected ? (
          <>
            <span className="text-ink-3">Will notify</span>
            <span className="font-medium text-ink">
              {total ? `${total} testers by email` : `${firebaseGroups.length} groups`}
            </span>
          </>
        ) : (
          <>
            <span className="text-research">Firebase not connected</span>
            <button type="button" onClick={onConnect} className="font-medium text-ink-2 hover:text-ink">
              Connect
            </button>
          </>
        )}
      </div>
    </Box>
  );
}

function History({ history }: { history: { version: string; at: string; groups: string[] }[] }) {
  return (
    <Panel>
      <PanelHeader title="Previous releases" divider />
      {!history.length && <div className="px-[18px] py-4 text-xs text-ink-3">Nothing sent to testers yet.</div>}
      {history.map((h) => (
        <div
          key={`${h.version}-${h.at}`}
          className="flex items-center gap-3 border-b border-border px-[18px] py-2.5 last:border-b-0"
        >
          <span className="w-16 font-mono text-sm font-semibold text-ink">v{h.version}</span>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm text-ink">{shortDay(h.at)}</span>
            <span className="truncate text-xs text-ink-3">{h.groups.join(', ') || 'all testers'}</span>
          </div>
          <ChevronRight size={14} className="text-ink-3" />
        </div>
      ))}
    </Panel>
  );
}

function FirebaseDialog({
  open,
  onClose,
  appId,
  firebase,
}: {
  open: boolean;
  onClose: () => void;
  appId: string;
  firebase: { cli: boolean; appId: string | null; groups: string[]; token: boolean; connected: boolean } | null;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [id, setId] = useState<string | null>(null);
  const [groups, setGroups] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const save = useMutation(
    trpc.publish.setFirebase.mutationOptions({
      onSuccess: () => {
        toast.success('Firebase App Distribution saved');
        void qc.invalidateQueries({ queryKey: trpc.publish.pathKey() });
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const idVal = id ?? firebase?.appId ?? '';
  const groupsVal = groups ?? firebase?.groups.join(', ') ?? '';
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Firebase App Distribution"
      sub="Approving G6 runs firebase appdistribution:distribute with these settings. Nothing is sent before you approve."
      width={600}
      footer={
        <>
          <span className="flex-1" />
          <Button onClick={onClose}>Cancel</Button>
          <Button
            kind="primary"
            disabled={!idVal.trim() || save.isPending}
            onClick={() =>
              save.mutate({
                appId,
                firebaseAppId: idVal.trim(),
                groups: groupsVal
                  .split(',')
                  .map((g) => g.trim())
                  .filter(Boolean),
              })
            }
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2 text-xs">
          <Tag tone={firebase?.cli ? 'qa' : 'dev'}>
            {firebase?.cli ? 'firebase CLI installed' : 'firebase CLI not installed'}
          </Tag>
          <Tag tone={firebase?.token ? 'qa' : 'neutral'}>
            {firebase?.token ? 'FIREBASE_TOKEN in keychain' : 'no FIREBASE_TOKEN: uses the CLI login'}
          </Tag>
        </div>
        {!firebase?.cli && (
          <p className="m-0 text-xs text-ink-3">
            Install it with <span className="font-mono">npm i -g firebase-tools</span>, then sign in with{' '}
            <span className="font-mono">firebase login</span> (or store a CI token below).
          </p>
        )}
        <Field label="Firebase Android app id" hint="Project settings > Your apps, e.g. 1:1234567890:android:abc123">
          <input className={inputCls} value={idVal} onChange={(e) => setId(e.target.value)} />
        </Field>
        <Field label="Tester groups" hint="Group aliases from App Distribution > Testers and groups, comma-separated">
          <input
            className={inputCls}
            value={groupsVal}
            onChange={(e) => setGroups(e.target.value)}
            placeholder="internal, beta"
          />
        </Field>
        {!firebase?.token && (
          <div>
            <Button onClick={() => setSecret('FIREBASE_TOKEN')}>Add FIREBASE_TOKEN to the keychain</Button>
          </div>
        )}
      </div>
      <SecretDialog name={secret} onClose={() => setSecret(null)} />
    </Modal>
  );
}

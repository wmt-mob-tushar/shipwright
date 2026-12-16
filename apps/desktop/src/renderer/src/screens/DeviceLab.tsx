/**
 * 31 Device lab (Pencil oW0PF dark / TSgEA light): Shipwright's own device lab, no MobPilot and no emulator
 * management. Connected phones (and emulators that are already running) with a live screen thumbnail, model,
 * Android version, battery and the app on screen; the agent driving a device right now (its tool calls and last
 * screen); questions it is waiting on; and per app the saved flows, the last runs and open bugs, with actions:
 * install the newest build, run the saved flows (in-process, no tokens), open logcat.
 * Screenshots are only fetched while this screen is open. Data: `ops.lab`, `ops.thumb`, `ops.logcat`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  BatteryCharging,
  BatteryMedium,
  Bug,
  Download,
  ListChecks,
  MessageCircleQuestion,
  Play,
  ScrollText,
  Smartphone,
  Usb,
  Wifi,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Button, Empty, Heading, Modal, Panel, PanelHeader, Pill, Tag } from '../components/ui';
import { cx, fmtAgo } from '../lib/format';
import { useTRPC } from '../lib/trpc';

type Lab = NonNullable<ReturnType<typeof useLab>['data']>;
type LabDevice = Lab['devices'][number];
type LabRun = Lab['runs'][number];

function useLab() {
  const trpc = useTRPC();
  return useQuery({ ...trpc.ops.lab.queryOptions(), refetchInterval: 5000 });
}

/** A device's screen, refreshed while mounted (the query stops when the screen closes). */
function useThumb(serial: string | null, size: number, everyMs: number) {
  const trpc = useTRPC();
  return useQuery({
    ...trpc.ops.thumb.queryOptions({ serial: serial ?? 'none', size }),
    enabled: !!serial,
    refetchInterval: everyMs,
    placeholderData: (prev) => prev,
  });
}

const androidLabel = (d: LabDevice) =>
  [d.android ? `Android ${d.android}` : null, d.api ? `API ${d.api}` : null].filter(Boolean).join(' · ') || d.state;

function DeviceCard({ d, selected, onSelect }: { d: LabDevice; selected: boolean; onSelect: () => void }) {
  const ready = d.state === 'device';
  const { data: thumb } = useThumb(ready ? d.serial : null, 160, 8000);
  const Transport = d.transport === 'wifi' ? Wifi : d.transport === 'usb' ? Usb : Smartphone;
  return (
    <button
      type="button"
      data-testid={`lab-device-${d.serial}`}
      onClick={onSelect}
      className={cx(
        'flex w-full items-start gap-3 border-t border-border px-4 py-3 text-left transition-colors',
        selected ? 'bg-bg' : 'hover:bg-sunken',
      )}
    >
      <div className="relative flex h-[64px] w-[34px] shrink-0 items-center justify-center overflow-hidden rounded-md border border-night-line bg-night">
        {thumb ? (
          <img src={thumb} alt="" className="size-full object-cover" />
        ) : (
          <Smartphone size={16} className="text-ink-3" />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-md font-semibold text-ink">{d.model}</span>
          {d.emulator && <Tag>emulator</Tag>}
        </div>
        <div className="flex items-center gap-1.5 text-xs text-ink-3">
          <Transport size={11} />
          <span className="truncate">{androidLabel(d)}</span>
          {d.battery?.level != null && (
            <span className="ml-auto flex items-center gap-0.5 tabular-nums">
              {d.battery.charging ? <BatteryCharging size={12} /> : <BatteryMedium size={12} />}
              {d.battery.level}%
            </span>
          )}
        </div>
        <div className="truncate text-xs font-medium">
          {!ready ? (
            <span className="text-dev">
              {d.state === 'unauthorized'
                ? 'Allow USB debugging on the phone'
                : d.emulator
                  ? 'Starting · the emulator is still booting'
                  : d.transport === 'wifi'
                    ? 'Offline · reconnect wireless debugging'
                    : 'Offline · reconnect the cable'}
            </span>
          ) : d.driving ? (
            <span className="text-qa">QA driving · {d.driving.appName ?? 'an app'}</span>
          ) : d.app ? (
            <span className="text-ink-2">Showing {d.appName ?? d.app.packageName}</span>
          ) : (
            <span className="text-ink-2">Idle · ready</span>
          )}
        </div>
      </div>
    </button>
  );
}

function LiveScreen({ d, lab, app }: { d: LabDevice | null; lab: Lab; app: LabRun | null }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const ready = d?.state === 'device';
  const { data: shot, isFetching } = useThumb(ready ? (d?.serial ?? null) : null, 480, 2500);
  const live = lab.live.find((l) => l.device === d?.serial) ?? (lab.devices.length === 1 ? lab.live[0] : undefined);
  const [logOpen, setLogOpen] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: trpc.ops.lab.queryKey() });
  const install = useMutation(
    trpc.ops.installLatest.mutationOptions({
      onSuccess: (r) => toast.success(`Installed ${r.apk}`),
      onError: (e) => toast.error(e.message),
      onSettled: refresh,
    }),
  );
  const run = useMutation(
    trpc.ops.runFlows.mutationOptions({
      onSuccess: (s) =>
        s.flows
          ? toast[s.failed.length ? 'warning' : 'success'](`${s.passed}/${s.flows} flows passed on ${d?.model}`)
          : toast.info(`${app?.name} has no saved flows yet: the device QA agent writes them`),
      onError: (e) => toast.error(e.message),
      onSettled: refresh,
    }),
  );
  const shown = shot ?? live?.shot ?? null;
  return (
    <Panel className="flex flex-col">
      <header className="flex items-center gap-2 px-[18px] py-[14px]">
        {live ? (
          <Pill tone="qa" dot>
            Live
          </Pill>
        ) : (
          <Pill tone={ready ? 'outline' : 'neutral'}>{ready ? 'Mirror' : 'No device'}</Pill>
        )}
        <span className="min-w-0 truncate text-md font-semibold text-ink" data-testid="lab-live-title">
          {d ? `${d.model}${d.appName ? ` · ${d.appName}` : d.app ? ` · ${d.app.packageName}` : ''}` : 'Pick a device'}
        </span>
        {live && (
          <span className="ml-auto flex items-center gap-1.5 text-xs text-ink-3">
            <Avatar team="qa" size={22} />
            Device QA · {live.appName ?? 'session'}
          </span>
        )}
      </header>
      <div className="flex flex-1 items-center justify-center px-5 pb-4">
        <div
          className="relative rounded-[30px] bg-night p-[9px] shadow-pop"
          style={{
            width: 'min(300px, 100%)',
            aspectRatio: d?.screen ? `${d.screen.width + 60} / ${d.screen.height + 60}` : '9 / 18.5',
          }}
        >
          <div className="relative size-full overflow-hidden rounded-[22px] bg-night-2">
            {shown ? (
              <img
                src={shown}
                alt={`${d?.model ?? 'Device'} screen`}
                data-testid="lab-screen"
                className="size-full object-contain"
              />
            ) : (
              <div className="flex size-full flex-col items-center justify-center gap-2 px-6 text-center text-xs text-night-ink/70">
                <Smartphone size={22} />
                {ready ? 'Reading the screen…' : 'The screen shows here when a device is connected.'}
              </div>
            )}
            {isFetching && shown && <span className="absolute top-2 right-2 size-1.5 rounded-full bg-qa" />}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2 border-t border-border px-4 py-3">
        <Button
          data-testid="lab-install"
          disabled={!ready || !app?.apk || install.isPending}
          title={app?.apk ? `adb install ${app.apk}` : 'No APK build yet'}
          onClick={() => d && app && install.mutate({ appId: app.appId, serial: d.serial })}
        >
          <Download size={13} /> {install.isPending ? 'Installing…' : 'Install latest'}
        </Button>
        <Button
          data-testid="lab-run-flows"
          kind="primary"
          disabled={!ready || !app || run.isPending}
          onClick={() => d && app && run.mutate({ appId: app.appId, serial: d.serial })}
        >
          <Play size={13} /> {run.isPending ? 'Running flows…' : `Run ${app?.flows ?? 0} flows`}
        </Button>
        <Button data-testid="lab-logcat" disabled={!ready} onClick={() => setLogOpen(true)}>
          <ScrollText size={13} /> Logcat
        </Button>
      </div>
      {d && logOpen && <Logcat serial={d.serial} model={d.model} onClose={() => setLogOpen(false)} />}
    </Panel>
  );
}

function Logcat({ serial, model, onClose }: { serial: string; model: string; onClose: () => void }) {
  const trpc = useTRPC();
  const [level, setLevel] = useState<'V' | 'D' | 'I' | 'W' | 'E' | 'F'>('W');
  const [contains, setContains] = useState('');
  const { data, isFetching } = useQuery({
    ...trpc.ops.logcat.queryOptions({ serial, level, ...(contains.trim() ? { contains: contains.trim() } : {}) }),
    refetchInterval: 4000,
  });
  const tone: Record<string, string> = { E: 'text-dev', F: 'text-dev', W: 'text-research', I: 'text-ink-2' };
  return (
    <Modal
      open
      onClose={onClose}
      title={`Logcat · ${model}`}
      sub="The last lines from adb logcat, refreshed every 4 s"
      width={920}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {(['E', 'W', 'I', 'D'] as const).map((l) => (
          <Button key={l} kind={l === level ? 'primary' : 'secondary'} onClick={() => setLevel(l)}>
            {{ E: 'Errors', W: 'Warnings +', I: 'Info +', D: 'Debug +' }[l]}
          </Button>
        ))}
        <input
          value={contains}
          onChange={(e) => setContains(e.target.value)}
          placeholder="Tag or text"
          className="h-[30px] w-[220px] rounded-lg border border-border-strong bg-surface px-2.5 text-sm text-ink outline-none"
        />
        {isFetching && <span className="text-xs text-ink-3">reading…</span>}
      </div>
      <pre
        data-testid="lab-logcat-lines"
        className="m-0 max-h-[460px] overflow-auto rounded-md bg-night px-3 py-2.5 font-mono text-xs leading-relaxed text-night-ink"
      >
        {(data ?? []).length
          ? (data ?? []).map((l) => (
              <div key={`${l.timestamp}-${l.pid}-${l.message.slice(0, 40)}`} className={tone[l.level]}>
                {l.timestamp} {l.level} {l.tag}: {l.message}
              </div>
            ))
          : 'No matching lines.'}
      </pre>
    </Modal>
  );
}

function AgentDriving({ lab }: { lab: Lab }) {
  const live = lab.live[0];
  return (
    <Panel>
      <PanelHeader
        title="Agent driving"
        sub={live ? `${live.appName ?? 'session'} · ${fmtAgo(live.updatedAt)}` : undefined}
        divider
        actions={
          live?.appId ? (
            <Link to="/apps/$appId" params={{ appId: live.appId }} className="text-xs text-plan">
              Open app
            </Link>
          ) : null
        }
      />
      {live ? (
        <ol className="m-0 list-none p-0" data-testid="lab-agent-calls">
          {live.calls.map((c, i) => (
            <li
              key={`${c.at}-${c.tool}-${c.summary}`}
              className={cx(
                'flex items-start gap-2.5 border-b border-border px-[18px] py-2 last:border-b-0',
                i === 0 && 'bg-plan-soft',
              )}
            >
              <span className={cx('mt-[5px] size-1.5 shrink-0 rounded-full', c.ok ? 'bg-qa' : 'bg-dev')} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-medium text-ink">{c.tool}</span>
                  <span className="ml-auto text-xs tabular-nums text-ink-3">
                    {c.ms < 1000 ? `${c.ms} ms` : `${(c.ms / 1000).toFixed(1)} s`}
                  </span>
                </div>
                {c.summary && <div className="truncate text-xs text-ink-2">{c.summary}</div>}
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <div className="px-[18px] py-6 text-sm text-ink-2" data-testid="lab-agent-idle">
          No QA agent is on a device now. The pipeline replays saved flows first and only wakes the device QA agent for
          new or failed ones.
        </div>
      )}
    </Panel>
  );
}

function Questions({ lab }: { lab: Lab }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [text, setText] = useState<Record<string, string>>({});
  const answer = useMutation(
    trpc.ops.answer.mutationOptions({
      onSuccess: () => toast.success('Answer sent: the agent continues'),
      onSettled: () => qc.invalidateQueries({ queryKey: trpc.ops.lab.queryKey() }),
    }),
  );
  if (!lab.asks.length) return null;
  return (
    <Panel>
      <PanelHeader title="Device QA is asking" count={lab.asks.length} divider />
      {lab.asks.map((a) => (
        <div
          key={a.id}
          className="flex flex-col gap-2 border-b border-border px-[18px] py-3 last:border-b-0"
          data-testid={`lab-ask-${a.id}`}
        >
          <div className="flex items-start gap-2">
            <MessageCircleQuestion size={15} className="mt-0.5 shrink-0 text-research" />
            <div className="min-w-0">
              <div className="text-sm font-medium text-ink">{a.title}</div>
              <div className="text-xs text-ink-3">
                {a.appName ?? 'An app'} · {fmtAgo(a.at)}
              </div>
            </div>
          </div>
          {a.body && (
            <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-sunken px-2.5 py-2 text-xs text-ink-2">
              {a.body}
            </pre>
          )}
          <div className="flex flex-wrap gap-1.5">
            {a.options.map((o) => (
              <Button key={o} disabled={answer.isPending} onClick={() => answer.mutate({ askId: a.id, text: o })}>
                {o}
              </Button>
            ))}
          </div>
          <div className="flex gap-1.5">
            <input
              value={text[a.id] ?? ''}
              onChange={(e) => setText({ ...text, [a.id]: e.target.value })}
              placeholder="Or type an answer"
              className="h-[30px] min-w-0 flex-1 rounded-lg border border-border-strong bg-surface px-2.5 text-sm text-ink outline-none"
            />
            <Button
              kind="primary"
              disabled={!text[a.id]?.trim() || answer.isPending}
              onClick={() => answer.mutate({ askId: a.id, text: text[a.id]?.trim() ?? '' })}
            >
              Send
            </Button>
          </div>
        </div>
      ))}
    </Panel>
  );
}

const STEP_TONE: Record<string, 'qa' | 'dev' | 'plan' | 'research' | 'neutral'> = {
  passed: 'qa',
  done: 'qa',
  skipped: 'qa',
  failed: 'dev',
  running: 'plan',
  waiting: 'research',
};

function AppRuns({ r, active, onPick }: { r: LabRun; active: boolean; onPick: () => void }) {
  const last = r.last;
  return (
    <div className={cx('border-b border-border last:border-b-0', active && 'bg-bg')} data-testid={`lab-app-${r.name}`}>
      <button
        type="button"
        onClick={onPick}
        className="flex w-full items-center gap-2.5 px-[18px] py-3 text-left hover:bg-sunken"
      >
        <span className="size-2 shrink-0 rounded-full" style={{ background: r.color }} />
        <span className="min-w-0 flex-1 truncate text-md font-semibold text-ink">{r.name}</span>
        {r.step?.run && (
          <Pill tone={STEP_TONE[r.step.run.status] ?? 'neutral'}>
            {r.step.run.status === 'skipped' ? 'no agent needed' : `QA ${r.step.run.status}`}
          </Pill>
        )}
      </button>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-[18px] pb-2 text-xs text-ink-3">
        <span className="flex items-center gap-1">
          <ListChecks size={12} /> {r.flows} flows · {r.covered}/{r.acs} ACs
        </span>
        <span className={cx('flex items-center gap-1', r.bugs ? 'text-dev' : '')}>
          <Bug size={12} /> {r.bugs} open bug{r.bugs === 1 ? '' : 's'}
        </span>
        {r.packageId && <span className="font-mono">{r.packageId}</span>}
      </div>
      {last ? (
        <div className="px-[18px] pb-3">
          <div className="mb-1.5 flex items-center gap-2 text-xs">
            <span className="font-medium text-ink">
              {last.passed}/{last.passed + last.failed} passed
            </span>
            <span className="text-ink-3">
              {last.source === 'pipeline' ? 'pipeline' : last.source === 'lab' ? 'from the lab' : 'by the agent'} ·{' '}
              {last.model ?? 'device'} · {fmtAgo(last.at)}
            </span>
            <span className="ml-auto flex gap-0.5" title="Recent runs">
              {r.history.map((h) => (
                <span
                  key={h.at}
                  className={cx('h-3 w-1.5 rounded-xs', h.failed ? 'bg-dev' : h.passed ? 'bg-qa' : 'bg-sunken')}
                />
              ))}
            </span>
          </div>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {last.flows.map((f) => (
              <li key={`${f.file}-${f.name}`} className="flex items-center gap-2 text-xs">
                <span className={cx('size-1.5 shrink-0 rounded-full', f.status === 'passed' ? 'bg-qa' : 'bg-dev')} />
                <span className="min-w-0 truncate text-ink-2">{f.name}</span>
                {f.ac[0] && <span className="ml-auto shrink-0 font-mono text-ink-3">{f.ac[0]}</span>}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="px-[18px] pb-3 text-xs text-ink-3">No device runs yet.</div>
      )}
    </div>
  );
}

export function DeviceLab() {
  const { data: lab, isLoading } = useLab();
  const [serial, setSerial] = useState<string | null>(null);
  const [appId, setAppId] = useState<string | null>(null);
  const devices = lab?.devices ?? [];
  const selected =
    devices.find((d) => d.serial === serial) ?? devices.find((d) => d.state === 'device') ?? devices[0] ?? null;
  useEffect(() => {
    if (selected && selected.serial !== serial) setSerial(selected.serial);
  }, [selected, serial]);
  const runs = lab?.runs ?? [];
  // The app for the actions: the one picked, else the one on screen, else the first.
  const app = useMemo(
    () =>
      runs.find((r) => r.appId === appId) ??
      runs.find((r) => r.packageId && r.packageId === selected?.app?.packageName) ??
      runs[0] ??
      null,
    [runs, appId, selected],
  );
  const ready = devices.filter((d) => d.state === 'device').length;

  if (isLoading || !lab) return <div className="text-sm text-ink-3">Reading devices…</div>;

  return (
    <div className="@container flex min-w-0 flex-col gap-5" data-testid="device-lab">
      <Heading
        sticky
        title="Device lab"
        sub="QA drives your connected phones and running emulators through Shipwright's own device tools. Saved flows replay with no agent; the device QA agent wakes only for new or failed ones."
        actions={
          <span className="text-xs text-ink-3" data-testid="lab-adb">
            {lab.adb ? `adb ${lab.adb}` : 'adb not found'}
          </span>
        }
      />
      {!lab.adb ? (
        <Panel>
          <Empty
            title="adb is not installed"
            body="Install the Android platform-tools (Android Studio › SDK Manager, or your package manager) and set ANDROID_HOME. The startup check shows how."
          />
        </Panel>
      ) : (
        <div className="grid grid-cols-1 gap-4 @[980px]:grid-cols-[280px_minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-4 @[980px]:sticky @[980px]:top-[calc(var(--sticky-h,0px)_+_16px)] @[980px]:max-h-[calc(100vh_-_56px_-_var(--sticky-h,0px)_-_40px)] @[980px]:self-start @[980px]:overflow-y-auto @[980px]:overscroll-contain @[980px]:[scrollbar-width:thin]">
            <Panel>
              <PanelHeader title="Devices" count={ready} />
              {devices.length ? (
                devices.map((d) => (
                  <DeviceCard
                    key={d.serial}
                    d={d}
                    selected={d.serial === selected?.serial}
                    onSelect={() => setSerial(d.serial)}
                  />
                ))
              ) : (
                <div className="border-t border-border px-4 py-6 text-sm text-ink-2" data-testid="lab-no-devices">
                  Plug in an Android phone with USB debugging on, or start an emulator: it shows up here by itself.
                  {lab.error && <div className="mt-2 text-xs text-dev">{lab.error}</div>}
                </div>
              )}
            </Panel>
            <Questions lab={lab} />
          </div>
          <LiveScreen d={selected} lab={lab} app={app} />
          <div className="flex min-w-0 flex-col gap-4 @[980px]:sticky @[980px]:top-[calc(var(--sticky-h,0px)_+_16px)] @[980px]:max-h-[calc(100vh_-_56px_-_var(--sticky-h,0px)_-_40px)] @[980px]:self-start @[980px]:overflow-y-auto @[980px]:overscroll-contain @[980px]:[scrollbar-width:thin]">
            <AgentDriving lab={lab} />
            <Panel>
              <PanelHeader
                title="Device runs"
                count={runs.length}
                sub={app ? `actions for ${app.name}` : undefined}
                divider
              />
              {runs.length ? (
                runs.map((r) => (
                  <AppRuns key={r.appId} r={r} active={r.appId === app?.appId} onPick={() => setAppId(r.appId)} />
                ))
              ) : (
                <div className="px-[18px] py-6 text-sm text-ink-2">No apps yet.</div>
              )}
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}

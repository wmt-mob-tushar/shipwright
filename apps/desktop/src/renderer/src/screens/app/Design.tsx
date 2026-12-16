import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useSubscription } from '@trpc/tanstack-react-query';
import { ArrowRight, FolderOpen, Loader2, PenTool, Play } from 'lucide-react';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AppHeader, useApp } from '../../components/AppHeader';
import { MadeWith } from '../../components/MadeWith';
import { Avatar, Button, Empty, Panel } from '../../components/ui';
import { useTRPC } from '../../lib/trpc';
import { type CanvasHandle, DesignCanvas } from './design/Canvas';
import { G4Bar } from './design/G4Bar';
import { Inspect } from './design/Inspect';
import { Layers } from './design/Layers';
import { LogoReview } from './design/LogoReview';
import { type DesignData, layout } from './design/model';
import { PencilReady } from './design/PencilReady';
import { Present } from './design/Present';
import { UiResearch } from './design/UiResearch';
import { tilde } from './graph/model';

const SUB = 'Preview of the screens designed in Pencil during P4';

/**
 * /apps/$appId/design: a read-only preview of the screens designed in Pencil (exported to docs/06-design) on a
 * pannable, zoomable canvas. Designs are made and edited in Pencil, never here.
 */
export function Design() {
  const { appId } = useParams({ strict: false }) as { appId: string };
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { app } = useApp(appId);
  const design = useQuery(trpc.design.get.queryOptions({ appId }));
  const pipeline = useQuery({ ...trpc.pipeline.view.queryOptions({ appId }), refetchInterval: 15_000 });
  const p4 = pipeline.data?.phases.find((p) => p.id === 'P4');
  const atG4 = p4?.status === 'gate';
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  // Live: new screens appear while the design agents work.
  useSubscription(
    trpc.design.onChange.subscriptionOptions(
      { appId },
      {
        onData: () => {
          void qc.invalidateQueries({ queryKey: trpc.design.get.queryKey({ appId }) });
          setUpdatedAt(Date.now());
        },
      },
    ),
  );

  const open = useMutation(
    trpc.design.open.mutationOptions({
      onError: (e) => toast.error("Couldn't open the file", { description: e.message }),
    }),
  );
  const openFile = useCallback((file: string) => open.mutate({ appId, file }), [open.mutate, appId]);

  const [presenting, setPresenting] = useState(false);
  const data = design.data;
  const has = !!data?.exists && data.screens.length > 0;
  const path = app?.path ? `${tilde(app.path).replace(/\/$/, '')}/docs/06-design/` : 'docs/06-design/';

  return (
    <div className="flex flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="design"
        sub={`${SUB} · ${path}`}
        actions={
          has || data?.pen ? (
            <>
              {has && (
                <Button onClick={() => setPresenting(true)}>
                  <Play size={13} /> Present
                </Button>
              )}
              {data?.pen && (
                <Button
                  kind="primary"
                  onClick={() => openFile(data.pen!)}
                  disabled={open.isPending}
                  title={`Open docs/06-design/${data.pen} in Pencil`}
                >
                  <PenTool size={13} /> Open in Pencil
                </Button>
              )}
            </>
          ) : undefined
        }
      />
      <LogoReview appId={appId} />
      <UiResearch research={data?.research} by={data?.researchBy} />
      {p4 && p4.status !== 'approved' && p4.status !== 'skipped' && !atG4 && (
        <PencilReady appId={appId} phaseStatus={p4.status} />
      )}
      {atG4 && (
        <G4Bar
          appId={appId}
          name={pipeline.data?.app.name ?? app?.name ?? 'this app'}
          attempt={p4.attempt}
          screens={data?.screens.length ?? 0}
          modules={new Set(data?.screens.map((s) => s.module)).size}
          review={data?.review !== undefined}
        />
      )}
      {design.isPending ? (
        <Panel>
          <div className="flex h-[420px] items-center justify-center gap-2 text-sm text-ink-3">
            <Loader2 size={14} className="animate-spin" /> Reading the designs…
          </div>
        </Panel>
      ) : design.isError || !data ? (
        <Panel>
          <Empty title="Couldn't read this app's designs" body={design.error?.message} />
        </Panel>
      ) : !has ? (
        <NoDesigns
          appId={appId}
          exists={data.exists}
          path={path}
          pen={data.pen}
          onOpen={openFile}
          opening={open.isPending}
        />
      ) : (
        <Workspace
          key={appId}
          appId={appId}
          above={atG4}
          data={data}
          updatedAt={updatedAt}
          presenting={presenting}
          onPresenting={setPresenting}
          onOpen={openFile}
          opening={open.isPending}
        />
      )}
      {has && data && <MadeWith by={data.madeBy} className="px-1" />}
    </div>
  );
}

/** Height that fills the window under the header, so the canvas gets every pixel and the page doesn't scroll. */
function useFillHeight(above: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `above` moves the canvas down; measure again
  useLayoutEffect(() => {
    const el = ref.current;
    const main = el?.closest('main');
    if (!el || !main) return;
    const measure = () => {
      const top = el.getBoundingClientRect().top + main.scrollTop - main.getBoundingClientRect().top;
      const pad = Number.parseFloat(getComputedStyle(main).paddingBottom) || 0;
      setH(Math.max(520, Math.floor(main.clientHeight - top - pad)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(main);
    // The G4 bar grows when its comment box opens.
    if (el.previousElementSibling) ro.observe(el.previousElementSibling);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [above]);
  return { ref, h };
}

function Workspace({
  appId,
  above,
  data,
  updatedAt,
  presenting,
  onPresenting,
  onOpen,
  opening,
}: {
  appId: string;
  /** Something sits between the header and the canvas (the G4 bar): measure again when it comes or goes. */
  above: boolean;
  data: DesignData;
  updatedAt: number | null;
  presenting: boolean;
  onPresenting: (on: boolean) => void;
  onOpen: (file: string) => void;
  opening: boolean;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [states, setStates] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [natural, setNatural] = useState<Record<string, { w: number; h: number }>>({});
  const canvas = useRef<CanvasHandle>(null);
  const fill = useFillHeight(above);

  const shown = useMemo(
    () => (states.length ? data.screens.filter((s) => states.includes(s.state.toLowerCase())) : data.screens),
    [data.screens, states],
  );
  const { frames, rows, bounds } = useMemo(() => layout(shown, natural), [shown, natural]);
  const selected = picked && shown.some((s) => s.id === picked) ? picked : null;
  const screen = selected ? (data.screens.find((s) => s.id === selected) ?? null) : null;

  const onNatural = useCallback(
    (id: string, w: number, h: number) =>
      setNatural((n) => (n[id]?.w === w && n[id]?.h === h ? n : { ...n, [id]: { w, h } })),
    [],
  );
  const selectFromList = (id: string) => {
    setPicked(id);
    // Zoom after the canvas has the frame (a filter change may have just re-laid it out).
    requestAnimationFrame(() => canvas.current?.zoomToFrame(id));
  };
  const changeStates = (next: string[]) => {
    setStates(next);
    requestAnimationFrame(() => requestAnimationFrame(() => canvas.current?.fitAll()));
  };

  // Present: the selected screen (or the first) and the screens of its module.
  const presentScreen = screen ?? shown[0] ?? null;
  const moduleScreens = useMemo(
    () => (presentScreen ? shown.filter((s) => s.module === presentScreen.module) : []),
    [shown, presentScreen],
  );
  const modules = new Set(data.screens.map((s) => s.module)).size;
  const summary =
    shown.length === data.screens.length
      ? `${data.screens.length} screen${data.screens.length === 1 ? '' : 's'} · ${modules} module${modules === 1 ? '' : 's'}`
      : `${shown.length} of ${data.screens.length} screens`;

  return (
    <div
      ref={fill.ref}
      className="flex w-full flex-col gap-4 lg:flex-row lg:items-stretch"
      style={{ height: fill.h ?? undefined }}
    >
      <Layers
        screens={data.screens}
        shown={shown}
        query={query}
        onQuery={setQuery}
        states={states}
        onStates={changeStates}
        collapsed={collapsed}
        onCollapsed={setCollapsed}
        selected={selected}
        onSelect={selectFromList}
        warnings={data.warnings}
      />
      <DesignCanvas
        ref={canvas}
        appId={appId}
        frames={frames}
        rows={rows}
        bounds={bounds}
        selected={selected}
        onSelect={setPicked}
        onNatural={onNatural}
        paused={presenting}
        summary={summary}
        updatedAt={updatedAt}
      />
      <Inspect
        appId={appId}
        data={data}
        screen={screen}
        natural={screen ? natural[screen.id] : undefined}
        onOpen={onOpen}
        onPresent={() => onPresenting(true)}
        opening={opening}
      />
      {presenting && presentScreen && (
        <Present
          appId={appId}
          screens={moduleScreens}
          current={presentScreen}
          natural={natural}
          onMove={(id) => setPicked(id)}
          onClose={() => {
            onPresenting(false);
            if (presentScreen) {
              setPicked(presentScreen.id);
              requestAnimationFrame(() => canvas.current?.zoomToFrame(presentScreen.id, false));
            }
          }}
        />
      )}
    </div>
  );
}

/** Before P4 has exported anything: what will appear here, a way to the pipeline and to the .pen file. */
function NoDesigns({
  appId,
  exists,
  path,
  pen,
  onOpen,
  opening,
}: {
  appId: string;
  exists: boolean;
  path: string;
  pen?: string;
  onOpen: (file: string) => void;
  opening: boolean;
}) {
  return (
    <section
      className="relative flex min-h-[520px] items-center justify-center overflow-hidden rounded-xl border border-border bg-sunken px-6 py-14"
      style={{
        backgroundImage:
          'radial-gradient(circle, color-mix(in srgb, var(--color-ink) 14%, transparent) 1px, transparent 1.3px)',
        backgroundSize: '24px 24px',
      }}
      data-testid="design-empty"
    >
      {/* Ghost frames: a hint of the page that will fill in. */}
      <div className="pointer-events-none absolute inset-0 hidden items-center justify-center gap-10 opacity-60 md:flex">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex flex-col gap-2" style={{ transform: `translateY(${(i % 2) * 28 - 14}px)` }}>
            <div className="h-2 w-16 rounded-full bg-border-strong/70" />
            <div className="flex h-[300px] w-[140px] flex-col gap-2.5 rounded-sm border border-dashed border-border-strong bg-surface/50 p-3">
              <div className="h-2.5 w-2/3 rounded-full bg-border" />
              <div className="h-16 rounded-xs bg-border/60" />
              <div className="h-2 w-full rounded-full bg-border/70" />
              <div className="h-2 w-4/5 rounded-full bg-border/70" />
              <div className="mt-auto h-6 rounded-md bg-border/70" />
            </div>
          </div>
        ))}
      </div>
      <div className="relative flex w-full max-w-[460px] flex-col items-center gap-3 rounded-xl border border-border bg-surface px-8 py-8 text-center shadow-pop">
        <Avatar team="design" size={52} />
        <div className="flex flex-col gap-1">
          <h2 className="m-0 text-[17px] font-semibold tracking-[-0.2px] text-ink">No designs to preview yet</h2>
          <p className="m-0 text-md leading-5 text-ink-2">
            Designs are made in Pencil during P4 Design. Exported screens show here as a preview.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-1">
          {['Default', 'Empty', 'Loading', 'Error', 'Offline'].map((s) => (
            <span key={s} className="rounded-sm bg-sunken px-1.5 py-0.5 text-2xs font-medium text-ink-2">
              {s}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-1.5 font-mono text-xs text-ink-3">
          <FolderOpen size={12} />
          <span title={path}>{exists ? 'docs/06-design/ has no exported screens yet' : 'docs/06-design/'}</span>
        </div>
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {pen && (
            <Button kind="primary" size="md" onClick={() => onOpen(pen)} disabled={opening} title={pen}>
              <PenTool size={14} /> Open in Pencil
            </Button>
          )}
          <Link
            to="/apps/$appId"
            params={{ appId }}
            className={
              pen
                ? 'inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-[14px] py-[7px] text-md font-medium text-ink hover:bg-sunken'
                : 'inline-flex items-center gap-1.5 rounded-lg border border-ink bg-ink px-[14px] py-[7px] text-md font-medium text-on-ink hover:bg-ink/90'
            }
          >
            Open the Pipeline <ArrowRight size={14} />
          </Link>
        </div>
      </div>
    </section>
  );
}

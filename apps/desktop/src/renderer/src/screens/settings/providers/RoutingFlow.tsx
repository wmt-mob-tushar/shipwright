import type { Token } from '@shipwright/tokens';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ProviderCard, ProvidersOverview } from '../../../../../main/providers';
import { glowCls, LiveRoute } from '../../../components/Flow';
import { Avatar } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { appTone, tokenVar } from '../../../lib/theme';
import { ProviderBadge, rate, STATUS_DOT, STATUS_LABEL, statusOf } from './parts';

/** Link colour of a provider by health (legend: healthy / cooling / down / standby). */
const LINK: Record<string, Token> = { healthy: 'qa', cooling: 'research', down: 'dev', standby: 'ink-3' };

const APP_H = 50;
const TEAM_H = 44;
const PROV_H = 44;
const PROV_GAP = 8;
const TOP = 36;
const R = 50;

interface Pt {
  y: number;
  h: number;
}

/**
 * Live routing as a flow: apps → agent teams → Shipwright router → providers. Link width is the share of
 * requests in the window; router → provider links take the provider's health colour. Nodes are HTML laid
 * over one SVG of links; every colour is a CSS variable, so both themes follow without a re-render.
 */
export function RoutingFlow({ data }: { data: ProvidersOverview }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(1100);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(760, e!.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { flow, providers } = data;
  const live = flow.live ?? [];
  const perH = (n: number) => rate(n, flow.windowMin);
  const provs = providers;
  const apps = flow.apps.slice(0, 8);
  const teams = flow.teams.length ? flow.teams : [];
  const H = Math.max(
    TOP + provs.length * (PROV_H + PROV_GAP) + 8,
    TOP + apps.length * 110,
    TOP + teams.length * 78,
    320,
  );

  const geo = useMemo(() => {
    const col = {
      appX: 8,
      appW: 172,
      teamX: Math.round(w * 0.27),
      teamW: 150,
      provW: Math.min(300, Math.round(w * 0.27)),
    };
    const provX = w - col.provW - 8;
    const routerX = Math.round((col.teamX + col.teamW + provX) / 2);
    const routerY = TOP + (H - TOP) / 2 - 10;
    const spread = (n: number, h: number): Pt[] =>
      Array.from({ length: n }, (_, i) => ({ y: TOP + ((H - TOP) / n) * (i + 0.5) - h / 2, h }));
    const appPts = spread(apps.length, APP_H);
    const teamPts = spread(teams.length, TEAM_H);
    const provPts = provs.map((_, i) => ({ y: TOP + i * (PROV_H + PROV_GAP), h: PROV_H }));
    return { ...col, provX, routerX, routerY, appPts, teamPts, provPts };
  }, [w, H, apps.length, teams.length, provs]);

  const max = Math.max(1, ...flow.links.map((l) => l.n));
  const width = (n: number) => (n ? Math.max(1.5, (n / max) * 16) : 1);

  // Sankey-style stacking: each node hands out its edge from the top, link by link.
  const paths: { d: string; w: number; color: string; dashed?: boolean; key: string }[] = [];
  const cursor = new Map<string, number>();
  const take = (key: string, center: number, total: number, ww: number) => {
    const start = cursor.get(key) ?? center - total / 2;
    cursor.set(key, start + ww);
    return start + ww / 2;
  };
  const totalOf = (pred: (l: { from: string; to: string }) => boolean) =>
    flow.links.filter(pred).reduce((a, l) => a + width(l.n), 0);
  const curve = (x1: number, y1: number, x2: number, y2: number) => {
    const mx = (x1 + x2) / 2;
    return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
  };
  const appIdx = new Map(apps.map((a, i) => [`app:${a.id}`, i]));
  const teamIdx = new Map(teams.map((t, i) => [`team:${t.team}`, i]));

  for (const l of flow.links.filter((x) => x.from.startsWith('app:')).sort((a, b) => b.n - a.n)) {
    const ai = appIdx.get(l.from);
    const ti = teamIdx.get(l.to);
    if (ai === undefined || ti === undefined) continue;
    const a = geo.appPts[ai]!;
    const t = geo.teamPts[ti]!;
    const ww = width(l.n);
    const y1 = take(
      l.from,
      a.y + a.h / 2,
      totalOf((x) => x.from === l.from),
      ww,
    );
    const y2 = take(
      `${l.to}:in`,
      t.y + t.h / 2,
      totalOf((x) => x.to === l.to && x.from.startsWith('app:')),
      ww,
    );
    const app = apps[ai]!;
    paths.push({
      key: `${l.from}${l.to}`,
      d: curve(geo.appX + geo.appW, y1, geo.teamX, y2),
      w: ww,
      color: appTone(app.color).fg,
    });
  }
  for (const l of flow.links.filter((x) => x.to === 'router')) {
    const ti = teamIdx.get(l.from);
    if (ti === undefined) continue;
    const t = geo.teamPts[ti]!;
    const ww = width(l.n);
    const y2 = take(
      'router:in',
      geo.routerY,
      totalOf((x) => x.to === 'router'),
      ww,
    );
    paths.push({
      key: `${l.from}r`,
      d: curve(geo.teamX + geo.teamW, t.y + t.h / 2, geo.routerX - R, y2),
      w: ww,
      color: tokenVar('plan'),
    });
  }
  const outTotal = provs.reduce((a, p) => a + width(flow.links.find((l) => l.to === `prov:${p.id}`)?.n ?? 0), 0);
  provs.forEach((p, i) => {
    const n = flow.links.find((l) => l.to === `prov:${p.id}`)?.n ?? 0;
    const ww = width(n);
    const y1 = take('router:out', geo.routerY, outTotal, ww);
    const pt = geo.provPts[i]!;
    const s = statusOf(p);
    paths.push({
      key: `r${p.id}`,
      d: curve(geo.routerX + R, y1, geo.provX, pt.y + pt.h / 2),
      w: ww,
      color: tokenVar(n ? LINK[s]! : LINK[s === 'healthy' ? 'standby' : s]!),
      dashed: !n,
    });
  });

  // Calls running now: one route each, app → team → router → provider, drawn as moving dots in the provider's
  // health colour, with a dot travelling the whole way. Routes on the same path fan out a little.
  const seen = new Map<string, number>();
  const routes = live.flatMap((c) => {
    const ai = appIdx.get(`app:${c.appId}`);
    const ti = teamIdx.get(`team:${c.team}`);
    const pi = provs.findIndex((p) => p.id === c.accountId || p.accountId === c.accountId);
    if (ai === undefined || ti === undefined || pi < 0) return [];
    const k = `${ai}|${ti}|${pi}`;
    const nth = seen.get(k) ?? 0;
    seen.set(k, nth + 1);
    const o = (nth % 2 ? 1 : -1) * Math.ceil(nth / 2) * 4;
    const a = geo.appPts[ai]!;
    const t = geo.teamPts[ti]!;
    const pt = geo.provPts[pi]!;
    const p = provs[pi]!;
    const d = [
      curve(geo.appX + geo.appW, a.y + a.h / 2 + o, geo.teamX, t.y + t.h / 2 + o),
      curve(geo.teamX + geo.teamW, t.y + t.h / 2 + o, geo.routerX - R, geo.routerY + o),
      curve(geo.routerX + R, geo.routerY + o, geo.provX, pt.y + pt.h / 2 + o),
    ].join(' ');
    return [{ id: c.id, d, color: tokenVar(LINK[statusOf(p)] ?? 'qa'), title: `${c.task} → ${p.name} (${c.model})` }];
  });
  const liveOf = (pred: (c: (typeof live)[number]) => boolean) => live.filter(pred).length;

  return (
    <div
      ref={box}
      className="relative overflow-hidden rounded-lg bg-sunken"
      style={{ height: H + 12 }}
      data-testid="routing-flow"
    >
      <svg className="pointer-events-none absolute inset-0" width={w} height={H + 12} aria-hidden>
        {paths.map((p) => (
          <path
            key={p.key}
            d={p.d}
            fill="none"
            stroke={p.color}
            strokeWidth={p.w}
            strokeOpacity={p.dashed ? 0.45 : 0.55}
            strokeDasharray={p.dashed ? '3 4' : undefined}
          />
        ))}
        {routes.map((r, i) => (
          <LiveRoute key={r.id} d={r.d} color={r.color} delay={i * 0.45} title={r.title} />
        ))}
      </svg>
      {(['Apps', 'Agent teams', 'Router', 'Providers'] as const).map((label, i) => (
        <span
          key={label}
          className="absolute top-2.5 font-mono text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3"
          style={{ left: [geo.appX + 2, geo.teamX, geo.routerX - 22, geo.provX][i] }}
        >
          {label}
        </span>
      ))}
      {apps.map((a, i) => {
        const tone = appTone(a.color);
        return (
          <div
            key={a.id}
            className="absolute flex items-center gap-2.5 rounded-lg border border-border/70 bg-surface px-2.5"
            style={{ left: geo.appX, top: geo.appPts[i]!.y, width: geo.appW, height: APP_H }}
          >
            <span
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-sm font-semibold text-on-ink"
              style={{ background: tone.fg }}
            >
              {a.name[0]}
            </span>
            <div className="min-w-0">
              <div className="truncate text-md font-semibold text-ink">{a.name}</div>
              <div className="truncate font-mono text-2xs text-ink-3">
                {perH(a.n)} req/h{a.phase ? ` · ${a.phase}` : ''}
              </div>
            </div>
            <LiveDot n={liveOf((c) => c.appId === a.id)} />
          </div>
        );
      })}
      {teams.map((t, i) => (
        <div
          key={t.team}
          className="absolute flex items-center gap-2 rounded-full border border-border/70 bg-surface pr-3 pl-1"
          style={{ left: geo.teamX, top: geo.teamPts[i]!.y, width: geo.teamW, height: TEAM_H }}
        >
          <Avatar team={t.team} size={34} />
          <div className="min-w-0">
            <div className="truncate text-md font-semibold text-ink">{t.label}</div>
            <div className="truncate font-mono text-2xs text-ink-3">{perH(t.n)} req/h</div>
          </div>
          <LiveDot n={liveOf((c) => c.team === t.team)} />
        </div>
      ))}
      {!teams.length && (
        <div className="absolute max-w-[220px] text-sm text-ink-3" style={{ left: geo.teamX, top: geo.routerY - 20 }}>
          No agent requests in the last{' '}
          {flow.windowMin >= 120 ? `${flow.windowMin / 60} hours` : `${flow.windowMin} minutes`}.
        </div>
      )}
      <div
        className="absolute flex flex-col items-center"
        style={{ left: geo.routerX - 90, top: geo.routerY - R - 24, width: 180 }}
      >
        <span className="flex size-[148px] items-center justify-center rounded-full bg-plan-soft">
          <span className="flex size-[100px] items-center justify-center overflow-hidden rounded-full border border-plan/70 bg-surface">
            <Avatar team="rivet" size={96} />
          </span>
        </span>
        <div className="-mt-3 text-base font-semibold text-ink">Shipwright router</div>
        <div className="font-mono text-2xs text-ink-3">
          auto score · {perH(flow.total)} req/h{flow.routerMs != null ? ` · ${flow.routerMs} ms` : ''}
        </div>
        <div
          className={cx('mt-0.5 flex items-center gap-1 text-2xs font-medium', live.length ? 'text-qa' : 'text-ink-3')}
        >
          <span className={cx('size-1.5 rounded-full', live.length ? 'animate-pulse bg-qa' : 'bg-ink-3')} />
          {live.length ? `${live.length} call${live.length === 1 ? '' : 's'} running now` : 'nothing running now'}
        </div>
      </div>
      {provs.map((p, i) => (
        <FlowProvider
          key={p.id}
          p={p}
          n={flow.links.find((l) => l.to === `prov:${p.id}`)?.n ?? 0}
          live={liveOf((c) => c.accountId === p.id || c.accountId === p.accountId)}
          perH={perH}
          style={{ left: geo.provX, top: geo.provPts[i]!.y, width: geo.provW, height: PROV_H }}
        />
      ))}
    </div>
  );
}

/** A pulsing count of calls running now through this node. */
function LiveDot({ n }: { n: number }) {
  if (!n) return null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1 rounded-full bg-qa-soft px-1.5 py-px font-mono text-2xs font-semibold text-qa">
      <span className="relative flex size-1.5">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-qa opacity-60" />
        <span className="relative inline-flex size-1.5 rounded-full bg-qa" />
      </span>
      {n}
    </span>
  );
}

function FlowProvider({
  p,
  n,
  live,
  perH,
  style,
}: {
  p: ProviderCard;
  n: number;
  /** Calls running on it now. */
  live: number;
  perH: (n: number) => string;
  style: React.CSSProperties;
}) {
  const s = statusOf(p);
  const nc = p.status === 'not-connected' || p.status === 'down';
  return (
    <div
      className={cx(
        'absolute flex items-center gap-2.5 rounded-lg border bg-surface px-2.5',
        nc ? 'border-dev/45' : live ? 'border-qa/60 text-qa' : 'border-border/70',
        glowCls(live > 0),
        !p.enabled && !nc && 'opacity-70',
      )}
      style={style}
      data-testid={`flow-provider-${p.id}`}
    >
      <ProviderBadge p={p} size={24} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-md font-semibold text-ink">{p.name}</div>
        <div className="truncate text-2xs text-ink-3">{p.kindLabel}</div>
      </div>
      <LiveDot n={live} />
      <div className="flex shrink-0 flex-col items-end">
        <span className="font-mono text-sm font-semibold text-ink">{p.accountId ? `${perH(n)}/h` : '—'}</span>
        <span className={cx('flex items-center gap-1 text-2xs', STATUS_DOT[s].text)}>
          <span className={cx('size-1.5 rounded-full', STATUS_DOT[s].bg)} />
          {p.status === 'not-connected' ? 'not connected' : STATUS_LABEL[s]}
        </span>
      </div>
    </div>
  );
}

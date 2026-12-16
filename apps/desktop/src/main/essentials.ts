/**
 * Recommended essentials on Crew setup: tools every crew should have, with their status on this machine and a
 * one-click setup where Shipwright can do it without touching the person's own config (~/.claude, ~/.codex):
 *
 * - Context7 MCP (current library docs) for developer roles: `npx -y @upstash/context7-mcp`, attached per launch.
 * - caveman (terse output skill): used from ~/.claude/skills or <SHIPWRIGHT_HOME>/shared/skills; setup copies
 *   ~/.agents/skills/caveman into the shared folder.
 * - RTK (compact shell output): the `rtk` binary; Shipwright adds its hook per launch when it is on.
 *
 * Also maps the orchestration patterns big teams use onto Shipwright's roles and pipeline, so gaps are visible.
 */
import { join } from 'node:path';

export type EssentialId = 'context7' | 'rtk';

export interface Essential {
  id: EssentialId;
  label: string;
  what: string;
  status: 'ready' | 'off' | 'missing';
  detail: string;
  /** One-click setup Shipwright can do; null when the person has to act (install a binary). */
  setup: string | null;
  docs: string;
  /** Context7 only: attached to any role, and whether the optional API key is in the keychain. */
  on?: boolean;
  keyStored?: boolean;
}

export interface EssentialDeps {
  home: string;
  shipwrightHome: string;
  resolveBin: (name: string) => string | null;
  exists: (path: string) => boolean;
  context7Roles: string[];
  /** The optional Context7 API key (CONTEXT7_API_KEY) is in the keychain. */
  context7Key?: boolean;
  rtkSetting: boolean | null;
  terse: boolean;
}

export const cavemanDirs = (home: string, shipwrightHome: string) => ({
  claude: join(home, '.claude', 'skills', 'caveman'),
  shared: join(shipwrightHome, 'shared', 'skills', 'caveman'),
  agents: join(home, '.agents', 'skills', 'caveman'),
});

export function essentials(d: EssentialDeps): Essential[] {
  const npx = d.resolveBin('npx');
  const c7: Essential = {
    id: 'context7',
    label: 'Context7 MCP',
    what: 'Up-to-date library docs for developer roles (resolve-library-id, query-docs)',
    status: !npx ? 'missing' : d.context7Roles.length ? 'ready' : 'off',
    detail: !npx
      ? 'npx is not on PATH: install Node.js 18+'
      : d.context7Roles.length
        ? `Attached to ${d.context7Roles.length} roles via npx -y @upstash/context7-mcp · ${d.context7Key ? 'API key in the keychain' : 'no API key (free rate limits)'}`
        : 'Off: no role gets it',
    setup: npx && !d.context7Roles.length ? 'Turn on for developer roles' : null,
    docs: 'https://github.com/upstash/context7',
    on: d.context7Roles.length > 0,
    keyStored: !!d.context7Key,
  };

  const rtkBin =
    d.resolveBin('rtk') ??
    (d.exists(join(d.home, '.local', 'bin', 'rtk')) ? join(d.home, '.local', 'bin', 'rtk') : null);
  const rtk: Essential = {
    id: 'rtk',
    label: 'RTK',
    what: 'Compact shell output for agents (60-90% fewer tokens on noisy commands)',
    status: !rtkBin ? 'missing' : d.rtkSetting === false ? 'off' : 'ready',
    detail: !rtkBin
      ? 'rtk is not on PATH (expected ~/.local/bin/rtk)'
      : d.rtkSetting === false
        ? `${rtkBin} · turned off`
        : rtkBin,
    setup: rtkBin && d.rtkSetting === false ? 'Turn on' : null,
    docs: 'https://github.com/rtk-ai/rtk',
  };
  // caveman (terse output) is no longer offered: it lowered the quality of agents' work (user, 2026-12-14).
  return [c7, rtk];
}

/** How a pattern big engineering orgs use maps onto Shipwright. */
export interface Pattern {
  id: string;
  label: string;
  how: string;
  roles: string[];
  covered: boolean;
}

/** Each pattern is covered when every role it needs exists (and its pipeline step, where it has one). */
export function orchestrationPatterns(input: { roles: string[]; p3Steps: string[] }): Pattern[] {
  const has = (r: string) => input.roles.includes(r);
  const rows: Omit<Pattern, 'covered'>[] = [
    {
      id: 'split',
      label: 'Planner / implementer / reviewer split',
      how: 'PM and architect plan (P3), developers build one module each, the reviewer gates every merge',
      roles: ['pm', 'architect', 'mobile-dev', 'reviewer'],
    },
    {
      id: 'clean-reviewer',
      label: 'Clean-context reviewer',
      how: 'The reviewer starts fresh with the diff and the contract only, on a different model from the author',
      roles: ['reviewer'],
    },
    {
      id: 'spec-first',
      label: 'Spec first',
      how: 'PRD, architecture and one contract per module are approved at G3 before any code',
      roles: ['pm', 'architect', 'qa-flow'],
    },
    {
      id: 'db-design',
      label: 'Schema before code',
      how: 'The database designer writes schema, access rules (RLS), indexes and a migrations plan at P3',
      roles: ['db-designer'],
    },
    {
      id: 'security',
      label: 'Security reviewer, shift left',
      how: 'Threat model at P3; secrets and dependency scans, then a security review after the build',
      roles: ['security'],
    },
    {
      id: 'tech-lead',
      label: 'Tech lead owns technical direction',
      how: 'System design and a consistency audit at P3, an interface freeze before the lanes, and the call on review escalations and three-strike handoffs',
      roles: ['tech-lead'],
    },
    {
      id: 'independent-tests',
      label: 'Independent test author',
      how: 'Test code comes from a different provider than the code it tests',
      roles: ['qa-tests'],
    },
  ];
  const stepOf: Record<string, string> = {
    'db-design': 'db-designer',
    security: 'threat-model',
    'tech-lead': 'tech-lead',
  };
  return rows.map((r) => ({
    ...r,
    covered: r.roles.every(has) && (!stepOf[r.id] || input.p3Steps.includes(stepOf[r.id] as string)),
  }));
}

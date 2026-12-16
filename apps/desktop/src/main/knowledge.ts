/**
 * Shared knowledge across apps ("one common skill"): what one app learned is offered to the next, so similar work
 * is not paid for twice. Everything lives under `<SHIPWRIGHT_HOME>/shared/` as plain Markdown/JSON:
 *
 * - `blueprints/<kind>/<appId>.md`: written when a module merges. The module's contract (scope, ACs), stack, the
 *   files it owns with the merged commit and app path, key decisions, lessons from fix-loop failures, its tests.
 *   Module ids are normalised to a kind (login/sign-in → auth, subscription/billing → paywall, …).
 * - `research/<category>/<appId>.{md,json}`: written when G2 is approved: verdict, competitors, market, date.
 *   A new app in the same category within `cache.researchTtlDays` starts its analysts from it (verify, update the
 *   deltas) instead of from nothing.
 * - `skills/<name>/SKILL.md`: skills to share; `findSkills` also searches the team library and ~/.claude/skills.
 *
 * Context packs get the 1–2 best matches as pointers with short summaries (never whole files), with a line telling
 * the agent to adapt, not copy, and to open the source only when needed.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { frontMatter } from '@shipwright/vault';

/** Module kinds and the words that map to them (module id first, then its title). */
export const KIND_SYNONYMS: { kind: string; words: string[] }[] = [
  {
    kind: 'auth',
    words: [
      'auth',
      'authentication',
      'login',
      'logout',
      'signin',
      'signup',
      'sign',
      'register',
      'registration',
      'otp',
      'password',
      'oauth',
      'sso',
      'session',
      'account',
      'accounts',
    ],
  },
  {
    kind: 'paywall',
    words: [
      'paywall',
      'subscription',
      'subscriptions',
      'billing',
      'payment',
      'payments',
      'purchase',
      'purchases',
      'iap',
      'premium',
      'pricing',
      'plans',
      'revenuecat',
      'checkout',
      'monetization',
    ],
  },
  { kind: 'onboarding', words: ['onboarding', 'welcome', 'intro', 'tutorial', 'walkthrough', 'getting'] },
  { kind: 'settings', words: ['settings', 'preferences', 'prefs', 'options'] },
  { kind: 'profile', words: ['profile', 'profiles', 'avatar', 'me'] },
  {
    kind: 'notifications',
    words: ['notifications', 'notification', 'push', 'reminders', 'reminder', 'alerts', 'fcm', 'inapp'],
  },
  { kind: 'search', words: ['search', 'discover', 'explore', 'browse', 'filter', 'filters'] },
  { kind: 'chat', words: ['chat', 'messages', 'messaging', 'inbox', 'conversation', 'conversations'] },
  { kind: 'feed', words: ['feed', 'timeline', 'posts'] },
  { kind: 'analytics', words: ['analytics', 'stats', 'statistics', 'insights', 'reports', 'charts'] },
  { kind: 'media', words: ['camera', 'scanner', 'scan', 'photo', 'photos', 'gallery', 'media', 'upload'] },
  { kind: 'maps', words: ['map', 'maps', 'location', 'geo', 'places'] },
  { kind: 'sync', words: ['sync', 'offline', 'backup'] },
];

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

export const slugOf = (s: string) =>
  s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

/** A module's kind: the first synonym-table match in its id, then its title; else the id itself. */
export function normaliseKind(moduleId: string, title = ''): string {
  for (const src of [moduleId, title]) {
    const ws = words(src);
    for (const { kind, words: syn } of KIND_SYNONYMS) if (ws.some((w) => syn.includes(w))) return kind;
  }
  return slugOf(moduleId) || 'module';
}

/** Kinds a text mentions (e.g. the PRD's module list), in table order. */
export function kindsIn(text: string): string[] {
  const ws = new Set(words(text));
  return KIND_SYNONYMS.filter((k) => k.words.some((w) => ws.has(w))).map((k) => k.kind);
}

const read = (p: string): string | null => {
  try {
    return existsSync(p) && statSync(p).isFile() ? readFileSync(p, 'utf8') : null;
  } catch {
    return null;
  }
};

/** The intake's market category: front matter `category:`, a `**Category.** …` line, or `Category: …`. */
export function intakeCategory(appPath: string): string | null {
  const text = read(join(appPath, 'docs', '00-intake.md'));
  if (!text) return null;
  const fm = frontMatter(text).props.category;
  if (typeof fm === 'string' && fm.trim()) return fm.trim();
  const m = /^\s*(?:[-*]\s*)?\*{0,2}category\*{0,2}[.:]\*{0,2}\s*(.+?)\s*$/im.exec(text);
  return m?.[1]?.replace(/\*+/g, '').trim() || null;
}

/** A Markdown section's body by heading prefix (`## Scope`, `### Acceptance criteria …`), cut to `max` chars. */
export function sectionOf(text: string, heading: string, max = 1500): string {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^#{2,4}\\s*${heading}`, 'i').test(l.trim()));
  if (start < 0) return '';
  const level = /^#+/.exec(lines[start]!.trim())?.[0].length ?? 2;
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    const h = /^(#+)\s/.exec(l.trim());
    if (h && h[1]!.length <= level) break;
    out.push(l);
  }
  const body = out.join('\n').trim();
  return body.length > max ? `${body.slice(0, max)}…` : body;
}

const firstLine = (s: string) =>
  s
    .split('\n')
    .map((l) => l.replace(/^[-*#>\s]+/, '').trim())
    .find(Boolean) ?? '';

export interface SharedItem {
  /** Absolute path of the shared file. */
  path: string;
  type: 'blueprint' | 'research' | 'skill';
  title: string;
  summary: string;
  /** Where the original lives (app folder or skill folder), for reading only when needed. */
  source: string | null;
}

export interface SkillHit {
  name: string;
  description: string;
  path: string;
  source: 'library' | 'claude' | 'shared';
  score: number;
}

export interface KnowledgeDeps {
  /** SHIPWRIGHT_HOME; shared files go to `<home>/shared`. */
  home: string;
  /** Skills of the team library (name, description, SKILL.md path). */
  librarySkills?: () => { name: string; description: string; path: string }[];
  /** A person's own skills folder (default none; the engine passes ~/.claude/skills, read only). */
  claudeSkillsDir?: string | null;
  now?: () => number;
}

export function createKnowledge(deps: KnowledgeDeps) {
  const root = join(deps.home, 'shared');
  const now = deps.now ?? Date.now;
  const day = () => new Date(now()).toISOString().slice(0, 10);

  const blueprintDir = (kind: string) => join(root, 'blueprints', slugOf(kind));

  /** Writes a module's blueprint after its merge. Returns the file written. */
  function writeBlueprint(input: {
    appId: string;
    appName: string;
    appPath: string;
    module: { id: string; title?: string; file: string };
    commit: string | null;
    stack: string;
    /** Fix-loop failure outputs, oldest first. */
    failures?: string[];
    /** Files the merge brought in (relative to the app). */
    files?: string[];
  }): string {
    const m = input.module;
    const kind = normaliseKind(m.id, m.title ?? '');
    const contract = read(join(input.appPath, m.file)) ?? '';
    const props = contract ? frontMatter(contract).props : {};
    const owned = Array.isArray(props.files) ? props.files : typeof props.files === 'string' ? [props.files] : [];
    const files = [...new Set([...(input.files ?? []), ...owned])].filter(
      (f) => !/^(\.shipwright|\.claude|\.codex|\.codegraph)\//.test(f),
    );
    const tests = files.filter((f) => /(^|\/)(test|tests|__tests__|integration_test)\/|_test\.|\.test\./.test(f));
    const code = files.filter((f) => !tests.includes(f) && !f.startsWith('docs/'));
    const review = read(join(input.appPath, 'docs', '08-reviews', `${m.id}.md`));
    const reviewBody = review ? frontMatter(review).body.trim().slice(0, 700) : '';
    const decisions = [
      sectionOf(contract, 'Tables and endpoints', 700),
      sectionOf(contract, 'Decisions', 700),
      reviewBody ? `Review notes:\n${reviewBody}` : '',
    ].filter(Boolean);
    const lessons = (input.failures ?? [])
      .slice(-3)
      .map((f, i) => {
        const lines = f
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l && !/^…$/.test(l));
        const errs = lines.filter((l) => /error|fail|exception|expected|missing|not found/i.test(l)).slice(0, 3);
        return `- Strike ${i + 1}: ${(errs.length ? errs : lines.slice(0, 2)).join(' / ').slice(0, 300)}`;
      })
      .filter((l) => l.length > 14);
    const scope = sectionOf(contract, 'Scope', 1200);
    const acs = sectionOf(contract, 'Acceptance criteria', 2000);
    const dir = blueprintDir(kind);
    mkdirSync(dir, { recursive: true });
    let file = join(dir, `${input.appId}.md`);
    const prev = read(file);
    if (prev && frontMatter(prev).props.module !== m.id) file = join(dir, `${input.appId}--${slugOf(m.id)}.md`);
    const text = `---
kind: ${kind}
module: ${m.id}
app: ${input.appId}
app_name: ${JSON.stringify(input.appName)}
app_path: ${JSON.stringify(input.appPath)}
commit: ${input.commit ?? 'unknown'}
stack: ${input.stack}
merged: ${day()}
---
# Blueprint · ${kind} · ${input.appName} (module ${m.id})

Summary: ${firstLine(scope) || m.title || m.id}

## Contract (${m.file})
### Scope
${scope || '(none written)'}

### Acceptance criteria
${acs || '(none written)'}

## Stack
${input.stack}

## Files (merged commit ${input.commit ?? 'unknown'}, under ${input.appPath})
${
  code
    .slice(0, 40)
    .map((f) => `- ${f}`)
    .join('\n') || '- (see the commit)'
}

## Key decisions
${decisions.join('\n\n') || '- (none recorded)'}

## Lessons from the fix loop
${lessons.join('\n') || '- Passed its checks and review without a fix round.'}

## Tests
${
  tests
    .slice(0, 30)
    .map((f) => `- ${f}`)
    .join('\n') || '- (none found in the merge)'
}
`;
    writeFileSync(file, text);
    return file;
  }

  interface BlueprintMeta {
    path: string;
    kind: string;
    module: string;
    app: string;
    appName: string;
    appPath: string;
    commit: string;
    merged: string;
    summary: string;
    acs: string[];
    tests: string[];
    lessons: string[];
  }

  const parseBlueprint = (path: string): BlueprintMeta | null => {
    const text = read(path);
    if (!text) return null;
    const { props, body } = frontMatter(text);
    const s = (k: string) => {
      const v = props[k];
      return typeof v === 'string' ? v.replace(/^"|"$/g, '') : '';
    };
    const bullets = (h: string) =>
      sectionOf(body, h, 4000)
        .split('\n')
        .filter((l) => /^\s*[-*]|^\s*\d+\.|AC-/.test(l))
        .map((l) => l.replace(/^\s*[-*]\s*|\s*\d+\.\s*/, '').trim())
        .filter(Boolean);
    return {
      path,
      kind: s('kind'),
      module: s('module'),
      app: s('app'),
      appName: s('app_name'),
      appPath: s('app_path'),
      commit: s('commit'),
      merged: s('merged'),
      summary: /^Summary:\s*(.+)$/m.exec(body)?.[1]?.trim() ?? '',
      acs: bullets('Acceptance criteria'),
      tests: bullets('Tests').filter((t) => !t.startsWith('(')),
      lessons: bullets('Lessons from the fix loop').filter((t) => t.startsWith('Strike')),
    };
  };

  /** Blueprints of a kind, newest first, other apps only. */
  function blueprints(kind: string, excludeApp?: string | null): BlueprintMeta[] {
    const dir = blueprintDir(kind);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.md'))
      .map((f) => parseBlueprint(join(dir, f)))
      .filter((b): b is BlueprintMeta => !!b && b.app !== excludeApp)
      .sort((a, b) => b.merged.localeCompare(a.merged));
  }

  /** Stores an approved G2 verdict under the app's category. Returns the files written, or null (no category). */
  function writeResearch(input: { appId: string; appName: string; appPath: string; category?: string | null }) {
    const category = input.category ?? intakeCategory(input.appPath);
    if (!category) return null;
    const vj = read(join(input.appPath, 'docs', '02-research', 'verdict.json'));
    if (!vj) return null;
    let verdict: Record<string, unknown>;
    try {
      verdict = JSON.parse(vj);
    } catch {
      return null;
    }
    const dir = join(root, 'research', slugOf(category));
    mkdirSync(dir, { recursive: true });
    const meta = { app: input.appId, appName: input.appName, appPath: input.appPath, category, date: day() };
    const json = join(dir, `${input.appId}.json`);
    writeFileSync(json, `${JSON.stringify({ ...meta, verdict }, null, 2)}\n`);
    const comps = Array.isArray(verdict.competitors) ? (verdict.competitors as Record<string, string>[]) : [];
    const market = (verdict.market ?? {}) as Record<string, { value?: string } | undefined>;
    const md = join(dir, `${input.appId}.md`);
    writeFileSync(
      md,
      `---
category: ${JSON.stringify(category)}
app: ${input.appId}
app_name: ${JSON.stringify(input.appName)}
date: ${meta.date}
verdict: ${String(verdict.verdict ?? '')}
score: ${String(verdict.score ?? '')}
---
# Research · ${category} · ${input.appName} (${meta.date})

${String(verdict.summary ?? '')}

## Market
TAM ${market.tam?.value ?? '?'} · SAM ${market.sam?.value ?? '?'} · SOM ${market.som?.value ?? '?'}

## Competitors
| App | Price | Rating | Gap |
|---|---|---|---|
${comps
  .slice(0, 12)
  .map((c) => `| ${c.app ?? ''} | ${c.price ?? ''} | ${c.rating ?? ''} | ${c.gap ?? ''} |`)
  .join('\n')}

Full verdict: ${input.appPath}/docs/02-research/verdict.md
`,
    );
    return { md, json, category };
  }

  /** The newest research for a category within `ttlDays`, from another app. */
  function research(category: string, ttlDays: number, excludeApp?: string | null) {
    const dir = join(root, 'research', slugOf(category));
    if (!existsSync(dir)) return null;
    const cutoff = new Date(now() - ttlDays * 86_400_000).toISOString().slice(0, 10);
    const rows = readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => {
        try {
          const data = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, unknown>;
          return { ...data, path: join(dir, f) } as { path: string } & Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((r): r is { path: string } & Record<string, unknown> => !!r && r.app !== excludeApp)
      .filter((r) => String(r.date ?? '') >= cutoff)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const r = rows[0];
    if (!r) return null;
    const v = (r.verdict ?? {}) as Record<string, unknown>;
    return {
      path: r.path.replace(/\.json$/, '.md'),
      appName: String(r.appName ?? ''),
      appPath: String(r.appPath ?? ''),
      date: String(r.date ?? ''),
      verdict: String(v.verdict ?? ''),
      score: v.score as number | undefined,
      summary: String(v.summary ?? ''),
      competitors: (Array.isArray(v.competitors) ? (v.competitors as { app?: string }[]) : [])
        .map((c) => c.app)
        .filter(Boolean) as string[],
    };
  }

  const skillsIn = (dir: string, source: SkillHit['source']) => {
    if (!dir || !existsSync(dir)) return [] as Omit<SkillHit, 'score'>[];
    const out: Omit<SkillHit, 'score'>[] = [];
    for (const name of readdirSync(dir)) {
      const path = join(dir, name, 'SKILL.md');
      const text = read(path);
      if (!text) continue;
      const p = frontMatter(text).props;
      const desc = typeof p.description === 'string' ? p.description : firstLine(frontMatter(text).body);
      out.push({
        name: typeof p.name === 'string' ? p.name : name,
        description: desc.replace(/\s+/g, ' '),
        path,
        source,
      });
    }
    return out;
  };

  /**
   * Existing skills that match a query, best first: the team library, the shared folder and a person's own skills.
   * Look here before writing anything skill-like.
   */
  function findSkills(query: string, limit = 5): SkillHit[] {
    const q = new Set(words(query).filter((w) => w.length > 2));
    if (!q.size) return [];
    const all: Omit<SkillHit, 'score'>[] = [
      ...(deps.librarySkills?.() ?? []).map((s) => ({ ...s, source: 'library' as const })),
      ...skillsIn(join(root, 'skills'), 'shared'),
      ...skillsIn(deps.claudeSkillsDir ?? '', 'claude'),
    ];
    const seen = new Set<string>();
    return all
      .map((s) => {
        const n = words(s.name);
        const d = words(s.description);
        const score = [...q].reduce((a, w) => a + (n.includes(w) ? 3 : 0) + (d.includes(w) ? 1 : 0), 0);
        return { ...s, score };
      })
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true)))
      .slice(0, limit);
  }

  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

  const blueprintItem = (b: BlueprintMeta, focus: 'build' | 'tests' | 'plan'): SharedItem => {
    const parts = [b.summary && cut(b.summary, 160)];
    if (focus !== 'tests' && b.acs.length) parts.push(`ACs: ${cut(b.acs.slice(0, 3).join('; '), 220)}`);
    if (focus === 'tests' && b.tests.length) parts.push(`Tests: ${cut(b.tests.slice(0, 6).join(', '), 260)}`);
    if (focus === 'build' && b.lessons.length) parts.push(`Lessons: ${cut(b.lessons.join(' '), 260)}`);
    return {
      path: b.path,
      type: 'blueprint',
      title: `${b.kind} from ${b.appName || b.app} (module ${b.module}, commit ${b.commit.slice(0, 8)})`,
      summary: parts.filter(Boolean).join(' · '),
      source: b.appPath || null,
    };
  };

  /**
   * The shared items for a session's context pack: 1–2 best matches by role. Analysts get recent research for the
   * app's category; the architect gets blueprints of the kinds the PRD names; developers, debuggers and test
   * writers get the blueprint of their module's kind (and developers matching skills).
   */
  function sharedFor(input: { role: string; task: string; appId: string; appPath: string; researchTtlDays: number }): {
    items: SharedItem[];
    text: string;
  } {
    const items: SharedItem[] = [];
    const role = input.role;
    if (/^(analyst|reconcile)/.test(role)) {
      const cat = intakeCategory(input.appPath);
      const r = cat ? research(cat, input.researchTtlDays, input.appId) : null;
      if (r)
        items.push({
          path: r.path,
          type: 'research',
          title: `research for "${cat}" from ${r.appName} (${r.date}, verdict ${r.verdict}${r.score != null ? ` ${r.score}/10` : ''})`,
          summary: `${cut(r.summary, 320)}${r.competitors.length ? ` · Competitors: ${cut(r.competitors.slice(0, 8).join(', '), 200)}` : ''}`,
          source: r.appPath ? `${r.appPath}/docs/02-research/` : null,
        });
    } else if (role === 'architect' && !/· (foundation|debug)/i.test(input.task)) {
      const prd = read(join(input.appPath, 'docs', '03-prd.md')) ?? read(join(input.appPath, 'docs', '00-intake.md'));
      for (const kind of kindsIn(prd ?? '')) {
        const b = blueprints(kind, input.appId)[0];
        if (b) items.push(blueprintItem(b, 'plan'));
        if (items.length >= 2) break;
      }
    } else if (['mobile-dev', 'debugger', 'qa-tests'].includes(role)) {
      const module = /·\s*([\w.-]+)\s*$/.exec(input.task.replace(/\s*\(attempt \d+\)$/, ''))?.[1];
      if (module && module !== 'foundation') {
        const kind = normaliseKind(module);
        for (const b of blueprints(kind, input.appId).slice(0, role === 'qa-tests' ? 1 : 2))
          items.push(blueprintItem(b, role === 'qa-tests' ? 'tests' : 'build'));
        if (role === 'mobile-dev')
          for (const s of findSkills(`${module} ${kind}`, 2))
            items.push({
              path: s.path,
              type: 'skill',
              title: `skill ${s.name} (${s.source})`,
              summary: cut(s.description, 200),
              source: null,
            });
      }
    }
    if (!items.length) return { items, text: '' };
    const fromResearch = items.some((i) => i.type === 'research');
    const text = [
      '## Shared knowledge from earlier apps',
      fromResearch
        ? 'Earlier research for this category exists. Start from it: verify its claims and numbers, update what changed (deltas), and research only the gaps. Do not redo it from scratch.'
        : "Adapt, do not copy blindly: this app's contract and architecture win. Open a pointer (or the source files at the path given) only if you need the detail.",
      ...items.map(
        (i) => `- ${i.title}: ${i.summary}\n  pointer: ${i.path}${i.source ? ` · source: ${i.source}` : ''}`,
      ),
    ].join('\n');
    return { items, text };
  }

  return { root, writeBlueprint, blueprints, writeResearch, research, findSkills, sharedFor };
}

export type Knowledge = ReturnType<typeof createKnowledge>;

/**
 * Routers for crew setup (missing skills and agents, essentials, MCP servers per role), the Marketplace (team
 * library, shared, personal and skills.sh; create agent and skill) and the Ideas radar. Merged into ./api.
 *
 * Writes go only to <SHIPWRIGHT_HOME> (shared skills and agents, radar runs) and to an app's .claude/ folder when
 * the person installs into one app. A person's own folders (~/.claude, ~/.agents) are read, never written.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import {
  type CatalogItem,
  catalog,
  crewGaps,
  hashItem,
  installedIn,
  installItem,
  listShared,
  originOf,
  parseFrontmatter,
  readMeta,
  removeItem,
  rolesForStack,
  ruleFor,
  safeName,
  searchCatalog,
  setFrontmatter,
  sharedPath,
  shareMetaPath,
  skillFiles,
  stackTags,
  writeDraft,
  writeMeta,
} from '@shipwright/library';
import type { SessionRow } from '@shipwright/shared';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { CREW_BUILDER, evalsPrompt, generationPrompt, wouldLoad } from './crewbuilder';
import { type Engine, SHIPWRIGHT_HOME } from './engine';
import { essentials, orchestrationPatterns } from './essentials';
import { copySkill, installRemoteSkill, readSource, searchSkillsSh } from './marketplace';
import { PHASES } from './pipeline';
import {
  isDue,
  localDate,
  nextRun,
  RADAR_DEFAULTS,
  type RadarConfig,
  radarDir,
  readConfig,
  readDays,
  readRun,
  runDates,
  scheduleDay,
  validTz,
} from './radar';
import { createRadarRunner } from './radar-sources/runner';
import { TOKEN_DEFAULTS } from './tokens';
import {
  CONTEXT7_KEY,
  MCP_SERVERS,
  mcpOverview,
  TOOL_DEFAULTS,
  type ToolSetting,
  toggleToolRole,
  toolPlan,
  toolRoles,
} from './tools';
import { t } from './trpc';

const SETTLED = ['ended', 'failed', 'stopped'];

export function crewRouters(engine: Engine, configureCrew: (appId: string) => unknown) {
  const { store, sessions } = engine;
  const sharedRoot = join(SHIPWRIGHT_HOME, 'shared');
  const sharedSkills = join(sharedRoot, 'skills');
  const claudeSkills = join(homedir(), '.claude', 'skills');
  const bad = (message: string): never => {
    throw new TRPCError({ code: 'BAD_REQUEST', message });
  };
  const appOf = (id: string) => store.apps().find((a) => a.id === id) ?? bad('Unknown app');

  const toolDeps = () => ({
    setting: <K extends ToolSetting>(k: K) => store.getSetting(k, TOOL_DEFAULTS[k]),
    resolveBin: engine.resolveBin,
    codegraphBin: engine.resolveBin('codegraph'),
  });
  const wokenOf = (appId: string) =>
    rolesForStack(engine.stackOf(appId), { discovery: store.getSetting<boolean>(`app.${appId}.discovery`, true) })
      .woken;
  /**
   * The catalogue, each item once: the index also carries the extra skill folders (shared, personal) as library
   * entries; those are listed under their real source instead.
   */
  const items = (): CatalogItem[] => {
    const lib = engine.library();
    return catalog({ index: lib, sharedRoot, claudeSkillsDir: claudeSkills }).filter(
      (i) => i.source !== 'team' || (!!lib.root && i.path.startsWith(lib.root + sep)),
    );
  };
  /** Apps whose crew names this item but no index has it yet. */
  const appsMissing = (kind: 'agent' | 'skill', name: string) =>
    store
      .apps()
      .filter((a) => existsSync(a.path))
      .filter((a) =>
        crewGaps(engine.library(), wokenOf(a.id), engine.stackOf(a.id)).some((g) => g.kind === kind && g.name === name),
      )
      .map((a) => a.id);
  /** After a skill or agent lands in the shared folder: re-index and re-install the crews that wanted it. */
  const refresh = (appIds: string[]) => {
    engine.reindexLibrary();
    const done: string[] = [];
    for (const id of appIds)
      try {
        configureCrew(id);
        done.push(store.apps().find((a) => a.id === id)?.name ?? id);
      } catch {
        /* a read-only app folder keeps its old crew */
      }
    return done;
  };

  // Generation sessions in flight: when one settles, its draft is indexed and the waiting crews re-installed.
  const pending = new Map<string, { kind: 'agent' | 'skill'; name: string; appIds: string[] }>();
  sessions.on('change', (s?: SessionRow) => {
    const p = s && pending.get(s.id);
    if (!s || !p || !SETTLED.includes(s.state)) return;
    pending.delete(s.id);
    let body = '';
    const main = sharedPath(sharedRoot, p.kind, p.name);
    try {
      body = parseFrontmatter(readFileSync(main, 'utf8')).body.trim();
    } catch {
      /* no file */
    }
    // Record what was generated (the hash) so a copy that shows up in an app later is not learned twice.
    const metaFile = shareMetaPath(p.kind, sharedRoot, p.name);
    const meta = readMeta(metaFile);
    if (body && meta) {
      const text = body.toLowerCase();
      writeMeta(metaFile, {
        ...meta,
        hash: hashItem(p.kind, p.kind === 'skill' ? join(main, '..') : main),
        // Keep only the stack parts the item mentions, so it is reused wherever those match.
        stack: (meta.stack ?? []).filter((t) => text.includes(t)),
      });
    }
    // Drafts wait for approval before any crew gets them (Marketplace › Learned).
    engine.reindexLibrary();
    store.notify({
      source: 'Rivet',
      link: `/marketplace?tab=learned&item=${p.kind}:${p.name}`,
      text: body
        ? `${p.kind === 'skill' ? 'Skill' : 'Agent'} ${p.name} is ready as a draft — review and approve it in Marketplace › Learned to give it to crews${p.appIds.length ? ` (${p.appIds.length} app${p.appIds.length === 1 ? '' : 's'} want it)` : ''}.`
        : `Generating ${p.name} ended without a file. Try again from Crew setup or the Marketplace.`,
    });
  });

  const generate = (input: {
    kind: 'agent' | 'skill';
    name: string;
    description: string;
    team: string;
    role?: string | null;
    basedOn?: string | null;
  }) => {
    if (!safeName(input.name)) bad(`"${input.name}" is not a valid name (letters, digits, dots, dashes)`);
    const all = items();
    const reuse = searchCatalog(all, `${input.name.replace(/-/g, ' ')} ${input.description}`, {
      kind: 'skill',
      limit: 5,
    }).filter((i) => i.name !== input.name);
    const path = writeDraft(sharedRoot, { ...input, skills: input.kind === 'agent' ? reuse.map((r) => r.name) : [] });
    const basedOn = input.basedOn ? all.find((i) => i.kind === 'agent' && i.name === input.basedOn) : null;
    if (!store.roles().some((r) => r.role === CREW_BUILDER.role)) store.setRole(CREW_BUILDER);
    const appIds = appsMissing(input.kind, input.name);
    const { session } = sessions.start({
      appId: null,
      role: CREW_BUILDER.role,
      task: `Create ${input.kind} ${input.name}`,
      cwd: sharedRoot,
      prompt: generationPrompt({ ...input, path, reuse, basedOn: basedOn ?? null }),
    });
    pending.set(session.id, { kind: input.kind, name: input.name, appIds });
    // Provenance and tags: generated items start as drafts; roles are the ones whose rules wanted it.
    const metaFile = shareMetaPath(input.kind, sharedRoot, input.name);
    if (!readMeta(metaFile)) {
      const stacks = appIds.map((id) => stackTags(engine.stackOf(id)));
      const roles = new Set<string>(input.role ? [input.role] : []);
      for (const id of appIds)
        for (const g of crewGaps(engine.library(), wokenOf(id), engine.stackOf(id)))
          if (g.kind === input.kind && g.name === input.name) for (const r of g.roles) roles.add(r);
      writeMeta(metaFile, {
        origin: 'generated',
        status: 'draft',
        sessionId: session.id,
        role: input.role ?? null,
        roles: [...roles],
        // Tags every waiting app shares; none: any stack.
        stack: stacks.length ? stacks.reduce((a, b) => a.filter((x) => b.includes(x))) : [],
        createdAt: new Date().toISOString(),
        hash: null,
        scripts: [],
      });
    }
    return { sessionId: session.id, path, reuse: reuse.map((r) => r.name) };
  };

  const Remote = z.object({
    from: z.literal('skills.sh'),
    source: z.string(),
    skillId: z.string(),
    installs: z.number().nullable(),
    url: z.string(),
  });
  const Local = z.object({
    from: z.literal('catalog'),
    kind: z.enum(['agent', 'skill']),
    name: z.string(),
    source: z.enum(['built-in', 'team', 'shared', 'claude']),
  });
  const install = async (input: { item: z.infer<typeof Remote> | z.infer<typeof Local>; target: string }) => {
    const toShared = input.target === 'shared';
    const app = toShared ? null : appOf(input.target);
    const dest = app ? join(app.path, '.claude', 'skills') : sharedSkills;
    const it = input.item;
    const name = it.from === 'skills.sh' ? it.skillId : it.name;
    const kind = it.from === 'skills.sh' ? 'skill' : it.kind;
    const waiting = toShared ? appsMissing(kind, name) : [];
    let r: { ok: boolean; message: string };
    if (it.from === 'skills.sh') r = await installRemoteSkill({ skill: it, destRoot: dest });
    else {
      const found = items().find((i) => i.kind === it.kind && i.name === it.name && i.source === it.source);
      if (!found) return bad(`${it.name} is no longer in the ${it.source} list`);
      if (app) r = installItem(app.path, found);
      else if (found.source === 'shared') r = { ok: true, message: `${found.name} is already shared` };
      else if (found.kind === 'skill' && found.dir)
        r = copySkill(found.dir, sharedSkills, {
          from: found.source,
          repo: null,
          skillId: found.name,
          installs: null,
          url: null,
        });
      else {
        const p = sharedPath(sharedRoot, 'agent', found.name);
        if (existsSync(p)) return bad(`${found.name} already exists in the shared agents`);
        mkdirSync(join(p, '..'), { recursive: true });
        if (found.path) cpSync(found.path, p);
        r = { ok: !!found.path, message: found.path ? `Shared ${found.name}` : 'Built-in agents are always there' };
      }
    }
    const reconfigured = r.ok ? refresh(waiting) : [];
    return { ...r, reconfigured };
  };

  /** Resolves a file inside a shared item's folder; anything outside is refused. */
  const sharedFile = (kind: 'agent' | 'skill', name: string, rel: string) => {
    const main = sharedPath(sharedRoot, kind, name);
    if (kind === 'agent') return main;
    const dir = resolve(main, '..');
    const abs = resolve(dir, rel || 'SKILL.md');
    if (abs !== dir && !abs.startsWith(dir + sep)) bad('Only files of this skill can be edited');
    return abs;
  };

  // ---------------------------------------------------------------- radar schedule
  const radarConfig = (): RadarConfig => readConfig(store.getSetting('radar.config', RADAR_DEFAULTS));
  /** Keychain secret, or null (the collectors never see other secrets). */
  const secretOf = (name: string): string | null => {
    try {
      return engine.secrets.inject({ v: name }).v ?? null;
    } catch {
      return null;
    }
  };
  // Collection (zero tokens) then the Scout on the digest only, non-interactive (./radar-sources/runner).
  const radar = createRadarRunner({
    dir: radarDir(SHIPWRIGHT_HOME),
    on: () =>
      radarConfig()
        .sources.filter((x) => x.on && x.available)
        .map((x) => x.id),
    secret: secretOf,
    cache: engine.cache,
    today: () => localDate(new Date()),
    startSession: ({ cwd, prompt, task }) => {
      // A light role: free providers first when they are on; low effort, the digest is all it reads.
      const { session } = sessions.start({ appId: null, role: 'scout-shortlist', task, cwd, prompt, effort: 'low' });
      store.setSetting('radar.lastSession', session.id);
      return session.id;
    },
    markNonInteractive: (id) => store.setSetting(`session.${id}.nonInteractive`, true),
    session: (id) => {
      const s = store.session(id);
      if (!s) return null;
      const last = [...store.lines(id, 0, 5000)].reverse().find((l) => l.kind === 'text');
      return { state: s.state, finalText: s.summary || last?.text || '' };
    },
  });
  const startScout = (trigger: 'schedule' | 'manual') => {
    store.setSetting('radar.lastStart', scheduleDay(radarConfig(), new Date()));
    return radar.start(trigger);
  };
  // A Scout session that settles moves its run on (done, one retry, or failed); also after a restart.
  sessions.on('change', (s?: SessionRow) => {
    if (s && SETTLED.includes(s.state) && s.task.startsWith('Ideas radar')) radar.settleAll();
  });
  radar.settleAll();
  setInterval(() => {
    try {
      const now = new Date();
      if (isDue(radarConfig(), now, store.getSetting<string | null>('radar.lastStart', null))) startScout('schedule');
    } catch {
      /* next tick */
    }
    // Every minute: the schedule is minute-exact (days, HH:MM, zone) and the check only reads a setting.
  }, 60_000).unref?.();

  return {
    crew: t.router({
      /** Missing skills and agents, essentials, orchestration patterns and MCP servers, for one app or every role. */
      overview: t.procedure.input(z.object({ appId: z.string().nullable() })).query(({ input }) => {
        const stack = engine.stackOf(input.appId);
        const allRoles = store.roles().map((r) => r.role);
        const roles = input.appId ? wokenOf(input.appId) : allRoles.filter((r) => r !== CREW_BUILDER.role);
        const deps = toolDeps();
        const p3 = PHASES.find((p) => p.id === 'P3')?.steps ?? [];
        return {
          roles,
          gaps: (() => {
            // A shared draft with the missing name waits for approval (Marketplace › Learned).
            const drafts = new Set(
              listShared(sharedRoot)
                .filter((x) => x.status === 'draft')
                .map((x) => `${x.kind}:${x.name}`),
            );
            return crewGaps(engine.library(), roles, stack).map((g) => ({
              ...g,
              generating: [...pending.values()].some((p) => p.kind === g.kind && p.name === g.name),
              draft: drafts.has(`${g.kind}:${g.name}`),
            }));
          })(),
          mcp: mcpOverview(allRoles, deps),
          tools: Object.fromEntries(allRoles.map((r) => [r, toolPlan(r, deps)])),
          essentials: essentials({
            home: homedir(),
            shipwrightHome: SHIPWRIGHT_HOME,
            resolveBin: engine.resolveBin,
            exists: existsSync,
            context7Roles: toolRoles('context7', deps),
            context7Key: !!engine.secrets?.has(CONTEXT7_KEY),
            rtkSetting: store.getSetting<boolean | null>('tokens.rtk', TOKEN_DEFAULTS['tokens.rtk']),
            terse: store.getSetting<boolean>('tokens.terse', TOKEN_DEFAULTS['tokens.terse']),
          }),
          patterns: orchestrationPatterns({
            roles: allRoles,
            p3Steps: p3.filter((s) => !s.when || s.when(stack)).map((s) => s.id ?? s.role),
          }),
        };
      }),
      /** What one role's rule asks for (names), so the screen can show what is missing or left out. */
      want: t.procedure
        .input(z.object({ role: z.string(), appId: z.string().nullable() }))
        .query(({ input }) => ruleFor(input.role, engine.stackOf(input.appId))),
      /** Turns an MCP server on or off for one role. */
      setTool: t.procedure
        .input(
          z.object({
            name: z.enum(MCP_SERVERS.map((m) => m.name) as [string, ...string[]]),
            role: z.string(),
            on: z.boolean(),
          }),
        )
        .mutation(({ input }) => {
          const name = input.name as (typeof MCP_SERVERS)[number]['name'];
          const next = toggleToolRole(
            toolRoles(name, toolDeps()),
            input.role,
            input.on,
            store.roles().map((r) => r.role),
          );
          store.setSetting(`tools.${name}.roles`, next);
          return next;
        }),
      /** Context7 for developer roles on or off, and the optional API key (keychain, CONTEXT7_API_KEY). */
      context7: t.procedure
        .input(z.object({ on: z.boolean().optional(), key: z.string().nullable().optional() }))
        .mutation(({ input }) => {
          if (input.on !== undefined)
            store.setSetting('tools.context7.roles', input.on ? [...TOOL_DEFAULTS['tools.context7.roles']] : []);
          if (input.key !== undefined) {
            if (input.key?.trim()) engine.secrets.set(CONTEXT7_KEY, input.key.trim());
            else engine.secrets.delete(CONTEXT7_KEY);
          }
          return {
            on: toolRoles('context7', toolDeps()).length > 0,
            keyStored: engine.secrets.has(CONTEXT7_KEY),
          };
        }),
      setupEssential: t.procedure.input(z.object({ id: z.enum(['context7', 'rtk']) })).mutation(({ input }) => {
        if (input.id === 'context7') {
          store.setSetting('tools.context7.roles', [...TOOL_DEFAULTS['tools.context7.roles']]);
          return { ok: true, message: 'Context7 is on for developer roles' };
        }
        if (input.id === 'rtk') {
          store.setSetting('tokens.rtk', null);
          return { ok: true, message: 'RTK is on for new sessions' };
        }
        return { ok: false, message: 'Unknown essential' };
      }),
      /** Existing items close to a missing name: team library, shared, personal, then skills.sh. */
      find: t.procedure
        .input(z.object({ kind: z.enum(['agent', 'skill']), name: z.string().min(1).max(100) }))
        .query(async ({ input }) => {
          const q = input.name.replace(/[-_]/g, ' ');
          const order = { team: 0, 'built-in': 1, shared: 2, claude: 3 } as const;
          const seen = new Set<string>();
          const local = searchCatalog(items(), q, { kind: input.kind, limit: 12 })
            .sort((a, b) => order[a.source] - order[b.source] || b.score - a.score)
            .filter((i) => {
              const k = i.path || i.name;
              if (seen.has(k)) return false;
              seen.add(k);
              return true;
            })
            .slice(0, 6)
            .map(({ kind, name, description, source, score }) => ({ kind, name, description, source, score }));
          const remote =
            input.kind === 'skill' ? await searchSkillsSh(q, { limit: 8 }) : { ok: true, items: [], error: null };
          return { local, remote };
        }),
      install: t.procedure
        .input(z.object({ item: z.discriminatedUnion('from', [Remote, Local]), target: z.string() }))
        .mutation(({ input }) => install(input)),
      /** Writes a draft and starts a crew-builder session for it; crews that wanted it are re-installed after. */
      generate: t.procedure
        .input(
          z.object({
            kind: z.enum(['agent', 'skill']),
            name: z.string().min(2).max(80),
            description: z.string().min(10).max(2000),
            team: z.string().default('rivet'),
            role: z.string().nullable().optional(),
            basedOn: z.string().nullable().optional(),
          }),
        )
        .mutation(({ input }) => generate(input)),
    }),

    market: t.router({
      /** Every agent and skill Shipwright knows, with where it came from and which apps have it installed. */
      list: t.procedure.query(() => {
        const apps = store.apps().filter((a) => existsSync(a.path));
        const inApps = apps.map((a) => ({ name: a.name, items: installedIn(a.path) }));
        const seen = new Set<string>();
        const review = new Map(listShared(sharedRoot).map((x) => [`${x.kind}:${x.name}`, x]));
        return items()
          .filter((i) => {
            const k = `${i.kind}:${i.source}:${i.path || i.name}`;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          })
          .map((i) => {
            const r = i.source === 'shared' ? review.get(`${i.kind}:${i.name}`) : undefined;
            // Learned and generated items are not installs: their provenance shows in Marketplace › Learned.
            const origin =
              i.dir && (!r || r.origin === 'skills.sh' || r.origin === 'copied') ? readSource(i.dir) : null;
            return {
              kind: i.kind,
              name: i.name,
              description: i.description,
              team: i.team,
              source: i.source,
              path: i.path,
              model: i.model,
              version: i.version,
              status: r ? ({ approved: 'published', draft: 'draft', retired: 'retired' } as const)[r.status] : i.status,
              role: i.role,
              lines: i.lines,
              origin: origin
                ? { from: origin.from, repo: origin.repo, installs: origin.installs, url: origin.url }
                : null,
              apps: inApps
                .filter((a) => a.items.some((x) => x.kind === i.kind && x.name === i.name))
                .map((a) => a.name),
            };
          });
      }),
      /** skills.sh search; offline gives ok: false with the reason and no items. */
      remote: t.procedure
        .input(z.object({ q: z.string().max(100) }))
        .query(({ input }) => searchSkillsSh(input.q, { limit: 20 })),
      /** One item's main file, its folder and eval results. */
      item: t.procedure
        .input(z.object({ kind: z.enum(['agent', 'skill']), name: z.string(), source: z.string() }))
        .query(({ input }) => {
          const it = items().find((i) => i.kind === input.kind && i.name === input.name && i.source === input.source);
          if (!it) return null;
          const read = (p: string) => {
            try {
              return readFileSync(p, 'utf8');
            } catch {
              return null;
            }
          };
          const json = (p: string) => {
            const x = read(p);
            try {
              return x ? (JSON.parse(x) as unknown) : null;
            } catch {
              return null;
            }
          };
          const cases = it.dir ? json(join(it.dir, 'evals', 'cases.json')) : null;
          const results = it.dir ? json(join(it.dir, 'evals', 'results.json')) : null;
          return {
            text: it.path ? read(it.path) : null,
            files: it.dir ? skillFiles(it.dir) : [],
            dir: it.dir,
            origin: it.dir ? readSource(it.dir) : null,
            cases: Array.isArray(cases) ? (cases as { name: string; prompt: string; expect: string }[]) : [],
            results: Array.isArray(results) ? (results as { name: string; pass: boolean; why: string }[]) : [],
            notes: it.dir ? ((json(join(it.dir, 'notes.json')) as { line: number; text: string }[] | null) ?? []) : [],
          };
        }),
      file: t.procedure
        .input(z.object({ kind: z.enum(['agent', 'skill']), name: z.string(), rel: z.string().default('') }))
        .query(({ input }) => {
          try {
            return readFileSync(sharedFile(input.kind, input.name, input.rel), 'utf8');
          } catch {
            return null;
          }
        }),
      saveFile: t.procedure
        .input(
          z.object({
            kind: z.enum(['agent', 'skill']),
            name: z.string(),
            rel: z.string().default(''),
            text: z.string().max(200_000),
          }),
        )
        .mutation(({ input }) => {
          const p = sharedFile(input.kind, input.name, input.rel);
          mkdirSync(join(p, '..'), { recursive: true });
          writeFileSync(p, input.text);
          engine.reindexLibrary();
          return { ok: true, path: relative(sharedRoot, p) };
        }),
      install: t.procedure
        .input(z.object({ item: z.discriminatedUnion('from', [Remote, Local]), target: z.string() }))
        .mutation(({ input }) => install(input)),
      /** Removes what Shipwright installed: a shared skill from skills.sh or elsewhere, or an app's managed item. */
      remove: t.procedure
        .input(z.object({ kind: z.enum(['agent', 'skill']), name: z.string(), target: z.string() }))
        .mutation(({ input }) => {
          if (input.target !== 'shared') return removeItem(appOf(input.target).path, input.kind, input.name);
          if (input.kind !== 'skill' || !safeName(input.name)) return bad('Only shared skills can be removed here');
          const dir = join(sharedSkills, input.name);
          const meta = readSource(dir) ? readMeta(join(dir, '.source.json')) : null;
          if (!meta || originOf(meta) === 'generated')
            return { ok: false, message: `${input.name} was made here, not installed: edit or unpublish it instead` };
          rmSync(dir, { recursive: true, force: true });
          engine.reindexLibrary();
          return { ok: true, message: `Removed ${input.name}` };
        }),
      create: t.procedure
        .input(
          z.object({
            kind: z.enum(['agent', 'skill']),
            name: z.string().min(2).max(80),
            description: z.string().min(10).max(2000),
            team: z.string().default('rivet'),
            role: z.string().nullable().optional(),
            basedOn: z.string().nullable().optional(),
          }),
        )
        .mutation(({ input }) => generate(input)),
      /** Items close to a description: reuse before writing a near-copy. */
      similar: t.procedure
        .input(z.object({ q: z.string().max(400), kind: z.enum(['agent', 'skill']).optional() }))
        .query(({ input }) =>
          searchCatalog(items(), input.q, { kind: input.kind, limit: 6 }).map(
            ({ kind, name, description, source }) => ({
              kind,
              name,
              description,
              source,
            }),
          ),
        ),
      publish: t.procedure
        .input(z.object({ kind: z.enum(['agent', 'skill']), name: z.string(), version: z.string().max(20).optional() }))
        .mutation(({ input }) => {
          const p = sharedPath(sharedRoot, input.kind, input.name);
          if (!existsSync(p)) return bad(`${input.name} is not in the shared folder`);
          let text = setFrontmatter(readFileSync(p, 'utf8'), 'status', 'published');
          if (input.version) text = setFrontmatter(text, 'version', input.version);
          writeFileSync(p, text);
          // Publishing approves it for reuse (the review status in .source.json wins over the front matter).
          const metaFile = shareMetaPath(input.kind, sharedRoot, input.name);
          const meta = readMeta(metaFile);
          if (meta) writeMeta(metaFile, { ...meta, status: 'approved', approvedAt: new Date().toISOString() });
          engine.reindexLibrary();
          return { ok: true, message: `Published ${input.name}` };
        }),
      /** Keyword estimate of whether a skill loads for each prompt (the model makes the real call). */
      wouldLoad: t.procedure
        .input(z.object({ name: z.string(), description: z.string(), prompts: z.array(z.string().max(400)).max(12) }))
        .query(({ input }) => input.prompts.map((p) => ({ prompt: p, loads: wouldLoad(input, p) }))),
      runEvals: t.procedure.input(z.object({ name: z.string() })).mutation(({ input }) => {
        const dir = join(sharedPath(sharedRoot, 'skill', input.name), '..');
        if (!existsSync(join(dir, 'evals', 'cases.json'))) return bad('This skill has no evals/cases.json yet');
        if (!store.roles().some((r) => r.role === CREW_BUILDER.role)) store.setRole(CREW_BUILDER);
        return sessions.start({
          appId: null,
          role: CREW_BUILDER.role,
          task: `Evals for ${input.name}`,
          cwd: sharedRoot,
          prompt: evalsPrompt(dir),
        }).session;
      }),
    }),

    radar: t.router({
      get: t.procedure.query(() => {
        const activity = radar.activity();
        const dates = runDates(SHIPWRIGHT_HOME);
        const lastSession = store.getSetting<string | null>('radar.lastSession', null);
        const s = lastSession ? store.session(lastSession) : null;
        const config = radarConfig();
        const lastStart = store.getSetting<string | null>('radar.lastStart', null);
        // Cost of the newest run: every Scout attempt it made (the collection costs nothing).
        const latest = dates[0] ? readRun(SHIPWRIGHT_HOME, dates[0])?.status : null;
        const attemptCost = latest?.attempts.length
          ? latest.attempts.reduce((a, x) => a + (store.session(x.sessionId)?.costUsd ?? 0), 0)
          : null;
        return {
          config,
          /** ISO time of the next scheduled run (null when off). */
          nextRunAt: nextRun(config, new Date(), lastStart)?.toISOString() ?? null,
          dates,
          /** Collecting (no tokens) or the Scout writing ideas.json; null when idle. */
          running: activity
            ? {
                id: activity.sessionId ?? '',
                state: activity.phase === 'collecting' ? 'collecting' : (s?.state ?? 'running'),
                startedAt: activity.startedAt,
                phase: activity.phase,
                attempt: activity.attempt,
              }
            : null,
          lastCostUsd: attemptCost ?? s?.costUsd ?? null,
        };
      }),
      /**
       * The source registry with each source's switch, availability, keys and the status of its last fetch
       * (items, errors, time) plus items per day over the last 14 collection days.
       */
      sources: t.procedure.query(() => {
        const a = radar.latestAnalysis();
        const cfg = radarConfig();
        return cfg.sources.map((src) => {
          const st = a?.sources.find((x) => x.id === src.id) ?? null;
          return {
            ...src,
            state: !src.available ? 'unavailable' : !src.on ? 'off' : (st?.state ?? 'never'),
            items: st?.items ?? 0,
            errors: st?.errors ?? [],
            lastFetch: st?.lastFetch ?? null,
            keys: src.needsKey.map((name) => ({ name, stored: secretOf(name) !== null })),
            history: (a?.daily ?? []).map((d) => ({ day: d.day, items: d.bySource[src.id] ?? 0 })),
          };
        });
      }),
      /** Collection only (no Scout, no tokens): every source that is on, or one. Runs in the background. */
      fetchNow: t.procedure.input(z.object({ id: z.string().optional() }).optional()).mutation(({ input }) => {
        try {
          return radar.fetchNow(input?.id);
        } catch (e) {
          return bad((e as Error).message);
        }
      }),
      run: t.procedure
        .input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }))
        .query(({ input }) => readRun(SHIPWRIGHT_HOME, input.date)),
      setConfig: t.procedure
        .input(
          z.object({
            enabled: z.boolean().optional(),
            days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
            time: z
              .string()
              .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
              .optional(),
            tz: z.string().max(64).optional(),
            capUsd: z.number().positive().max(50).optional(),
            source: z.object({ id: z.string(), on: z.boolean() }).optional(),
          }),
        )
        .mutation(({ input }) => {
          const c = radarConfig();
          const next: RadarConfig = {
            ...c,
            ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
            ...(input.days !== undefined ? { days: readDays(input.days) ?? c.days } : {}),
            ...(input.time !== undefined ? { time: input.time } : {}),
            ...(input.tz !== undefined ? { tz: validTz(input.tz) } : {}),
            ...(input.capUsd !== undefined ? { capUsd: input.capUsd } : {}),
            sources: input.source
              ? c.sources.map((x) => (x.id === input.source?.id ? { ...x, on: input.source.on } : x))
              : c.sources,
          };
          // Stored without the source labels: the registry in ./radar owns those.
          store.setSetting('radar.config', { ...next, sources: next.sources.map(({ id, on }) => ({ id, on })) });
          // A schedule turned on (or moved) after today's slot has passed starts with the next slot, not a run
          // right now: only a run the app missed while closed catches up.
          const now = new Date();
          const timing = ['enabled', 'days', 'time', 'tz'].some((k) => input[k as keyof typeof input] !== undefined);
          if (timing && isDue(next, now, store.getSetting<string | null>('radar.lastStart', null)))
            store.setSetting('radar.lastStart', scheduleDay(next, now));
          return readConfig(next);
        }),
      runNow: t.procedure.mutation(() => {
        try {
          return startScout('manual');
        } catch (e) {
          return bad((e as Error).message);
        }
      }),
    }),
  };
}

import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
/**
 * `naming.*`: Marketing › Name and brand. The brand namer's ranked candidates (./naming), the zero-token checks
 * (run again on demand, cached 24 h), your shortlist, picking a name (app.<id>.brandName, the intake and the app's
 * display name) and "Generate more like this" (one brand-namer session with your note). Merged into ./api.
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { BRAND_DIR, type Resizer, writeBrandKit } from './brandkit';
import type { Engine } from './engine';
import { madeBy } from './madeby';
import {
  briefNamesPrompt,
  type CheckDeps,
  moreNamesPrompt,
  NAMES_JSON,
  namesPrompt,
  namesView,
  norm,
  readNames,
  runNameChecks,
  writeIntakeName,
} from './naming';
import { LOGO_FILE, LOGO_RESEARCH, LOGOS_JSON, logosProblems, type Pipeline } from './pipeline';
import { t } from './trpc';

const LIVE = ['queued', 'starting', 'running', 'pausing'];

/** An <img> data URL for a logo file. */
const logoSrc = (path: string): string =>
  path.endsWith('.png')
    ? `data:image/png;base64,${readFileSync(path).toString('base64')}`
    : `data:image/svg+xml;utf8,${encodeURIComponent(readFileSync(path, 'utf8'))}`;

/** The first real paragraph of the logo research ("Direction: …" when present), for the card above the concepts. */
const researchSummary = (md: string): string | null => {
  const dir = md.match(/^\s*(?:\*\*)?Direction(?:\*\*)?\s*[:—-]\s*(.+)$/im)?.[1];
  if (dir) return dir.trim().slice(0, 400);
  const para = md
    .split(/\n\s*\n/)
    .map((x) => x.trim())
    .find((x) => x && !x.startsWith('#'));
  return para ? para.replace(/\s+/g, ' ').slice(0, 400) : null;
};

export function namingRouters(
  engine: Engine,
  pipeline: Pick<Pipeline, 'advance' | 'rerun' | 'redo'>,
  /** Name checks' network, and (tests) the image resizer for the brand kit. */
  deps: CheckDeps & { resizer?: Resizer } = {},
  /** A chat's working folder (Ask Rivet names a new app there before it exists). */
  chatDir: (chatId: string) => string = (id) => {
    throw new Error(`No folder for chat ${id}`);
  },
) {
  const { store, sessions } = engine;
  /** Apps whose checks run now (in this process). */
  const checking = new Set<string>();
  /** True while the logo step's session (Design › brand:logos) is live. */
  const logoStepLive = (appId: string): boolean => {
    const st = store.getSetting<Record<string, { steps?: Record<string, string> }>>(`app.${appId}.pipeline`, {});
    const sid = st?.P4?.steps?.['brand:logos'];
    const s = sid ? store.session(sid) : null;
    return !!s && LIVE.includes(s.state);
  };
  const appOf = (appId: string) => {
    const a = store.apps().find((x) => x.id === appId);
    if (!a) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
    return a;
  };
  const shortlistKey = (id: string) => `app.${id}.brand.shortlist`;
  const runChecks = (app: { id: string; name: string; path: string }) => {
    if (checking.has(app.id)) return false;
    checking.add(app.id);
    void runNameChecks(app.path, deps)
      .then((r) =>
        store.notify({
          appId: app.id,
          source: 'Rivet',
          text: `${app.name}: name checks done. ${r.summary}.`,
          link: `/apps/${app.id}/marketing`,
        }),
      )
      .catch(() => undefined)
      .finally(() => checking.delete(app.id));
    return true;
  };

  return {
    naming: t.router({
      /** Ranked candidates with their checks, palettes and icon brief, plus your shortlist and pick. */
      view: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
        const app = appOf(input.appId);
        const live = store.sessions({ appId: app.id, states: LIVE, limit: 50 }).find((s) => s.role === 'brand-namer');
        return {
          ...namesView(app.path),
          appName: app.name,
          picked: store.getSetting<string | null>(`app.${app.id}.brandName`, null),
          shortlist: store.getSetting<string[]>(shortlistKey(app.id), []),
          naming: store.getSetting<boolean>(`app.${app.id}.naming`, true) !== false,
          checking: checking.has(app.id),
          agent: live ? { id: live.id, state: live.state, task: live.task } : null,
        };
      }),
      /** Runs the zero-token checks again now (results younger than 24 h are reused). */
      check: t.procedure.input(z.object({ appId: z.string() })).mutation(({ input }) => {
        const app = appOf(input.appId);
        if (!readNames(app.path)?.candidates.length)
          throw new TRPCError({ code: 'BAD_REQUEST', message: `No candidates yet: ${NAMES_JSON} is missing` });
        return { started: runChecks(app) };
      }),
      shortlist: t.procedure
        .input(z.object({ appId: z.string(), name: z.string().min(1).max(60), on: z.boolean() }))
        .mutation(({ input }) => {
          const app = appOf(input.appId);
          const list = store.getSetting<string[]>(shortlistKey(app.id), []).filter((n) => norm(n) !== norm(input.name));
          if (input.on) list.push(input.name);
          store.setSetting(shortlistKey(app.id), list);
          return list;
        }),
      /**
       * Picks the app's name: app.<id>.brandName, the intake's `name:` and title, and the app's display name. The
       * listing and ASO drafts in P7 use it.
       */
      pick: t.procedure
        .input(z.object({ appId: z.string(), name: z.string().trim().min(1).max(30) }))
        .mutation(({ input }) => {
          const app = appOf(input.appId);
          const doc = readNames(app.path);
          const cand = doc?.candidates.find((c) => norm(c.name) === norm(input.name));
          if (!cand)
            throw new TRPCError({ code: 'BAD_REQUEST', message: `${input.name} is not one of the candidates` });
          const prev = app.name;
          store.setSetting(`app.${app.id}.brandName`, cand.name);
          const intake = writeIntakeName(app.path, cand.name, prev);
          store.renameApp(app.id, cand.name);
          // The logo step waits for this pick (nameWaits): close its Needs-you item and let it start.
          const nameNeed = store.getSetting<string | null>(`app.${app.id}.nameNeed`, null);
          if (nameNeed) {
            store.resolveNeed(nameNeed, `Name picked: ${cand.name}`);
            store.setSetting(`app.${app.id}.nameNeed`, null);
          }
          // Picked after the logo (or the design) was drawn with the old name: redo the logo, then the design
          // system and the screens, and remove what was made from the old name.
          if (prev !== cand.name)
            void pipeline
              .redo(
                app.id,
                'brand:logos',
                `The app is now called ${cand.name} (it was ${prev}): draw new logo concepts for ${cand.name}.`,
              )
              .then((redone) => {
                if (redone)
                  store.notify({
                    appId: app.id,
                    source: 'Rivet',
                    text: `${cand.name}: the name changed, so the old logo, brand kit and screens were removed. New logo concepts are being drawn; design follows once you approve one.`,
                    link: `/apps/${app.id}/design`,
                  });
              })
              .catch((e) =>
                store.notify({
                  appId: app.id,
                  source: 'Rivet',
                  text: `${cand.name}: couldn't redraw the logo for the new name: ${(e as Error).message}`,
                  link: `/apps/${app.id}/design`,
                }),
              );
          setTimeout(() => pipeline.advance(app.id), 0);
          store.notify({
            appId: app.id,
            source: 'Rivet',
            text: `${prev} is now ${cand.name}. The intake${intake ? '' : ' (not found)'} and the app name are updated; the store listing drafts use it.`,
            link: `/apps/${app.id}/marketing`,
          });
          return { name: cand.name, prev, intake };
        }),
      /** The logo concepts (docs/10-marketing/logos.json) as image data URLs (PNG from Pencil; SVG from older runs), and the one picked. */
      logos: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
        const app = appOf(input.appId);
        const p = join(app.path, LOGOS_JSON);
        const drawing = logoStepLive(app.id);
        const by = madeBy(store, app.id, 'P4', 'brand:logos').at(-1) ?? null;
        if (!existsSync(p)) {
          // Still drawing: show each concept as soon as Pencil has exported it.
          const dir = join(app.path, 'docs', '10-marketing', 'logos');
          const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^[a-z0-9-]+\.png$/.test(f)) : [];
          return {
            drawing,
            // The logo step ran but its concepts are gone (and none is approved): offer to draw them again.
            missing:
              !drawing &&
              !files.length &&
              !store.getSetting<string | null>(`app.${app.id}.logo`, null) &&
              !!store.getSetting<Record<string, { steps?: Record<string, string> }>>(`app.${app.id}.pipeline`, {})?.P4
                ?.steps?.['brand:logos'],
            madeBy: by,
            research: null as string | null,
            picked: null,
            logos: files.map((f) => ({
              file: `docs/10-marketing/logos/${f}`,
              concept: f.replace(/\.png$/, '').replace(/-/g, ' '),
              colors: [] as string[],
              src: logoSrc(join(dir, f)) as string | null,
            })),
          };
        }
        let doc: { logos?: { file?: string; concept?: string; colors?: string[] }[] } = {};
        try {
          doc = JSON.parse(readFileSync(p, 'utf8'));
        } catch {
          return { drawing, missing: false, madeBy: by, research: null as string | null, logos: [], picked: null };
        }
        const ok = logosProblems(app.path).length === 0;
        const research = join(app.path, LOGO_RESEARCH);
        return {
          drawing,
          missing: false,
          madeBy: by,
          // The direction the designer chose from its research (first paragraph of logo-research.md).
          research: existsSync(research) ? researchSummary(readFileSync(research, 'utf8')) : null,
          picked: store.getSetting<string | null>(`app.${app.id}.logo`, null),
          logos: (doc.logos ?? [])
            .filter((l) => typeof l.file === 'string' && LOGO_FILE.test(l.file))
            .map((l) => ({
              file: l.file as string,
              concept: l.concept ?? '',
              colors: l.colors ?? [],
              // Only shown when every logo passed its check (rendered as an <img>, never inline).
              src:
                ok && existsSync(join(app.path, l.file as string)) ? logoSrc(join(app.path, l.file as string)) : null,
            })),
        };
      }),
      /** Picks a logo: copies it to docs/10-marketing/logo.png (.svg for older runs), records it, lets design start. */
      pickLogo: t.procedure
        .input(z.object({ appId: z.string(), file: z.string().regex(LOGO_FILE) }))
        .mutation(({ input }) => {
          const app = appOf(input.appId);
          if (logosProblems(app.path).length)
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'The logo concepts failed their check' });
          const src = join(app.path, input.file);
          if (!existsSync(src)) throw new TRPCError({ code: 'NOT_FOUND', message: 'No such logo' });
          const before = store.getSetting<string | null>(`app.${app.id}.logo`, null);
          const ext = input.file.endsWith('.png') ? 'png' : 'svg';
          writeFileSync(join(app.path, 'docs', '10-marketing', `logo.${ext}`), readFileSync(src));
          store.setSetting(`app.${app.id}.logo`, input.file);
          const need = store.getSetting<string | null>(`app.${app.id}.brandNeed`, null);
          if (need) {
            store.resolveNeed(need, `Logo picked: ${input.file.split('/').pop()}`);
            store.setSetting(`app.${app.id}.brandNeed`, null);
          }
          // A different logo after design started: redraw the design system, assets and screens with it.
          if (before && before !== input.file)
            void pipeline
              .redo(
                app.id,
                'design-system',
                `The owner picked a different logo (${input.file.split('/').pop()}): redraw the design system, the app assets and every screen with it.`,
              )
              .then((redone) => {
                if (redone)
                  store.notify({
                    appId: app.id,
                    source: 'Rivet',
                    text: `${app.name}: a different logo was picked, so the old design system and screens were removed and are being drawn again with it.`,
                    link: `/apps/${app.id}/design`,
                  });
              })
              .catch(() => undefined);
          else setTimeout(() => pipeline.advance(app.id), 0);
          // Every size and format the stores, phones and web need, in docs/10-marketing/brand (Assets tab).
          if (ext === 'png')
            void writeBrandKit(app.path, readFileSync(src), {
              appName: app.name,
              logoFile: input.file,
              resizer: deps.resizer,
            }).then(
              (files) =>
                store.notify({
                  appId: app.id,
                  source: 'Rivet',
                  text: `${app.name}: the brand kit is ready: ${files.length} logo files for iOS, Android, Google Play and the web in ${BRAND_DIR}.`,
                  link: `/apps/${app.id}/assets`,
                }),
              (e) =>
                store.notify({
                  appId: app.id,
                  source: 'Rivet',
                  text: `${app.name}: couldn't make the brand kit: ${(e as Error).message}`,
                  link: `/apps/${app.id}/assets`,
                }),
            );
          return { picked: input.file };
        }),
      /**
       * Rejects the logo concepts: clears them and the pick, and draws them again in Pencil with your note (the logo
       * step re-runs; design waits for a new approval).
       */
      rejectLogos: t.procedure
        .input(z.object({ appId: z.string(), note: z.string().max(2000).nullable() }))
        .mutation(({ input }) => {
          const app = appOf(input.appId);
          if (logoStepLive(app.id))
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'The logos are still being drawn' });
          const note = input.note?.trim();
          const why = note
            ? `The owner rejected the last logo concepts: "${note}". Draw 4 new ones that answer this.`
            : 'The owner rejected the last logo concepts. Draw 4 new, clearly different ones.';
          // Re-run first: when it is refused (a later design step is running), nothing is deleted and the approved
          // logo stays approved. The new session starts on a later tick, after the old concepts are gone.
          try {
            pipeline.rerun(app.id, 'P4', 'brand:logos', why);
          } catch (e) {
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: (e as Error).message });
          }
          rmSync(join(app.path, 'docs', '10-marketing', 'logos'), { recursive: true, force: true });
          rmSync(join(app.path, LOGOS_JSON), { force: true });
          store.setSetting(`app.${app.id}.logo`, null);
          return { redrawing: true };
        }),
      /** "Generate more like this": one brand-namer session adds 5 candidates in the spirit of a name. */
      more: t.procedure
        .input(z.object({ appId: z.string(), like: z.string().min(1).max(60), note: z.string().max(1000).nullable() }))
        .mutation(({ input }) => {
          const app = appOf(input.appId);
          const doc = readNames(app.path);
          if (!doc) throw new TRPCError({ code: 'BAD_REQUEST', message: `${NAMES_JSON} is missing` });
          if (store.sessions({ appId: app.id, states: LIVE, limit: 50 }).some((s) => s.role === 'brand-namer'))
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'The brand namer is already working on names' });
          const batch = Math.max(1, ...doc.candidates.map((c) => c.batch)) + 1;
          try {
            const { session } = sessions.start({
              appId: app.id,
              role: 'brand-namer',
              task: `P3 Names · more like ${input.like}`,
              cwd: app.path,
              prompt: moreNamesPrompt(app.name, input.like, input.note?.trim() || null, batch),
            });
            return { session: session.id, batch };
          } catch (e) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
          }
        }),
      /**
       * Ask Rivet's suggest_names: one brand-namer session. For an app: the full task when it has no names yet,
       * otherwise 5 more in the spirit of the top one (with your note). For a chat (no app yet): names from the brief,
       * written into the chat's folder.
       */
      generate: t.procedure
        .input(
          z.object({
            appId: z.string().nullable(),
            chatId: z.string().nullable(),
            note: z.string().max(1000).nullable(),
            brief: z
              .object({
                name: z.string().optional(),
                idea: z.string().optional(),
                audience: z.string().optional(),
                mustHave: z.array(z.string()).optional(),
                money: z.string().optional(),
              })
              .nullable()
              .default(null),
          }),
        )
        .mutation(({ input }) => {
          const live = store.sessions({ appId: input.appId ?? undefined, states: LIVE, limit: 100 });
          const cwd = input.appId ? appOf(input.appId).path : input.chatId ? chatDir(input.chatId) : null;
          if (!cwd) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Name an app or a chat' });
          if (live.some((x) => x.role === 'brand-namer' && x.cwd === cwd))
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'The brand namer is already working on names' });
          let prompt: string;
          let task: string;
          if (input.appId) {
            const app = appOf(input.appId);
            const doc = readNames(app.path);
            const top = doc?.candidates.length ? namesView(app.path).ranked[0]?.candidate.name : null;
            if (top && doc) {
              const batch = Math.max(1, ...doc.candidates.map((c) => c.batch)) + 1;
              prompt = moreNamesPrompt(app.name, top, input.note?.trim() || null, batch);
              task = `Names · more like ${top}`;
            } else {
              prompt = `${namesPrompt(app.name)}${input.note?.trim() ? `\n\nThe owner's note: ${input.note.trim()}` : ''}\nWhen done, reply with a three-line summary.`;
              task = 'Names · name and brand ideas';
            }
          } else {
            prompt = briefNamesPrompt(input.brief ?? {}, input.note?.trim() || null);
            task = 'Names · for the new app brief';
          }
          try {
            const { session } = sessions.start({ appId: input.appId, role: 'brand-namer', task, cwd, prompt });
            return { session: session.id, cwd };
          } catch (e) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
          }
        }),
      /** Turns the naming steps off (skip) or on for this app; the pipeline moves on without them. */
      setNaming: t.procedure.input(z.object({ appId: z.string(), on: z.boolean() })).mutation(({ input }) => {
        const app = appOf(input.appId);
        store.setSetting(`app.${app.id}.naming`, input.on);
        try {
          pipeline.advance(app.id);
        } catch {
          /* the next tick moves it */
        }
        return input.on;
      }),
    }),
  };
}

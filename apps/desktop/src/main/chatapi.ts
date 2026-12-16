/**
 * Ask Rivet (screens 13 "Chat to start" and 17 "Change all apps", the Ctrl/Cmd+J panel): the chat router and
 * Rivet's brain. Rivet is a Shipwright session (role `rivet`, routed like any other: planning-tier model, logged,
 * limit-aware, resumable) working in the chat's folder, with the Shipwright control MCP server (./controlbridge,
 * ./control). Your messages go to the same CLI session (sessions.send resumes it); its text lines become Rivet's
 * replies, its tool calls the live status line. Proposals run only from chat.confirm (a button you click).
 */
import { on } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type AppStack, rolesForStack } from '@shipwright/library';
import { MODELS } from '@shipwright/router';
import { NoCapacityError } from '@shipwright/sessions';
import type { SessionRow } from '@shipwright/shared';
import { TRPCError } from '@trpc/server';
import { BrowserWindow, dialog } from 'electron';
import { z } from 'zod';
import {
  ATTACH_EXTENSIONS,
  type Chat,
  type ChatScope,
  ChatStore,
  fileDestinations,
  fileKind,
  type Part,
  scopeApp,
} from './chat';
import {
  applyProposal,
  type ControlApi,
  type ControlDeps,
  globalDefaults,
  previewChangeSet,
  runTool,
  toolList,
  undoProposal,
} from './control';
import { startControlBridge } from './controlbridge';
import { type Engine, SHIPWRIGHT_HOME } from './engine';
import type { Pipeline } from './pipeline';
import { t } from './trpc';

const LIVE = ['queued', 'starting', 'running', 'pausing'];

/** Rivet's standing instructions (its role prompt). */
export const RIVET_INSTRUCTIONS = `You are Rivet, the guide inside Shipwright, an app factory where agent crews build mobile apps through gated phases (P0 Intake, P1 Discovery, P2 Research G2, P3 Plan G3, P4 Design G4, P5 Build G5, P6 Release G6, P7 Store G7).

You talk with the person who runs Shipwright. You see and steer the whole app only through the "shipwright" MCP tools.

Rules:
- Answer from live data: call read_status, read_app, list_sessions, read_session, read_needs, read_accounts, read_providers, read_routing, read_crew, read_devices, read_store_precheck, read_app_names, list_docs, read_doc, read_settings, read_doctor, read_cache, read_requirements, read_app_readiness, read_app_instructions, read_app_analytics or read_admin_config before you state a fact. Never guess a number, a state or a name.
- Action tools only propose: they put a button in the chat and return a proposal id. Nothing changes until the person clicks it. Never say a change is done until a later message tells you it was applied. Pausing a session or an app (run_app pause), putting an app on hold, and relaying the person's instruction to an app's agents (instruct_app, stop_instruction) are the only actions that run at once.
- Instructions for an app: when the person tells you how the app's agents should work ("use Riverpod", "skip the onboarding", "don't touch the logo"), call instruct_app with their words, made clear, and say it is sent and applies to every later step. If they only ask a question, answer it; don't instruct.
- Steering an app: run_app (pause, stop, resume, restart everything for the app), rerun_step (regenerate one step with a note), start_pipeline, decide_gate, message_session, edit_doc (read_doc first, send the whole new text). Say what is running before you stop or restart anything.
- Before Build: read_app_readiness lists the decisions (the backend stack first), the keys and the accounts Build waits for. Offer answer_decision for a decision. Never ask for a key, token or password in this chat: point to Workspace › Keys and secrets (/apps/<id>/workspace?view=keys), where each key says how to get it.
- Attached files are in ./files of your working folder. Read them with the Read tool before you summarise them. For an image of a brand, give its main colours as hex in draft_intake (brand, brandFrom).
- Naming: when the person asks for an app name ("generate the application name", "what should we call it"), call suggest_names (with the app, or with no app for a new-app brief). If it starts the brand namer, say so and call it again when they ask or a few minutes later; it shows ranked name cards with a Pick button each. Never rename anything yourself.
- A new app: read the files, say in two or three sentences what you understood, call draft_intake with what you know, offer ask_choices for stack, backend and platforms (and state for Flutter) with your recommendation selected, then propose_plan once they agree. Mention which phases you would skip or keep light and why.
- A change to one app that is already planned, designed or built (an instruction like "use the Stripe SDK instead of in-app purchase", "add this feature", "this looks bad", "use this payment method"): read_app, then propose_app_change with the request in full and the modules it touches. It updates the plan documents in place and amends only those modules; never propose a restart or rerun_step of whole phases for this. read_app_changes and revert_app_change undo one.
- A change across apps: read_status, then read_app for each app it touches, then propose_change_set with what changes per app, the roles that do it, the phase to re-run, a note for the agents and any global defaults. Say that nothing runs until they apply it.
- Guided stops at every gate. Autopilot approves G2–G5 only when tests are green, the review passed, nothing blocks in Needs you and the budget is under 80%; it always stops for keys, accounts, budget at 80% or more, the G6 send and the G7 submission. Use set_mode.
- Write short, plain sentences. No emojis, no headings, no tables in text (the chat draws cards for plans and change sets).`;

function describeScope(chat: Chat, appName: (id: string) => string | undefined): string {
  if (chat.scope === 'new') return 'Scope: a new app (not created yet).';
  if (chat.scope === 'all') return 'Scope: all apps.';
  const id = scopeApp(chat.scope)!;
  return `Scope: the app ${appName(id) ?? id} (${id}) only.`;
}

export interface ChatContext {
  route?: string;
  appId?: string | null;
  sessionId?: string | null;
  step?: string | null;
  doc?: string | null;
}

export function chatRouters(engine: Engine, pipeline: Pipeline, getApi: () => ControlApi) {
  const { store, sessions, router } = engine;
  const chats = new ChatStore(store, join(SHIPWRIGHT_HOME, 'chats'));
  const teamOf = (role: string) => {
    try {
      return router.role(role).team;
    } catch {
      return 'rivet';
    }
  };
  const deps = (): ControlDeps => ({
    store,
    chats,
    api: getApi(),
    estimate: (role) => {
      try {
        return pipeline.estimate(role);
      } catch {
        return { usd: 0, freshTokens: 0 };
      }
    },
    autopilot: (appId) => pipeline.autopilot(appId),
    woken: (stack, discovery) => rolesForStack(stack as AppStack, { discovery }).woken,
    teamOf,
  });
  const appName = (id: string) => store.apps().find((a) => a.id === id)?.name;

  /** The chat a Rivet session (or a handoff of it) belongs to. */
  const chatOf = (sessionId: string): Chat | undefined => {
    let cur: SessionRow | undefined = store.session(sessionId);
    for (let i = 0; cur && i < 10; i++) {
      const c = chats.bySession(cur.id);
      if (c) {
        if (c.sessionId !== sessionId && sessionId) chats.update(c.id, { sessionId });
        return c;
      }
      cur = cur.parentId ? store.session(cur.parentId) : undefined;
    }
    return undefined;
  };

  // The control server: every tool call from a Rivet session runs here, scoped to its chat.
  void startControlBridge({
    dir: join(SHIPWRIGHT_HOME, 'mcp'),
    list: toolList,
    run: (name, args, sessionId) => runTool(deps(), name, args, { chatId: chatOf(sessionId)?.id ?? null }),
  }).catch(() => {
    /* without the bridge Rivet answers without tools; the chat says so when a tool fails */
  });

  // Rivet's text becomes its reply; its tool calls the live status line.
  const statusFor = (line: string): string => {
    const tool = /^mcp__shipwright__(\w+)/.exec(line)?.[1] ?? /^shipwright:(\w+)/.exec(line)?.[1];
    if (tool === 'draft_intake') return 'Rivet is drafting 00-intake.md from your answers…';
    if (tool === 'propose_plan') return 'Rivet is working out the plan…';
    if (tool === 'propose_change_set') return 'Rivet is putting the change set together…';
    if (tool === 'propose_app_change') return 'Rivet is preparing the change…';
    if (tool?.startsWith('read_') || tool?.startsWith('list_') || tool === 'find_skill')
      return `Rivet is looking at ${tool.replace(/^(read|list)_/, '').replace(/_/g, ' ')}…`;
    if (tool) return 'Rivet is preparing a button for you…';
    const file = /^Read\s+(.+)$/.exec(line)?.[1];
    if (file) return `Rivet is reading ${file.split('/').pop()}…`;
    return 'Rivet is thinking…';
  };
  // Which session wrote each Rivet reply (and the model the router preferred then): the line under a reply says
  // the model and account that generated it, and "fallback from …" when the router fell back.
  const turnsKey = (chatId: string) => `chat.${chatId}.turns`;
  const preferredModel = () => {
    try {
      return router.role('rivet').models[0] ?? null;
    } catch {
      return null;
    }
  };
  const noteTurn = (chatId: string, messageId: string, sessionId: string) => {
    const cur = store.getSetting<Record<string, { s: string; p: string | null }> | null>(turnsKey(chatId), null) ?? {};
    if (cur[messageId]?.s === sessionId) return;
    store.setSetting(turnsKey(chatId), { ...cur, [messageId]: { s: sessionId, p: preferredModel() } });
  };
  const labelOf = (m: string) => MODELS.find((x) => x.id === m)?.label ?? m;
  const accountOf = (id: string) => store.account(id)?.label ?? id;
  const turnsOf = (chatId: string) => {
    const map = store.getSetting<Record<string, { s: string; p: string | null }> | null>(turnsKey(chatId), null) ?? {};
    const out: Record<string, { model: string; account: string; fallbackFrom: string | null }> = {};
    for (const [messageId, t] of Object.entries(map)) {
      const s = store.session(t.s);
      if (!s) continue;
      const parent = s.lineage === 'handoff' && s.parentId ? store.session(s.parentId) : undefined;
      out[messageId] = {
        model: labelOf(s.model),
        account: accountOf(s.accountId),
        fallbackFrom: parent
          ? `${labelOf(parent.model)} · ${accountOf(parent.accountId)}`
          : t.p && t.p !== s.model
            ? labelOf(t.p)
            : null,
      };
    }
    return out;
  };
  /** Rivet sessions you stopped from the chat: their exit is not reported as an error. */
  const stoppedByYou = new Set<string>();

  sessions.on('line', (e: { sessionId: string; kind: string; text: string }) => {
    const row = store.session(e.sessionId);
    if (row?.role !== 'rivet') return;
    const chat = chatOf(e.sessionId);
    if (!chat) return;
    if (e.kind === 'text') {
      const msg = chats.reply(chat.id, { text: e.text });
      noteTurn(chat.id, msg.id, e.sessionId);
      chats.update(chat.id, { status: 'Rivet is thinking…' });
    } else if (e.kind === 'tool') chats.update(chat.id, { status: statusFor(e.text) });
    else if (e.kind === 'error' && !stoppedByYou.has(e.sessionId))
      chats.update(chat.id, { status: `Rivet stopped: ${e.text.slice(0, 160)}` });
  });
  sessions.on('change', (s: SessionRow | undefined) => {
    if (s?.role !== 'rivet' || LIVE.includes(s.state)) return;
    const chat = chatOf(s.id);
    if (chat?.status && !chat.status.startsWith('Rivet stopped')) chats.update(chat.id, { status: null });
  });

  const mustChat = (id: string) => {
    const c = chats.get(id);
    if (!c) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown chat' });
    return c;
  };

  const modelLabel = () => {
    const m = router.role('rivet').models[0] ?? 'opus';
    return MODELS.find((x) => x.id === m)?.label ?? m;
  };

  /** What Rivet gets with your message: scope, page context, new files, then the message. */
  const promptFor = (chat: Chat, text: string, files: Extract<Part, { type: 'attachment' }>[], ctx?: ChatContext) => {
    const lines = [describeScope(chat, appName)];
    if (chat.scope === 'new') lines.push(`Mode chosen so far: ${chat.mode}.`);
    if (ctx?.route) {
      const bits = [`page ${ctx.route}`];
      if (ctx.appId) bits.push(`app ${appName(ctx.appId) ?? ctx.appId} (${ctx.appId})`);
      if (ctx.sessionId) bits.push(`session ${ctx.sessionId}`);
      if (ctx.step) bits.push(`step ${ctx.step}`);
      if (ctx.doc) bits.push(`document ${ctx.doc}`);
      lines.push(`They are looking at: ${bits.join(', ')}.`);
    }
    const defaults = globalDefaults(store);
    if (Object.keys(defaults).length)
      lines.push(
        `Team defaults: ${Object.entries(defaults)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(', ')}.`,
      );
    if (files.length)
      lines.push(
        `New files in ./files: ${files.map((f) => `${f.name} (${f.kind}, goes to ${fileDestinations(f.name).join(' and ')})`).join('; ')}.`,
      );
    const picks = chats
      .messages(chat.id)
      .flatMap((m) => m.parts)
      .filter((p): p is Extract<Part, { type: 'choices' }> => p.type === 'choices')
      .flatMap((p) => p.rows.map((r) => `${r.label}: ${r.selected ?? 'none'}`));
    if (picks.length) lines.push(`Chips selected: ${picks.join(', ')}.`);
    return `${lines.join('\n')}\n\nThe person says:\n${text}`;
  };

  /** Sends your message to Rivet: starts its session the first time, then continues the same CLI session. */
  const toRivet = (chat: Chat, prompt: string) => {
    const s = chat.sessionId ? store.session(chat.sessionId) : undefined;
    if (s) stoppedByYou.delete(s.id);
    chats.update(chat.id, { status: 'Rivet is reading your message…' });
    try {
      if (s && s.state !== 'failed') {
        sessions.send(s.id, prompt);
        return;
      }
      const r = sessions.start({
        appId: scopeApp(chat.scope),
        role: 'rivet',
        task: `Ask Rivet · ${chat.title}`.slice(0, 120),
        cwd: chats.folder(chat.id),
        prompt,
        agentInstructions: RIVET_INSTRUCTIONS,
        // Rivet reads (its chat folder) and calls Shipwright's tools; it never edits files or runs commands.
        overrides: { permissionMode: 'dontAsk', allowedTools: ['Read', 'Glob', 'Grep', 'mcp__shipwright'] },
      });
      chats.update(chat.id, { sessionId: r.session.id });
    } catch (e) {
      const msg = e instanceof NoCapacityError ? e.message : (e as Error).message;
      chats.update(chat.id, { status: null });
      chats.add(chat.id, 'rivet', `I can't answer right now: ${msg}. Check Settings › Accounts, then send again.`);
    }
  };

  const Scope = z.string().regex(/^(new|all|app:[\w-]+)$/) as z.ZodType<ChatScope>;
  const Context = z
    .object({
      route: z.string().max(400).optional(),
      appId: z.string().nullable().optional(),
      sessionId: z.string().nullable().optional(),
      step: z.string().max(200).nullable().optional(),
      doc: z.string().max(400).nullable().optional(),
    })
    .optional();

  /**
   * A status line that follows a change request shows where the change is now (the line was written when it
   * started): documents being updated, done, failed or undone, instead of spinning forever.
   */
  const liveStatus = <M extends { parts: Part[] }>(m: M, chatApp: string | null): M => {
    // Lines written before the link existed: a running line of this chat's app, matched by its text.
    const linkOf = (i: { text: string; state: string; change?: { appId: string; id: string } }) => {
      if (i.change || i.state !== 'running' || !chatApp) return i.change;
      const what =
        i.text
          .slice(i.text.indexOf(':') + 1)
          .split(' · told')[0]
          ?.trim() ?? '';
      const c = store
        .getSetting<{ id: string; result: string[] }[]>(`app.${chatApp}.changes`, [])
        .find((x) => what && x.result.includes(what));
      return c ? { appId: chatApp, id: c.id } : undefined;
    };
    if (!m.parts.some((p) => p.type === 'status' && p.items.some((i) => linkOf(i)))) return m;
    return {
      ...m,
      parts: m.parts.map((p) =>
        p.type !== 'status'
          ? p
          : {
              ...p,
              items: p.items.map((i) => {
                const link = linkOf(i);
                if (!link) return i;
                const c = store
                  .getSetting<{ id: string; status: string; result: string[] }[]>(`app.${link.appId}.changes`, [])
                  .find((x) => x.id === link.id);
                if (!c) return i;
                const name = i.text.split(':')[0];
                const last = c.result.at(-1) ?? '';
                if (c.status === 'docs') return { ...i, state: 'running' as const, text: `${name}: ${last}` };
                if (c.status === 'failed') return { ...i, state: 'failed' as const, text: `${name}: ${last}` };
                if (c.status === 'reverted') return { ...i, state: 'done' as const, text: `${name}: change undone` };
                return { ...i, state: 'done' as const, text: `${name}: ${last || 'change applied'}` };
              }),
            },
      ),
    };
  };
  const statusMessage = (chatId: string, items: Extract<Part, { type: 'status' }>['items']) =>
    chats.add(chatId, 'rivet', '', [{ type: 'status', items }]);

  return {
    chat: t.router({
      list: t.procedure.query(() =>
        chats.list(60).map((c) => ({
          id: c.id,
          title: c.title,
          scope: c.scope,
          appId: c.appId,
          appName: c.appId ? (appName(c.appId) ?? null) : null,
          /** Apps in the chat's latest change set (all-apps chats). */
          apps:
            (
              chats
                .proposals(c.id)
                .filter((p) => p.kind === 'change_set')
                .at(-1)?.payload as { input?: { rows?: unknown[] } } | undefined
            )?.input?.rows?.length ?? 0,
          updatedAt: c.updatedAt,
        })),
      ),
      get: t.procedure.input(z.object({ id: z.string() })).query(({ input }) => {
        const chat = mustChat(input.id);
        const files = chats.attachments(chat.id).map((f) => ({ ...f, to: fileDestinations(f.name) }));
        const live = chat.sessionId ? store.session(chat.sessionId) : undefined;
        return {
          chat,
          appName: chat.appId ? (appName(chat.appId) ?? null) : null,
          appMode: chat.appId ? store.getSetting<'guided' | 'autopilot'>(`app.${chat.appId}.mode`, 'guided') : null,
          messages: chats.messages(chat.id).map((m) => liveStatus(m, chat.appId ?? null)),
          proposals: Object.fromEntries(
            chats
              .proposals(chat.id)
              .map((p) => [
                p.id,
                { kind: p.kind, status: p.status, result: p.result, payload: p.payload, appliedAt: p.appliedAt },
              ]),
          ),
          files,
          busy: !!live && LIVE.includes(live.state),
          session: live ? { id: live.id, state: live.state, model: live.model } : null,
          /** Per Rivet reply: the model and account that generated it, and what the router fell back from. */
          turns: turnsOf(chat.id),
          defaults: globalDefaults(store),
          alsoNewApps: store.getSetting<boolean>('defaults.applyToNewApps', true),
        };
      }),
      /** Rivet's routed model, as the composer's model chip shows it. */
      model: t.procedure.query(() => ({ label: modelLabel(), role: router.role('rivet').label })),
      create: t.procedure
        .input(z.object({ scope: Scope, title: z.string().max(80).optional() }))
        .mutation(({ input }) => chats.create({ scope: input.scope, title: input.title })),
      /** Deletes a chat (its folder too); a Rivet session still answering in it is stopped first. */
      remove: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
        const chat = chats.get(input.id);
        const s = chat?.sessionId ? store.session(chat.sessionId) : undefined;
        if (s && LIVE.includes(s.state)) {
          stoppedByYou.add(s.id);
          sessions.stop(s.id);
        }
        store.setSetting(turnsKey(input.id), null);
        chats.remove(input.id);
      }),
      /** Stop while Rivet is answering: ends its turn now; your next message resumes the same session. */
      stop: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
        const chat = mustChat(input.id);
        const s = chat.sessionId ? store.session(chat.sessionId) : undefined;
        const live = !!s && LIVE.includes(s.state);
        if (s && live) {
          stoppedByYou.add(s.id);
          sessions.stop(s.id);
        }
        chats.update(chat.id, { status: null });
        return { stopped: live };
      }),
      rename: t.procedure
        .input(z.object({ id: z.string(), title: z.string().min(1).max(80) }))
        .mutation(({ input }) => chats.update(input.id, { title: input.title })),
      setScope: t.procedure
        .input(z.object({ id: z.string(), scope: Scope }))
        .mutation(({ input }) => chats.update(input.id, { scope: input.scope })),
      /** The mode toggle in the chat header: a chat's app gets it at once (you clicked it). */
      setMode: t.procedure
        .input(z.object({ id: z.string(), mode: z.enum(['guided', 'autopilot']) }))
        .mutation(({ input }) => {
          const chat = chats.update(input.id, { mode: input.mode });
          if (chat?.appId) {
            store.setSetting(`app.${chat.appId}.mode`, input.mode);
            if (input.mode === 'autopilot') pipeline.autopilot(chat.appId);
          }
          return chat;
        }),
      /** Attach docs: a file dialog (or the paths given) → copies into the chat folder. Sent with your next message. */
      attach: t.procedure
        .input(z.object({ chatId: z.string(), paths: z.array(z.string()).max(20).optional() }))
        .mutation(async ({ input }) => {
          mustChat(input.chatId);
          let paths = input.paths;
          if (!paths) {
            const win = BrowserWindow.getFocusedWindow();
            const opts: Electron.OpenDialogOptions = {
              properties: ['openFile', 'multiSelections'],
              filters: [{ name: 'Docs, sheets and images', extensions: ATTACH_EXTENSIONS }],
            };
            const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
            if (r.canceled) return [];
            paths = r.filePaths;
          }
          return chats.attach(input.chatId, paths);
        }),
      /** An attached image as a data URL (thumbnails and the brand swatches). */
      image: t.procedure.input(z.object({ chatId: z.string(), name: z.string() })).query(({ input }) => {
        const f = chats.attachments(input.chatId).find((x) => x.name === input.name);
        if (f?.kind !== 'image' || !existsSync(f.file) || statSync(f.file).size > 4_000_000) return null;
        const ext = f.name.split('.').pop()?.toLowerCase();
        const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
        return `data:${mime};base64,${readFileSync(f.file).toString('base64')}`;
      }),
      /** Brand colours read from an attached image in the window (when Rivet has not set them yet). */
      setBrand: t.procedure
        .input(
          z.object({
            chatId: z.string(),
            colors: z.array(z.string().regex(/^#[0-9a-f]{6}$/i)).max(6),
            from: z.string(),
          }),
        )
        .mutation(({ input }) => {
          const c = mustChat(input.chatId);
          if (c.brief.brand?.length) return c.brief;
          return chats.mergeBrief(input.chatId, { brand: input.colors, brandFrom: input.from });
        }),
      send: t.procedure
        .input(
          z.object({
            chatId: z.string(),
            text: z.string().min(1).max(20_000),
            attachments: z.array(z.string()).max(20).default([]),
            context: Context,
          }),
        )
        .mutation(({ input }) => {
          const chat = mustChat(input.chatId);
          const dir = join(chats.folder(chat.id), 'files');
          // Files attached in the composer were copied already; they ride on this message.
          const parts: Extract<Part, { type: 'attachment' }>[] = input.attachments
            .filter((n) => !n.includes('/') && existsSync(join(dir, n)))
            .map((name) => ({
              type: 'attachment',
              name,
              file: join(dir, name),
              kind: fileKind(name),
              size: statSync(join(dir, name)).size,
            }));
          if (chat.title === 'New chat')
            chats.update(chat.id, { title: input.text.replace(/\s+/g, ' ').trim().slice(0, 48) || 'New chat' });
          const msg = chats.add(chat.id, 'user', input.text.trim(), parts);
          toRivet(chats.get(chat.id)!, promptFor(chat, input.text.trim(), parts, input.context));
          return msg;
        }),
      /** A quick-choice chip you clicked. */
      choose: t.procedure
        .input(z.object({ messageId: z.string(), key: z.string(), option: z.string() }))
        .mutation(({ input }) => chats.choose(input.messageId, input.key, input.option)),
      /** Runs a proposal: the only way anything Rivet suggests changes Shipwright. */
      confirm: t.procedure
        .input(
          z.object({
            proposalId: z.string(),
            appIds: z.array(z.string()).optional(),
            alsoNewApps: z.boolean().optional(),
          }),
        )
        .mutation(async ({ input }) => {
          const p = chats.proposal(input.proposalId);
          if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown proposal' });
          try {
            const r = await applyProposal(deps(), input.proposalId, input);
            statusMessage(p.chatId, r.items);
            // Rivet hears what happened, so its next answer starts from it (no new turn is started for this).
            const chat = chats.get(p.chatId);
            if (chat?.sessionId) {
              const s = store.session(chat.sessionId);
              if (s && LIVE.includes(s.state))
                sessions.send(s.id, `Applied ${p.kind}: ${r.items.map((i) => i.text).join('; ')}`, { queue: true });
            }
            return r;
          } catch (e) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
          }
        }),
      undo: t.procedure.input(z.object({ proposalId: z.string() })).mutation(async ({ input }) => {
        const p = chats.proposal(input.proposalId);
        if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown proposal' });
        try {
          const r = await undoProposal(deps(), input.proposalId);
          statusMessage(p.chatId, r.items);
          return r;
        } catch (e) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
        }
      }),
      dismiss: t.procedure
        .input(z.object({ proposalId: z.string() }))
        .mutation(({ input }) => chats.setProposal(input.proposalId, { status: 'dismissed' })),
      preview: t.procedure
        .input(z.object({ proposalId: z.string() }))
        .query(({ input }) => previewChangeSet(deps(), input.proposalId)),
      /** "Also apply to new apps" on a change set's global defaults. */
      setAlsoNewApps: t.procedure
        .input(z.object({ on: z.boolean() }))
        .mutation(({ input }) => store.setSetting('defaults.applyToNewApps', input.on)),
      /** Chat ids as they change (messages, status, proposals). */
      onChange: t.procedure.subscription(async function* (opts) {
        for await (const [id] of on(chats, 'change', { signal: opts.signal })) yield String(id);
      }),
    }),
  };
}

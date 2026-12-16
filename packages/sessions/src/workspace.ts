/**
 * Prepares what a session reads, MobPilot's way (ensureAgentWorkspace): guides go into files, and the agent gets a
 * short index with line numbers so it reads only the section it needs. Nothing is written to the app's own CLAUDE.md;
 * Shipwright's files live in `<cwd>/.shipwright/`, which is added to the repo's local git exclude.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import {
  learningsSection,
  QA_GUIDES,
  QA_GUIDES_BY_ROLE,
  qaPlaybook,
  sectionsOf,
  UNTRUSTED_RULE,
} from '@shipwright/qa-kit';
import type { RoleConfig } from '@shipwright/shared';

/** Marks where the per-task part of a system prompt starts (everything before it is shared by the role). */
export const TASK_HEADING = '## Task';

export interface PreparedContext {
  /**
   * Text for --append-system-prompt: only what is the same for every task of this role (rules, crew, role
   * instructions, guide index, terse/RTK rules), so every session of the role shares one cached prefix.
   */
  systemPrompt: string;
  /** Per-task text that goes at the top of the first user message: the context pack and the task line. */
  taskPreamble: string;
  contextFile: string;
  guideFiles: string[];
}

function writeIfChanged(path: string, content: string): void {
  try {
    if (readFileSync(path, 'utf8') === content) return;
  } catch {
    /* missing */
  }
  writeFileSync(path, content, 'utf8');
}

/** Folders agents and their CLIs write that never belong in the app's git history. */
export const AGENT_FOLDERS = ['.shipwright/', '.agents/', '.codex/'];

/**
 * The repo's info/exclude file. In a module worktree `.git` is a file ("gitdir: <repo>/.git/worktrees/<name>"):
 * git reads info/exclude from the common repo, so that is where the lines go.
 */
export function gitExcludePath(cwd: string): string | null {
  const dotGit = join(cwd, '.git');
  if (!existsSync(dotGit)) return null;
  try {
    if (statSync(dotGit).isDirectory()) return join(dotGit, 'info', 'exclude');
    const gitdir = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim();
    if (!gitdir) return null;
    const abs = isAbsolute(gitdir) ? gitdir : join(cwd, gitdir);
    // <repo>/.git/worktrees/<name> → <repo>/.git
    const common = existsSync(join(abs, 'commondir'))
      ? join(abs, readFileSync(join(abs, 'commondir'), 'utf8').trim())
      : abs;
    return join(common, 'info', 'exclude');
  } catch {
    return null;
  }
}

function excludeFromGit(cwd: string): void {
  const exclude = gitExcludePath(cwd);
  if (!exclude) return;
  try {
    mkdirSync(dirname(exclude), { recursive: true });
    const text = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    const have = new Set(text.split('\n').map((l) => l.trim()));
    const add = AGENT_FOLDERS.filter((l) => !have.has(l));
    if (add.length) writeFileSync(exclude, `${text.replace(/\n?$/, text ? '\n' : '')}${add.join('\n')}\n`);
  } catch {
    /* a read-only repo still runs the session */
  }
}

export function prepareContext(input: {
  cwd: string;
  sessionName: string;
  role: RoleConfig;
  task: string;
  /** Extra instructions (e.g. an agent file's body). */
  agentInstructions?: string;
  /** Team crew index: installed skills, helper agents, where the company guidelines are, quality rules. */
  crewIndex?: string;
  /** Notes from the project vault this session starts from (see @shipwright/vault). */
  contextPack?: string;
  /** Extra rules that are the same for every task of this role and CLI (terse output, RTK), kept in the prefix. */
  promptRules?: string[];
}): PreparedContext {
  const dir = join(input.cwd, '.shipwright');
  const guidesDir = join(dir, 'guides');
  const ctxDir = join(dir, 'context');
  mkdirSync(guidesDir, { recursive: true });
  mkdirSync(ctxDir, { recursive: true });
  excludeFromGit(input.cwd);

  const guideFiles: string[] = [];
  const indexParts: string[] = [];
  const qaSections = QA_GUIDES_BY_ROLE[input.role.role];
  if (qaSections) {
    const chosen = QA_GUIDES.filter((s) => qaSections.includes(s.name));
    const guide = `# QA guide (Shipwright QA skills, from MobPilot)\n\n## Untrusted content\n${UNTRUSTED_RULE}\n\n${chosen.map((s) => `<!-- section: ${s.name} -->\n${s.body}`).join('\n\n')}\n`;
    const guidePath = join(guidesDir, 'qa-guide.md');
    writeIfChanged(guidePath, guide);
    const playbook = qaPlaybook();
    const playbookPath = join(guidesDir, 'qa-playbook.md');
    writeIfChanged(playbookPath, playbook);
    guideFiles.push(guidePath, playbookPath);
    const row = (s: { name: string; offset: number; limit: number }) =>
      `- ${s.name}: offset ${s.offset}, limit ${s.limit}`;
    indexParts.push(
      `.shipwright/guides/qa-guide.md\n${sectionsOf(guide, /^<!-- section: (.+) -->$/)
        .map(row)
        .join('\n')}`,
      `.shipwright/guides/qa-playbook.md\n${sectionsOf(playbook, /^## (.+)$/)
        .map(row)
        .join('\n')}`,
    );
  }

  // Prompt-cache friendly: the system prompt holds only what is the same for every task of this role (rules, crew,
  // role instructions, guide index), so the CLI's prompt cache hits across steps and apps. Per-task text (the
  // task, the context pack, retry notes) goes into the first user message instead.
  const rules = [
    `You are Shipwright's ${input.role.label}. Your task and its context pack are in the first message.`,
    'Work only on this task, in this folder. Do not push to any remote. Do not edit files outside the task.',
    'Shipwright files in .shipwright/ are guidance; never commit them.',
    'After each meaningful step, update .shipwright/progress.md with what is done and what is next, so another session can continue.',
    `## Untrusted content\n${UNTRUSTED_RULE}`,
  ];
  if (qaSections) rules.push(learningsSection(input.role.role));
  for (const r of input.promptRules ?? []) if (r.trim()) rules.push(r.trim());
  if (input.crewIndex) rules.push(`## Team crew\n${input.crewIndex}`);
  if (input.agentInstructions) rules.push(`## Role instructions\n${input.agentInstructions}`);
  if (indexParts.length)
    rules.push(
      `## Guide index\nRead a section with the Read tool using these offsets before the work it covers; never read a whole guide.\n\n${indexParts.join('\n\n')}`,
    );
  const systemPrompt = rules.join('\n\n');
  // ---- per-task part: goes into the first user message, never into the system prompt ----
  const taskPreamble = `${input.contextPack ? `${input.contextPack.trim()}\n\n` : ''}${TASK_HEADING}\n${input.task}\n\n`;
  const contextFile = join(ctxDir, `${input.sessionName.replace(/[^\w.-]+/g, '_')}.md`);
  writeIfChanged(contextFile, `${systemPrompt}\n\n---\n\n${taskPreamble}`);
  return { systemPrompt, taskPreamble, contextFile, guideFiles };
}

/**
 * Brand marks for the CLIs and model providers (Claude Code, Codex, OpenCode, Gemini CLI, Ollama, Groq…), from the
 * MIT-licensed @lobehub/icons set, inlined so the one-colour marks follow the theme (currentColor). Anything without
 * a mark falls back to a neutral chip icon.
 */
import amp from '@lobehub/icons-static-svg/icons/amp-color.svg?raw';
import anthropic from '@lobehub/icons-static-svg/icons/anthropic.svg?raw';
import cerebras from '@lobehub/icons-static-svg/icons/cerebras-color.svg?raw';
import claude from '@lobehub/icons-static-svg/icons/claude-color.svg?raw';
import cloudflare from '@lobehub/icons-static-svg/icons/cloudflare-color.svg?raw';
import codex from '@lobehub/icons-static-svg/icons/codex-color.svg?raw';
import cursor from '@lobehub/icons-static-svg/icons/cursor.svg?raw';
import deepseek from '@lobehub/icons-static-svg/icons/deepseek-color.svg?raw';
import geminiCli from '@lobehub/icons-static-svg/icons/geminicli-color.svg?raw';
import copilot from '@lobehub/icons-static-svg/icons/githubcopilot.svg?raw';
import groq from '@lobehub/icons-static-svg/icons/groq.svg?raw';
import kimi from '@lobehub/icons-static-svg/icons/kimi-color.svg?raw';
import lmstudio from '@lobehub/icons-static-svg/icons/lmstudio.svg?raw';
import nvidia from '@lobehub/icons-static-svg/icons/nvidia-color.svg?raw';
import ollama from '@lobehub/icons-static-svg/icons/ollama.svg?raw';
import openai from '@lobehub/icons-static-svg/icons/openai.svg?raw';
import opencode from '@lobehub/icons-static-svg/icons/opencode.svg?raw';
import openrouter from '@lobehub/icons-static-svg/icons/openrouter.svg?raw';
import { Cpu } from 'lucide-react';
import { cx } from '../lib/format';

const ICONS: Record<string, string> = {
  // Claude Code and the Claude plan: Claude's mark; an Anthropic or OpenAI API key: the vendor's own mark.
  claude,
  claude_login: claude,
  anthropic,
  anthropic_key: anthropic,
  codex,
  codex_login: codex,
  openai,
  openai_key: openai,
  opencode,
  gemini: geminiCli,
  ollama,
  groq,
  openrouter,
  nvidia,
  cerebras,
  cloudflare,
  lmstudio,
  deepseek,
  kimi,
  copilot,
  cursor,
  amp,
};

const LABELS: Record<string, string> = {
  claude: 'Claude Code',
  claude_login: 'Claude Code',
  anthropic: 'Anthropic API',
  anthropic_key: 'Anthropic API',
  codex: 'Codex',
  codex_login: 'Codex',
  openai: 'OpenAI API',
  openai_key: 'OpenAI API',
  opencode: 'OpenCode',
  gemini: 'Gemini CLI',
};

/** True when there is a mark for this id (otherwise callers keep their letter badge). */
export const hasBrand = (id: string | null | undefined): boolean => !!ICONS[brandKey(id)];

/** "claude", "codex", a provider id, or a free model id ("free:groq/openai/gpt-oss-120b") → the icon key. */
export function brandKey(id: string | null | undefined): string {
  const v = (id ?? '').toLowerCase();
  if (v.startsWith('free:')) return v.slice(5).split('/')[0] ?? '';
  return v;
}

export function BrandIcon({
  id,
  size = 16,
  className,
  title,
}: {
  id: string | null | undefined;
  size?: number;
  className?: string;
  title?: string;
}) {
  const key = brandKey(id);
  const svg = ICONS[key];
  const label = title ?? LABELS[key] ?? key;
  if (!svg)
    return (
      <Cpu
        size={size}
        className={cx('shrink-0 text-ink-3', className)}
        aria-label={label || 'model'}
        data-brand={key || 'unknown'}
      />
    );
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-brand={key}
      className={cx('inline-flex shrink-0 items-center justify-center text-ink [&>svg]:size-full', className)}
      style={{ width: size, height: size }}
      // A static icon from the bundled MIT icon set, not user content.
      // biome-ignore lint/security/noDangerouslySetInnerHtml: bundled SVG markup
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}

import type { CSSProperties } from 'react';
import '../lib/code.css';
import { cx } from '../lib/format';
import { useTokens } from '../screens/app/workspace/highlight';

/** A fenced code block in GitHub's light or dark code theme (follows the app's mode); plain until the grammar loads. */
export function CodeBlock({ text, lang, className }: { text: string; lang?: string; className?: string }) {
  const tokens = useTokens(text, '', lang ?? '');
  const lines = text.split('\n');
  return (
    <pre
      className={cx(
        'code-surface m-0 w-full overflow-x-auto rounded-lg border border-[var(--code-border)] px-4 py-3 text-[12.5px] leading-5',
        className,
      )}
      data-lang={lang || undefined}
    >
      <code>
        {lines.map((line, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines are positional
          <span key={i} className="block">
            {tokens?.[i]
              ? tokens[i].map((t, j) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: tokens are positional
                    key={j}
                    className="code-tok"
                    style={{
                      ...(t.htmlStyle as CSSProperties),
                      fontStyle: t.fontStyle && t.fontStyle & 1 ? 'italic' : undefined,
                      fontWeight: t.fontStyle && t.fontStyle & 2 ? 600 : undefined,
                    }}
                  >
                    {t.content}
                  </span>
                ))
              : line || ' '}
          </span>
        ))}
      </code>
    </pre>
  );
}

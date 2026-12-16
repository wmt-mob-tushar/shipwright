import { cx } from '../../../lib/format';
import '../../../lib/code.css';

export type DiffLine =
  | { kind: 'hunk'; text: string }
  | { kind: 'add' | 'del' | 'ctx'; old: number | null; new: number | null; text: string }
  | { kind: 'note'; text: string };

export interface DiffFile {
  path: string;
  from: string | null;
  /** A added, D deleted, R renamed, M modified. */
  status: 'A' | 'D' | 'R' | 'M';
  binary: boolean;
  lines: DiffLine[];
  added: number;
  removed: number;
}

const strip = (p: string) => p.replace(/^"|"$/g, '').replace(/^[ab]\//, '');

/** Splits a unified git diff (one file or a whole commit) into files, hunks and numbered lines. */
export function parseUnified(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let f: DiffFile | null = null;
  let oldNo = 0;
  let newNo = 0;
  // Lines left in the current hunk, from its header: a removed line that starts with "--" is still content.
  let oldLeft = 0;
  let newLeft = 0;
  const start = (path: string): DiffFile => {
    const file: DiffFile = { path, from: null, status: 'M', binary: false, lines: [], added: 0, removed: 0 };
    files.push(file);
    oldLeft = 0;
    newLeft = 0;
    return file;
  };
  for (const line of text.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      const cur = f as DiffFile | null;
      if (!cur) break;
      if (line.startsWith('+')) {
        cur.lines.push({ kind: 'add', old: null, new: newNo++, text: line.slice(1) });
        cur.added++;
        newLeft--;
      } else if (line.startsWith('-')) {
        cur.lines.push({ kind: 'del', old: oldNo++, new: null, text: line.slice(1) });
        cur.removed++;
        oldLeft--;
      } else if (line.startsWith('\\')) cur.lines.push({ kind: 'note', text: line.slice(2) });
      else {
        cur.lines.push({ kind: 'ctx', old: oldNo++, new: newNo++, text: line.slice(1) });
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git (?:"?a\/)?(.*?)"? (?:"?b\/)?(.*?)"?$/.exec(line);
      f = start(m?.[2] ?? line.slice(11));
      continue;
    }
    if (line.startsWith('\\') && f) {
      f.lines.push({ kind: 'note', text: line.slice(2) });
      continue;
    }
    if (!f) {
      if (!line.startsWith('--- ') && !line.startsWith('@@')) continue;
      f = start('');
    }
    if (line.startsWith('new file mode')) f.status = 'A';
    else if (line.startsWith('deleted file mode')) f.status = 'D';
    else if (line.startsWith('rename from ')) {
      f.status = 'R';
      f.from = line.slice(12);
    } else if (line.startsWith('rename to ')) f.path = line.slice(10);
    else if (line.startsWith('Binary files ')) f.binary = true;
    else if (line.startsWith('--- ')) {
      const p = line.slice(4).trim();
      if (p === '/dev/null') f.status = 'A';
      else if (!f.path) f.path = strip(p);
    } else if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      if (p === '/dev/null') f.status = 'D';
      else f.path = strip(p);
    } else if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      oldNo = Number(m?.[1] ?? 1);
      oldLeft = Number(m?.[2] ?? 1);
      newNo = Number(m?.[3] ?? 1);
      newLeft = Number(m?.[4] ?? 1);
      f.lines.push({ kind: 'hunk', text: line });
    }
  }
  return files;
}

const ROW = {
  add: {
    row: 'bg-[var(--code-add-bg)]',
    num: 'bg-[var(--code-add-gutter)]',
    mark: 'text-[var(--code-add-mark)]',
    text: 'text-[var(--code-add-fg)]',
    sign: '+',
  },
  del: {
    row: 'bg-[var(--code-del-bg)]',
    num: 'bg-[var(--code-del-gutter)]',
    mark: 'text-[var(--code-del-mark)]',
    text: 'text-[var(--code-del-fg)]',
    sign: '−',
  },
  ctx: { row: '', num: '', mark: 'text-[var(--code-gutter)]', text: 'text-[var(--code-fg)]', sign: '' },
} as const;

/** Unified diff of one file: old and new line numbers, red removed lines, green added lines, hunk separators. */
export function UnifiedDiff({ file, testId }: { file: DiffFile; testId?: string }) {
  if (file.binary) return <div className="px-4 py-3 text-sm text-ink-3">Binary file changed.</div>;
  if (!file.lines.length) return <div className="px-4 py-3 text-sm text-ink-3">No line changes (mode or rename).</div>;
  return (
    <div className="code-surface min-w-max text-[12.5px] leading-5" data-testid={testId}>
      {file.lines.map((l, i) => {
        const key = `${i}`;
        if (l.kind === 'hunk')
          return (
            <div key={key} className="flex bg-[var(--code-hunk-bg)] text-[var(--code-hunk-fg)]">
              <span className="w-[92px] shrink-0 select-none" />
              <span className="whitespace-pre px-2 py-0.5 text-2xs leading-5">{l.text}</span>
            </div>
          );
        if (l.kind === 'note')
          return (
            <div key={key} className="flex text-[var(--code-gutter)]">
              <span className="w-[92px] shrink-0 select-none" />
              <span className="px-2 text-2xs italic">{l.text}</span>
            </div>
          );
        const s = ROW[l.kind];
        return (
          <div key={key} data-kind={l.kind} className={cx('flex', s.row)}>
            <span
              className={cx(
                'w-[42px] shrink-0 select-none pr-2 text-right tabular-nums text-[var(--code-gutter)]',
                s.num,
              )}
            >
              {l.old ?? ''}
            </span>
            <span
              className={cx(
                'w-[42px] shrink-0 select-none pr-2 text-right tabular-nums text-[var(--code-gutter)]',
                s.num,
              )}
            >
              {l.new ?? ''}
            </span>
            <span className={cx('w-4 shrink-0 select-none text-center', s.mark)}>{s.sign}</span>
            <span className={cx('whitespace-pre pr-6', s.text)}>{l.text || ' '}</span>
          </div>
        );
      })}
    </div>
  );
}

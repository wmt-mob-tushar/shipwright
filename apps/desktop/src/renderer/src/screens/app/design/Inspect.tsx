import { Check, Copy, ExternalLink, ImageOff, PenTool, Play } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { Button, Eyebrow, Tag } from '../../../components/ui';
import { MarkdownView } from '../documents/markdown';
import { type DesignData, frameSize, imageUrl, type Screen, stateLabel, stateTone } from './model';

const noLink = () => null;
const noOpen = () => {};
/** Agents start these files with front matter (status, owner); the rail shows only the text. */
const noFrontMatter = (md: string) => md.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, '');

/** Markdown in a narrow rail: smaller headings than the Documents page. */
const MD = 'flex flex-col gap-2.5 [&_h1]:text-[15px]! [&_h2]:text-base! [&_h3]:text-md! [&_p]:text-sm! [&_li]:text-sm!';

/** Right rail (read-only): the selected frame's properties, or the design system and the G4 review when nothing is selected. */
export function Inspect({
  appId,
  data,
  screen,
  natural,
  onOpen,
  onPresent,
  opening,
}: {
  appId: string;
  data: DesignData;
  screen: Screen | null;
  natural?: { w: number; h: number };
  onOpen: (file: string) => void;
  onPresent: () => void;
  opening: boolean;
}) {
  return (
    <aside
      className="flex min-h-0 w-full shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-surface lg:w-[272px] 2xl:w-[312px]"
      data-testid="design-inspect"
    >
      <header className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-3">
        <h3 className="m-0 text-base font-semibold text-ink">{screen ? 'Inspect' : 'Design'}</h3>
        {screen && (
          <Tag tone={stateTone(screen.state)} className="text-2xs!">
            {stateLabel(screen.state)}
          </Tag>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {screen ? (
          <Selected
            appId={appId}
            screen={screen}
            natural={natural}
            pen={data.pen}
            onOpen={onOpen}
            onPresent={onPresent}
            opening={opening}
          />
        ) : (
          <Overview data={data} onOpen={onOpen} />
        )}
      </div>
    </aside>
  );
}

function Selected({
  appId,
  screen: s,
  natural,
  pen,
  onOpen,
  onPresent,
  opening,
}: {
  appId: string;
  screen: Screen;
  natural?: { w: number; h: number };
  pen?: string;
  onOpen: (file: string) => void;
  onPresent: () => void;
  opening: boolean;
}) {
  const { w, h } = frameSize(s, natural);
  const known = !!(s.width && s.height) || !!natural;
  return (
    <div className="flex flex-col">
      <div className="flex h-[168px] items-center justify-center border-b border-border bg-sunken p-3">
        {s.exists ? (
          <img
            src={imageUrl(appId, s)}
            alt=""
            className="max-h-full max-w-full rounded-xs object-contain ring-1 ring-border"
            draggable={false}
          />
        ) : (
          <div className="flex flex-col items-center gap-1.5 text-xs text-ink-3">
            <ImageOff size={18} />
            Image file missing
          </div>
        )}
      </div>
      <div className="flex flex-col gap-3 px-3.5 py-3.5">
        <div className="flex flex-col gap-0.5">
          <div className="text-[15px] font-semibold tracking-[-0.2px] text-ink" data-testid="inspect-name">
            {s.name}
          </div>
          <div className="text-xs text-ink-3">{s.module}</div>
        </div>
        <dl className="m-0 grid grid-cols-[84px_1fr] gap-x-3 gap-y-2 text-sm">
          <Row k="Module">{s.module}</Row>
          <Row k="State">
            <Tag tone={stateTone(s.state)} className="text-2xs!">
              {stateLabel(s.state)}
            </Tag>
          </Row>
          <Row k="Size">
            <span className="font-mono text-xs tabular-nums">
              {Math.round(w)} × {Math.round(h)}
            </span>
            {!known && <span className="ml-1 text-2xs text-ink-3">(assumed)</span>}
          </Row>
          <Row k="File">
            <span className="break-all font-mono text-xs text-ink-2">{s.file}</span>
          </Row>
          {s.pencilNode && (
            <Row k="Pencil node">
              <CopyId value={s.pencilNode} />
            </Row>
          )}
          <Row k="Id">
            <span className="break-all font-mono text-xs text-ink-3">{s.id}</span>
          </Row>
        </dl>
        {s.notes && (
          <div className="flex flex-col gap-1">
            <Eyebrow>Notes</Eyebrow>
            <p className="m-0 whitespace-pre-wrap text-sm leading-[18px] text-ink">{s.notes}</p>
          </div>
        )}
        {s.acs && s.acs.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <Eyebrow>Acceptance criteria</Eyebrow>
            <div className="flex flex-wrap gap-1">
              {s.acs.map((ac) => (
                <Tag key={ac} tone="plan" className="font-mono text-2xs!">
                  {ac}
                </Tag>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2 border-t border-border pt-3">
          {pen && (
            <Button kind="primary" onClick={() => onOpen(pen)} disabled={opening} title={`Open ${pen} in Pencil`}>
              <PenTool size={12} /> Open in Pencil
            </Button>
          )}
          <Button onClick={() => onOpen(s.file)} disabled={!s.exists || opening}>
            <ExternalLink size={12} /> Open image
          </Button>
          <Button kind="ghost" onClick={onPresent}>
            <Play size={12} /> Present
          </Button>
        </div>
      </div>
    </div>
  );
}

/** A Pencil node id with a copy button, to find the frame in Pencil. */
function CopyId({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={() => void navigator.clipboard?.writeText(value).then(() => setCopied(true))}
      title="Copy the Pencil node id"
      aria-label={`Copy Pencil node id ${value}`}
      className="group inline-flex max-w-full items-start gap-1.5 rounded-sm bg-sunken px-1.5 py-0.5 text-left hover:bg-border"
      data-testid="pencil-node"
    >
      <span className="min-w-0 break-all font-mono text-xs text-ink">{value}</span>
      {copied ? (
        <Check size={11} className="mt-[3px] shrink-0 text-qa" />
      ) : (
        <Copy size={11} className="mt-[3px] shrink-0 text-ink-3 group-hover:text-ink" />
      )}
    </button>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{k}</dt>
      <dd className="m-0 min-w-0 text-ink">{children}</dd>
    </>
  );
}

function Overview({ data, onOpen }: { data: DesignData; onOpen: (file: string) => void }) {
  const modules = new Set(data.screens.map((s) => s.module)).size;
  const states = new Set(data.screens.map((s) => s.state)).size;
  const missing = data.screens.filter((s) => !s.exists).length;
  return (
    <div className="flex flex-col">
      <div className="grid grid-cols-3 border-b border-border">
        <Stat label="Screens" value={data.screens.length} />
        <Stat label="Modules" value={modules} />
        <Stat label="States" value={states} />
      </div>
      {missing > 0 && (
        <div className="border-b border-border bg-dev-soft px-3.5 py-2 text-xs text-dev">
          {missing} screen{missing === 1 ? '' : 's'} listed in screens.json {missing === 1 ? 'has' : 'have'} no image
          yet.
        </div>
      )}
      <Section title="Design system" hint="design-system.md">
        {data.designSystem?.trim() ? (
          <div className={MD}>
            <MarkdownView body={noFrontMatter(data.designSystem)} resolve={noLink} onOpen={noOpen} />
          </div>
        ) : (
          <Muted>No design system yet. P4 writes tokens and components to design-system.md.</Muted>
        )}
      </Section>
      <Section title="Design review" hint="G4 · review.md">
        {data.review?.trim() ? (
          <div className={MD}>
            <MarkdownView body={noFrontMatter(data.review)} resolve={noLink} onOpen={noOpen} />
          </div>
        ) : (
          <Muted>The G4 design review shows here once QA has reviewed the screens.</Muted>
        )}
      </Section>
      <div className="flex flex-col gap-2 px-3.5 pb-4">
        {data.pen && (
          <Button kind="primary" className="self-start" onClick={() => onOpen(data.pen!)} title={data.pen}>
            <PenTool size={12} /> Open in Pencil
          </Button>
        )}
        <div className="text-2xs leading-4 text-ink-3">
          A preview of the screens exported from Pencil. Edit them in Pencil; select a frame to inspect it.
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col gap-0.5 border-r border-border px-3.5 py-2.5 last:border-r-0">
      <span className="text-[18px] font-semibold tabular-nums tracking-[-0.3px] text-ink">{value}</span>
      <span className="text-2xs text-ink-3">{label}</span>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b border-border px-3.5 py-3.5 last:border-b-0">
      <div className="flex items-baseline justify-between gap-2">
        <Eyebrow>{title}</Eyebrow>
        <span className="font-mono text-2xs text-ink-3">{hint}</span>
      </div>
      {children}
    </section>
  );
}

function Muted({ children }: { children: ReactNode }) {
  return <p className="m-0 text-xs leading-[17px] text-ink-3">{children}</p>;
}

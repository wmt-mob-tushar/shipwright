import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { ChatStore, fileDestinations, fileKind } from './chat';

const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-'));
  const store = new Store(join(dir, 'db.sqlite'));
  return { store, chats: new ChatStore(store, join(dir, 'chats')), dir };
};

describe('chat store', () => {
  it('creates chats with a scope and lists the latest first', () => {
    const { chats } = setup();
    const a = chats.create({ scope: 'new' });
    const b = chats.create({ scope: 'app:app_123', title: 'Add recipes' });
    expect(a.title).toBe('New chat');
    expect(b.appId).toBe('app_123');
    chats.add(a.id, 'user', 'hello');
    expect(chats.list()[0]!.id).toBe(a.id);
    expect(chats.update(b.id, { scope: 'all' })?.appId).toBeNull();
  });

  it("keeps a turn's replies in one Rivet message, merging looked-at chips", () => {
    const { chats } = setup();
    const c = chats.create({ scope: 'all' });
    chats.add(c.id, 'user', 'What is running?');
    chats.reply(c.id, { parts: [{ type: 'looked', items: ['Apps'] }] });
    chats.reply(c.id, { text: 'Two agents.' });
    chats.reply(c.id, { parts: [{ type: 'looked', items: ['Apps', 'Live sessions'] }] });
    const ms = chats.messages(c.id);
    expect(ms).toHaveLength(2);
    expect(ms[1]!.role).toBe('rivet');
    expect(ms[1]!.text).toBe('Two agents.');
    expect(ms[1]!.parts).toEqual([{ type: 'looked', items: ['Apps', 'Live sessions'] }]);
    chats.add(c.id, 'user', 'thanks');
    chats.reply(c.id, { text: 'Sure.' });
    expect(chats.messages(c.id)).toHaveLength(4);
  });

  it('records the chip you pick', () => {
    const { chats } = setup();
    const c = chats.create({ scope: 'new' });
    const m = chats.reply(c.id, {
      parts: [
        {
          type: 'choices',
          rows: [{ key: 'stack', label: 'Stack', options: ['Flutter', 'Native'], selected: 'Flutter' }],
        },
      ],
    });
    chats.choose(m.id, 'stack', 'Native');
    chats.choose(m.id, 'stack', 'Cobol');
    const p = chats.message(m.id)!.parts[0]!;
    expect(p.type === 'choices' && p.rows[0]!.selected).toBe('Native');
  });

  it('copies attachments into the chat folder without overwriting', () => {
    const { chats, dir } = setup();
    const c = chats.create({ scope: 'new' });
    const src = join(dir, 'brand.png');
    writeFileSync(src, 'png');
    const [a] = chats.attach(c.id, [src]);
    const [b] = chats.attach(c.id, [src, join(dir, 'missing.pdf')]);
    expect(a!.name).toBe('brand.png');
    expect(b!.name).toBe('brand-2.png');
    expect(readFileSync(b!.file, 'utf8')).toBe('png');
    expect(a!.kind).toBe('image');
  });

  it('merges the brief and ignores empty values', () => {
    const { chats } = setup();
    const c = chats.create({ scope: 'new' });
    chats.mergeBrief(c.id, { idea: 'Split rent', mustHave: ['rent split'] });
    const b = chats.mergeBrief(c.id, { idea: '', audience: 'Flatmates', mustHave: [] });
    expect(b).toEqual({ idea: 'Split rent', audience: 'Flatmates', mustHave: ['rent split'] });
  });

  it('keeps proposals with their status', () => {
    const { chats } = setup();
    const c = chats.create({ scope: 'all' });
    const p = chats.propose(c.id, 'change_set', { label: 'Apply' });
    expect(chats.proposal(p.id)?.status).toBe('open');
    chats.setProposal(p.id, { status: 'applied', undo: { files: [] } });
    expect(chats.proposal(p.id)?.appliedAt).toBeTruthy();
    expect(chats.proposals(c.id)).toHaveLength(1);
    chats.remove(c.id);
    expect(chats.proposal(p.id)).toBeUndefined();
  });

  it('says where each kind of file goes', () => {
    expect(fileKind('deck.PDF')).toBe('pdf');
    expect(fileDestinations('SplitNest-pitch.pdf')).toEqual(['03-prd seed', '02-research/notes']);
    expect(fileDestinations('competitors.xlsx')).toEqual(['02-research/competitors.md']);
    expect(fileDestinations('brand.png')).toEqual(['06-design/tokens.json']);
    expect(fileDestinations('screen.png')).toEqual(['06-design/refs/screen.png']);
  });
});

import mBackend from '@shipwright/tokens/assets/rivet/mascot-backend.png';
import mDesign from '@shipwright/tokens/assets/rivet/mascot-design.png';
import mDevops from '@shipwright/tokens/assets/rivet/mascot-devops.png';
import mMarketing from '@shipwright/tokens/assets/rivet/mascot-marketing.png';
import mMobile from '@shipwright/tokens/assets/rivet/mascot-mobile.png';
import mProduct from '@shipwright/tokens/assets/rivet/mascot-product.png';
import mQa from '@shipwright/tokens/assets/rivet/mascot-qa.png';
import mRivet from '@shipwright/tokens/assets/rivet/mascot-rivet.png';
import { Check } from 'lucide-react';
import { Mascot } from '../components/ui';

/** Card tint, name colour and avatar ring tint per team, copied from the frame. */
const TEAMS: { id: string; name: string; who: string; img: string; card: string; ink: string; ring: string }[] = [
  {
    id: 'product',
    name: 'Product',
    who: 'Scout, analysts, PM',
    img: mProduct,
    card: 'bg-research-soft',
    ink: 'text-research',
    ring: 'bg-research-soft',
  },
  {
    id: 'design',
    name: 'Design',
    who: 'Designer, design QA',
    img: mDesign,
    card: 'bg-plan-soft',
    ink: 'text-plan',
    ring: 'bg-plan-soft',
  },
  {
    id: 'qa',
    name: 'QA',
    who: 'QA lead, mobile and API QA',
    img: mQa,
    card: 'bg-qa-soft',
    ink: 'text-qa',
    ring: 'bg-qa-soft',
  },
  {
    id: 'mobile',
    name: 'Mobile',
    who: 'Architect, devs, reviewer',
    img: mMobile,
    card: 'bg-dev-soft',
    ink: 'text-dev',
    ring: 'bg-dev-soft',
  },
  {
    id: 'backend',
    name: 'Backend',
    who: 'Supabase, Node, data',
    img: mBackend,
    card: 'bg-backend-soft',
    ink: 'text-backend',
    ring: 'bg-backend-soft',
  },
  {
    id: 'devops',
    name: 'DevOps',
    who: 'CI/CD, release, monitoring',
    img: mDevops,
    card: 'bg-sunken',
    ink: 'text-ink',
    ring: 'bg-devops-soft',
  },
  {
    id: 'marketing',
    name: 'Marketing',
    who: 'Strategy, ASO, SEO, growth',
    img: mMarketing,
    card: 'bg-mkt-soft',
    ink: 'text-ink',
    ring: 'bg-mkt-soft',
  },
];

const AVATAR_ROWS: { id: string; name: string; ring: string }[][] = [
  [
    { id: 'rivet', name: 'Rivet', ring: 'bg-sunken' },
    ...TEAMS.slice(0, 3).map((t) => ({ id: t.id, name: t.name, ring: t.ring })),
  ],
  TEAMS.slice(3).map((t) => ({ id: t.id, name: t.name, ring: t.ring })),
];

const RULES = [
  'Team colour sits on the outfit, never on the fur.',
  'Shown at 24, 40, 64 and 160 px. Below 24 px use the team dot.',
  'Rivet never replaces text: the role name is always next to it.',
];

export function MeetRivet() {
  return (
    <div className="h-full overflow-y-auto bg-research-tint">
      <div className="flex flex-col gap-9 p-6 md:p-10 xl:p-14">
        <div className="flex flex-col gap-[10px]">
          <div className="text-sm font-semibold uppercase tracking-[0.8px] text-ink-3">Shipwright · Mascot</div>
          <h1 className="m-0 text-[30px] font-semibold leading-tight tracking-[-1px] text-ink md:text-[36px]">
            Meet Rivet, the crew behind every agent
          </h1>
          <p className="m-0 max-w-[860px] text-[15px] leading-[23px] text-ink-2">
            One character, seven team outfits. Every agent in Shipwright shows Rivet in its team's colour and tool, so
            you can tell who is working on what at a glance: in the agents board, the workflow canvas, Needs you and
            notifications.
          </p>
        </div>

        <section className="flex flex-col items-center gap-10 rounded-[16px] bg-sunken p-8 md:flex-row">
          <img
            src={mRivet}
            alt="Rivet the shipwright otter"
            className="size-[220px] shrink-0 object-contain md:size-[300px]"
            draggable={false}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-[14px]">
            <h2 className="m-0 text-[44px] font-bold leading-none tracking-[-1.2px] text-ink">Rivet</h2>
            <p className="m-0 text-[16px] leading-[25px] text-ink-2">
              A shipwright otter. Builds from a plan, checks every plank, and launches on time. Rivet greets you on
              first run, waves from empty states, and taps your shoulder when a task needs you.
            </p>
            <ul className="m-0 flex list-none flex-col gap-2 p-0 pt-1.5">
              {RULES.map((r) => (
                <li key={r} className="flex items-center gap-2 text-md text-ink">
                  <Check size={14} className="shrink-0 text-qa" />
                  {r}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="flex flex-col gap-[14px]">
          <h2 className="m-0 text-[20px] font-semibold text-ink">Team outfits</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 xl:grid-cols-7">
            {TEAMS.map((t) => (
              <div
                key={t.id}
                className={`flex min-w-0 flex-col items-center gap-[10px] rounded-[14px] px-[14px] py-[18px] text-center ${t.card}`}
              >
                <img
                  src={t.img}
                  alt={`Rivet in the ${t.name} outfit`}
                  className="size-[150px] object-contain"
                  draggable={false}
                />
                <div className={`text-[15px] font-semibold ${t.ink}`}>{t.name}</div>
                <div className="text-xs text-ink-2">{t.who}</div>
              </div>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-[14px]">
          <h2 className="m-0 text-[20px] font-semibold text-ink">Avatars · 96, 52, 40 and 28 px</h2>
          {AVATAR_ROWS.map((row) => (
            <div
              key={row[0]!.id}
              className="flex flex-wrap items-end justify-around gap-x-5 gap-y-6 rounded-[14px] border border-border bg-surface p-6"
            >
              {row.map((t) => (
                <div key={t.id} className="flex flex-col items-center gap-2">
                  <div className="flex items-end gap-[10px]">
                    {[96, 52, 40, 28].map((s) => (
                      <span
                        key={s}
                        className={`shrink-0 overflow-hidden rounded-full ${t.ring}`}
                        style={{ width: s, height: s }}
                      >
                        <Mascot team={t.id} size={s} label={s === 96 ? `${t.name} avatar` : ''} />
                      </span>
                    ))}
                  </div>
                  <div className="text-sm font-semibold text-ink">{t.name}</div>
                </div>
              ))}
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

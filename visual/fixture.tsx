import { createRoot } from 'react-dom/client'

import './fixture.css'

import { CHECKOUTS_SAID } from '../src/checkouts/model.ts'
import type { IdleNow } from '../src/health/sessions.ts'
import { CheckoutsView, type Read } from '../src/view/checkouts.tsx'
import { judged } from '../src/health/model.ts'
import { emptyNet } from '../src/health/network.ts'
import { HealthView } from '../src/view/health.tsx'
import { Timeline } from '../src/view/timeline.tsx'
import { call } from '../test/fixtures.ts'
import type { Style } from '../src/traffic/model.ts'
import { snapshotOf } from '../test/health-fixtures.ts'

/*
 * The page `shoot.mjs` photographs: Monitor's own Checkouts view, inside the same box `Screen` draws it in,
 * as wide as the window (which is how a container holds it), from made-up figures — no Kehikot, no server, no
 * process of this computer. Query:
 *   ?case=flags   two idle conversations that keep using the CPU (one started by a Kehikot module), no keeper, two conversations.
 *   ?case=none    nothing idle and busy, a keeper's sizes.
 *   ?case=health  the Health view: Memory and Network, and the modules table with each one's CPU; no CPU chart.
 *   ?case=timeline  the Calls per second timeline, five minutes of three callers, in each style (lines, bars, area).
 *   ?theme=dark   the `dark` class on <html>, set before the first draw, as `useHost` sets it from the host.
 */

const params = new URLSearchParams(location.search)
const dark = params.get('theme') === 'dark'
document.documentElement.classList.toggle('dark', dark)
document.documentElement.classList.toggle('light', !dark)

const NOW = Date.UTC(2026, 11, 9, 12)
const MB = 1024 ** 2
const GB = 1024 ** 3

const flags: IdleNow = {
  burningSince: NOW - 12 * 60_000,
  sessions: [
    { pid: 48211, program: 'claude', cwd: '/Users/me/Projects/spare', rate: 0.093, rss: 260 * MB, processes: 4, idleSince: NOW - 8.2 * 3600_000, by: null },
    { pid: 51377, program: 'codex', cwd: '/Users/me/Projects/kollekti-worktrees/space/auth', rate: 0.071, rss: 246 * MB, processes: 4, idleSince: NOW - 47 * 60_000, by: 'kehikot.codex' },
  ],
}

const conversations = [
  { pid: 48211, program: 'claude', where: 'spare', processes: 4, rss: 260 * MB, cpu: 9.3 * 3600 },
  { pid: 51377, program: 'codex', where: 'Auth', processes: 4, rss: 246 * MB, cpu: 7.6 * 3600 },
  { pid: 60001, program: 'claude', where: 'kollekti', processes: 6, rss: 410 * MB, cpu: 5 * 3600 },
]

const read: Read =
  params.get('case') === 'none'
    ? {
        state: 'read',
        answer: {
          keeper: 'Keeper',
          why: null,
          checkouts: [
            { folder: '/Users/me/Projects/kollekti-worktrees/space/auth', branch: 'space/auth', space: ['auth'], spaceName: 'Auth', bytes: 2.4 * GB, measuredAt: NOW },
            { folder: '/Users/me/Projects/kollekti-other/x', branch: 'try-x', space: null, spaceName: '', bytes: 810 * MB, measuredAt: NOW },
          ],
          conversations,
        },
      }
    : { state: 'read', answer: { keeper: null, why: CHECKOUTS_SAID.noKeeper, checkouts: [], conversations } }

const idle: IdleNow = params.get('case') === 'none' ? { sessions: [], burningSince: null } : flags

const health = params.get('case') === 'health'
const snapshot = snapshotOf(NOW)
/* A minute of the computer's download and upload, every 2 s. */
const net = { ...emptyNet(), at: NOW, down: 2_400_000, up: 120_000, interfaces: ['en0'], every: 2, points: Array.from({ length: 30 }, (_, i) => ({ at: NOW - (29 - i) * 2000, down: 1_500_000 + 900_000 * Math.abs(Math.sin(i / 4)), up: 80_000 + 40_000 * Math.abs(Math.cos(i / 5)) })) }

const timeline = params.get('case') === 'timeline'
/* Five minutes of three callers, a call every few seconds each: enough for every style to draw marks. */
const TRAFFIC = Array.from({ length: 300 }, (_, i) =>
  call({ at: NOW - (300 - i) * 1000, by: ['kehikot.kanban', 'kehikko', 'kehikot.claude'][i % 3], reason: 'tracker.get' }),
)
const STYLES: Style[] = ['lines', 'bars', 'area']

function Page() {
  if (timeline)
    return (
      <div data-kehikot-page className="flex min-h-screen min-w-0 flex-col text-sm">
        <main data-kehikot-scroll className="flex min-h-0 flex-1 flex-col gap-4 p-3" data-timeline-shot>
          {STYLES.map((style) => (
            <Timeline key={style} calls={TRAFFIC} range={5} order={['kehikot.kanban', 'kehikko', 'kehikot.claude']} only={null} now={NOW} style={style} />
          ))}
        </main>
      </div>
    )
  if (health)
    return (
      <div data-kehikot-page className="flex min-h-screen min-w-0 flex-col text-sm">
        <main data-kehikot-scroll className="flex min-h-0 flex-1 flex-col gap-4 p-3" data-health-shot>
          <HealthView snapshot={snapshot} judged={judged(snapshot, NOW)} problem={null} now={NOW} box={{ width: innerWidth - 24, height: 720 }} net={net} />
        </main>
      </div>
    )
  return (
    /* `Screen`'s box, but as tall as its content (not `h-screen`), so a full-page picture holds all of it. */
    <div data-kehikot-page className="flex min-h-screen min-w-0 flex-col text-sm">
      <main data-kehikot-scroll className="flex min-h-0 flex-1 flex-col gap-4 p-3">
        <CheckoutsView project="/Users/me/Projects/kollekti" read={read} onAgain={() => {}} idle={idle} platform="darwin" now={NOW} />
      </main>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Page />)

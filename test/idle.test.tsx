import { afterAll, afterEach, describe, expect, test } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TRAFFIC_HOST_BY, type ActivityItem } from 'kehikot-module-protocol'

import { EVERY_MS, Sampler, type Deps } from '../health/sampler.ts'
import { CHECKOUTS_SAID, noSizesSaid } from '../src/checkouts/model.ts'
import { idleItems, setKey, useInbox } from '../src/inbox.ts'
import { IDLE, IDLE_SAID, IdleWatch, PS_COLUMNS, agentTrees, idleSummary, judgeSteps, longSaid, parseNamedPs, stopSaid, type IdleNow, type IdleSession } from '../src/health/sessions.ts'
import { bytesSaid } from '../src/checkouts/model.ts'
import { callerName } from '../src/traffic/model.ts'
import { CheckoutsView } from '../src/view/checkouts.tsx'

/*
 * Idle but busy: an agent conversation that started nothing for a while yet keeps using the CPU. Judged from
 * fixtures of `ps` output only: nothing here lists, inspects or signals a real process.
 */

afterEach(cleanup)

const NOW = 2_000_000_000_000
const MB = 1024 ** 2

/** `ps`'s `etime`/`time`: `[[D-]HH:]MM:SS`. */
function clock(seconds: number): string {
  const s = Math.floor(seconds)
  const days = Math.floor(s / 86_400)
  const h = Math.floor((s % 86_400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${days ? `${days}-` : ''}${pad(h)}:${pad(m)}:${pad(s % 60)}`
}

/** `ps`'s `time` as macOS prints it: minutes and seconds to the hundredth, `456:12.34`. */
const cpuClock = (seconds: number): string => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, '0')}`

/** One `ps -A -o pid=,ppid=,rss=,time=,etime=,comm=` line. */
const line = (pid: number, ppid: number, rssKiB: number, cpu: number, age: number, comm: string) => `${pid} ${ppid} ${rssKiB} ${cpuClock(cpu)} ${clock(age)} ${comm}`

describe('reading the sampler’s one ps', () => {
  test('each process with its age and executable; a line of four columns still reads', () => {
    expect(parseNamedPs(`${line(10, 1, 2048, 61, 3725, '/Applications/Some App.app/Contents/MacOS/Some App')}\n  11 10 1024 0:01.50\nnonsense`)).toEqual([
      { pid: 10, ppid: 1, rss: 2048 * 1024, cpu: 61, age: 3725, command: '/Applications/Some App.app/Contents/MacOS/Some App' },
      { pid: 11, ppid: 10, rss: 1024 * 1024, cpu: 1.5, age: NaN, command: '' },
    ])
    expect(PS_COLUMNS).toBe('pid=,ppid=,rss=,time=,etime=,comm=')
  })

  test('conversations are grouped in one pass: a nested agent CLI is its own only when another process stands between', () => {
    const procs = parseNamedPs(
      [
        line(10, 1, 100, 1, 99, '/usr/local/bin/claude'),
        line(11, 10, 100, 1, 99, 'node'),
        line(12, 11, 100, 1, 99, '/bin/zsh'),
        line(13, 12, 100, 1, 99, 'codex'),
        line(14, 13, 100, 1, 99, 'bun'),
        line(20, 1, 100, 1, 99, 'opencode'),
        line(21, 20, 100, 1, 99, 'gemini'),
        line(30, 1, 100, 1, 99, 'Safari'),
      ].join('\n'),
    )
    const trees = agentTrees(procs).map((one) => [one.program, one.procs.map((p) => p.pid)])
    expect(trees).toEqual([
      ['claude', [10, 11, 12]],
      ['codex', [13, 14]],
      /* Started by an agent CLI directly, gemini is part of opencode's conversation. */
      ['opencode', [20, 21]],
    ])
  })

  test('a large table is grouped without walking it once per conversation', () => {
    const lines: string[] = []
    for (let i = 0; i < 2000; i++) lines.push(line(1000 + i * 10, 1, 1, 1, 99, 'claude'), ...Array.from({ length: 9 }, (_, j) => line(1000 + i * 10 + j + 1, 1000 + i * 10, 1, 1, 99, 'node')))
    const procs = parseNamedPs(lines.join('\n'))
    const started = performance.now()
    const trees = agentTrees(procs)
    expect(trees).toHaveLength(2000)
    expect(trees.every((one) => one.procs.length === 10)).toBe(true)
    /* Twenty thousand processes: linear, so far under a frame. A walk per conversation would take seconds. */
    expect(performance.now() - started).toBeLessThan(200)
  })
})

describe('judging a conversation’s CPU', () => {
  const steps = (rates: number[], now: number) => rates.map((rate, i) => ({ at: now - (rates.length - 1 - i) * 5000, cpu: rate * 5, seconds: 5 }))

  test('busy when every minute watched is at or above 5% of a core, over at least two minutes', () => {
    expect(judgeSteps(steps(Array(36).fill(0.08), NOW), NOW)).toEqual({ rate: expect.closeTo(0.08, 5), busy: true })
    /* One minute watched is not enough to call it sustained. */
    expect(judgeSteps(steps(Array(12).fill(0.08), NOW), NOW).busy).toBe(false)
  })

  test('a turn’s burst followed by quiet minutes is not busy, even when its average is', () => {
    const burst = [...Array(12).fill(0.4), ...Array(24).fill(0)]
    const judged = judgeSteps(steps(burst, NOW), NOW)
    expect(judged.rate).toBeGreaterThan(IDLE.busyCores)
    expect(judged.busy).toBe(false)
  })

  test('steps older than the window do not count', () => {
    expect(judgeSteps(steps(Array(120).fill(0.08), NOW - IDLE.windowMs), NOW)).toEqual({ rate: 0, busy: false })
  })
})

describe('the sampler: idle but busy, from the ps it already takes', () => {
  const home = mkdtempSync(join(tmpdir(), 'monitor-idle-'))
  afterAll(() => rmSync(home, { recursive: true, force: true }))
  const machine = join(home, 'Library', 'Application Support', 'Kehikot')
  mkdirSync(join(machine, 'modules'), { recursive: true })
  writeFileSync(join(machine, 'modules', 'kehikot.claude.json'), JSON.stringify({ url: 'http://127.0.0.1:8010', dir: '/x' }))

  const H = 3600

  /**
   * The world at `t` seconds after the first sample:
   * - 100 claude, 8 h old, 9 h of CPU used, quiet now: never flagged.
   * - 200 claude in /work/spare, 9 h old, with an 8 h old helper; 10% of a core between them: flagged.
   * - 300 codex, 9 h old, 20% of a core, but a test it started 30 s ago: working, not flagged.
   * - 400 claude under Kehikot's Claude module (700, listening on 8010), 6% of a core, 2 h quiet: flagged, started by Kehikot.
   */
  function world(t: number): string {
    return [
      line(1, 0, 1000, 0, 99 * H, 'launchd'),
      line(100, 1, 250_000, 9 * H, 8 * H + t, '/Users/me/.local/bin/claude'),
      line(101, 100, 20_000, 60, 8 * H + t, 'node'),
      line(200, 1, 240_000, 7.6 * H + t * 0.06, 9 * H + t, '/Users/me/.local/bin/claude'),
      line(201, 200, 16_000, 100 + t * 0.04, 8 * H + t, 'node'),
      line(300, 1, 300_000, 5 * H + t * 0.2, 9 * H + t, 'codex'),
      line(301, 300, 50_000, 10 + t * 0.5, 30, 'bun'),
      line(700, 1, 80_000, 100, 10 * H, 'bun'),
      line(400, 700, 200_000, 3 * H + t * 0.06, 2 * H + t, 'claude'),
    ].join('\n')
  }

  function harness() {
    let t = 0
    const ran: string[] = []
    const deps: Deps = {
      now: () => NOW + t * 1000,
      env: { KEHIKOT_MODULES_DIR: join(machine, 'modules'), KEHIKOT_LOGS_DIR: join(home, 'logs') },
      home,
      cores: 8,
      memory: 16e9,
      pid: 900,
      platform: 'darwin',
      run: async (file, args) => {
        ran.push(`${file} ${args.join(' ')}`)
        if (file === 'ps' && args.includes(PS_COLUMNS)) return world(t)
        if (file === 'ps') return ''
        if (file === 'lsof' && args.includes('cwd')) return 'p200\nn/work/spare\np400\nn/work/kollekti\n'
        if (file === 'lsof') return 'p700\nn127.0.0.1:8010\n'
        throw new Error(`not expected: ${file}`)
      },
    }
    const sampler = new Sampler(deps)
    const advance = async (seconds: number) => {
      t += seconds
      return sampler.snapshot()
    }
    return { sampler, ran, advance, at: () => t }
  }

  test('a quiet long-lived conversation is not flagged, a busy idle one is, a busy working one is not', async () => {
    const { sampler, ran, advance } = harness()
    try {
      let snap = await advance(0)
      expect(snap.idle).toEqual({ sessions: [], burningSince: null })
      for (let i = 0; i < 36; i++) snap = await advance(EVERY_MS / 1000)
      const flagged = snap.idle!.sessions
      expect(flagged.map((one) => one.pid)).toEqual([200, 400])
      const spare = flagged[0] as IdleSession
      expect(spare).toMatchObject({ program: 'claude', cwd: '/work/spare', by: null, processes: 2, rss: (240_000 + 16_000) * 1024 })
      /* The rate is the growth of CPU time between samples, never the 7.6 h it used before. */
      expect(spare.rate).toBeCloseTo(0.1, 1)
      /* Idle since its youngest process started: the 8 h old helper. */
      expect(spare.idleSince).toBe(NOW - 8 * H * 1000)
      expect(flagged[1]).toMatchObject({ pid: 400, by: 'kehikot.claude', cwd: '/work/kollekti' })
      /* 16% together: under a quarter of a core, so nothing goes to the Inbox. */
      expect(snap.idle!.burningSince).toBeNull()
      expect(snap.platform).toBe('darwin')
      /* One ps of the table a sample, nothing more of it; the folders read once, for the flagged only. */
      expect(ran.filter((one) => one.includes(PS_COLUMNS))).toHaveLength(37)
      const cwds = ran.filter((one) => one.startsWith('lsof') && one.includes('cwd'))
      expect(cwds).toEqual(['lsof -a -d cwd -p 200,400 -Fpn'])
    } finally {
      sampler.stop()
    }
  })

  test('Checkouts lists the conversations from the same sample: no ps of its own', async () => {
    const { sampler, ran, advance } = harness()
    try {
      await advance(0)
      const before = ran.length
      const procs = await sampler.processes()
      expect(procs.map((one) => one.pid)).toContain(200)
      /* Asked within the same sample's time: nothing is run again. */
      expect(ran.length).toBe(before)
    } finally {
      sampler.stop()
    }
  })
})

describe('the Inbox: together over a quarter of a core for ten minutes, once per set', () => {
  const session = (pid: number, rate: number, more: Partial<IdleSession> = {}): IdleSession => ({ pid, program: 'claude', cwd: `/work/s${pid}`, rate, rss: 250 * MB, processes: 4, idleSince: NOW - 8 * 3600_000, by: null, ...more })

  test('the watch starts the clock when they together reach a quarter of a core, and stops it when they drop', () => {
    const watch = new IdleWatch()
    const busy = (t: number, n: number) =>
      Array.from({ length: n }, (_, i) => [line(100 + i * 10, 1, 1000, H0 + t * 0.1, 9 * 3600 + t, 'claude')]).flat()
    const H0 = 3600
    let t = 0
    let before = new Map<number, number>()
    const step = (n: number) => {
      const procs = parseNamedPs(busy(t, n).join('\n'))
      watch.see(procs, before, t ? 5 : 0, NOW + t * 1000)
      before = new Map(procs.map((one) => [one.pid, one.cpu]))
      t += 5
    }
    for (let i = 0; i < 30; i++) step(3)
    const since = watch.burningSince()
    expect(watch.flagged()).toHaveLength(3)
    expect(since).not.toBeNull()
    step(3)
    expect(watch.burningSince()).toBe(since)
    /* Two left at 10% each: 20%, under the line; the clock stops. */
    step(2)
    expect(watch.burningSince()).toBeNull()
  })

  test('no item before ten minutes, one after; its id is the set, its words do not move with the rate', () => {
    const idle = (rates: number[], since: number | null): IdleNow => ({ sessions: rates.map((rate, i) => session(100 + i, rate)), burningSince: since })
    const since = NOW - IDLE.inboxForMs
    expect(idleItems(idle([0.1, 0.1, 0.1], since + 1), NOW, 'darwin')).toEqual([])
    expect(idleItems(idle([0.1, 0.1, 0.1], null), NOW, 'darwin')).toEqual([])
    const [item] = idleItems(idle([0.1, 0.1, 0.1], since), NOW, 'darwin') as [ActivityItem]
    expect(item).toMatchObject({ id: `idle-${setKey([100, 101, 102])}`, state: 'attention', priority: 'low', since, label: '3 idle agent conversations keep using over 25% of a core' })
    expect(item.detail).toContain('s100 (claude, pid 100)')
    expect(item.detail).toContain('Activity Monitor')
    expect(item.detail!.length).toBeLessThanOrEqual(200)
    /* The same set at other rates: the same item, word for word. */
    expect(idleItems(idle([0.2, 0.09, 0.3], since), NOW + 60_000, 'darwin')).toEqual([item])
    /* Another set: another id, so a dismissed item comes back only for a new set. */
    const other = idleItems({ sessions: [session(100, 0.2), session(103, 0.2)], burningSince: since }, NOW, 'darwin')
    expect(other[0]!.id).not.toBe(item.id)
    expect(setKey([2, 1])).toBe(setKey([1, 2]))
  })

  test('reported once while the set holds, again when it changes', () => {
    const reported: ActivityItem[][] = []
    const activity = (items: ActivityItem[]) => reported.push(items)
    const since = NOW - IDLE.inboxForMs - 1
    function Probe({ idle, at }: { idle: IdleNow; at: number }) {
      useInbox(activity, [], null, null, { idle, at, platform: 'darwin' })
      return null
    }
    const view = render(<Probe idle={{ sessions: [session(1, 0.15), session(2, 0.15)], burningSince: since }} at={NOW} />)
    view.rerender(<Probe idle={{ sessions: [session(1, 0.2), session(2, 0.12)], burningSince: since }} at={NOW + 5000} />)
    view.rerender(<Probe idle={{ sessions: [session(2, 0.12), session(1, 0.2)], burningSince: since }} at={NOW + 10_000} />)
    expect(reported).toHaveLength(1)
    view.rerender(<Probe idle={{ sessions: [session(1, 0.2), session(2, 0.12), session(3, 0.1)], burningSince: since }} at={NOW + 15_000} />)
    expect(reported).toHaveLength(2)
    view.rerender(<Probe idle={{ sessions: [], burningSince: null }} at={NOW + 20_000} />)
    expect(reported.at(-1)).toEqual([])
  })
})

describe('the words and the view', () => {
  const sessions: IdleSession[] = [
    { pid: 4242, program: 'claude', cwd: '/work/spare', rate: 0.093, rss: 260 * MB, processes: 4, idleSince: NOW - 8.2 * 3600_000, by: null },
    { pid: 5151, program: 'codex', cwd: '/p-worktrees/auth', rate: 0.075, rss: 250 * MB, processes: 1, idleSince: NOW - 12 * 60_000, by: 'kehikot.codex' },
  ]

  test('the summary adds the rates and the memory', () => {
    expect(idleSummary(sessions, bytesSaid)).toBe('2 idle agent conversations are using 17% of a core (510 MB)')
    expect(idleSummary(sessions.slice(0, 1), bytesSaid)).toBe('1 idle agent conversation is using 9% of a core (260 MB)')
    expect(longSaid(12 * 60_000)).toBe('12 min')
    expect(longSaid(8.2 * 3600_000)).toBe('8.2 h')
    expect(longSaid(3 * 86_400_000)).toBe('3 days')
  })

  test('how to stop one: in the module that started it, else its terminal or the system’s process viewer, by pid', () => {
    expect(stopSaid(sessions[0]!, 'darwin', callerName)).toBe('Quit it in its terminal, or in Activity Monitor: pid 4242.')
    expect(stopSaid(sessions[1]!, 'linux', callerName)).toBe('Kehikot’s Codex started it: stop it there, or quit it in your system monitor: pid 5151.')
    expect(stopSaid({ pid: 7, by: TRAFFIC_HOST_BY }, 'win32', callerName)).toBe('Kehikot started it: stop it there, or quit it in Task Manager: pid 7.')
  })

  test('the view says the summary first, then each one in words: where, program, rate, memory, processes, idle for, how to stop; nothing to press', () => {
    render(
      <CheckoutsView
        project="/p"
        read={{ state: 'read', answer: { keeper: null, why: CHECKOUTS_SAID.noKeeper, checkouts: [{ folder: '/p-worktrees/auth', branch: 'space/auth', space: ['auth'], spaceName: 'Auth', bytes: 1, measuredAt: 1 }], conversations: [] } }}
        onAgain={() => {}}
        idle={{ sessions, burningSince: null }}
        platform="darwin"
        now={NOW}
      />,
    )
    const section = document.querySelector('[data-idle-busy]')!
    expect(section.querySelector('h2')!.textContent).toBe('2 idle agent conversations are using 17% of a core (510 MB)')
    expect(section.textContent).toContain(IDLE_SAID.what)
    const spare = document.querySelector('[data-idle="4242"]')!.textContent!
    expect(spare).toContain('spare')
    expect(spare).toContain('claude')
    expect(spare).toContain('9% of a core now · 260 MB · 4 processes · idle 8.2 h')
    expect(spare).toContain('Activity Monitor: pid 4242')
    /* Named by the space whose worktree it works in. */
    expect(document.querySelector('[data-idle="5151"]')!.textContent).toContain('Auth')
    expect(screen.queryByRole('button', { name: /stop|quit|kill/i })).toBeNull()
    /* It comes before the worktrees. */
    expect(section.compareDocumentPosition(document.querySelector('[data-checkouts]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('with none flagged, one quiet line', () => {
    render(<CheckoutsView project="/p" read={{ state: 'reading' }} onAgain={() => {}} idle={{ sessions: [], burningSince: null }} now={NOW} />)
    expect(screen.getByText(IDLE_SAID.none)).toBeTruthy()
  })
})

describe('Checkouts without a keeper says how to get one', () => {
  test('the host’s sentence about checkouts.keeper becomes how to add the module that keeps worktrees; other reasons stay', () => {
    expect(noSizesSaid('Nothing here provides checkouts.keeper (keeps the worktrees on this computer).')).toBe(CHECKOUTS_SAID.noKeeper)
    expect(CHECKOUTS_SAID.noKeeper).toContain('modules list')
    expect(CHECKOUTS_SAID.noKeeper).toContain('“worktrees”')
    expect(noSizesSaid('Kehikot did not answer.')).toBe('Kehikot did not answer.')
  })
})

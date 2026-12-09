import { TRAFFIC_HOST_BY } from 'kehikot-module-protocol'

import { AGENT } from './heavy.ts'
import { cpuSeconds, type Proc } from './model.ts'

/**
 * The agent conversations running on this computer, from the ONE `ps` the sampler already takes
 * (`health/sampler.ts`), and which of them are IDLE BUT BUSY: quiet, yet still using the CPU. Pure and
 * shared by the sampler, the Checkouts view and the Inbox.
 *
 * ## Which processes are a conversation
 *
 * An agent CLI (`AGENT`, by its executable's name) not started by another agent CLI is a conversation;
 * everything it started is its tree (`agentTrees`), walked once for every conversation together: one pass
 * over the processes, whatever their number. The same rule for every program: Claude, Codex, Gemini,
 * OpenCode and Vibe are found, grouped and judged alike.
 *
 * ## When a conversation is idle but busy
 *
 * Kehikot has no way for a module to read an agent's turn (the protocol carries none), so idle is read
 * from the processes, the same way for every program: a turn starts things — a shell, a test, a git
 * command — and an idle conversation starts nothing. A conversation is IDLE when nothing in its tree
 * started for `IDLE.quietMs`: the youngest of its processes, by `ps`'s `etime`, is that old.
 *
 * It is BUSY when its tree's CPU, from the growth of each process's CPU time between two samples (never
 * the lifetime total), stayed at or above `IDLE.busyCores` in every minute Monitor watched of the last
 * `IDLE.windowMs`, and Monitor watched at least `IDLE.minMinutes` of them. A turn's burst does not count:
 * its quiet minutes fall below. A long-lived conversation that is quiet now is never flagged, however
 * much CPU it used before.
 */

/** A process as the sampler's `ps -A -o pid=,ppid=,rss=,time=,etime=,comm=` says it. */
export interface NamedProc extends Proc {
  /** The executable's name (`comm`): never a command line. Empty when `ps` did not say it. */
  command: string
  /** Seconds since it started (`etime`); NaN when `ps` did not say it. */
  age: number
}

/** What the sampler asks `ps` for: everything `parsePs` reads, then when each process started and its executable. */
export const PS_COLUMNS = 'pid=,ppid=,rss=,time=,etime=,comm='

/**
 * `ps -A -o pid=,ppid=,rss=,time=,etime=,comm=`: one process a line, rss in KiB. A line of only the first four
 * columns reads too, with no age and no executable. Lines that do not read are skipped.
 */
export function parseNamedPs(text: string): NamedProc[] {
  const out: NamedProc[] = []
  for (const line of text.split('\n')) {
    const [pid, ppid, rss, time, etime, ...command] = line.trim().split(/\s+/)
    const proc = { pid: Number(pid), ppid: Number(ppid), rss: Number(rss) * 1024, cpu: cpuSeconds(time ?? ''), age: etime ? cpuSeconds(etime) : NaN, command: command.join(' ') }
    if (Number.isInteger(proc.pid) && proc.pid > 0 && Number.isInteger(proc.ppid) && Number.isFinite(proc.rss) && Number.isFinite(proc.cpu)) out.push(proc)
  }
  return out
}

/** The agent program a process is, by its executable's name; null when it is none. */
export const agentOf = (command: string): string | null => AGENT.exec(command)?.[1] ?? null

/** One conversation: its agent CLI's process, its program, and every process of its tree (the root first). */
export interface AgentTree {
  root: NamedProc
  program: string
  procs: NamedProc[]
}

/** A tree is cut at this many processes, as a module's is (`treeOf`). */
const TREE_MOST = 200

/**
 * Every conversation with its tree: one pass to index the processes, one walk that visits each process at
 * most once. A conversation another one started further down (an agent CLI under a shell under an agent CLI)
 * is its own, and is left out of the other's tree.
 */
export function agentTrees(procs: readonly NamedProc[]): AgentTree[] {
  const byPid = new Map<number, NamedProc>()
  const children = new Map<number, NamedProc[]>()
  for (const one of procs) {
    byPid.set(one.pid, one)
    if (one.ppid === one.pid) continue
    const list = children.get(one.ppid)
    if (list) list.push(one)
    else children.set(one.ppid, [one])
  }
  const isRoot = (one: NamedProc) => agentOf(one.command) !== null && agentOf(byPid.get(one.ppid)?.command ?? '') === null
  const seen = new Set<number>()
  const out: AgentTree[] = []
  for (const root of procs) {
    if (!isRoot(root) || seen.has(root.pid)) continue
    const tree: NamedProc[] = []
    const pending = [root]
    seen.add(root.pid)
    for (let at = 0; at < pending.length && tree.length < TREE_MOST; at++) {
      const one = pending[at] as NamedProc
      tree.push(one)
      for (const child of children.get(one.pid) ?? []) {
        if (seen.has(child.pid) || isRoot(child)) continue
        seen.add(child.pid)
        pending.push(child)
      }
    }
    out.push({ root, program: agentOf(root.command) as string, procs: tree })
  }
  return out
}

/* ------------------------------------------------------------------ *
 * Idle but busy: held over samples.
 * ------------------------------------------------------------------ */

export const IDLE = {
  /** Idle: nothing in the tree started for this long. */
  quietMs: 5 * 60_000,
  /** Busy is judged over this much of the latest samples… */
  windowMs: 5 * 60_000,
  /** …a minute at a time… */
  minuteMs: 60_000,
  /** …in at least this many minutes Monitor watched (a minute counts when half of it was watched)… */
  minMinutes: 2,
  /** …each at or above this, in cores: 5% of one core. */
  busyCores: 0.05,
  /** A step longer than this between two samples (Monitor was not watched) is not counted. */
  stepMostMs: 30_000,
  /** The Inbox is told when idle conversations together use this much, in cores… */
  inboxCores: 0.25,
  /** …for this long. */
  inboxForMs: 10 * 60_000,
} as const

/** One idle conversation that keeps using the CPU, as the snapshot carries it. */
export interface IdleSession {
  /** Its agent CLI's process. */
  pid: number
  program: string
  /** Its working folder, when it was read (`lsof`); null otherwise. */
  cwd: string | null
  /** CPU over the minutes watched, in cores. */
  rate: number
  /** Resident memory of its tree, bytes. */
  rss: number
  processes: number
  /** When the youngest process of its tree started: idle since then. */
  idleSince: number
  /** The Kehikot module whose processes it runs under (its registered id), or null when Kehikot did not start it. */
  by: string | null
}

/** What the snapshot carries about idle conversations; absent from an older server. */
export interface IdleNow {
  sessions: IdleSession[]
  /** Since when, without a break, the idle conversations together have used `IDLE.inboxCores` or more; null when they do not. */
  burningSince: number | null
}

interface Step {
  at: number
  /** CPU seconds the tree used in the step. */
  cpu: number
  /** How long the step was, in seconds. */
  seconds: number
}

/** A conversation's CPU over the window, a minute at a time: its rate, and whether every minute watched was busy. */
export function judgeSteps(steps: readonly Step[], now: number): { rate: number; busy: boolean } {
  const minutes = new Map<number, { cpu: number; seconds: number }>()
  let cpu = 0
  let seconds = 0
  for (const step of steps) {
    if (step.at <= now - IDLE.windowMs) continue
    cpu += step.cpu
    seconds += step.seconds
    const minute = Math.floor((now - step.at) / IDLE.minuteMs)
    const held = minutes.get(minute) ?? { cpu: 0, seconds: 0 }
    held.cpu += step.cpu
    held.seconds += step.seconds
    minutes.set(minute, held)
  }
  const watched = [...minutes.values()].filter((one) => one.seconds * 1000 >= IDLE.minuteMs / 2)
  const rate = seconds ? cpu / seconds : 0
  return { rate, busy: watched.length >= IDLE.minMinutes && watched.every((one) => one.cpu / one.seconds >= IDLE.busyCores) }
}

/**
 * Each conversation's CPU steps over the last `IDLE.windowMs`, and which are idle but busy now. Fed every
 * sample by the sampler (`see`), from the processes it already read and the CPU times of the sample before;
 * it runs nothing and keeps only the window, in memory.
 */
export class IdleWatch {
  private steps = new Map<number, Step[]>()
  private flaggedNow: Omit<IdleSession, 'cwd' | 'by'>[] = []
  private since: number | null = null

  /** One sample: `before` is each pid's CPU time at the sample `seconds` earlier (0 for the first). */
  see(procs: readonly NamedProc[], before: ReadonlyMap<number, number>, seconds: number, now: number): void {
    const trees = agentTrees(procs)
    const live = new Set<number>()
    const flagged: Omit<IdleSession, 'cwd' | 'by'>[] = []
    for (const tree of trees) {
      const key = tree.root.pid
      live.add(key)
      let steps = this.steps.get(key) ?? []
      if (seconds > 0 && seconds * 1000 <= IDLE.stepMostMs) {
        let cpu = 0
        for (const one of tree.procs) {
          const was = before.get(one.pid)
          /* A process new since the last sample is left out of this step: its CPU time is since it started. */
          if (was !== undefined) cpu += Math.max(0, one.cpu - was)
        }
        steps = [...steps, { at: now, cpu, seconds }]
      }
      steps = steps.filter((step) => step.at > now - IDLE.windowMs)
      this.steps.set(key, steps)
      const youngest = Math.min(...tree.procs.map((one) => one.age))
      /* Without `etime` nothing is known of when it last started something: never idle. */
      if (!Number.isFinite(youngest) || youngest * 1000 < IDLE.quietMs) continue
      const { rate, busy } = judgeSteps(steps, now)
      if (!busy) continue
      flagged.push({
        pid: key,
        program: tree.program,
        rate,
        rss: tree.procs.reduce((sum, one) => sum + one.rss, 0),
        processes: tree.procs.length,
        idleSince: now - youngest * 1000,
      })
    }
    for (const key of [...this.steps.keys()]) if (!live.has(key)) this.steps.delete(key)
    this.flaggedNow = flagged.sort((a, b) => b.rate - a.rate)
    const together = flagged.reduce((sum, one) => sum + one.rate, 0)
    this.since = together >= IDLE.inboxCores ? (this.since ?? now) : null
  }

  /** The idle conversations that keep using the CPU, the busiest first. */
  flagged(): readonly Omit<IdleSession, 'cwd' | 'by'>[] {
    return this.flaggedNow
  }

  /** Since when they together have used `IDLE.inboxCores` or more, without a break; null when they do not. */
  burningSince(): number | null {
    return this.since
  }
}

/* ------------------------------------------------------------------ *
 * The words.
 * ------------------------------------------------------------------ */

/** "9% of a core". */
export const coreSaid = (cores: number): string => `${Math.round(cores * 100)}% of a core`

/** "12 min", "8.2 h", "3 days". */
export function longSaid(ms: number): string {
  const min = Math.max(0, ms) / 60_000
  if (min < 60) return `${Math.max(1, Math.round(min))} min`
  const h = min / 60
  if (h < 48) return `${h < 10 ? Math.round(h * 10) / 10 : Math.round(h)} h`
  return `${Math.round(h / 24)} days`
}

/** Where a person quits a process by hand, on this computer's system. */
export function processViewer(platform: string | undefined): string {
  if (platform === 'darwin') return 'Activity Monitor'
  if (platform === 'win32') return 'Task Manager'
  return 'your system monitor'
}

/** "2 idle agent conversations are using 17% of a core (512 MB)". `bytes` says the memory. */
export function idleSummary(sessions: readonly Pick<IdleSession, 'rate' | 'rss'>[], bytes: (n: number) => string): string {
  const n = sessions.length
  const rate = sessions.reduce((sum, one) => sum + one.rate, 0)
  const rss = sessions.reduce((sum, one) => sum + one.rss, 0)
  return `${n} idle agent conversation${n === 1 ? ' is' : 's are'} using ${coreSaid(rate)} (${bytes(rss)})`
}

/** How a person stops one: in the Kehikot module that started it, else in its terminal or the system's process viewer, by pid. `moduleName` names a module by its id. */
export function stopSaid(session: Pick<IdleSession, 'pid' | 'by'>, platform: string | undefined, moduleName: (id: string) => string): string {
  if (session.by) return `${session.by === TRAFFIC_HOST_BY ? 'Kehikot' : `Kehikot’s ${moduleName(session.by)}`} started it: stop it there, or quit it in ${processViewer(platform)}: pid ${session.pid}.`
  return `Quit it in its terminal, or in ${processViewer(platform)}: pid ${session.pid}.`
}

export const IDLE_SAID = {
  what: `Idle: nothing started in it for ${IDLE.quietMs / 60_000} minutes or more, yet it used ${coreSaid(IDLE.busyCores)} or more in every minute Monitor watched.`,
  none: 'No idle agent conversation is using the CPU.',
} as const

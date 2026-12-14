import { execFile } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { cpus, homedir, totalmem } from 'node:os'
import { join } from 'node:path'

import { TRAFFIC_HOST_BY, WORK_QUEUE, providerOf, type WorkQueue } from 'kehikot-module-protocol'
import { askHost } from 'kehikot-module-protocol/serve'

import { ID } from '../manifest.ts'
import { heavyOutside, parseProcLines, sessionFrom, type Outside } from '../src/health/heavy.ts'
import { Held, wanted } from '../src/health/held.ts'
import { Told } from '../src/health/tell.ts'
import { crashesIn, MODULE_HOST, parseListeners, RING, treeOf, workerPoint, type ModuleHealth, type Point, type Snapshot, type WorkerRun } from '../src/health/model.ts'
import { IdleWatch, parseNamedPs, PS_COLUMNS, type IdleNow, type NamedProc } from '../src/health/sessions.ts'
import { parseCwds } from '../src/checkouts/model.ts'

/**
 * The health of the processes Kehikot runs on this computer, sampled by Monitor's server.
 *
 * ## Only while somebody looks
 *
 * Nothing runs until the page or the `health` tool asks (`snapshot`). Then a sample is taken every
 * `EVERY_MS` for `WATCH_MS` after the last ask, and nothing after that: Monitor folded away, or not on
 * any canvas, costs nothing. What is held is a ring of `RING` samples per module, in memory.
 *
 * ## What is looked at
 *
 * - `ps -A -o pid=,ppid=,rss=,time=,etime=,comm=` every sample: each process's memory, CPU time, age and
 *   executable's name. CPU is the time used between two samples, summed over a module's server and
 *   everything it started. The same sample says which agent conversations are idle but still use the
 *   CPU (`IdleWatch`, `src/health/sessions.ts`), and is what the Checkouts view lists conversations from:
 *   no `ps` of their own.
 * - `lsof -a -d cwd -p <pids> -Fpn` for an idle conversation newly flagged: its working folder, once per
 *   process.
 * - `lsof -nP -iTCP -sTCP:LISTEN -Fpn` every `LISTEN_MS`, or sooner when a server's pid is gone:
 *   which pid answers on each registered port.
 * - The registry's file names and each one's `url` (the port), every `REGISTRY_MS`; a registration is
 *   read again only when its size or time changed.
 * - Each module's log under the logs folder, every `LOGS_MS` and only when its size or time
 *   changed: the host's start markers and crash lines (`crashesIn`). Nothing else of it is kept.
 * - Every file read is asynchronous (`Files`): nothing on the timer holds the server's thread.
 * - `ps -A -o pid=,ppid=,pcpu=,args=` every `HEAVY_MS`: heavy work an agent session started on its
 *   own, outside the provider of heavy work in turn here if there is one (`services.find`, every `PROVIDER_MS`: its
 *   descriptor's `marks` say which runs are in turn). Each command line is classified into one word
 *   (`heavyWord`) and dropped. Its CPU is kept over time, and it is flagged only when the provider's
 *   descriptor wants it handed over (`wants`, judged by the protocol's `wantsQueued`; `src/health/held.ts`):
 *   with no provider, nothing is. For a process so flagged, its `ps -E` once, for the agent CLI's session
 *   variable alone.
 * - With a provider of heavy work in turn here and the person's "Tell agents" on, the session that started it is told once
 *   (`messages.notifySession`, `src/health/tell.ts`), with its own command line, shortened, in the body.
 *
 * Nothing on the disk is measured: what worktrees and folders take is the Worktrees module's, since Monitor 0.14.0.
 *
 * Nothing is written anywhere.
 */

export { RING }
export const EVERY_MS = 5_000
export const WATCH_MS = 30_000
export const LISTEN_MS = 15_000
export const REGISTRY_MS = 30_000
export const LOGS_MS = 60_000
/** How often heavy work agent sessions started on their own is looked for (`src/health/heavy.ts`). */
export const HEAVY_MS = 5_000
/** How often the host is asked who provides the provider of heavy work in turn here. */
export const PROVIDER_MS = 60_000
const DAY_MS = 24 * 60 * 60_000

export interface Deps {
  run: (file: string, args: string[], timeoutMs: number) => Promise<string>
  now: () => number
  env: Record<string, string | undefined>
  home: string
  cores: number
  memory: number
  pid: number
  /** The operating system (`process.platform`): where the person quits a process by hand. */
  platform?: string
  /** The registry's and the logs' files, read asynchronously (`FILES` when absent). */
  files?: Files
  /** A question to the host from this server (`askHost`): who provides a service, and a notice to one session. */
  ask?: (method: 'services.find' | 'messages.notifySession' | 'traffic.read', params: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown }>
}

/* Deps without `ask` (a test's) never reach a host. */
const asksNothing: NonNullable<Deps['ask']> = async () => ({ ok: false })
const askTheHost: NonNullable<Deps['ask']> = (method, params) => askHost(method, params as never, { module: ID }) as Promise<{ ok: boolean; data?: unknown }>

/** The modules the host runs as Workers in its shared module host (protocol 2.180.0), by id; empty from an older host or one that runs none. */
export async function workersOf(ask: NonNullable<Deps['ask']>): Promise<Map<string, WorkerRun>> {
  const asked = await ask('traffic.read', { limit: 1 }).catch(() => ({ ok: false as const }))
  const workers = asked.ok ? ((asked as { data?: { workers?: (WorkerRun & { id: string })[] } }).data?.workers ?? []) : []
  return new Map(workers.map((one) => [one.id, one]))
}

const run: Deps['run'] = (file, args, timeoutMs) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) =>
      /* du and lsof exit non-zero when one path or one process cannot be read, with the rest still said. */
      error && !stdout ? reject(error) : resolve(stdout),
    ),
  )

export const DEPS: Deps = {
  run,
  now: () => Date.now(),
  env: process.env,
  home: homedir(), // kehikot-storage: allow read-only: where Kehikot's module registry and its logs are
  cores: cpus().length || 1,
  memory: totalmem(),
  pid: process.pid,
  platform: process.platform,
  ask: askTheHost,
}

/** Kehikot's machine folder, its registry and its logs, as the host spells them (`KEHIKOT_*`, else the defaults). */
export function places(deps: Pick<Deps, 'env' | 'home'>) {
  const machine = join(deps.home, 'Library', 'Application Support', 'Kehikot')
  return {
    machine,
    registry: deps.env.KEHIKOT_MODULES_DIR || join(machine, 'modules'),
    logs: deps.env.KEHIKOT_LOGS_DIR || join(deps.home, 'Library', 'Logs', 'Kehikot'),
  }
}

/**
 * The file reads the sampler makes on its timer: all of them asynchronous, so a slow disk or an antivirus scan never
 * holds the server's one thread. `test/async-reads.test.ts` fails on a synchronous one in the sampler.
 */
export interface Files {
  readdir(dir: string): Promise<string[]>
  stat(path: string): Promise<{ size: number; mtimeMs: number }>
  readFile(path: string): Promise<string>
}

export const FILES: Files = {
  readdir: (dir) => readdir(dir),
  stat: (path) => stat(path),
  readFile: (path) => readFile(path, 'utf8'),
}

/** What was read of one file: its size and time then, and what it said. Read again only when either changed. */
export interface Seen<T> {
  size: number
  mtime: number
  said: T
}

/** The port a registration's `url` names; null when it names none or does not read (still a module: shown as not running). */
function portOf(text: string): number | null {
  try {
    const url = (JSON.parse(text) as { url?: unknown }).url
    return typeof url === 'string' ? Number(new URL(url).port) || null : null
  } catch {
    return null
  }
}

/**
 * The registered modules and their ports, from the registry's file names and each one's `url`. Each file is
 * stat'ed, and read only when its size or time changed since `held` saw it (`held` is updated: names gone are
 * dropped). The stats go at once; nothing here blocks.
 */
export async function registered(dir: string, files: Files = FILES, held: Map<string, Seen<number | null>> = new Map()): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>()
  let names: string[] = []
  try {
    names = (await files.readdir(dir)).filter((name) => name.endsWith('.json')).sort()
  } catch {
    held.clear()
    return out
  }
  for (const name of [...held.keys()]) if (!names.includes(name)) held.delete(name)
  const ports = await Promise.all(
    names.map(async (name) => {
      const path = join(dir, name)
      try {
        const { size, mtimeMs } = await files.stat(path)
        const was = held.get(name)
        if (was && was.size === size && was.mtime === mtimeMs) return was.said
        const said = portOf(await files.readFile(path))
        held.set(name, { size, mtime: mtimeMs, said })
        return said
      } catch {
        held.delete(name)
        return null
      }
    }),
  )
  names.forEach((name, i) => out.set(name.slice(0, -5).replace(/^roadmap\./, 'kehikot.'), ports[i] ?? null))
  return out
}

/** The host's ports, from the origins it hands the modules it starts. */
export function hostPorts(env: Record<string, string | undefined>): number[] {
  const said = [env.KEHIKOT_ORIGINS, env.KEHIKOT_ORIGIN].filter(Boolean).join(',')
  const out: number[] = []
  for (const one of said.split(/[,\s]+/)) {
    try {
      const port = Number(new URL(one).port)
      if (port && !out.includes(port)) out.push(port)
    } catch {
      /* Not an origin. */
    }
  }
  return out
}

export class Sampler {
  private readonly deps: Deps
  private watchedUntil = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private sampling: Promise<void> | null = null
  private lastSample = 0
  private why = ''

  private modules = new Map<string, number | null>()
  private registryAt = 0
  private listeners = new Map<number, number>()
  private listenAt = 0
  private procs: NamedProc[] = []
  /** Idle agent conversations still using the CPU, from the same sample. */
  private readonly idle = new IdleWatch()
  private idleNow: IdleNow = { sessions: [], burningSince: null }
  /** The working folder of each flagged conversation, read once per process. */
  private cwds = new Map<number, string | null>()
  private cpuBefore = new Map<number, number>()
  private sampleBefore = 0
  private rings = new Map<string, Point[]>()
  private trees = new Map<string, number>()
  private selfPoint: Point | null = null
  /** The modules running as Workers in the module host at the last sample, by id (`workersOf`). */
  private shared = new Map<string, WorkerRun>()
  /** Which pids belong to which module at the last sample: for the network's busiest processes. */
  private ownersMap = new Map<number, string>()

  /** Each registration as last read: read again only when its size or time changed. */
  private readonly registry = new Map<string, Seen<number | null>>()
  private logs = new Map<string, { size: number; mtime: number; crashes: number[] }>()
  private logsAt = 0

  private outside: Outside[] = []
  private heavyAt = 0
  /** The session of each flagged pid, read once: a pid's environment does not change. */
  private sessions = new Map<number, string | null>()
  /** The provider of heavy work in turn here, as its provider describes it; null when none is (or the host is too old to say). */
  private provider: WorkQueue | null = null
  private providerAt = 0
  /** The person's "Tell agents", as the page last said it; on until it says otherwise. */
  private tell = true
  private readonly told = new Told()
  /** Each heavy run's CPU over time, for the provider's `sustainedSeconds`. */
  private readonly held = new Held()

  constructor(deps: Deps = DEPS) {
    this.deps = deps
  }

  /** Somebody looked: keep sampling for a while, take a sample if the last is stale, and say what is held. `tell`: the page's "Tell agents", when it says. */
  async snapshot(tell?: boolean): Promise<Snapshot> {
    if (tell !== undefined) this.tell = tell
    const now = this.deps.now()
    this.watchedUntil = now + WATCH_MS
    if (now - this.lastSample >= EVERY_MS - 500) await this.sample()
    this.schedule()
    return this.said()
  }

  /** This computer's processes as the latest sample saw them, sampling now when it is stale: what Checkouts lists conversations from. */
  async processes(): Promise<readonly NamedProc[]> {
    await this.snapshot()
    return this.procs
  }

  /** Which pids belong to which Kehikot module (pid → id), as the last sample saw them. */
  owners(): ReadonlyMap<number, string> {
    return this.ownersMap
  }

  /** Stop the timer: for the tests, and for a server that stops. */
  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.watchedUntil = 0
  }

  private schedule(): void {
    if (this.timer) return
    const tick = () => {
      this.timer = null
      if (this.deps.now() >= this.watchedUntil) return
      void this.sample().finally(() => this.schedule())
    }
    this.timer = setTimeout(tick, EVERY_MS)
    ;(this.timer as { unref?: () => void }).unref?.()
  }

  /** One sample; concurrent askers share it. */
  sample(): Promise<void> {
    if (!this.sampling) this.sampling = this.take().finally(() => (this.sampling = null))
    return this.sampling
  }

  private async take(): Promise<void> {
    const { deps } = this
    const now = deps.now()
    const where = places(deps)
    /*
     * Everything that does not need another's answer starts at once. `ps`, `lsof` and the heavy-work scan's
     * own `ps` each take some 50 ms on macOS: one after another, a cold sample (the `health` tool's first call
     * after Monitor sat unwatched, and the page's first look) waited for all three and the log reads between.
     * Now it waits for the slowest. The logs need the registry's module list, so they follow it.
     */
    const registry = now - this.registryAt >= REGISTRY_MS || !this.registryAt ? this.readRegistry(where.registry, now) : null
    const listenDue = now - this.listenAt >= LISTEN_MS || !this.listenAt
    const listening = listenDue ? this.readListeners(now) : null
    const logs = now - this.logsAt >= LOGS_MS || !this.logsAt ? Promise.resolve(registry).then(() => this.readLogs(where.logs, now)) : null
    const heavy = now - this.heavyAt >= HEAVY_MS || !this.heavyAt ? this.lookForHeavy(now) : null
    /* Asked beside `ps`: a module run as a Worker shares the module host's pid, so `ps` cannot tell it. */
    const workers = workersOf(deps.ask ?? asksNothing)
    /* Settled, so a failure here is held until it is awaited below rather than left unhandled meanwhile. */
    const aside = Promise.allSettled([logs, heavy])
    const finish = async () => {
      for (const one of await aside) if (one.status === 'rejected') throw one.reason
    }
    let listed: string
    try {
      listed = await deps.run('ps', ['-A', '-o', PS_COLUMNS], 5_000)
    } catch (error) {
      this.why = `Monitor could not list this computer's processes: ${error instanceof Error ? error.message : String(error)}`
      this.lastSample = now
      await Promise.all([registry, listening])
      return finish()
    }
    this.procs = parseNamedPs(listed)
    this.why = ''
    await Promise.all([registry, listening])
    const alive = new Set(this.procs.map((proc) => proc.pid))
    /* A server gone since the listeners were read: read them again now, after this `ps`. */
    if (!listenDue && [...this.listeners.values()].some((pid) => !alive.has(pid))) await this.readListeners(now)
    const seconds = this.sampleBefore ? (now - this.sampleBefore) / 1000 : 0
    const byPid = new Map(this.procs.map((proc) => [proc.pid, proc]))
    /* Kehikot starts the modules, so its tree holds theirs: each module's processes are counted once, under the module. */
    const roots = new Map<string, number>()
    const shared = await workers
    for (const [id, port] of this.modules) {
      if (shared.has(id)) continue
      const pid = port === null ? undefined : this.portPid(id, port)
      if (pid !== undefined) roots.set(id, pid)
    }
    /* The module host is a root of its own: its process is out of Kehikot's tree, and none of the Workers' is it. */
    const hostPid = [...shared.values()][0]?.pid
    if (hostPid !== undefined) roots.set(MODULE_HOST, hostPid)
    const ids = [...this.modules.keys(), ...(hostPid !== undefined ? [MODULE_HOST] : [])]
    const moduleRoots = new Set([...roots].filter(([id]) => id !== TRAFFIC_HOST_BY).map(([, pid]) => pid))
    const treeFor = (root: number) => treeOf(root, this.procs, moduleRoots)
    const cost = (root: number): Point | null => {
      if (!seconds) return null
      let cpu = 0
      let rss = 0
      for (const pid of treeFor(root)) {
        const proc = byPid.get(pid)
        if (!proc) continue
        rss += proc.rss
        const before = this.cpuBefore.get(pid)
        /* A process new since the last sample is left out of this one's CPU: its total is since it started. */
        if (before !== undefined) cpu += Math.max(0, proc.cpu - before)
      }
      return { at: now, cpu: cpu / seconds, rss }
    }
    const ownersMap = new Map<number, string>()
    for (const id of ids) {
      const pid = roots.get(id)
      const ring = this.rings.get(id) ?? []
      const run = shared.get(id)
      if (run) {
        const point = workerPoint(this.shared.get(id), run, seconds, now)
        this.trees.set(id, 0)
        this.rings.set(id, (point ? [...ring, point] : ring).slice(-RING))
        continue
      }
      if (pid === undefined) {
        this.trees.delete(id)
        this.rings.set(id, [])
        continue
      }
      const tree = treeFor(pid)
      this.trees.set(id, tree.length)
      for (const one of tree) ownersMap.set(one, id)
      const point = cost(pid)
      /* A new array, never a push: the ring held before was handed out in a snapshot, and the stream
         cuts what is new against that snapshot (`live.ts`). Pushed into, it already held the new point,
         so nothing was new and the CPU and Memory charts of a page opened on a fresh start stayed empty. */
      this.rings.set(id, (point ? [...ring, point] : ring).slice(-RING))
    }
    for (const id of [...this.rings.keys()]) if (!ids.includes(id)) this.rings.delete(id)
    for (const id of [...this.trees.keys()]) if (!ids.includes(id)) this.trees.delete(id)
    this.shared = shared
    this.ownersMap = ownersMap
    this.selfPoint = cost(deps.pid) ?? this.selfPoint
    this.idle.see(this.procs, this.cpuBefore, seconds, now)
    this.idleNow = { sessions: await this.idleSessions(ownersMap), burningSince: this.idle.burningSince() }
    this.cpuBefore = new Map(this.procs.map((proc) => [proc.pid, proc.cpu]))
    this.sampleBefore = now
    this.lastSample = now
    await finish()
  }

  private hostPorts: number[] = []

  /** The registered modules and their ports, and Kehikot's own. */
  private async readRegistry(dir: string, now: number): Promise<void> {
    this.modules = await registered(dir, this.deps.files ?? FILES, this.registry)
    const host = hostPorts(this.deps.env)
    if (host.length) this.modules.set(TRAFFIC_HOST_BY, host[0] as number)
    this.registryAt = now
    this.hostPorts = host
  }

  /** Which pid answers on each listening TCP port. */
  private async readListeners(now: number): Promise<void> {
    try {
      this.listeners = parseListeners(await this.deps.run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpn'], 5_000))
    } catch {
      this.listeners = new Map()
    }
    this.listenAt = now
  }

  /** The flagged conversations with their folders (one `lsof` for those not read yet) and the module that started each, if one did. */
  private async idleSessions(owners: ReadonlyMap<number, string>): Promise<IdleNow['sessions']> {
    const flagged = this.idle.flagged()
    const live = new Set(flagged.map((one) => one.pid))
    for (const pid of [...this.cwds.keys()]) if (!live.has(pid)) this.cwds.delete(pid)
    const unread = flagged.filter((one) => !this.cwds.has(one.pid)).map((one) => one.pid)
    if (unread.length) {
      const read = parseCwds(await this.deps.run('lsof', ['-a', '-d', 'cwd', '-p', unread.join(','), '-Fpn'], 5_000).catch(() => ''))
      for (const pid of unread) this.cwds.set(pid, read.get(pid) ?? null)
    }
    return flagged.map((one) => ({ ...one, cwd: this.cwds.get(one.pid) ?? null, by: owners.get(one.pid) ?? null }))
  }

  /** Heavy work an agent session started on its own, with its session once per process; told to it when that is due. */
  private async lookForHeavy(now: number): Promise<void> {
    this.heavyAt = now
    await this.findProvider(now)
    let found: Outside[]
    let lines: ReturnType<typeof parseProcLines>
    try {
      lines = parseProcLines(await this.deps.run('ps', ['-A', '-o', 'pid=,ppid=,pcpu=,args='], 5_000))
      found = heavyOutside(lines, this.deps.pid, this.provider?.marks ?? [])
    } catch {
      this.outside = []
      return
    }
    this.held.see(found, now)
    /* The command lines of the heavy processes only: to tell a whole suite from a targeted run, and for their own sessions' notices; dropped after. */
    const heavy = new Set(found.map((one) => one.pid))
    const commands = new Map(lines.filter((line) => heavy.has(line.pid)).map((line) => [line.pid, line.args]))
    /* Only what the provider wants handed to it is flagged: on screen, in the Inbox and to the session. */
    found = wanted(found, this.provider, this.held, commands)
    const live = new Set(found.map((one) => one.pid))
    for (const pid of [...this.sessions.keys()]) if (!live.has(pid)) this.sessions.delete(pid)
    for (const one of found.slice(0, 8)) {
      if (!this.sessions.has(one.pid)) {
        let session: string | null = null
        try {
          session = sessionFrom(await this.deps.run('ps', ['-E', '-ww', '-o', 'command=', '-p', String(one.pid)], 3_000))
        } catch {
          /* Gone, or its environment cannot be read: said by its session's pid instead. */
        }
        this.sessions.set(one.pid, session)
      }
      one.session = this.sessions.get(one.pid) ?? null
    }
    this.outside = found
    this.told.forget(live, now)
    if (!this.tell || !this.provider) return
    for (const due of this.told.due(found, this.provider, commands, now)) {
      this.told.mark(due, now)
      await (this.deps.ask ?? asksNothing)('messages.notifySession', { session: due.session, body: due.body, kind: 'report' }).catch(() => null)
    }
  }

  /** Who provides the provider of heavy work in turn here, asked of the host every `PROVIDER_MS`. None when the host does not say. */
  private async findProvider(now: number): Promise<void> {
    if (this.providerAt && now - this.providerAt < PROVIDER_MS) return
    this.providerAt = now
    try {
      const found = await (this.deps.ask ?? asksNothing)('services.find', { service: WORK_QUEUE })
      const providers = found.ok ? (found.data as { providers?: unknown } | undefined)?.providers : null
      this.provider = Array.isArray(providers) ? (providerOf(WORK_QUEUE, providers)?.descriptor ?? null) : null
    } catch {
      this.provider = null
    }
  }

  /** Who answers on a module's port; for Kehikot, on any of its ports. */
  private portPid(id: string, port: number): number | undefined {
    if (id === TRAFFIC_HOST_BY) for (const one of this.hostPorts) if (this.listeners.has(one)) return this.listeners.get(one)
    return this.listeners.get(port)
  }

  /** Each module's log, stat'ed all at once; read only when its size or time changed. */
  private async readLogs(dir: string, now: number): Promise<void> {
    this.logsAt = now
    const files = this.deps.files ?? FILES
    for (const id of [...this.logs.keys()]) if (!this.modules.has(id)) this.logs.delete(id)
    await Promise.all(
      [...this.modules.keys()]
        .filter((id) => id !== TRAFFIC_HOST_BY)
        .map(async (id) => {
          const file = join(dir, 'modules', `${id.replace(/[^A-Za-z0-9._@-]/g, '_')}.log`)
          try {
            const { size, mtimeMs } = await files.stat(file)
            const held = this.logs.get(id)
            if (held && held.size === size && held.mtime === mtimeMs) return
            /* The host bounds each log to 512 KiB; only the markers and crash lines are looked at. */
            this.logs.set(id, { size, mtime: mtimeMs, crashes: crashesIn(await files.readFile(file), mtimeMs) })
          } catch {
            this.logs.delete(id)
          }
        }),
    )
  }

  /** What is held, as one snapshot. */
  private said(): Snapshot {
    const now = this.deps.now()
    const day = (times: readonly number[] | undefined) => times?.filter((at) => at >= now - DAY_MS) ?? []
    const listed: [string, number | null][] = [...this.modules, ...(this.shared.size && this.rings.has(MODULE_HOST) ? [[MODULE_HOST, null] as [string, null]] : [])]
    const modules: ModuleHealth[] = listed.map(([id, port]) => {
      const points = this.rings.get(id) ?? []
      const run = this.shared.get(id)
      return {
        ...(run ? { shared: { pid: run.pid, elu: (run as { elu?: number | null }).elu ?? null } } : {}),
        id,
        port,
        running: this.trees.has(id),
        procs: this.trees.get(id) ?? 0,
        now: points.at(-1) ?? null,
        points,
        crashedAt: day(this.logs.get(id)?.crashes),
      }
    })
    return { at: this.lastSample, cores: this.deps.cores, memory: this.deps.memory, every: EVERY_MS / 1000, modules, self: this.selfPoint, why: this.why, outside: this.outside, provider: this.provider?.name ?? null, idle: this.idleNow, platform: this.deps.platform }
  }
}

/** The one sampler of this server. */
export const SAMPLER = new Sampler()
